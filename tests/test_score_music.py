from pathlib import Path
import sys
import unittest

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root/"tools"), str(root/"skills/yue2-music/scripts")]
from abc_tools import parse_abc
from cast_score import ABC_HEADER, arrange
from score_music import music_edit


class ScoreMusicTests(unittest.TestCase):
    def test_instrumental_sketch_is_eight_bars_with_no_fake_vocals(self):
        abc = music_edit(dict(action="sketch", style="Instrumental 120 BPM 3/4",
                              seed=4, instrumental=True))
        score = parse_abc(abc)
        vocal, ins = score.voices["Vocal"], score.voices["Ins"]
        self.assertEqual(len(vocal.bars), 8)
        self.assertEqual(vocal.notes, [])
        self.assertEqual(len(vocal.chords), 8)
        self.assertEqual(len(ins.notes), 32)
        self.assertTrue(all(meter == (3, 4) for _, _, meter in vocal.bars))
        self.assertEqual(score.bpm, 120)
        self.assertEqual(vocal.time, 24)

    def test_meter_pitch_and_chord_preserve_unedited_events(self):
        abc = f'X:1\nT:\nM:4/4\nL:1/8\nQ:1/4=104\n{ABC_HEADER}\nK:D\n% verse\nV: Vocal\n"D"F6=F2-|F2"Em"G4A2|\nV: Ins\nZ2|'
        old = parse_abc(abc)
        new = music_edit(dict(action="meter", abc=abc, meter="3/4"))
        for name, part in parse_abc(new).voices.items():
            self.assertEqual(part.notes,old.voices[name].notes)
            self.assertEqual(part.chords,old.voices[name].chords)
        new = music_edit(dict(action="note", abc=new, track="Vocal", index=1, midi=68))
        new = music_edit(dict(action="chord", abc=new, bar=0, name="Dmaj7"))
        self.assertEqual([p for t,p,d in parse_abc(new).voices["Vocal"].notes], [66,68,67,69])
        self.assertEqual(parse_abc(new).voices["Vocal"].chords[0][1], "Dmaj7")

    def test_cast_take_reopens_with_its_lead_across_registers(self):
        artists = [dict(voice_type=kind, name=name, artist_voice=dict(artist=name))
                   for name,kind in [("A","female"),("B","male")]]
        request = dict(lyrics="[Verse]\nFollow the rising sun\n[Chorus]\nAll the way home", style="120 BPM",
                       voice_assignments=[dict(start=0,end=4,artists=["B"]),dict(start=4,end=8,artists=["A","B"])],
                       cast_voices=artists)
        backing, cast = arrange(request, seed=3)
        score = parse_abc(music_edit(dict(action="inspect",abc=backing,cast=cast)))
        self.assertEqual(score.voices["Ins"].notes,parse_abc(backing).voices["Ins"].notes)
        self.assertEqual([p for t,p,d in score.voices["Vocal"].notes],
                         [n["midi"] for n in cast["tracks"][0]["notes"]])
