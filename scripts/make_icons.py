"""Maakt de app-iconen in app/static/icons/ (kleurenring met pijl, zoals het wiel).

    python scripts/make_icons.py
"""

import colorsys
import math
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "app" / "static" / "icons"
BG = (28, 28, 32)
SS = 4  # supersampling voor gladde randen


def ring(size: int, padding: float) -> Image.Image:
    s = size * SS
    img = Image.new("RGB", (s, s), BG)
    d = ImageDraw.Draw(img)
    cx = cy = s / 2
    r_out = s / 2 * (1 - padding)
    r_in = r_out * 0.52
    segments = 12
    for i in range(segments):
        h = i / segments
        r, g, b = (int(c * 255) for c in colorsys.hls_to_rgb(h, 0.52, 0.78))
        a0 = -90 + i * 360 / segments + 1.2
        a1 = -90 + (i + 1) * 360 / segments - 1.2
        d.pieslice((cx - r_out, cy - r_out, cx + r_out, cy + r_out), a0, a1, fill=(r, g, b))
    d.ellipse((cx - r_in, cy - r_in, cx + r_in, cy + r_in), fill=BG)
    # pijl bovenaan
    w = r_out * 0.16
    top = cy - r_out - w * 0.15
    d.polygon([(cx - w, top), (cx + w, top), (cx, top + w * 1.5)], fill=(245, 245, 245))
    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (192, 512):
        ring(size, 0.12).save(OUT / f"icon-{size}.png", optimize=True)
        # maskable: Android knipt tot een cirkel/afgeronde vorm; inhoud binnen de veilige zone (80%).
        ring(size, 0.26).save(OUT / f"maskable-{size}.png", optimize=True)
    ring(180, 0.1).save(OUT / "apple-touch-icon.png", optimize=True)
    ring(64, 0.04).save(OUT / "favicon.png", optimize=True)


if __name__ == "__main__":
    main()
