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
from rehearsal_cues import apply_levels, compile_mix, cue_time, sung_words
from voice_assignments import compile_assignments


def render_take(library, run, request):
    library = Path(library).resolve()
    target = library / run
    anchors = request.get("anchors")
    tracks = request.get("tracks")
    parent = request.get("source")
    timing_style = request.get("style", "")
    guidance = request.get("guidance")
    ranges = request.get("voice_assignments")
    overlap_peak = request.get("overlap_peak")
    timeline = request.get("voice_timeline")
    lyrics = request.get("lyrics")
    voice_report = None
    automation, report = {}, None
    silences = []
    if parent:
        original = Path(parent).resolve()
        if original.name != "audio.flac" or original.parents[2] != library:
            raise ValueError("Select a layered take in this library.")
        metadata = json.loads((original.parent / "layers.json").read_text(encoding="utf-8"))
        if overlap_peak is None:
            overlap_peak = metadata.get("overlap_peak")
        anchors, tracks = metadata["anchors"], metadata["tracks"]
        previous = json.loads((original.parent / "request.json").read_text(encoding="utf-8"))
        timing_style = request.get("style", metadata.get("timing_style", previous.get("sheet_style", "")))
        request = {"style": previous.get("sheet_style", ""), **request}
        tracks = [dict(t, path=str(original.parent / t["path"])) for t in tracks]
        if ranges is not None:
            timeline = metadata.get("voice_timeline")
            if timeline is None or lyrics != previous.get("lyrics"):
                raise ValueError("Choose a take with the same scored lyrics and saved vocal tracks.")
        elif request.get("apply_sheet"):
            if sung_words(request["source_lyrics"]) != sung_words(guidance["lyrics"]):
                raise ValueError("The sung words changed. Supply recordings or scored notes for the new lyrics.")
        else:
            names = request["singers"]
            if not names or len(set(names)) != len(names) or set(names) - {t["name"] for t in tracks}:
                raise ValueError("Select existing, distinct track names.")
            if request["anchor"] not in anchors:
                phrase = request["anchor"]
                parts = [t["guide"]["notes"] for t in tracks if t.get("guide", {}).get("notes")]
                if not parts:
                    raise ValueError("Unknown entrance anchor.")
                anchors[phrase] = cue_time({"at":phrase, "section":"", "instruction":phrase}, anchors, parts)
            for track in tracks:
                if track["name"] in names:
                    track["entrance"] = request["anchor"]
            automation = metadata.get("automation", {})
            silences = metadata.get("silences", [])
            for name in names:
                # The new gate replaces the original first entrance; later solos and dynamics stay in place.
                changes = automation.get(name, [])
                if changes and changes[0] == [0, 0]:
                    opening = next((i for i, (_, level) in enumerate(changes) if level > 0), None)
                    if opening is not None:
                        automation[name] = [[0, changes[opening][1]], *changes[opening+1:]]
            guidance = None

    if not isinstance(tracks, list) or not 1 <= len(tracks) <= 32:
        raise ValueError("Supply 1 to 32 aligned recordings.")
    if not isinstance(anchors, dict) or any(not k.strip() or not math.isfinite(v) or v < 0 for k, v in anchors.items()):
        raise ValueError("Anchors must be named, finite positions in seconds.")
    if not request["title"].strip() or not (lyrics if ranges is not None else request.get("sheet", "")):
        raise ValueError("Give the take a title and lyrics.")
    names = [track["name"].strip() for track in tracks]
    if not all(names) or len(set(names)) != len(names):
        raise ValueError("Each track needs a distinct name.")
    if ranges is not None:
        automation, voice_report = compile_assignments(lyrics, ranges, timeline, tracks, overlap_peak)
    elif guidance:
        automation, report = compile_mix(guidance, anchors, tracks, timing_style)
        silences = [[cue["seconds"],cue["end"]] for cue in report["applied"] if cue["action"]=="silence"]
        for track in tracks:
            authored = [c for c in report["applied"] if track["name"] in c["artists"]]
            if track.get("entrance") and authored:
                if not parent and (track["entrance"] not in anchors or
                                   abs(anchors[track["entrance"]] - authored[0]["seconds"]) > .00001):
                    raise ValueError(f'The explicit entrance for {track["name"]} conflicts with the lyrics.')
                track["entrance"] = None
        if request.get("apply_sheet") and not report["applied"]:
            raise ValueError("No timed vocal cue found. Name a singer and a lyric entrance, solo or dynamic.")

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
                    if timeline and abs(round(timeline["duration"]*rate)-frames)>1:
                        raise ValueError("The saved word boundaries do not match the backing timeline.")
                if (audio.samplerate, len(audio)) != (rate, frames) or not frames:
                    raise ValueError("Align all recordings to the same start, length and sample rate.")
                if any(position >= frames / rate for position in anchors.values()):
                    raise ValueError("One of the lyric anchors falls outside the take.")
                if report:
                    for cue in report["applied"] + report["checked"]:
                        if names[index] not in cue.get("artists", []):
                            continue
                        frame = round(cue["seconds"] * rate)
                        if not 0 <= frame < frames:
                            raise ValueError(f'The lyric cue “{cue["at"]}” falls outside the take.')
                        audio.seek(frame)
                        onset = audio.read(min(frames-frame, round(.18*rate)))
                        if np.max(np.abs(onset)) < .0001:
                            raise ValueError(f'The {names[index]} recording is silent at “{cue["at"]}”. Supply the missing notes or audio.')
                    audio.seek(0)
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
                for (audio, gate), track in zip(sources, stored):
                    samples = audio.read(count, always_2d=True)
                    apply_levels(samples, start, rate, automation.get(track["name"], ()))
                    lo = min(count, max(0, gate - start))
                    block[lo:] += samples[lo:]
                for begin, end in silences:
                    left, right = max(0, round(begin*rate)-start), min(count, round(end*rate)-start)
                    if left < right:
                        block[left:right] = 0
                if not np.isfinite(block).all() or np.max(np.abs(block)) >= 1:
                    raise ValueError("The sum clips or contains invalid samples. Lower the source levels.")
                output.write(block)
        def save(name, value):
            (folder / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        save("layers.json", {"anchors": anchors, "tracks": stored, "source": parent, "automation":automation,
                             "silences":silences, "timing_style":timing_style,
                             **({"overlap_peak":overlap_peak} if overlap_peak is not None else {}),
                             **({"voice_timeline":timeline} if voice_report else {})})
        if voice_report:
            if parent:
                # Voice-only remixes still use the same music, even after deleting the source.
                for name in ("score.abc", "cast-score.json"):
                    if (original.parent / name).is_file():
                        shutil.copyfile(original.parent / name, folder / name)
            write_request = {**(previous if parent else {}), "lyrics":lyrics, "voice_assignments":ranges,
                             "voice_ranges":voice_report,
                             "voice_versions":[t["artist_voice"] for t in stored if t.get("artist_voice")]}
        else:
            write_request = {"rehearsal_sheet":request["sheet"], "sheet_style":request.get("style", ""),
                             **({"guidance":report} if report else {})}
        save("request.json", write_request)
        save("result.json", {"title": request["title"], "quality": "mix", "audio_seconds": frames / rate})
        target.mkdir()
        try:
            folder.rename(target / "song1")
        except Exception:
            target.rmdir()
            raise
    return {"path": str(target / "song1" / "audio.flac"), "frames": frames, "sample_rate": rate,
            "anchors": anchors, "tracks": [{k: v for k, v in t.items() if k != "guide"} for t in stored],
            **({"guidance":report} if report else {}), **({"voice_ranges":voice_report} if voice_report else {})}


if __name__ == "__main__":
    try:
        print(json.dumps(render_take(sys.argv[1], sys.argv[2], json.load(sys.stdin)), ensure_ascii=False))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
