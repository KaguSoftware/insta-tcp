"""Draws the Mac menu bar icon from the cat's head in branding/build.py. Needs Pillow.

python desktop/assets/tray.py
A template image: only the alpha matters, so the eyes are holes.
"""

import re
from pathlib import Path

from PIL import Image, ImageDraw

FOLDER = Path(__file__).resolve().parent
BUILD = (FOLDER.parents[1] / "branding/build.py").read_text("utf-8")


def head() -> str:
    block = re.search(r"^HEAD = \((.*?)^\)", BUILD, re.S | re.M).group(1)
    return "".join(re.findall(r'"([^"]*)"', block))


def outline(path: str, steps: int = 32) -> list[tuple[float, float]]:
    """Flattens the few path commands the head uses: M, C, L, H, Z."""
    points: list[tuple[float, float]] = []
    for command, numbers in re.findall(r"([MCLHZ])([^MCLHZ]*)", path):
        values = [float(v) for v in re.findall(r"-?\d+(?:\.\d+)?", numbers)]
        if command in "ML":
            points += list(zip(values[::2], values[1::2]))
        elif command == "H":
            points.append((values[-1], points[-1][1]))
        elif command == "C":
            for i in range(0, len(values), 6):
                (x0, y0), (x1, y1, x2, y2, x3, y3) = points[-1], values[i : i + 6]
                for n in range(1, steps + 1):
                    t = n / steps
                    u = 1 - t
                    points.append(
                        (
                            u**3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t**3 * x3,
                            u**3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t**3 * y3,
                        )
                    )
    return points


def draw(size: int) -> Image.Image:
    big = size * 16
    scale = big / 64
    alpha = Image.new("L", (big, big), 0)
    pen = ImageDraw.Draw(alpha)
    # The head spans 4..60 by about 4..60, which leaves the margin a menu bar icon needs.
    pen.polygon([(x * scale, y * scale) for x, y in outline(head())], fill=255)
    for cx in (21, 43):
        pen.ellipse([(cx - 5.6) * scale, (37 - 8.2) * scale, (cx + 5.6) * scale, (37 + 8.2) * scale], fill=0)
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    image.putalpha(alpha.resize((size, size), Image.Resampling.LANCZOS))
    return image


draw(16).save(FOLDER / "trayTemplate.png", optimize=True)
draw(32).save(FOLDER / "trayTemplate@2x.png", optimize=True)
