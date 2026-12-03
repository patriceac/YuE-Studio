"""Add the pinned cast to the generated instrumental and publish the completed native take."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

from yue2.storage import identity, write_json


def render_cast(song, result_song):
    directory, score = song.directory, song.cast_score
    rate = result_song.sample_rate
    frames = round(score["duration"]*rate)
    backing = result_song.audio[:frames]
    if frames-len(backing) > rate/10 or not np.isfinite(backing).all():
        raise ValueError("The instrumental did not cover the vocal score.")
    backing = np.pad(backing, ((0,frames-len(backing)),(0,0)))
    backing *= .40 / max(.40,float(np.max(np.abs(backing))))
    catalog = Path(os.environ["YUE_STUDIO_HOME"]) / "artists" / "media"
    layers = directory / "layers.json"
    previous = {t["name"]:t for t in json.loads(layers.read_text(encoding="utf-8"))["tracks"]} if layers.exists() else {}
    with tempfile.TemporaryDirectory(dir=directory.parent, prefix=".cast-") as temp:
        work = Path(temp)
        band = work / "instrumental.flac"
        sf.write(band, backing, rate, subtype="PCM_24")
        tracks = [{"name":"Backing","path":str(band)}]
        for voice in score["tracks"]:
            track = voice.copy()
            old = previous.get(track["name"])
            if old and old.get("artist_voice")==voice["artist_voice"] and old.get("guide",{}).get("notes")==voice["notes"]:
                track = dict(old, path=str(directory / old["path"]))
            elif ref := track.pop("reference_file", None):
                if Path(ref).name!=ref:
                    raise ValueError("Invalid artist reference in the saved score.")
                track["singing_reference"] = str(catalog / ref)
            tracks.append(track)
        song.set_state("rendering", "Singing: " + ", ".join(t["name"] for t in tracks[1:]))
        # Run the existing layer renderer in its own process. Cancellation also stops any voice converter.
        with (work / "request").open("w+", encoding="utf-8") as request, (work / "error").open("w+", encoding="utf-8") as errors:
            json.dump(dict(score, tracks=tracks), request, ensure_ascii=False)
            request.flush()
            request.seek(0)
            with subprocess.Popen([sys.executable, Path(__file__).with_name("rehearsal_mix.py"), work, "mix"],
                                  stdin=request, stdout=subprocess.DEVNULL, stderr=errors,
                                  creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0)) as mix:
                while mix.poll() is None:
                    if song.cancel.wait(.15):
                        if os.name=="nt":
                            subprocess.run(["taskkill","/F","/T","/PID",str(mix.pid)], stdout=subprocess.DEVNULL,
                                           stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
                        else:
                            mix.kill()
                        raise InterruptedError("stopped")
                if mix.returncode:
                    errors.seek(0)
                    raise ValueError(errors.read().strip() or "The vocal tracks could not be rendered.")
        prepared = work / "mix" / "song1"
        result_song.audio, _ = sf.read(prepared/"audio.flac", dtype="float32", always_2d=True)
        receipt = json.loads((prepared/"request.json").read_text(encoding="utf-8"))
        meta = dict(song.sheet_metadata)
        if "guidance" in receipt:
            meta["guidance"] = dict(meta["guidance"], **receipt["guidance"], mode="layered")
        else:
            meta.update(receipt)
        # The native plan still describes the backing. Reuse restores the user's own input/score.
        meta.update(song.compose_request)
        result_song.request_identity = identity({"backing":result_song.request_identity, "score":score})
        for item in directory.iterdir():
            if item.name in ("audio.flac","result.json") or (prepared/item.name).exists():
                continue
            if item.is_dir():
                shutil.copytree(item, prepared/item.name)
            else:
                shutil.copy2(item, prepared/item.name)
        if song.quality=="full" and (directory/"result.json").exists():
            stored = json.loads((directory/"result.json").read_text(encoding="utf-8"))
            if stored.get("quality")=="draft":
                shutil.copy2(directory/"audio.flac", prepared/"draft.flac")
        result = result_song.save_artifacts(prepared, request_metadata=meta)
        result.update(quality=song.quality, ode_steps=song.steps, nar_engine=song.used_engine, priority=song.priority,
                      title=song.title)
        write_json(prepared/"result.json", result)
        if song.cancel.is_set():
            raise InterruptedError("stopped")
        # All files for the new version exist before the playable take is replaced.
        backup = directory.with_name(".previous-cast-" + directory.name)
        directory.rename(backup)
        try:
            prepared.rename(directory)
        except BaseException:
            backup.rename(directory)
            raise
        shutil.rmtree(backup, ignore_errors=True)


def recover_cast_publications(library):
    for backup in library.glob("*/.previous-cast-song*"):
        if not re.fullmatch(r"\.previous-cast-song[1-8]", backup.name) or not (backup/"cast-score.json").is_file():
            continue
        target = backup.with_name(backup.name.removeprefix(".previous-cast-"))
        if not target.exists():
            backup.rename(target)
        elif (target/"result.json").is_file() and (target/"layers.json").is_file():
            shutil.rmtree(backup, ignore_errors=True)
