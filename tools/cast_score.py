"""Place the authored words and named vocal parts on one score for the Studio queue."""
import math
import random
import re
from bisect import bisect_right
from itertools import accumulate
from pathlib import Path

from voice_assignments import WORD, compile_assignments


CHORDS = {"G": (55, 59, 62), "D": (50, 54, 57), "Em": (52, 55, 59), "C": (48, 52, 55),
          "Am": (57, 60, 64), "F": (53, 57, 60)}
CHORD_INTERVALS = {"": (0, 4, 7), "m": (0, 3, 7), "dim": (0, 3, 6), "aug": (0, 4, 8),
                   "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "m7": (0, 3, 7, 10),
                   "dim7": (0, 3, 6, 9), "m7b5": (0, 3, 6, 10), "sus4": (0, 5, 7),
                   "sus2": (0, 2, 7), "6": (0, 4, 7, 9), "m6": (0, 3, 7, 9),
                   "7sus4": (0, 5, 7, 10), "m(maj7)": (0, 3, 7, 11)}
ROOT_PITCH = dict(zip("CDEFGAB", (0, 2, 4, 5, 7, 9, 11)))
VOICE_GAIN, OVERLAP_PEAK = .28, .56
ABC_HEADER = ('V: Vocal clef=treble name="Vocal Melody" snm="Vocal"\n'
              'V: Ins clef=treble name="Ins Melody" snm="Inst."')


def lines_of(lyrics):
    section = "Verse"
    for line in lyrics.splitlines():
        line = line.strip()
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
            if section.lower() in ("interlude", "instrumental"):
                yield section, []
        elif words := WORD.findall(line):
            yield section, words


def word_language(words, style):
    line = " ".join(words)
    if re.search(r"[가-힣]", line):
        return "ko"
    if re.search(r"\b(?:the|your|you|we|they|my|with|walk|home|night|i'm)\b", line, re.I):
        return "en-us"
    if re.search(r"\b(?:french|français)\b", style, re.I):
        return "fr"
    if re.search(r"\b(?:english|anglais)\b", style, re.I):
        return "en-us"
    return None  # Use the saved voice's own language.


def abc_pitch(midi):
    letter = ("C", "^C", "D", "^D", "E", "F", "^F", "G", "^G", "A", "^A", "B")[midi % 12]
    octave = midi // 12 - 5
    return letter + ("," * -octave if octave < 0 else "'" * octave)


def backing_score(bars, sections, tempo, meter, ticks, rng):
    header = f"X:1\nT:\nM:{meter}\nL:1/16\nQ:1/4={tempo}\n{ABC_HEADER}\nK:C"
    lines = [header]
    for i, chord in enumerate(bars):
        if i in sections:
            lines.append("% " + sections[i].lower())
        triad = CHORDS[chord]
        # Retain the chord symbols on the silent vocal staff in the native two-voice ABC.
        count = 4 if ticks % 4 == 0 else 3 if ticks % 3 == 0 else 1
        pattern = rng.choice(((0, 2, 1, 2), (0, 1, 2, 1), (0, 2, 2, 1)))
        ins = "".join(abc_pitch(triad[d]) + str(ticks//count) for d in pattern[:count])
        lines.extend(("V: Vocal", f'"{chord}"z{ticks}|', "V: Ins", ins+"|"))
    return "\n".join(lines)+"\n"


def generated_score(lyrics, style, seed, instrumental=False):
    music = style
    bpm = re.search(r"\b(\d+(?:[.,]\d+)?)\s*bpm\b", music, re.I)
    tempo = round(float(bpm[1].replace(",", "."))) if bpm else 100
    meter = re.search(r"\b(\d+)/(2|4|8|16)\b", music)
    signature = meter[0] if meter else "4/4"
    num, den = map(int, signature.split("/"))
    ticks = num * 16 // den
    if not 30 <= tempo <= 300 or not 4 <= ticks <= 64:
        raise ValueError("Choose a tempo of 30–300 BPM and a playable meter for the cast score.")
    tick = 60 / tempo / 4
    rng = random.Random(seed)
    progression = rng.choice((("G","D","Em","C"), ("C","Am","F","G"), ("G","Em","C","D")))
    if re.search(r"\b(?:minor|mineur)\b", style, re.I):
        progression = ("Am","F","C","G")
    if instrumental:
        bars = [progression[i % len(progression)] for i in range(8)]
        duration = 8 * ticks * tick
        return [], backing_score(bars, {}, tempo, signature, ticks, rng), duration, tempo, signature
    cursor, phrases, sections, last_section = 0, [], {}, None
    for section, words in lines_of(lyrics):
        if section != last_section:
            sections[cursor//ticks] = last_section = section
        if not words:
            cursor += 4 * ticks
            continue
        span = max(2, math.ceil(len(words)/(ticks/2))) * ticks
        phrases.append([section, words, cursor, cursor+span, word_language(words,style)])
        cursor += span
    if not phrases:
        raise ValueError("Enter words for the named artists to sing.")
    bars = [progression[i % len(progression)] for i in range(math.ceil(cursor/ticks))]
    notes = []
    for section, words, start, stop, language in phrases:
        # Keep the cadence longer than the approach and allow a short breath between lines.
        weights = [max(1, min(3,len(re.findall(r"[aeiouyà-ö]+", w, re.I)))) for w in words]
        weights[-1] += 1
        bounds, total = [start], sum(weights)
        consumed = 0
        for i, weight in enumerate(weights[:-1], 1):
            consumed += weight
            at = round(start + (stop-start)*consumed/total)
            bounds.append(max(bounds[-1]+1, min(at, stop-(len(words)-i))))
        bounds.append(stop)
        for i, (word, at, end) in enumerate(zip(words, bounds, bounds[1:])):
            chord = CHORDS[bars[at//ticks]]
            pitch = chord[(0 if i==len(words)-1 else rng.choice((0,1,1,2)))] + 12
            notes.append({"syllable":word, "start":at*tick, "duration":max(.03,(end-at)*tick*.94),
                          "midi":pitch, "chord":bars[at//ticks], "section":section,
                          **({"language":language} if language else {})})
    return notes, backing_score(bars, sections, tempo, signature, ticks, rng), cursor*tick, tempo, signature


def supplied_score(lyrics, abc, style):
    # The same native ABC reader is used by Studio's score inspection tool and the packaged worker.
    try:
        from abc_tools import parse_abc
    except ModuleNotFoundError:
        import sys
        sys.path.append(str(Path(__file__).resolve().parents[1] / "skills/yue2-music/scripts"))
        from abc_tools import parse_abc
    score = parse_abc(abc)
    melody = score.voices["Vocal"]
    if not melody.notes:
        raise ValueError("The supplied ABC needs a Vocal melody for the named singers.")
    tokens = [(w, word_language(words,style), section) for section, words in lines_of(lyrics) for w in words]
    if not tokens:
        raise ValueError("Enter words for the vocal score.")
    beat = 60/score.bpm
    notes = []
    # Allocate only sounding time. Map back to actual onsets so a rest stays a rest.
    edges = list(accumulate((length for _, _, length in melody.notes), initial=0))
    bounds = edges if len(melody.notes)==len(tokens) else [i*edges[-1]/len(tokens) for i in range(len(tokens)+1)]
    chord_times = [at for at, _ in melody.chords]
    for i, (word, lang, section) in enumerate(tokens):
        left, right = bounds[i:i+2]
        if float(right-left)*beat < .03:
            raise ValueError("The supplied melody is too short to fit these words.")
        segments = []
        j = bisect_right(edges,left)-1
        while j<len(melody.notes) and edges[j]<right:
            at, pitch, _ = melody.notes[j]
            start = at+max(left-edges[j],0)
            length = min(right,edges[j+1])-max(left,edges[j])
            chord_index = bisect_right(chord_times, start)-1
            chord = melody.chords[chord_index][1] if chord_index >= 0 else None
            segments.append({"start":float(start*beat), "duration":float(length*beat), "midi":pitch,
                             **({"chord":chord} if chord else {})})
            j += 1
        if not segments:
            raise ValueError("The supplied melody could not be aligned to the lyrics.")
        start = segments[0]["start"]
        end = segments[-1]["start"] + segments[-1]["duration"]
        notes.append({"syllable":word, "start":start, "midi":segments[0]["midi"],
                      **({"chord":segments[0]["chord"]} if segments[0].get("chord") else {}),
                      "duration":end-start, "segments":[{**segment, "start":segment["start"]-start} for segment in segments],
                      "section":section, **({"language":lang} if lang else {})})
    num, den = melody.bars[0][2]
    return notes, abc, float(melody.time)*beat, score.bpm, f"{num}/{den}"


def arrange(req, seed, abc=None):
    lyrics, style = req["lyrics"], req["style"]
    melody, score, duration, bpm, meter = (supplied_score(lyrics, abc, style) if abc else
                                           generated_score(lyrics, style, seed))
    if duration > min(360, req.get("max_tokens",9000)/25) + .001:
        raise ValueError("The cast score exceeds the selected maximum song length. Increase it in Settings or shorten the lyrics.")
    voices = req["cast_voices"]
    # Panning stays with each performer if a different singer opens the song.
    ids = sorted(voice["artist_voice"]["artist"] for voice in voices)
    pans = {artist: (i/(len(ids)-1) - .5)*.48 if len(ids)>1 else 0 for i, artist in enumerate(ids)}
    tracks, shifts = [], {}
    for voice in voices:
        artist = voice["artist_voice"]["artist"]
        shifts[artist] = -12 if voice.get("voice_type")=="male" else 0
        track = dict(voice, notes=[], gain=VOICE_GAIN, pan=pans[artist])
        if reference := track.pop("singing_reference", None):
            track["reference_file"] = Path(reference).name
        tracks.append(track)
    timeline = {"starts":[note["start"] for note in melody], "duration":duration}
    ranges = req["voice_assignments"]
    compile_assignments(lyrics, ranges, timeline, tracks)
    for item in ranges:
        for note in melody[item["start"]:item["end"]]:
            unison = re.search(r"\buniss?on\b", style+" "+note.get("section",""), re.I)
            singers = [] if unison else item["artists"]
            parts = note.get("segments") or [note]
            pitches = [vocal_pitches(part, shifts, singers) for part in parts]
            for track in tracks:
                artist = track["artist_voice"]["artist"]
                word = dict(note, midi=pitches[0][artist])
                if "segments" in note:
                    word["segments"] = [dict(p,midi=m[artist]) for p,m in zip(parts,pitches)]
                track["notes"].append(word)
    return score, {"tracks":tracks, "anchors":{"Bar 1":0}, "duration":duration, "voice_timeline":timeline,
                   "lyrics":lyrics, "voice_assignments":ranges, "style":f"{bpm} BPM, {meter}. {style}",
                   "title":req.get("title") or "Song", "overlap_peak":OVERLAP_PEAK}


def vocal_pitches(note, shifts, singers):
    """Keep the first named singer on the melody. Use distinct nearby chord tones for the others."""
    pitches = {artist:max(24,min(96,note["midi"]+shift)) for artist,shift in shifts.items()}
    chord = re.fullmatch(r"([A-G])([b#]{0,2})(.*?)(?:/.*)?", note.get("chord") or "")
    if len(singers)<2 or not chord or chord[3] not in CHORD_INTERVALS:
        return pitches
    root = ROOT_PITCH[chord[1]] + chord[2].count("#") - chord[2].count("b")
    tones = {(root + interval) % 12 for interval in CHORD_INTERVALS[chord[3]]}
    used = [pitches[singers[0]]]
    for i, artist in enumerate(singers[1:]):
        center = 66 + shifts[artist]
        choices = [p for p in range(center-11,center+12) if p%12 in tones]
        target = pitches[artist] + (3.5 if i%2==0 else -3.5)
        # Fill the chord before doubling a note, then favor close voicings in the singer's register.
        pitches[artist] = min(choices, key=lambda p: (p in used, sum(u%12==p%12 for u in used),
                                                     abs(p-target), abs(p-center)))
        used.append(pitches[artist])
    return pitches
