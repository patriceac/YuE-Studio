import json, sys, threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "src"))
import yue2_worker as worker
from cast_render import publish_song_directory, recover_song_publications
from yue2.pipeline import SymbolicPlan
from yue2.protocol import CONTEXT, GenerationConfig, SongRequest


def test_windows_score_budget_expands_for_long_songs_with_context_reserved():
    pipe = SimpleNamespace(generation_config=GenerationConfig())
    with patch.object(worker, "WINDOWS", True):
        assert worker.score_sampling(pipe, [[0] * 320], [3000]).max_tokens == 4096
        prefix = [0] * 320
        budget = worker.score_sampling(pipe, [prefix], [9000]).max_tokens
        assert budget == 9000  # six-minute setting; 24,576 - 320 - 9,000 - 2 leaves room
        assert len(prefix) + budget + 2 + 9000 <= CONTEXT
        with pytest.raises(ValueError, match="leave no model context"):
            worker.score_sampling(pipe, [[0] * 16000], [9000])


def test_started_quality_metadata_and_registration_order(tmp_path):
    events, pending_lookups, found = [], [], []
    scheduler = worker.Scheduler()

    def fake_emit(**event):
        if event["event"] in {"started", "stage"}:
            assert scheduler.cv._is_owned()
        events.append(event)
        if event["event"] == "started":
            path = event["songs"][0]["path"]
            thread = threading.Thread(target=lambda: found.append(scheduler.find(path)))
            thread.start()
            pending_lookups.append(thread)

    request = {"style":"warm jazz", "lyrics":"[Verse]\nWords", "authored_lyrics":"Original",
               "sheet_style":"warm jazz, 92 BPM", "instrumental":True, "max_tokens":9000,
               "quality":"draft", "batch":2, "seed":40}
    with patch.object(worker, "OUTPUT_DIR", tmp_path), patch.object(worker, "STAMPS", set()), \
         patch.object(worker, "SCHED", scheduler), patch.object(scheduler, "tick"), \
         patch.object(worker, "emit", side_effect=fake_emit):
        worker.submit_generate(request)
    start = events[0]
    songs = scheduler.songs
    assert [e["event"] for e in events[:3]] == ["started", "stage", "stage"]
    assert [s["quality"] for s in start["songs"]] == ["draft", "draft"]
    assert [s.seed for s in songs] == [40, 41]
    assert songs[0].sheet_metadata == {"authored_lyrics":"Original", "sheet_style":"warm jazz, 92 BPM",
                                       "instrumental":True, "max_tokens":9000}
    for thread in pending_lookups:
        thread.join(timeout=2)
    assert found[0] is songs[0]

    directory = tmp_path / "saved" / "song1"
    directory.mkdir(parents=True)
    np.save(directory / "semantic.npy", np.array([4], dtype=np.int32))
    (directory / "request.json").write_text(json.dumps(songs[0].sheet_metadata), encoding="utf-8")
    plan = SymbolicPlan(SongRequest("Instrumental, piano", "", seed=7), None, [], [1])
    with patch.object(SymbolicPlan, "load", return_value=plan), patch.object(worker, "SCHED", scheduler), \
         patch.object(scheduler, "tick"), \
         patch.object(worker, "emit", side_effect=fake_emit):
        worker.submit_render({"path":str(directory / "audio.flac"), "quality":"draft", "engines":"gpu"})
    render_start = next(e for e in events if e["event"] == "started" and e["songs"][0]["path"].startswith(str(directory)))
    assert render_start["songs"][0]["quality"] == "draft"
    for thread in pending_lookups[1:]:
        thread.join(timeout=2)
    assert found[-1] is scheduler.find(str(directory / "audio.flac"))


def test_windows_rerender_preserves_draft_native_and_unrelated_files(tmp_path):
    directory = tmp_path / "run" / "song1"
    directory.mkdir(parents=True)
    (directory / "audio.flac").write_bytes(b"old draft")
    (directory / "draft.flac").write_bytes(b"older draft")
    (directory / "result.json").write_text('{"status":"complete","quality":"draft"}', encoding="utf-8")
    (directory / "latent.npy").write_bytes(b"native")
    (directory / "notes.txt").write_text("keep", encoding="utf-8")

    class Render:
        def save_artifacts(self, path, request_metadata=None):
            path = Path(path)
            (path / "audio.flac").write_bytes(b"new full")
            (path / "result.json").write_text('{"status":"complete"}', encoding="utf-8")
            return {"status":"complete"}

    song = SimpleNamespace(directory=directory, quality="full", steps=32, used_engine="cuda", priority=1,
                           title="Song", sheet_metadata={"instrumental":True}, cancel=threading.Event())
    with patch.object(worker, "WINDOWS", True):
        worker.save_rerender(song, Render())
    assert (directory / "audio.flac").read_bytes() == b"new full"
    assert (directory / "draft.flac").read_bytes() == b"older draft"
    assert (directory / "latent.npy").read_bytes() == b"native" and (directory / "notes.txt").read_text() == "keep"
    assert next(directory.glob("previous-draft-*.flac")).read_bytes() == b"old draft"


def test_song_promotion_rolls_back_and_recovers_valid_backup(tmp_path, monkeypatch):
    run = tmp_path / "run"; run.mkdir()
    target, stage = run / "song1", run / ".stage" / "song1"
    target.mkdir(); stage.mkdir(parents=True)
    (target / "old").write_text("old"); (stage / "new").write_text("new")
    cancelled = threading.Event(); cancelled.set()
    with pytest.raises(InterruptedError, match="stopped"):
        publish_song_directory(target, stage, kind="render", cancelled=cancelled)
    assert (target / "old").is_file() and (stage / "new").is_file()
    cancelled.clear()
    original = Path.rename

    def fail_stage(path, destination):
        if path == stage and Path(destination) == target:
            raise OSError("promotion failed")
        return original(path, destination)

    monkeypatch.setattr(Path, "rename", fail_stage)
    with pytest.raises(OSError, match="promotion failed"):
        publish_song_directory(target, stage, kind="render", cancelled=cancelled)
    assert (target / "old").is_file() and not (run / ".previous-render-song1").exists()
    monkeypatch.setattr(Path, "rename", original)
    backup = run / ".previous-render-song2"; backup.mkdir()
    (backup / "audio.flac").write_bytes(b"old")
    (backup / "result.json").write_text('{"status":"complete"}')
    recover_song_publications(tmp_path)
    assert (run / "song2" / "audio.flac").read_bytes() == b"old"
