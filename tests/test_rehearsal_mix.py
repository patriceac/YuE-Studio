from pathlib import Path
import tempfile
import unittest
import sys

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from rehearsal_mix import render_take


class RehearsalMixTests(unittest.TestCase):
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
