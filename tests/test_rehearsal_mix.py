from pathlib import Path
import tempfile
import unittest
import sys

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rehearsal_mix import render_take


class RehearsalMixTests(unittest.TestCase):
    def test_exact_slice_edit_reuses_the_recorded_samples(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            rate = 8000
            tracks = []
            for name, gain in [("Band", .125), ("JUN", .0625), ("SEN", .03125), ("LÉNA", .0625)]:
                path = root / (name + ".flac")
                sf.write(path, np.full(rate, gain), rate, subtype="PCM_24")
                track = {"name":name, "path":str(path)}
                if name!="Band":
                    track["artist_voice"] = {"artist":name, "name":name, "version":"saved-"+name}
                tracks.append(track)
            lyrics="Mes yeux fermés\nCe soir"
            words = {"starts":[0., .125, .25, .625, .75], "duration":1.}
            ranges = [{"start":0,"end":1,"artists":["LÉNA"]},
                      {"start":1,"end":3,"artists":["LÉNA","JUN","SEN"]},
                      {"start":3,"end":5,"artists":["LÉNA","JUN","SEN"]}]
            a = render_take(root,"before",{"title":"A","lyrics":lyrics,"tracks":tracks,"anchors":{},
                                           "voice_timeline":words,"voice_assignments":ranges})
            later = [*ranges[:1],dict(ranges[1],artists=["LÉNA"]),*ranges[2:]]
            b = render_take(root,"after",{"title":"B","source":a["path"],"lyrics":lyrics,"voice_assignments":later})
            before, _ = sf.read(a["path"])
            after, _ = sf.read(b["path"])
            np.testing.assert_array_equal(before[:1000], after[:1000])
            np.testing.assert_array_equal(before[1000:5000] - after[1000:5000], .09375)
            np.testing.assert_array_equal(before[5000:], after[5000:])
    def test_move_two_entrances_preserves_other_pcm_and_original(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            tracks = []
            for name, gain in [("Band", .125), ("JUN", .0625), ("SEN", .03125)]:
                path = root / (name + ".wav")
                sf.write(path, np.full(8000, gain), 8000, subtype="PCM_24")
                tracks.append({"name": name, "path": str(path), "entrance": None if name == "Band" else "early"})
            a = render_take(root, "first", {"sheet": "First", "title": "A", "anchors": {"early": .25, "late": .5}, "tracks": tracks})
            params = {"sheet": "Later", "title": "B", "source": a["path"], "singers": ["JUN", "SEN"], "anchor": "late"}
            b = render_take(root, "second", params)
            before, _ = sf.read(a["path"])
            after, _ = sf.read(b["path"])
            np.testing.assert_array_equal(before[:2000], after[:2000])
            np.testing.assert_array_equal(before[4000:], after[4000:])
            np.testing.assert_array_equal(before[2000:4000] - after[2000:4000], .09375)
            with self.assertRaisesRegex(ValueError, "Unknown entrance"):
                render_take(root, "invalid", dict(params, anchor="missing"))
            self.assertFalse((root / "invalid").exists())

    def test_authored_cast_and_soft_solo_render_from_original_stems(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            tracks = []
            for name in ("Backing", "LÉNA", "JUN"):
                path = root / (name + ".wav")
                sf.write(path, np.full(8000, .125), 8000, subtype="PCM_24")
                tracks.append({"name":name, "path":str(path)})
            def guidance(entrance):
                cues = [{"section":"Verse", "instruction":action, "at":at, "artists":[name],
                         "action":action, "soft":soft, "low":False} for action, at, name, soft in
                        [("set","Go","LÉNA",False), ("join",entrance,"JUN",False), ("set","Hush","LÉNA",True)]]
                return {"lyrics":"Go now then hush", "cues":cues}
            anchors = {"Go":0, "now":.25, "then":.5, "Hush":.75}
            a = render_take(root, "first", {"sheet":"First", "title":"A", "anchors":anchors,
                                           "tracks":tracks, "guidance":guidance("now")})
            change = {"sheet":"Second", "title":"B", "source":a["path"], "apply_sheet":True,
                      "source_lyrics":"Go now then hush", "guidance":guidance("then")}
            b = render_take(root, "second", change)
            before, _ = sf.read(a["path"])
            after, _ = sf.read(b["path"])
            np.testing.assert_array_equal(before[:2000], after[:2000])
            np.testing.assert_array_equal(before[2000:4000] - after[2000:4000], .125)
            np.testing.assert_array_equal(before[4000:], after[4000:])
            np.testing.assert_array_equal(after[6000:], .1875)
            with self.assertRaisesRegex(ValueError, "timed anchor"):
                render_take(root, "unknown", dict(change,guidance=guidance("missing")))
            with self.assertRaisesRegex(ValueError, "sung words changed"):
                render_take(root, "changed", dict(change,source_lyrics="Other words"))
            self.assertFalse((root / "changed").exists())
            score = guidance("then")
            score["cues"].append({"section":"Final chorus", "instruction":"One beat of silence", "at":"Hush",
                                  "artists":[], "action":"restBefore", "soft":False, "low":False})
            rest = render_take(root, "rest", dict(change,guidance=score,style="120 BPM, 4/4"))
            silent, _ = sf.read(rest["path"])
            np.testing.assert_array_equal(silent[2000:6000], 0.)
            np.testing.assert_array_equal(silent[6000:], after[6000:])
