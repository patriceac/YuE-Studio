"""Offline pitched guide vocals. Each note has a syllable, onset, duration and MIDI pitch."""
import ctypes as C
import math

import numpy as np
import soundfile as sf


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

    def note(self, note, variant, language, rate):
        seconds, midi = note["duration"], note["midi"]
        if not (0.03 <= seconds <= 30 and 24 <= midi <= 96):
            raise ValueError("Use MIDI pitches 24–96 and note durations of 0.03–30 seconds.")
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
        hz = 440 * 2 ** ((midi-69)/12)
        for pos, multiplier in ((.02,.98),(.18,1),(.72,1.005),(.97,.991)):
            self.call(tier, "Add point", pos*source.duration, hz*multiplier)
        self.call([tier, model], "Replace pitch tier")
        duration = self.call(model, "Extract duration tier")
        for pos in (.01,.99):
            self.call(duration, "Add point", pos*source.duration, max(.2, seconds/source.duration))
        self.call([duration, model], "Replace duration tier")
        sound = self.call(model, "Get resynthesis (overlap-add)").resample(rate, 40).values[0]
        count = round(seconds*rate)
        wave = np.pad(sound[:count], (0, max(0, count-len(sound))))
        fade = min(count//2, round(.008*rate))
        wave[:fade] *= np.linspace(0, 1, fade)
        wave[-fade:] *= np.linspace(1, 0, fade)
        return wave

    def write(self, path, track, rate, frames):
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
            wave = self.note(note, track.get("voice","f3"), track.get("language","fr"), rate)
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
