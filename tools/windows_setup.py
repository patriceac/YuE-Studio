"""Small setup probes shared by PowerShell 5.1 and PowerShell 7."""
import sys
import tomllib
from pathlib import Path

if sys.argv[1] == "requirements":
    with Path(sys.argv[2]).open("rb") as stream:
        for dep in tomllib.load(stream)["project"]["dependencies"]:
            if not dep.startswith("torch=="):
                print(dep)
elif sys.argv[1] == "gpu":
    import torch

    if not (torch.cuda.is_available() and torch.cuda.is_bf16_supported()):
        sys.exit("A BF16-capable NVIDIA GPU with a current driver is required.")
    print(torch.cuda.get_device_name(0))
elif sys.argv[1] == "sheet-requirements":
    from huggingface_hub import hf_hub_download

    print(hf_hub_download("m-a-p/SheetSage2", "requirements.txt", local_files_only=True))
