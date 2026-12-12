"""Write the two sounding lines back to YuE's native bar grid after a musical edit."""
from fractions import Fraction
import math
import re

from abc_tools import CHORD, DURATIONS, VOICES, key_accidentals, meter_value, parse_abc
from cast_score import abc_pitch, generated_score


def sections(score):
    bar, labels = 0, {}
    for i, line in enumerate(score.text.splitlines()):
        if line.startswith("% "):
            labels[score.voices["Vocal"].bars[bar][0]] = line
        if score.music_lines.get(i) == "Vocal":
            bar += sum(int(s[1:]) if re.fullmatch("Z[2-4]", s) else 1 for s in line[:-1].split("|"))
    return labels


def write_voice(voice, key, unit, boundaries):
    """Split only at note edges, chords and barlines. Ties preserve sounding duration."""
    step = unit * 4
    chords = dict(voice.chords)
    notes = iter(voice.notes)
    pending = next(notes, None)
    changes = sorted({t for start, _, length in voice.notes for t in (start, start+length)}
                     | set(chords) | {0, *boundaries})
    bars, tokens = [], []
    accidentals = key_accidentals(key)
    for begin, end in zip(changes, changes[1:]):
        if pending and pending[0]+pending[2] <= begin:
            pending = next(notes, None)
        if begin in chords:
            tokens.append(f'"{chords[begin]}"')
        sounding = pending and pending[0] <= begin
        event = abc_pitch(pending[1]) if sounding else "z"
        if sounding:
            letter = event.lstrip("^")[0].upper()
            sharp = int(event.startswith("^"))
            event = event.lstrip("^")
            if accidentals[letter] != sharp:
                event = ("^" if sharp else "=") + event
                accidentals[letter] = sharp
        remaining = (end-begin)/step
        if remaining.denominator != 1:
            raise ValueError("This timing cannot be written at the chosen note resolution.")
        while remaining:
            size = max(d for d in DURATIONS if d <= remaining)
            remaining -= size
            tie = sounding and (remaining or pending[0]+pending[2] > end)
            tokens.append(event + (str(size) if size != 1 else "") + ("-" if tie else ""))
        if end in boundaries:
            bars.append("".join(tokens)+"|")
            tokens = []
            accidentals = key_accidentals(key)
    return bars


def rewrite(score, meter):
    vocal = score.voices["Vocal"]
    if len(vocal.keys) > 1:
        raise ValueError("Edit key changes directly in ABC notation.")
    n, d = meter_value(meter)
    if n > 32 or d > 32:
        raise ValueError("Choose a meter up to 32/32.")
    bar = Fraction(4*n, d)
    count = math.ceil(vocal.time/bar)
    if count > 2048:
        raise ValueError("Choose a longer meter or a shorter score.")
    edges = {bar*i for i in range(1, count+1)}
    unit = min(score.unit, Fraction(1, d))
    lines = score.text.splitlines()[:8]
    lines[2:4] = ["M:"+meter, f"L:1/{unit.denominator}"]
    parts = {name:write_voice(voice, vocal.key, unit, edges) for name, voice in score.voices.items()}
    labels = {int(t/bar):label for t,label in sections(score).items()}
    for i in range(count):
        if i in labels:
            lines.append(labels[i])
        for name in VOICES:
            lines.extend(["V: "+name, parts[name][i]])
    return "\n".join(lines)+"\n"


def place_melody(score, notes):
    # The cast renderer keeps the vocal staff silent in the GPU backing. Recover
    # the unsplit lead, before individual singers' octave shifts and harmonies.
    beat = score.bpm / 60
    voice = score.voices["Vocal"]
    def snap(t):
        return round(t*beat/float(score.unit*4))*score.unit*4
    for note in notes:
        start = snap(note["start"])
        end = min(voice.time, snap(note["start"]+note["duration"]/.94))
        if end > start:
            voice.notes.append([start, note["midi"], end-start])


def music_edit(request):
    action = request["action"]
    if action == "sketch":
        notes, abc, *_ = generated_score(request.get("lyrics",""), request.get("style",""), request.get("seed",0),
                                         instrumental=request.get("instrumental",False))
        score = parse_abc(abc)
        place_melody(score, notes)
    else:
        score = parse_abc(request["abc"])
    vocal = score.voices["Vocal"]
    meter = score.text.splitlines()[2][2:]
    if action == "meter":
        meter = request["meter"]
    elif any(signature != vocal.bars[0][2] for _,_,signature in vocal.bars):
        raise ValueError("Edit a mixed-meter score directly in ABC notation.")
    if cast := request.get("cast"):
        if vocal.notes:
            return score.text
        tracks = {t["artist_voice"]["artist"]:t for t in cast["tracks"]}
        notes = []
        for part in cast["voice_assignments"]:
            track = tracks[part["artists"][0]] if part["artists"] else next(iter(tracks.values()))
            shift = 12 if track.get("voice_type") == "male" else 0
            notes.extend(dict(note, midi=note["midi"]+shift)
                         for note in track["notes"][part["start"]:part["end"]])
        place_melody(score, notes)
    if action == "note":
        notes = score.voices[request["track"]].notes
        i, pitch = request["index"], request["midi"]
        if not (0 <= i < len(notes) and 0 <= pitch <= 127 and isinstance(pitch,int)):
            raise ValueError("Choose a note and a valid MIDI pitch.")
        notes[i][1] = pitch
    if action == "chord":
        index = request["bar"]
        if not 0 <= index < len(vocal.bars):
            raise ValueError("Choose a bar in the score.")
        at = vocal.bars[index][0]
        chord = request["name"].strip()
        if chord and not CHORD.fullmatch(chord):
            raise ValueError("Enter a chord such as G, D7, Em or Cmaj7.")
        vocal.chords = [(t,c) for t,c in vocal.chords if t != at]
        if chord:
            vocal.chords.append((at,chord))
    return rewrite(score, meter)
