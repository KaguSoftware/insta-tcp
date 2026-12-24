"""Small copies of covers, so a list does not decode full-size pictures."""

import logging
import os
import uuid
from pathlib import Path

SMALL = "thumbnail-small.jpg"
WIDTH = 480
QUALITY = 82

log = logging.getLogger(__name__)


def small(original: Path) -> Path:
    """A copy at most WIDTH wide, made on first use. The original when that fails.

    The copy carries the original's modification time, so one made from an earlier
    file is never taken for this one.
    """
    target = original.with_name(SMALL)
    try:
        stamp = original.stat().st_mtime_ns
        if _made_from(target, stamp):
            return target
        # Its own name, so two requests at once cannot write into each other.
        part = target.with_name(f"{SMALL}.{uuid.uuid4().hex}.part")
        try:
            if not _shrink(original, part):
                return original
            os.utime(part, ns=(stamp, stamp))
            try:
                os.replace(part, target)
            except OSError:
                # Windows: another request made it first and is already sending it.
                return target if _made_from(target, stamp) else original
            return target
        finally:
            part.unlink(missing_ok=True)
    except Exception:  # whatever the picture is, the original still serves
        log.warning("could not make a small cover", exc_info=True)
        return original


def _made_from(target: Path, stamp: int) -> bool:
    try:
        return target.stat().st_mtime_ns == stamp
    except OSError:
        return False


def _shrink(original: Path, part: Path) -> bool:
    """Write the small copy to part; False when the original is already small."""
    # Imported here: the worker answers its first requests without it.
    from PIL import Image, ImageOps

    with Image.open(original) as picture:
        turned = picture.getexif().get(0x0112, 1) >= 5  # EXIF: on its side
        if (picture.height if turned else picture.width) <= WIDTH:
            return False
        picture.draft("RGB", (WIDTH, WIDTH))  # lets a JPEG decode at a fraction
        upright = ImageOps.exif_transpose(picture)
        upright.thumbnail((WIDTH, 100_000))
        upright.convert("RGB").save(part, "JPEG", quality=QUALITY)
    return True
