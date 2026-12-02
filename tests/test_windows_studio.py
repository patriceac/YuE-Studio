"""Regression checks for the native Windows Studio worker."""
import importlib.util
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

WORKER = Path(__file__).resolve().parents[1] / "tools" / "yue2_worker.py"


@pytest.mark.skipif(sys.platform != "win32", reason="native Windows worker policy")
def test_windows_pins_unquantized_serial_execution(monkeypatch):
    monkeypatch.setenv("YUE2_AR_ENGINE", "mlx")
    monkeypatch.setenv("YUE2_PIPELINE", "1")
    spec = importlib.util.spec_from_file_location("windows_worker", WORKER)
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    assert (worker.AR_ENGINE, worker.CONCURRENT, worker.MAX_BATCH) == ("torch", False, 1)
    import torch
    from yue2 import YuE2Pipeline
    with patch.object(YuE2Pipeline, "from_pretrained") as create, \
         patch.object(torch.cuda, "is_available", return_value=True), \
         patch.object(torch.cuda, "is_bf16_supported", return_value=True), \
         patch.object(torch.cuda, "get_device_properties") as props, \
         patch.object(torch.cuda, "get_device_name", return_value="RTX"):
        props.return_value.total_memory = 16 * 2**30
        worker.pipeline()
    assert create.call_args.kwargs["device"] == "cuda"
    assert create.call_args.kwargs["quantization"] == "none"
    assert create.call_args.kwargs["low_vram"] is True



def test_bundled_iphone_program_upload(tmp_path, monkeypatch):
    from unittest.mock import Mock
    from yue2.remote import client

    name = client.program_name(512, 1024)
    package = tmp_path / (name + ".mlpackage")
    package.mkdir()
    (package / "Manifest.json").write_bytes(b"fixture")
    monkeypatch.setenv("YUE2_PHONE_PROGRAMS", str(tmp_path))
    phone = client.RemoteClient.__new__(client.RemoteClient)
    phone.info, phone.lock, phone.conn = {}, client.threading.RLock(), Mock()
    assert phone.ensure_program(512, 1024, None) == name
    phone.conn.call.assert_called_once_with("program", b"fixture", on_progress=None, name=name,
                                            files=[{"path": "Manifest.json", "size": 7}])
