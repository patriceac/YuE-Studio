"""Convert a timed guide to an artist's saved singing timbre using a local runner."""
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

import numpy as np
import soundfile as sf
from rehearsal_voice import active_spans


def spoken_words(track, folder, rate):
    """Use installed speech voices for consonants before pitching and converting the artist's part."""
    if os.name != "nt":
        return {}
    gender = "Male" if track.get("voice_type")=="male" else "Female"
    keys = dict.fromkeys((n.get("language",track.get("language","fr")).split("-")[0],n["syllable"])
                         for n in track["notes"] if not n.get("phones"))
    items = [dict(id=i,lang=lang,word=word,gender=gender) for i,(lang,word) in enumerate(keys)]
    if not items:
        return {}
    try:
        subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-File",
                        Path(__file__).with_name("windows_guide.ps1"),folder,str(rate)],
                       input=json.dumps(items).encode("ascii"),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),check=True,timeout=60)
        return {key:sf.read(path)[0] for i,key in enumerate(keys) if (path:=Path(folder)/f"{i}.wav").exists()}
    except (OSError,subprocess.SubprocessError,sf.LibsndfileError):
        return {}


def render_singing(singer, output, track, rate, frames):
    home = os.environ.get("YUE_STUDIO_HOME")
    configuration = Path(home) / "singing-converter.json" if home else None
    if configuration is None or not configuration.is_file():
        raise ValueError("This voice needs the local singing converter. Install or reconnect it first.")
    command = json.loads(configuration.read_text(encoding="utf-8-sig"))
    if (not isinstance(command,list) or not command or not all(isinstance(part,str) and part for part in command)
            or not Path(command[0]).is_absolute()):
        raise ValueError("The singing converter configuration must specify an absolute executable and arguments.")
    # Seed-VC runs at 44.1 kHz. Keep the requested song timeline when resampling the result.
    from scipy.signal import resample_poly

    conversion_rate=44100
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        guide=Path(temp) / "guide.wav"
        converted=Path(temp) / "converted.wav"
        singer.write(guide, dict(track, gain=.28, pan=0), conversion_rate, round(frames*conversion_rate/rate),
                     pronunciations=spoken_words(track, temp, singer.rate))
        environment = os.environ.copy()
        for key, value in json.loads(environment.pop("YUE_STUDIO_CONVERTER_ENV", "{}")).items():
            if value is None:
                environment.pop(key, None)
            else:
                environment[key] = value
        run=subprocess.run([*command, "--source",str(guide),"--reference",track["singing_reference"],"--output",str(converted)],
                           env=environment,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
                           creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        if run.returncode!=0 or not converted.is_file():
            raise ValueError("The singing converter could not render this voice. " + "\n".join(run.stdout.splitlines()[-4:]))
        wave, converted_rate=sf.read(converted, always_2d=True)
    wave=wave.mean(axis=1)
    if rate!=converted_rate:
        divisor=math.gcd(rate,converted_rate)
        wave=resample_poly(wave,rate//divisor,converted_rate//divisor)
    wave=np.pad(wave[:frames],(0,max(0,frames-len(wave))))
    # Remove conversion noise in gaps while leaving room for consonants and note tails.
    mask=np.zeros(frames,dtype=float)
    fade=max(1,round(.055*rate))
    slope=np.r_[np.linspace(0,1,fade),1.]
    for note in track["notes"]:
        for offset, finish in active_spans(note):
            start=min(frames,round((note["start"]+offset)*rate))
            end=min(frames,round((note["start"]+finish)*rate))
            left=max(0,start-fade)
            right=min(frames,end+fade)
            mask[left:start]=np.maximum(mask[left:start],slope[fade-(start-left):fade])
            mask[start:end]=1.
            tail=right-end
            mask[end:right]=np.maximum(mask[end:right],1-slope[:tail])
    wave*=mask
    wave*=track.get("gain",.15)/max(.001,np.max(np.abs(wave)))
    pan=track.get("pan",0)
    sf.write(output,np.column_stack([wave*math.sqrt((1-pan)/2),wave*math.sqrt((1+pan)/2)]),rate,subtype="PCM_24")
