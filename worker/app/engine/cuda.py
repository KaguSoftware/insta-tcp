import os
import sysconfig
from pathlib import Path


def add_dll_directories() -> None:
    """Make the pip-installed NVIDIA DLLs visible to ctranslate2 on Windows."""
    if os.name != "nt":
        return
    for folder in Path(sysconfig.get_paths()["purelib"]).glob("nvidia/*/bin"):
        os.add_dll_directory(str(folder))
        os.environ["PATH"] = f"{folder}{os.pathsep}{os.environ['PATH']}"
