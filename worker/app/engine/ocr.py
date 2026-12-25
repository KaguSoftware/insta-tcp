"""RapidOCR, kept quiet and offline."""

import logging
from dataclasses import dataclass
from pathlib import Path

# The models that come inside the package. Naming the files means it never looks
# for one to download.
MODELS = {
    "Det": "PP-OCRv6_det_small.onnx",
    "Rec": "PP-OCRv6_rec_small.onnx",
    "Cls": "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
}


@dataclass
class Line:
    """One run of text found in a picture, with the box around it in pixels."""

    text: str
    score: float
    left: float
    top: float
    right: float
    bottom: float


def load():
    """Import lazily: it costs seconds and memory that sound jobs do not need."""
    import rapidocr

    # It prints to the console through a handler of its own.
    logger = logging.getLogger("RapidOCR")
    logger.handlers = [logging.NullHandler()]
    logger.propagate = False

    folder = Path(rapidocr.__file__).parent / "models"
    params = {f"{part}.model_path": str(folder / name) for part, name in MODELS.items()}
    for path in params.values():
        if not Path(path).is_file():
            raise FileNotFoundError(path)
    return rapidocr.RapidOCR(params=params | {"Global.log_level": "critical"})


def lines(reader, picture: Path | bytes) -> list[Line]:
    """picture is a file, or what such a file holds."""
    # Bytes, not the path: it treats some strings as web addresses.
    data = picture if isinstance(picture, bytes) else Path(picture).read_bytes()
    result = reader(data)
    if result.txts is None:
        return []
    found = []
    for box, text, score in zip(result.boxes, result.txts, result.scores, strict=True):
        xs = [float(x) for x, _ in box]
        ys = [float(y) for _, y in box]
        found.append(Line(text, float(score), min(xs), min(ys), max(xs), max(ys)))
    return found
