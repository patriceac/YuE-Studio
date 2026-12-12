"""Compile checked singer IDs at scored word boundaries into mixer gains."""
import math
import re
import unicodedata


WORD = re.compile(r"[^\W_]+(?:[’'-][^\W_]+)*", re.UNICODE)


def lyric_words(lyrics):
    for line in unicodedata.normalize("NFC", lyrics).split("\n"):
        line = line.strip()
        if not (line.startswith("[") and line.endswith("]")):
            yield from WORD.findall(line)


def compile_assignments(lyrics, ranges, timeline, tracks, overlap_peak=None):
    words = list(lyric_words(lyrics))
    starts = timeline["starts"]
    duration = timeline["duration"]
    if not words or len(starts) != len(words) or not math.isfinite(duration) or any(
        not math.isfinite(at) or not 0 <= at < duration or (i and at <= starts[i-1])
        for i, at in enumerate(starts)
    ):
        raise ValueError("The score could not align every word of these lyrics.")
    if overlap_peak is not None and (not math.isfinite(overlap_peak) or not 0 < overlap_peak <= 1):
        raise ValueError("The overlapping vocal level must be between 0 and 1.")
    names = {t["artist_voice"]["artist"]:t["name"] for t in tracks if t.get("artist_voice")}
    gains = {t["name"]: t.get("gain", t.get("guide", {}).get("gain", .15))
             for t in tracks if t.get("artist_voice")}
    automation = {name:[[0, 0.]] for name in names.values()}
    levels, report, cursor = dict.fromkeys(names.values(), 0.), [], 0
    for item in ranges:
        start, end, selected = item["start"], item["end"], item["artists"]
        if type(start) is not int or type(end) is not int or start != cursor or not start < end <= len(words):
            raise ValueError(f'Check the voice range around “{words[min(cursor, len(words)-1)]}”.')
        phrase = " ".join(words[start:end])
        if not isinstance(selected, list) or any(not isinstance(artist, str) for artist in selected):
            raise ValueError(f'Choose singers or No vocals for “{phrase}”.')
        if len(set(selected)) != len(selected):
            raise ValueError(f'Choose distinct singers for “{phrase}”.')
        if any(artist not in names for artist in selected):
            raise ValueError(f'No saved vocal recording for one of the singers in “{phrase}”.')
        artists = {names[artist] for artist in selected}
        at = starts[start]
        scale = min(1., overlap_peak / sum(gains[name] for name in artists)) if overlap_peak and artists else 1.
        for name in levels:
            level = scale if name in artists else 0.
            if level != levels[name]:
                automation[name].append([at, level])
                levels[name] = level
        report.append({**item, "text":phrase, "start_seconds":at,
                       "end_seconds":starts[end] if end < len(starts) else duration})
        cursor = end
    if cursor != len(words):
        raise ValueError(f'Choose singers or No vocals for “{words[cursor]}”.')
    if not any(item["artists"] for item in report):
        raise ValueError("Choose a singer for at least one slice.")
    return automation, report
