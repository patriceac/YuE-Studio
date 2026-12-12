import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "src"))
import yue2_worker as worker
from cast_score import ABC_HEADER, arrange, supplied_score
from voice_assignments import compile_assignments


def voice_range(start, end, *artists):
    return {"start":start,"end":end,"artists":list(artists)}


class CompositionCastTests(unittest.TestCase):
    def setUp(self):
        lead = dict(name="Anne", voice_type="female", voice="f3", language="en-us",
                    artist_voice={"artist":"anne","name":"Anne","version":"fixed-a"})
        low = dict(name="Bob", voice_type="male", voice="m3", language="en-us",
                   singing_reference=str(ROOT/"bob.flac"), artist_voice={"artist":"bob","name":"Bob","version":"fixed-b"})
        self.req = dict(style="Guitar pop, 120 BPM, 4/4", lyrics="[Chorus]\nDay breaks\nHere we stand",
                        cast_voices=[lead,low],
                        voice_assignments=[voice_range(0,2,"anne"),voice_range(2,5,"anne","bob")])

    def test_normal_queue_scores_and_pins_named_tracks(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(worker,"OUTPUT_DIR",Path(tmp)), \
                patch.object(worker.SCHED,"submit") as submit, patch.object(worker,"emit"):
            worker.submit_generate(self.req)
            song, = submit.call_args.args[0]
            self.assertFalse(song.needs_plan)
            self.assertEqual(song.backing_request.lyrics, "[Chorus]")
            score = song.cast_score
            a, b = score["tracks"]
            self.assertEqual((a["artist_voice"]["version"],b["reference_file"]), ("fixed-a","bob.flac"))
            automation, report = compile_assignments(score["lyrics"],score["voice_assignments"],score["voice_timeline"],score["tracks"])
            self.assertEqual(automation["Bob"], [[0.,0.],[4.,1.]])
            self.assertEqual(report[1]["text"], "Here we stand")
            self.assertEqual(a["notes"][0]["syllable"], b["notes"][0]["syllable"])
            worker.submit_generate(dict(style="Guitar pop",lyrics="Day breaks"))
            plain, = submit.call_args.args[0]
            self.assertIsNone(plain.cast_score)
            self.assertEqual(plain.request.lyrics, "Day breaks")

    def test_pasted_abc_supplies_the_pitches_and_entrance(self):
        lyrics="[Chorus]\nDay breaks\nHere now"
        abc=f"X:1\nT:\nM:4/4\nL:1/8\nQ:1/4=120\n{ABC_HEADER}\nK:C\nV: Vocal\nC2D2E2G2|\nV: Ins\nZ|\n"
        ranges=[voice_range(0,2,"anne"),voice_range(2,4,"bob")]
        _, score = arrange(dict(self.req,lyrics=lyrics,voice_assignments=ranges), 5, abc)
        notes = score["tracks"][0]["notes"]
        self.assertEqual([n["midi"] for n in notes], [60,62,64,67])
        self.assertEqual([n["start"] for n in notes], [0.,.5,1.,1.5])
        self.assertEqual(score["duration"], 2.)

    def test_pasted_abc_groups_all_notes_around_rests_and_preserves_exact_mapping(self):
        lyrics="[Chorus]\nOne two three four"
        abc=f"X:1\nT:\nM:4/4\nL:1/8\nQ:1/4=120\n{ABC_HEADER}\nK:C\nV: Vocal\n\"G\" C D z E G A B c|\nV: Ins\nZ|\n"
        notes, _, _, _, _ = supplied_score(lyrics, abc, "")
        segments=[(note["start"]+part["start"],part["duration"]) for note in notes for part in note["segments"]]
        self.assertAlmostEqual(sum(duration for _,duration in segments),1.75)
        self.assertAlmostEqual(max(start+duration for start,duration in segments),2.)
        self.assertFalse(any(start < .75 and start+duration > .5 for start,duration in segments))
        shared=[voice_range(0,4,"anne","bob")]
        _, cast=arrange(dict(self.req,lyrics=lyrics,voice_assignments=shared),5,abc)
        voices={track["artist_voice"]["artist"]:track for track in cast["tracks"]}
        for lead, harmony in zip(voices["anne"]["notes"],voices["bob"]["notes"]):
            self.assertEqual(len(lead["segments"]),len(harmony["segments"]))
            self.assertTrue(all(a["midi"]%12!=b["midi"]%12 for a,b in zip(lead["segments"],harmony["segments"])))

        even_lyrics="[Verse]\nOne two three four"
        uneven=f"X:1\nT:\nM:4/4\nL:1/8\nQ:1/4=120\n{ABC_HEADER}\nK:C\nV: Vocal\nC D2 E G4|\nV: Ins\nZ|\n"
        mapped, _, _, _, _ = supplied_score(even_lyrics, uneven, "")
        self.assertEqual([note["start"] for note in mapped],[0.,.25,.75,1.])
        self.assertEqual([note["duration"] for note in mapped],[.25,.5,.25,1.])

    def test_shared_lines_use_chord_tones_and_unison_is_explicit(self):
        _, score=arrange(self.req,5)
        tracks={track["artist_voice"]["artist"]:track for track in score["tracks"]}
        anne,bob=tracks["anne"]["notes"],tracks["bob"]["notes"]
        self.assertEqual([note["midi"]%12 for note in anne[:2]],[note["midi"]%12 for note in bob[:2]])
        self.assertNotEqual(anne[2]["midi"]%12,bob[2]["midi"]%12)
        self.assertEqual({track["gain"] for track in score["tracks"]},{.28})
        original_pan={artist:track["pan"] for artist,track in tracks.items()}
        _, reordered=arrange(dict(self.req,cast_voices=list(reversed(self.req["cast_voices"]))),5)
        self.assertEqual(original_pan,{track["artist_voice"]["artist"]:track["pan"] for track in reordered["tracks"]})
        self.assertEqual(sorted(track["pan"] for track in reordered["tracks"]),[-.24,.24])

        _, unison=arrange(dict(self.req,style=self.req["style"]+", unison"),5)
        by_artist={track["artist_voice"]["artist"]:track for track in unison["tracks"]}
        self.assertEqual(by_artist["anne"]["notes"][2]["midi"]%12,by_artist["bob"]["notes"][2]["midi"]%12)

    def test_refuses_unassigned_ranges_and_missing_artists(self):
        for ranges in ([voice_range(0,2,"anne"),voice_range(3,5,"bob")],
                       [voice_range(0,2,"anne"),voice_range(2,5,"unknown")]):
            with self.assertRaisesRegex(ValueError,"Here we stand|Here"):
                arrange(dict(self.req,voice_assignments=ranges), 5)

    def test_legacy_audition_cannot_be_rerendered_as_a_song(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / "request.json").write_text('{"artist_audition": {"artist": "lena"}}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Choose a saved song"):
                worker.submit_render({"path": str(path / "audio.flac")})


if __name__ == "__main__":
    unittest.main()
