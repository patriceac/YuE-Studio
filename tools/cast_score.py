"""Place the authored words and named vocal parts on one score for the Studio queue."""
import math
import random
import re
from pathlib import Path

from voice_assignments import WORD, compile_assignments


CHORDS = {"G": (55, 59, 62), "D": (50, 54, 57), "Em": (52, 55, 59), "C": (48, 52, 55),
          "Am": (57, 60, 64), "F": (53, 57, 60)}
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


def generated_score(lyrics, style, seed):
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
    cursor, phrases, sections, last_section = 0, [], {}, None
    for section, words in lines_of(lyrics):
        if section != last_section:
            sections[cursor//ticks] = last_section = section
        if not words:
            cursor += 4 * ticks
            continue
        span = max(2, math.ceil(len(words)/(ticks/2))) * ticks
        phrases.append([words, cursor, cursor+span, word_language(words,style)])
        cursor += span
    if not phrases:
        raise ValueError("Enter words for the named artists to sing.")
    bars = [progression[i % len(progression)] for i in range(math.ceil(cursor/ticks))]
    notes = []
    for words, start, stop, language in phrases:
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
                          "midi":pitch, **({"language":language} if language else {})})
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
    tokens = [(w, word_language(words,style)) for _, words in lines_of(lyrics) for w in words]
    if not tokens:
        raise ValueError("Enter words for the vocal score.")
    beat = 60/score.bpm
    notes = []
    for i, (word, lang) in enumerate(tokens):
        # Align the words along the supplied melody; multiple words can share a long written note.
        pos, frac = divmod(i*len(melody.notes), len(tokens))
        at, pitch, length = melody.notes[pos]
        start = float(at + length*frac/len(tokens))
        duration = min(float(length)*(len(tokens)-frac)/len(tokens), float(length)*len(melody.notes)/len(tokens))
        if duration*beat < .03:
            raise ValueError("The supplied melody is too short to fit these words.")
        notes.append({"syllable":word,"start":start*beat,"midi":pitch,"duration":duration*beat*.97,
                      **({"language":lang} if lang else {})})
    num, den = melody.bars[0][2]
    return notes, abc, float(melody.time)*beat, score.bpm, f"{num}/{den}"


def arrange(req, seed, abc=None):
    lyrics, style = req["lyrics"], req["style"]
    melody, score, duration, bpm, meter = (supplied_score(lyrics, abc, style) if abc else
                                           generated_score(lyrics, style, seed))
    if duration > min(360, req.get("max_tokens",9000)/25) + .001:
        raise ValueError("The cast score exceeds the selected maximum song length. Increase it in Settings or shorten the lyrics.")
    voices = req["cast_voices"]
    tracks = []
    for i, voice in enumerate(voices):
        shift = -12 if voice.get("voice_type")=="male" else 0
        pan = 0 if i==0 else (.32 if i%2 else -.32)
        notes = [dict(n,midi=max(24,min(96,n["midi"]+shift))) for n in melody]
        track = dict(voice, notes=notes, gain=.28 if not i else .42/(len(voices)-1), pan=pan)
        if reference := track.pop("singing_reference", None):
            track["reference_file"] = Path(reference).name
        tracks.append(track)
    timing_style = f"{bpm} BPM, {meter}. {style}"
    timeline = {"starts":[note["start"] for note in melody], "duration":duration}
    ranges = req["voice_assignments"]
    compile_assignments(lyrics, ranges, timeline, tracks)
    return score, {"tracks":tracks, "anchors":{"Bar 1":0}, "duration":duration, "voice_timeline":timeline,
                   "lyrics":lyrics, "voice_assignments":ranges, "style":timing_style,
                   "title":req.get("title") or "Song"}
