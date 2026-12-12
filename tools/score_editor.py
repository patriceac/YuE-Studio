#!/usr/bin/env python3
"""Offline editor for YuE Studio's native two-voice ABC scores."""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

# The packaged runtime places abc_tools.py beside this script; the source tree keeps it in the skill.
sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import abc_tools
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/yue2-music/scripts"))
    import abc_tools


class EditError(ValueError):
    pass


@dataclass
class Bar:
    start: Fraction
    duration: Fraction
    meter: tuple[int, int]
    key: str
    section: str | None
    vocal: str
    ins: str


def _check(condition: bool, message: str) -> None:
    if condition:
        raise EditError(message)


def _split_music(line: str) -> list[str]:
    _check(not line.endswith("|"), "Music line must end with a plain barline")
    bars = []
    for raw in line[:-1].split("|"):
        cell = raw.strip()
        _check(not cell, "Empty measures are not supported")
        rest = re.fullmatch(r"Z([2-4])?", cell)
        bars.extend(["Z"] * int(rest.group(1) or 1) if rest else [cell])
    return bars


def _key_events(body: str, unit: Fraction) -> list[tuple[Fraction, str]]:
    if body == "Z" or "[K:" not in body:
        return []
    events, offset, cursor = [], Fraction(0), 0
    while cursor < len(body):
        if body[cursor].isspace():
            cursor += 1
            continue
        match = abc_tools.TOKEN.match(body, cursor)
        _check(match is None, f"Unsupported music token near {body[cursor:cursor + 24]!r}")
        cursor = match.end()
        if match.group("key") is not None:
            events.append((offset, match.group("key")))
        elif match.group("chord") is None:
            offset += int(match.group("duration") or 1) * unit * 4
    return events


def _bars(text: str, score: Any) -> list[Bar]:
    lines, i, section, key = text.splitlines(), 8, None, text.splitlines()[7][2:]
    result = []
    while i < len(lines):
        comments = []
        while i < len(lines) and lines[i].startswith("% "):
            comments.append(lines[i]); i += 1
        if comments:
            section = comments[-1][2:].strip()
        blocks = {}
        for voice in abc_tools.VOICES:
            _check(i >= len(lines) or lines[i] != f"V: {voice}", f"Expected V: {voice}")
            i += 1
            fields = []
            while i < len(lines) and lines[i].startswith(("M:", "K:")):
                fields.append(lines[i]); i += 1
            _check(i >= len(lines), f"Missing music line for {voice}")
            blocks[voice] = (fields, _split_music(lines[i])); i += 1
        for field in blocks["Vocal"][0]:
            if field.startswith("K:"):
                key = field[2:]
        left, right = blocks["Vocal"][1], blocks["Ins"][1]
        _check(len(left) != len(right), "Vocal and Ins have different bar counts")
        for vocal, ins in zip(left, right):
            start, duration, meter = score.voices["Vocal"].bars[len(result)]
            result.append(Bar(start, duration, meter, key, section, vocal, ins))
            changes = _key_events(vocal, score.unit)
            if changes:
                key = changes[-1][1]
    _check(len(result) != len(score.voices["Vocal"].bars), "Could not map source bars")
    return result


def _render(header: list[str], bars: list[Bar]) -> str:
    _check(not bars, "A score must contain at least one bar")
    output, section = list(header), None
    key, meter = header[7][2:], abc_tools.meter_value(header[2][2:])
    unit = Fraction(1, int(header[3][4:]))
    for bar in bars:
        if bar.section != section:
            if bar.section is not None:
                output.append("% " + bar.section)
            section = bar.section
        fields = ([] if bar.meter == meter else [f"M:{bar.meter[0]}/{bar.meter[1]}"])
        if bar.key != key:
            fields.append("K:" + bar.key)
        for voice, body in (("Vocal", bar.vocal), ("Ins", bar.ins)):
            output.extend([f"V: {voice}", *fields, body + "|"])
        meter, key = bar.meter, bar.key
        changes = _key_events(bar.vocal, unit)
        if changes:
            key = changes[-1][1]
    return "\n".join(output) + "\n"


def _seconds(q: Fraction, bpm: int) -> float:
    return round(float(q * 60 / bpm), 6)


def _result(text: str, score: Any = None, bars: list[Bar] | None = None) -> dict[str, Any]:
    score = score or abc_tools.parse_abc(text)
    bars = bars if bars is not None else _bars(text, score)
    vocal, bpm = score.voices["Vocal"], score.bpm
    return {
        "abc": text, "bpm": bpm, "key": text.splitlines()[7][2:], "meter": text.splitlines()[2][2:],
        "bars": [{"start": _seconds(b.start, bpm), "duration": _seconds(b.duration, bpm), "section": b.section}
                 for b in bars],
        "tracks": {name: [{"start": _seconds(t, bpm), "duration": _seconds(d, bpm), "midi": p}
                           for t, p, d in score.voices[name].notes] for name in abc_tools.VOICES},
        "chords": [{"start": _seconds(t, bpm), "name": name} for t, name in vocal.chords],
        "duration": _seconds(vocal.time, bpm),
    }


def _selection(request: dict, count: int) -> tuple[int, int]:
    start, end = request.get("start", 0), request.get("end", count)
    _check(any(isinstance(x, bool) or not isinstance(x, int) for x in (start, end)),
           "start and end must be zero-based bar indexes")
    _check(start < 0 or end < start or end > count, f"Selection [{start}, {end}) is outside 0..{count}")
    _check(start == end, "Selection must include at least one bar")
    return start, end


def _crosses_tie(score: Any, start: Fraction, end: Fraction) -> bool:
    return any(t < edge < t + d for voice in abc_tools.VOICES
               for t, _p, d in score.voices[voice].notes for edge in (start, end))


def _pitch_pc(name: str) -> int:
    match = re.fullmatch(r"([A-G])(bb|##|b|#)?", name)
    _check(match is None, f"Unsupported pitch name {name!r}")
    alteration = {None: 0, "b": -1, "bb": -2, "#": 1, "##": 2}[match.group(2)]
    return (abc_tools.NATURAL[match.group(1)] + alteration) % 12


def _spell(pc: int, key: str) -> str:
    names = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B") \
        if abc_tools.KEYS[key] < 0 else ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
    return names[pc % 12]


def _transpose_key(key: str, semitones: int) -> str:
    if semitones % 12 == 0:
        return key
    pc, minor = _pitch_pc(key[:-1] if key.endswith("m") else key), key.endswith("m")
    target = (pc + semitones) % 12
    choices = [candidate for candidate in abc_tools.KEYS
               if candidate.endswith("m") == minor and _pitch_pc(candidate[:-1] if minor else candidate) == target]
    _check(not choices, f"Cannot spell transposed key {key!r}")
    return min(choices, key=lambda item: abs(abc_tools.KEYS[item]))


def _transpose_chord(chord: str, amount: int, key: str) -> str:
    match = re.fullmatch(r"([A-G](?:bb|##|b|#)?)(.*?)(?:/([A-G](?:bb|##|b|#)?))?", chord)
    _check(match is None, f"Unsupported chord symbol {chord!r}")
    root = _spell(_pitch_pc(match.group(1)) + amount, key)
    bass = "/" + _spell(_pitch_pc(match.group(3)) + amount, key) if match.group(3) else ""
    return root + match.group(2) + bass


def _rewrite_transpose(score: Any, text: str, amount: int, target_key: str) -> str:
    if any(len({key for _t, key in part.keys}) > 1 for part in score.voices.values()):
        raise EditError("Transpose scores with key changes directly in ABC notation")
    if any(bar[2] != score.voices["Vocal"].bars[0][2] for bar in score.voices["Vocal"].bars):
        raise EditError("Transpose mixed-meter scores directly in ABC notation")
    for part in score.voices.values():
        part.notes = [[t, p + amount, d] for t, p, d in part.notes]
        _check(any(not 0 <= p <= 127 for _t, p, _d in part.notes), "Transposed MIDI pitch is outside 0..127")
        part.chords = [(t, _transpose_chord(chord, amount, target_key)) for t, chord in part.chords]
        part.key = target_key
    header = text.splitlines(); header[7] = "K:" + target_key
    score.text = "\n".join(header) + "\n"
    from score_music import rewrite
    meter = text.splitlines()[2][2:]
    return rewrite(score, meter)


def edit(request: Any) -> dict[str, Any]:
    """Edit one score in memory; no models, files, or credentials are accessed."""
    _check(not isinstance(request, dict), "Request must be a JSON object")
    action = request.get("action")
    if request.get("cast") or action in ("meter", "note", "chord", "sketch"):
        from score_music import music_edit
        return _result(music_edit(request))
    _check(action not in {"inspect", "transpose", "tempo", "replace", "duplicate", "delete", "key"},
           f"Unsupported action {action!r}")
    text = request.get("abc")
    _check(not isinstance(text, str), "abc must be a string")
    score = abc_tools.parse_abc(text)
    bars, header = _bars(text, score), text.splitlines()[:8]
    if action == "inspect":
        if "start" in request or "end" in request:
            start, end = _selection(request, len(bars))
            left, right = bars[start], bars[end - 1]
            _check(_crosses_tie(score, left.start, right.start + right.duration),
                   "Selection cuts a tied note; include its full tie")
        return _result(text, score, bars)
    if action == "tempo":
        bpm = request.get("bpm")
        _check(isinstance(bpm, bool) or not isinstance(bpm, int) or bpm < 1, "bpm must be a positive integer")
        header[4] = f"Q:1/4={bpm}"
        return _result("\n".join(header + text.splitlines()[8:]) + "\n")
    if action in ("transpose", "key"):
        if action == "key":
            target = request.get("key")
            _check(not isinstance(target, str) or target not in abc_tools.KEYS, "key must be a supported major or minor key")
            current = header[7][2:]
            _check(current.endswith("m") != target.endswith("m"), "Key changes must preserve major or minor mode")
            amount = (_pitch_pc(target[:-1] if target.endswith("m") else target) -
                      _pitch_pc(current[:-1] if current.endswith("m") else current)) % 12
            if amount > 6:
                amount -= 12
        else:
            amount = request.get("semitones")
            _check(isinstance(amount, bool) or not isinstance(amount, int) or abs(amount) > 127,
                   "semitones must be an integer between -127 and 127")
            target = _transpose_key(header[7][2:], amount)
        return _result(_rewrite_transpose(score, text, amount, target))

    start, end = _selection(request, len(bars))
    if action == "replace":
        replacement = request.get("replacement")
        _check(not isinstance(replacement, str), "replacement must be a native ABC score string")
        clip_score = abc_tools.parse_abc(replacement)
        clip = _bars(replacement, clip_score)
        _check(len(clip) != end - start, "Replacement must contain exactly the selected number of bars")
        _check(clip_score.unit != score.unit or clip_score.bpm != score.bpm, "Replacement unit and tempo must match")
        left, right = bars[start], bars[end - 1]
        _check(_crosses_tie(score, left.start, right.start + right.duration),
               "Selection cuts a tied note; include its full tie before replacing")
        for i, candidate in enumerate(clip):
            target = bars[start + i]
            _check(candidate.meter != target.meter or candidate.key != target.key or
                   _key_events(candidate.vocal, clip_score.unit) != _key_events(target.vocal, score.unit),
                   f"Replacement bar {i + 1} must keep the source meter and key timeline")
            target.vocal, target.ins = candidate.vocal, candidate.ins
        output = _render(header, bars)
    else:
        left, right = bars[start], bars[end - 1]
        _check(_crosses_tie(score, left.start, right.start + right.duration),
               "Selection cuts a tied note; include its full tie before editing")
        if action == "duplicate":
            copies = [Bar(b.start, b.duration, b.meter, b.key, b.section, b.vocal, b.ins)
                      for b in bars[start:end]]
            bars[end:end] = copies
        else:
            _check(start == 0 and end == len(bars), "Deleting the entire score is not supported")
            del bars[start:end]
        output = _render(header, bars)
    return _result(output)


def main() -> int:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        result = edit(json.load(sys.stdin))
    except json.JSONDecodeError as error:
        result = {"error": f"Invalid JSON: {error.msg}"}
    except (EditError, abc_tools.AbcError, ValueError, TypeError, KeyError, IndexError, AttributeError) as error:
        result = {"error": str(error)}
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
