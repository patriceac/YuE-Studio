from pathlib import Path
import json
import subprocess
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "skills/yue2-music/scripts")]
import abc_tools
import score_editor


HEADER = ('X:1\nT:\nM:4/4\nL:1/32\nQ:1/4=120\n'
          'V: Vocal clef=treble name="Vocal Melody" snm="Vocal"\n'
          'V: Ins clef=treble name="Ins Melody" snm="Inst."\nK:C\n')


def make(vocal, ins="Z2|", extra="", key="C"):
    return HEADER.replace("K:C", "K:" + key) + "% verse\nV: Vocal\n" + vocal + "\nV: Ins\n" + ins + "\n" + extra


SOURCE = make('"C"C8D8E8G8|"G7"A8B8c8d8|', "E8F8G8A8|Z|")


def test_inspect_returns_bar_sections_tracks_chords_and_seconds():
    result = score_editor.edit({"action": "inspect", "abc": SOURCE})
    assert result["bpm"] == 120 and result["key"] == "C" and result["meter"] == "4/4"
    assert result["bars"] == [
        {"start": 0.0, "duration": 2.0, "section": "verse"},
        {"start": 2.0, "duration": 2.0, "section": "verse"},
    ]
    assert result["tracks"]["Vocal"][0] == {"start": 0.0, "duration": 0.5, "midi": 60}
    assert result["chords"] == [{"start": 0.0, "name": "C"}, {"start": 2.0, "name": "G7"}]
    assert result["duration"] == 4.0


def test_tempo_edits_only_tempo_and_recomputes_seconds():
    result = score_editor.edit({"action": "tempo", "abc": SOURCE, "bpm": 60})
    assert result["abc"].splitlines()[4] == "Q:1/4=60"
    assert result["duration"] == 8.0 and result["bars"][1]["start"] == 4.0


def test_transpose_and_key_change_move_notes_chords_and_signature():
    transposed = score_editor.edit({"action": "transpose", "abc": SOURCE, "semitones": 2})
    parsed = abc_tools.parse_abc(transposed["abc"])
    assert transposed["key"] == "D"
    assert parsed.voices["Vocal"].notes[0][1] == 62
    assert parsed.voices["Vocal"].chords[0][1] == "D"
    changed = score_editor.edit({"action": "key", "abc": SOURCE, "key": "E"})
    assert changed["key"] == "E" and abc_tools.parse_abc(changed["abc"]).voices["Vocal"].notes[0][1] == 64
    c_sharp = make('C8D8E8G8|', "Z|", key="C#")
    octave = score_editor.edit({"action": "transpose", "abc": c_sharp, "semitones": 12})
    assert octave["key"] == "C#" and abc_tools.parse_abc(octave["abc"]).voices["Vocal"].notes[0][1] == 73
    extended = make('"Cmaj7/G"C8D8E8G8|', "Z|")
    moved = score_editor.edit({"action": "transpose", "abc": extended, "semitones": 2})
    assert abc_tools.parse_abc(moved["abc"]).voices["Vocal"].chords == [(0, "Dmaj7/A")]


def test_replace_changes_only_selected_bars_and_preserves_section():
    clip = make('"Am"A8B8c8d8|', "G8A8B8c8|")
    result = score_editor.edit({"action": "replace", "abc": SOURCE, "start": 0, "end": 1,
                                "replacement": clip})
    parsed = abc_tools.parse_abc(result["abc"])
    assert [n[1] for n in parsed.voices["Vocal"].notes] == [69, 71, 72, 74, 69, 71, 72, 74]
    assert parsed.voices["Vocal"].chords == [(0, "Am"), (4, "G7")]
    assert result["bars"][0]["section"] == "verse"


def test_duplicate_and_delete_keep_native_score_valid():
    duplicated = score_editor.edit({"action": "duplicate", "abc": SOURCE, "start": 0, "end": 1})
    assert len(duplicated["bars"]) == 3
    assert abc_tools.parse_abc(duplicated["abc"]).voices["Vocal"].notes[4][0] == 4
    deleted = score_editor.edit({"action": "delete", "abc": SOURCE, "start": 0, "end": 1})
    assert len(deleted["bars"]) == 1
    assert abc_tools.parse_abc(deleted["abc"]).voices["Vocal"].notes[0][1] == 69


def test_replace_and_delete_reject_grid_changes_and_cut_ties():
    wrong = make('C8D8E8G8|', "Z|", key="D")
    with pytest.raises(score_editor.EditError, match="meter and key timeline"):
        score_editor.edit({"action": "replace", "abc": SOURCE, "start": 0, "end": 1,
                           "replacement": wrong})
    tied = make("C32-|C8D8E8F8|", "Z2|")
    with pytest.raises(score_editor.EditError, match="tied note"):
        score_editor.edit({"action": "delete", "abc": tied, "start": 0, "end": 1})
    with pytest.raises(score_editor.EditError, match="tied note"):
        score_editor.edit({"action": "inspect", "abc": tied, "start": 0, "end": 1})


def test_cli_malformed_json_is_one_error_object_without_traceback():
    proc = subprocess.run([sys.executable, str(ROOT / "tools/score_editor.py")], input="{",
                          text=True, capture_output=True, check=True)
    assert json.loads(proc.stdout)["error"].startswith("Invalid JSON")
    assert proc.stderr == ""
