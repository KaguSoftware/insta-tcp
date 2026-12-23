"""Draws every logo and icon from the shapes below. Needs Chrome and Pillow.

python branding/build.py [path to chrome]
"""

import base64
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
CHROME = next(
    filter(
        None,
        [
            *sys.argv[1:2],
            shutil.which("chrome"),
            shutil.which("google-chrome"),
            "C:/Program Files/Google/Chrome/Application/chrome.exe",
        ],
    )
)
PAPER, INK, PAGE = "#cfcdc4", "#121211", "#121211"

# On a 64 grid. The cat's head is also a speech bubble.
BUBBLE = (
    "M14 53C6 53 4 46 4 37C4 28 4.5 19 6 10C7 3 13 2 17 6L27 15C30 14.3 34 14.3 37 15"
    "L47 6C51 2 57 3 58 10C59.5 19 60 28 60 37C60 46 58 53 50 53H31C27.5 58 22.5 61.5 "
    "16.5 62.4C14.6 62.7 13.9 60.8 15.1 59.6C17 57.7 18 55.6 18.2 53Z"
)
# Without the tail, for sizes where it would be a smudge.
HEAD = (
    "M14 60C6 60 4 52 4 41C4 30 4.5 19 6 10C7 3 13 2 17 6L27 16C30 15.3 34 15.3 37 16"
    "L47 6C51 2 57 3 58 10C59.5 19 60 30 60 41C60 52 58 60 50 60Z"
)


def eyes(y: float, rx: float, ry: float) -> str:
    return "".join(f'<ellipse cx="{x}" cy="{y}" rx="{rx}" ry="{ry}"/>' for x in (21, 43))


BUBBLE_EYES = eyes(33, 4.8, 7.2)
HEAD_EYES = eyes(37, 5.6, 8.2)


def cat(small: bool, body: str, eye: str) -> str:
    shape, look = (HEAD, HEAD_EYES) if small else (BUBBLE, BUBBLE_EYES)
    return f'<path fill="{body}" d="{shape}"/><g fill="{eye}">{look}</g>'


def tile(radius: float, inset: float, scale: float, small: bool = False) -> str:
    """The cat on a sheet of paper, on a 100 grid."""
    side = 100 - 2 * inset
    offset = 50 - 32 * scale
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="{inset}" y="{inset}" '
        f'width="{side}" height="{side}" rx="{radius}" fill="{PAPER}"/>'
        f'<g transform="translate({offset} {offset}) scale({scale})">{cat(small, INK, PAPER)}</g></svg>'
    )


def mark(body: str, eye: str) -> str:
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">{cat(False, body, eye)}</svg>\n'


def shoot(html: str, width: int, height: int, folder: Path) -> Image.Image:
    page, shot = folder / "page.html", folder / "shot.png"
    page.write_text(html, "utf-8")
    subprocess.run(
        [CHROME, "--headless=new", f"--user-data-dir={folder / 'profile'}", "--hide-scrollbars"]
        + ["--default-background-color=00000000", f"--window-size={width},{height}"]
        + [f"--screenshot={shot}", page.as_uri()],
        check=True,
        capture_output=True,
    )
    return Image.open(shot).convert("RGBA").crop((0, 0, width, height))


def font(name: str) -> str:
    data = base64.b64encode((ROOT / "web/src/fonts" / name).read_bytes()).decode()
    return f"url(data:font/woff2;base64,{data})"


def lockup(body: str, eye: str, size: int) -> str:
    return (
        f'<div style="display:flex;align-items:center;gap:{size * 0.22}px;margin-left:{-size / 16}px">'
        f'<div style="width:{size}px;height:{size}px;flex:none">{mark(body, eye)}</div>'
        f'<span style="font:650 {size * 0.72}px/1 Atkinson;letter-spacing:-.02em;color:{body}">insa-url</span></div>'
    )


def main() -> None:
    web, packs, brand = ROOT / "web", ROOT / "packaging/icons", ROOT / "branding"
    (brand / "mark-dark.svg").write_text(mark(PAPER, INK), "utf-8", newline="\n")
    (brand / "mark-light.svg").write_text(mark("#1f1f1d", "#ffffff"), "utf-8", newline="\n")
    (web / "src/app/icon.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n'
        "  <style>.b{fill:#1f1f1d}.e{fill:#fff}@media(prefers-color-scheme:dark){.b{fill:#cfcdc4}.e{fill:#121211}}</style>\n"
        f'  <path class="b" d="{HEAD}"/>\n  <g class="e">{HEAD_EYES}</g>\n</svg>\n',
        "utf-8",
        newline="\n",
    )

    masters = {
        "windows": tile(22, 2, 1.13),
        "tiny": tile(20, 0, 1.3, small=True),
        "mac": tile(18.2, 9.8, 0.92),  # Apple's grid leaves a margin around the shape
        "bleed": tile(0, 0, 1.0),  # iOS and Android cut the corners themselves
        "maskable": tile(0, 0, 0.86),  # everything inside the safe circle
    }
    face = font(next((web / "src/fonts").glob("atkinson*latin-wght*")).name)
    style = f"<style>*{{margin:0}}body{{width:max-content}}svg{{display:block}}@font-face{{font-family:Atkinson;src:{face};font-weight:200 800}}</style>"
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp:
        folder = Path(temp)
        cells = "".join(f'<div style="width:1024px;height:1024px">{svg}</div>' for svg in masters.values())
        sheet = shoot(f'{style}<div style="display:flex">{cells}</div>', 1024 * len(masters), 1024, folder)
        art = {name: sheet.crop((i * 1024, 0, (i + 1) * 1024, 1024)) for i, name in enumerate(masters)}
        social = shoot(
            f'{style}<div style="width:1280px;height:640px;background:{PAGE};display:grid;place-content:center;gap:34px">'
            f'{lockup(PAPER, INK, 190)}<p style="font:400 38px/1.3 Atkinson;color:#8f8d86">Turn Instagram videos into text on your own computer.</p></div>',
            1280,
            640,
            folder,
        )
        logos = {
            "logo-dark.png": shoot(f'{style}<div style="padding:20px">{lockup(PAPER, INK, 240)}</div>', 1180, 290, folder),
            "logo-light.png": shoot(f'{style}<div style="padding:20px">{lockup("#1f1f1d", "#ffffff", 240)}</div>', 1180, 290, folder),
        }

    def size(name: str, px: int) -> Image.Image:
        return art[name].resize((px, px), Image.Resampling.LANCZOS)

    windows = [size("tiny" if px < 40 else "windows", px) for px in (16, 20, 24, 32, 40, 48, 64, 128, 256)]
    windows[-1].save(packs / "insa-url.ico", append_images=windows[:-1], sizes=[i.size for i in windows])
    windows[3].save(web / "src/app/favicon.ico", append_images=[windows[0], windows[5]], sizes=[(16, 16), (32, 32), (48, 48)])
    mac = [size("tiny" if px < 40 else "mac", px) for px in (16, 32, 64, 128, 256, 512)]
    art["mac"].save(packs / "insa-url.icns", append_images=mac)
    size("bleed", 180).convert("RGB").save(web / "src/app/apple-icon.png", optimize=True)
    for px in (192, 512):
        size("windows", px).save(web / f"public/icon-{px}.png", optimize=True)
    size("maskable", 512).convert("RGB").save(web / "public/icon-maskable-512.png", optimize=True)
    (ROOT / "docs").mkdir(exist_ok=True)
    social.convert("RGB").save(ROOT / "docs/social.png", optimize=True)
    for name, picture in logos.items():
        picture.crop(picture.getbbox()).save(brand / name, optimize=True)


if __name__ == "__main__":
    main()
