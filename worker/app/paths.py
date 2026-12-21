"""Where things live on disk. INSA_HOME moves everything, which tests rely on."""

import os
from pathlib import Path

ROOT = Path(os.environ.get("INSA_HOME") or Path(__file__).resolve().parents[2])
DATA = ROOT / "data"
MEDIA = DATA / "media"
DB = DATA / "insa.db"
MODELS = ROOT / "models"
