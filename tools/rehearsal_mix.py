"""Render aligned vocal and backing recordings as a new, self-contained Studio take."""
import json
import math
from contextlib import ExitStack
from pathlib import Path
import shutil
import sys
import tempfile

import numpy as np
import soundfile as sf


def render_take(library, run, request):
    library = Path(library).resolve()
    target = library / run
    anchors = request.get("anchors")
    tracks = request.get("tracks")
    parent = request.get("source")
    if parent:
        original = Path(parent).resolve()
        if original.name != "audio.flac" or original.parents[2] != library:
            raise ValueError("Select a layered take in this library.")
        metadata = json.loads((original.parent / "layers.json").read_text(encoding="utf-8"))
        anchors, tracks = metadata["anchors"], metadata["tracks"]
        previous = json.loads((original.parent / "request.json").read_text(encoding="utf-8"))
        request = {"style": previous.get("sheet_style", ""), **request}
        names = request["singers"]
        if not names or len(set(names)) != len(names) or set(names) - {t["name"] for t in tracks}:
            raise ValueError("Select existing, distinct track names.")
        if request["anchor"] not in anchors:
            raise ValueError("Unknown entrance anchor.")
        tracks = [dict(t, path=str(original.parent / t["path"]),
                       entrance=request["anchor"] if t["name"] in names else t.get("entrance")) for t in tracks]

    if not isinstance(tracks, list) or not 1 <= len(tracks) <= 32:
        raise ValueError("Supply 1 to 32 aligned recordings.")
    if not isinstance(anchors, dict) or any(not k.strip() or not math.isfinite(v) or v < 0 for k, v in anchors.items()):
        raise ValueError("Anchors must be named, finite positions in seconds.")
    if not request["sheet"].strip() or not request["title"].strip():
        raise ValueError("Give the take a title and rehearsal sheet.")
    names = [track["name"].strip() for track in tracks]
    if not all(names) or len(set(names)) != len(names):
        raise ValueError("Each track needs a distinct name.")

    # Publish only after every source and the finished output are safely on disk.
    with tempfile.TemporaryDirectory(dir=library) as staging:
        folder = Path(staging) / "song1"
        folder.mkdir()
        stored = []
        with ExitStack() as stack:
            sources = []
            singer = None
            for index, track in enumerate(tracks):
                if "notes" in track:
                    if not sources or "path" in track:
                        raise ValueError("Place a backing recording first to set the guide vocals' timeline.")
                    if frames/rate > 360:
                        raise ValueError("Guide vocals support takes up to six minutes.")
                    from rehearsal_voice import GuideVoice
                    if singer is None:
                        singer = GuideVoice()
                    copy = folder / f"track-{index + 1}.flac"
                    if "singing_reference" in track:
                        from rehearsal_singing import render_singing
                        render_singing(singer,copy,track,rate,frames)
                    else:
                        singer.write(copy, track, rate, frames)
                else:
                    path = Path(track["path"]).resolve(strict=True)
                    if path.suffix.lower() not in {".wav", ".flac", ".aiff", ".aif"}:
                        raise ValueError("Supply WAV, FLAC or AIFF recordings.")
                    copy = folder / f"track-{index + 1}{path.suffix.lower()}"
                    shutil.copyfile(path, copy)
                audio = stack.enter_context(sf.SoundFile(copy))
                if audio.channels not in (1, 2) or not 8000 <= audio.samplerate <= 192000:
                    raise ValueError("Use mono or stereo sources at 8–192 kHz.")
                if not sources:
                    rate, frames = audio.samplerate, len(audio)
                if (audio.samplerate, len(audio)) != (rate, frames) or not frames:
                    raise ValueError("Align all recordings to the same start, length and sample rate.")
                if any(position >= frames / rate for position in anchors.values()):
                    raise ValueError("One of the lyric anchors falls outside the take.")
                entrance = track.get("entrance")
                if entrance is not None and entrance not in anchors:
                    raise ValueError(f"Unknown entrance on {track['name']}.")
                gate = round(anchors[entrance] * rate) if entrance is not None else 0
                sources.append((audio, gate))
                entry = {"name": names[index], "path": copy.name, "entrance": entrance}
                if "notes" in track:
                    entry["guide"] = {key: track[key] for key in ("voice", "language", "gain", "pan", "notes") if key in track}
                elif "guide" in track:
                    entry["guide"] = track["guide"]
                if "artist_voice" in track:
                    entry["artist_voice"] = track["artist_voice"]
                stored.append(entry)
            output = stack.enter_context(sf.SoundFile(folder / "audio.flac", "w", rate, 2, subtype="PCM_24"))
            for start in range(0, frames, 65536):
                count = min(65536, frames - start)
                block = np.zeros((count, 2), dtype=np.float64)
                for audio, gate in sources:
                    samples = audio.read(count, always_2d=True)
                    lo = min(count, max(0, gate - start))
                    block[lo:] += samples[lo:]
                if not np.isfinite(block).all() or np.max(np.abs(block)) >= 1:
                    raise ValueError("The sum clips or contains invalid samples. Lower the source levels.")
                output.write(block)
        def save(name, value):
            (folder / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        save("layers.json", {"anchors": anchors, "tracks": stored, "source": parent})
        save("request.json", {"rehearsal_sheet": request["sheet"], "sheet_style": request.get("style", "")})
        save("result.json", {"title": request["title"], "quality": "mix", "audio_seconds": frames / rate})
        target.mkdir()
        try:
            folder.rename(target / "song1")
        except Exception:
            target.rmdir()
            raise
    return {"path": str(target / "song1" / "audio.flac"), "frames": frames, "sample_rate": rate,
            "anchors": anchors, "tracks": [{k: v for k, v in t.items() if k != "guide"} for t in stored]}


if __name__ == "__main__":
    try:
        print(json.dumps(render_take(sys.argv[1], sys.argv[2], json.load(sys.stdin)), ensure_ascii=False))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
