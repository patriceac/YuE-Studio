"""Offline pitched guide vocals. Each note has a syllable, onset, duration and MIDI pitch."""
import ctypes as C
import math

import numpy as np
import soundfile as sf


def note_segments(note):
    return ([dict(part) for part in note["segments"]] if note.get("segments") else
            [{"start":0., "duration":note["duration"], "midi":note["midi"]}])


def active_spans(note):
    spans = sorted((float(part["start"]), float(part["start"]+part["duration"]))
                   for part in note_segments(note))
    merged = []
    for start, end in spans:
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


class GuideVoice:
    def __init__(self):
        try:
            from espeakng_loader import get_data_path, get_library_path
            import parselmouth
            from parselmouth.praat import call
        except ImportError as error:
            raise ValueError("Install the guide voices through Settings → Verify / repair runtime.") from error
        self.pm, self.call = parselmouth, call
        self.lib = C.CDLL(get_library_path())
        self.rate = self.lib.espeak_Initialize(2, 0, get_data_path().encode(), 0)
        if self.rate <= 0:
            raise ValueError("Cannot load guide voice pronunciation data.")
        self.buffers = []
        callback = C.CFUNCTYPE(C.c_int, C.POINTER(C.c_short), C.c_int, C.c_void_p)
        self.callback = callback(self.collect)
        self.lib.espeak_SetSynthCallback(self.callback)
        self.lib.espeak_Synth.argtypes = [C.c_char_p, C.c_size_t, C.c_uint, C.c_int, C.c_uint, C.c_uint, C.c_void_p, C.c_void_p]
        self.lib.espeak_SetParameter(1, 150, 0)
        self.lib.espeak_SetParameter(4, 6, 0)

    def collect(self, samples, count, events):
        if samples and count:
            self.buffers.append(np.ctypeslib.as_array(samples, shape=(count,)).copy())
        return 0

    def note(self, note, variant, language, rate, raw=None):
        seconds, midi = note["duration"], note["midi"]
        if not (0.03 <= seconds <= 30 and 24 <= midi <= 96):
            raise ValueError("Use MIDI pitches 24–96 and note durations of 0.03–30 seconds.")
        segments = note_segments(note)
        previous_end = 0.
        for segment in segments:
            start, end, pitch = segment["start"], segment["start"]+segment["duration"], segment["midi"]
            if not (math.isfinite(start) and math.isfinite(end) and start >= -1e-6 and previous_end <= start+1e-6
                    and start < end and end <= seconds+1e-6
                    and 24 <= pitch <= 96):
                raise ValueError("Place pitched score segments in order within each word.")
            segment["start"] = min(seconds, max(0., start))
            segment["duration"] = min(seconds, end)-segment["start"]
            if segment["duration"] <= 0:
                raise ValueError("Place pitched score segments in order within each word.")
            previous_end = segment["start"]+segment["duration"]
        if raw is None or not np.any(np.abs(raw)>.001):
            voice = note.get("language", language) + "+" + variant
            if self.lib.espeak_SetVoiceByName(voice.encode()):
                raise ValueError(f"Unknown guide voice {voice}.")
            phones = note.get("phones")
            text = ("[[" + phones + "]]" if phones else note["syllable"]).encode()
            self.buffers.clear()
            if self.lib.espeak_Synth(text, len(text)+1, 0, 1, 0, 0x101 if phones else 1, None, None) or not self.buffers:
                raise ValueError("Guide voice could not pronounce this syllable.")
            raw = np.concatenate(self.buffers).astype(float) / 32768
        sounding = np.flatnonzero(np.abs(raw) > .001)
        if not len(sounding):
            raise ValueError("Silent guide syllable.")
        raw = raw[max(0, sounding[0]-100):sounding[-1]+151]
        raw = np.pad(raw, (int(.018*self.rate), int(.025*self.rate)))
        source = self.pm.Sound(raw, self.rate)
        model = self.call(source, "To Manipulation", .006, 65, 600)
        tier = self.call(model, "Extract pitch tier")
        self.call(tier, "Remove points between", 0, source.duration)
        if note.get("segments"):
            self.call(tier, "Add point", .02*source.duration,
                      440 * 2 ** ((segments[0]["midi"]-69)/12))
            for segment in segments:
                center = .02 + (segment["start"]+segment["duration"]/2)/seconds*.96
                hz = 440 * 2 ** ((segment["midi"]-69)/12)
                self.call(tier, "Add point", center*source.duration, hz)
        else:
            hz = 440 * 2 ** ((midi-69)/12)
            for pos in np.linspace(.02,.98,max(5,round(seconds*24))):
                t = pos*seconds
                vibrato = .009*min(1.,max(0.,(t-.23)/.25))*math.sin(2*math.pi*5.2*t)
                pitch = 1 - .022*max(0.,1-t/.08) - .009*max(0.,(pos-.88)/.1)
                self.call(tier, "Add point", pos*source.duration, hz*(pitch+vibrato))
        self.call([tier, model], "Replace pitch tier")
        duration = self.call(model, "Extract duration tier")
        # Hold the pitched parts of a word. Lengthening the entire recording also stretches
        # consonants, breaths and gaps, which makes the next singer sound late.
        spans = []
        if seconds > source.duration and not note.get("segments") and source.duration > .06:
            pitch = source.to_pitch_ac(.008,65,pitch_ceiling=560)
            voiced = np.flatnonzero(pitch.selected_array["frequency"]>0)
            times = pitch.xs()
            for group in np.split(voiced,np.flatnonzero(np.diff(voiced)>1)+1):
                if len(group)>=5:
                    spans.append((times[group[0]],times[group[-1]]))
        if spans:
            edge = .01
            boost = (seconds-source.duration)/sum(end-start-edge for start,end in spans)
            for start,end in spans:
                for pos,level in ((start,1),(start+edge,1+boost),(end-edge,1+boost),(end,1)):
                    self.call(duration, "Add point", pos, level)
        else:
            self.call(duration, "Add point", source.duration/2, max(.2, seconds/source.duration))
        self.call([duration, model], "Replace duration tier")
        sound = self.call(model, "Get resynthesis (overlap-add)").resample(rate, 40).values[0]
        count = round(seconds*rate)
        wave = np.pad(sound[:count], (0, max(0, count-len(sound))))
        if note.get("segments"):
            mask = np.zeros(count)
            fade = max(1, round(.008*rate))
            for begin, finish in active_spans(note):
                left, right = max(0,round(begin*rate)), min(count,round(finish*rate))
                if left >= right:
                    continue
                mask[left:right] = 1.
                edge = min(fade, right-left)
                mask[left:left+edge] *= np.linspace(0,1,edge)
                mask[right-edge:right] *= np.linspace(1,0,edge)
            wave *= mask
        fade = min(count//2, round(.008*rate))
        wave[:fade] *= np.linspace(0, 1, fade)
        wave[-fade:] *= np.linspace(1, 0, fade)
        return wave

    def write(self, path, track, rate, frames, pronunciations=None):
        notes = track["notes"]
        pan, gain = track.get("pan", 0), track.get("gain", .15)
        if not notes or not -1 <= pan <= 1 or not 0 < gain < 1:
            raise ValueError("Supply notes, pan between −1 and 1, and gain between 0 and 1.")
        lane = np.zeros(frames)
        end = 0
        for note in notes:
            start = round(note["start"]*rate)
            count = round(note["duration"]*rate)
            if start < end-1 or start < 0 or start+count > frames:
                raise ValueError("Place consecutive guide syllables within the backing track.")
            language = note.get("language",track.get("language","fr"))
            raw = None if note.get("phones") else (pronunciations or {}).get((language.split("-")[0],note["syllable"]))
            wave = self.note(note, track.get("voice","f3"), language, rate, raw)
            lane[start:start+count] += wave
            end = start+count
        lane *= gain / max(.001, np.max(np.abs(lane)))
        channels = (math.sqrt((1-pan)/2), math.sqrt((1+pan)/2))
        sf.write(path, np.column_stack([lane*c for c in channels]), rate, subtype="PCM_24")


if __name__ == "__main__":
    import sys

    path, variant, language = sys.argv[1:]
    syllables, pitches = (["Je", "chante", "ce", "soir"], [62, 65, 64, 62]) if language.startswith("fr") else (
        ["Sing", "with", "me", "now"], [62, 65, 64, 62])
    notes = [{"syllable": word, "start": i * .48 + .03, "duration": .47 if i < 3 else .85, "midi": pitch}
             for i, (word, pitch) in enumerate(zip(syllables, pitches, strict=True))]
    try:
        GuideVoice().write(path, {"notes": notes, "voice": variant, "language": language}, 44100, 110250)
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
