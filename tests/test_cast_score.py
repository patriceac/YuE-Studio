import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "src"))
import yue2_worker as worker
from cast_score import ABC_HEADER, arrange
from rehearsal_cues import compile_mix


def cue(action, words, *artists, low=False):
    return dict(section="Chorus", action=action, at=words, instruction=words,
                artists=list(artists), low=low, soft=False)


class CompositionCastTests(unittest.TestCase):
    def setUp(self):
        lead = dict(name="Anne", voice_type="female", voice="f3", language="en-us",
                    artist_voice={"name":"Anne","version":"fixed-a"})
        low = dict(name="Bob", voice_type="male", voice="m3", language="en-us",
                   singing_reference=str(ROOT/"bob.flac"), artist_voice={"name":"Bob","version":"fixed-b"})
        self.req = dict(style="Guitar pop, 120 BPM, 4/4", sheet_style="Guitar pop, 120 BPM, 4/4",
                        lyrics="[Chorus]\nDay breaks\nHere we stand", authored_lyrics="Anne: Day breaks\nBob joins",
                        cast_voices=[lead,low], guidance={"cast":["Anne","Bob"],"mode":"layered",
                        "cues":[cue("set","Day breaks","Anne"),cue("join","Here","Bob",low=True)]})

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
            automation, report = compile_mix(score["guidance"],score["anchors"],score["tracks"],score["style"])
            self.assertEqual(automation["Bob"], [[0.,0.],[4.,1.]])
            self.assertEqual(report["checked"][0]["check"], "low entrance")
            self.assertEqual(a["notes"][0]["syllable"], b["notes"][0]["syllable"])
            worker.submit_generate(dict(style="Guitar pop",lyrics="Day breaks"))
            plain, = submit.call_args.args[0]
            self.assertIsNone(plain.cast_score)
            self.assertEqual(plain.request.lyrics, "Day breaks")

    def test_pasted_abc_supplies_the_pitches_and_entrance(self):
        lyrics="[Chorus]\nDay breaks\nHere now"
        abc=f"X:1\nT:\nM:4/4\nL:1/8\nQ:1/4=120\n{ABC_HEADER}\nK:C\nV: Vocal\nC2D2E2G2|\nV: Ins\nZ|\n"
        _, score = arrange(dict(self.req,lyrics=lyrics), 5, abc)
        notes = score["tracks"][0]["notes"]
        self.assertEqual([n["midi"] for n in notes], [60,62,64,67])
        self.assertEqual([n["start"] for n in notes], [0.,.5,1.,1.5])
        self.assertEqual(score["duration"], 2.)

    def test_audition_owner_is_available_before_rendering_begins(self):
        audition = {"artist": "lena", "label": "Option A"}
        with tempfile.TemporaryDirectory() as tmp, patch.object(worker, "OUTPUT_DIR", Path(tmp)), \
                patch.object(worker.SCHED, "submit"), patch.object(worker, "emit") as emit:
            worker.submit_generate(dict(style="Solo a cappella", lyrics="Day breaks", artist_audition=audition))
            started = emit.call_args_list[0].kwargs
            self.assertEqual(started["event"], "started")
            self.assertEqual(started["artist_audition"], audition)


if __name__ == "__main__":
    unittest.main()
