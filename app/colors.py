"""Kleurhulpmiddelen: hex → HSL en de sortering van het kleurenwiel.

Regels (spec §3.2):
- Chromatische kleuren op tint (hue 0–360).
- Neutralen (saturatie < 0,15) achteraan in een eigen sector, van licht naar donker.
  Daarnaast gelden bijna-zwart (L < 0,10) en bijna-wit (L > 0,95) ook als neutraal:
  bij die lichtheid is de tint met het oog niet te zien, terwijl de berekende
  saturatie hoog kan zijn (bv. #101820).
"""

from __future__ import annotations

import colorsys
import re

HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
NEUTRAL_SATURATION = 0.15
NEAR_BLACK = 0.10
NEAR_WHITE = 0.95


def normalize_hex(value: str) -> str:
    """'1a1a1a', '#1a1a1a' en '#1AA' → '#1A1A1A'. ValueError bij ongeldige invoer."""
    v = value.strip()
    if not v.startswith("#"):
        v = "#" + v
    if re.fullmatch(r"#[0-9A-Fa-f]{3}", v):
        v = "#" + "".join(c * 2 for c in v[1:])
    if not HEX_RE.match(v):
        raise ValueError(f"Ongeldige hexkleur: {value!r}")
    return v.upper()


def hex_to_hsl(value: str) -> tuple[float, float, float]:
    """Geeft (hue 0–360, saturatie 0–1, lichtheid 0–1)."""
    v = normalize_hex(value)
    r, g, b = (int(v[i : i + 2], 16) / 255 for i in (1, 3, 5))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    return h * 360.0, s, l


def is_neutral(value: str) -> bool:
    _, s, l = hex_to_hsl(value)
    return s < NEUTRAL_SATURATION or l < NEAR_BLACK or l > NEAR_WHITE


def wheel_sort_key(value: str) -> tuple[int, float, float]:
    """Sorteersleutel: eerst alle kleuren op tint, daarna neutralen licht → donker."""
    h, s, l = hex_to_hsl(value)
    if s < NEUTRAL_SATURATION or l < NEAR_BLACK or l > NEAR_WHITE:
        return (1, -l, 0.0)
    return (0, h, l)


# ---------- kleurverschil (CIEDE2000) ----------
# Hoe groot het verschil tussen twee kleuren voor het oog is. ΔE < 1: niet te zien; < 2: alleen naast
# elkaar; < 5: duidelijk verwant; > 10: andere kleur.
import math


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_lab(value: str) -> tuple[float, float, float]:
    h = normalize_hex(value)[1:]
    r, g, b = (_srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4))
    # sRGB → XYZ (D65), genormaliseerd op het witpunt
    x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
    y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
    z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883

    def f(t: float) -> float:
        return t ** (1 / 3) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116

    fx, fy, fz = f(x), f(y), f(z)
    return 116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)


def delta_e(lab1: tuple[float, float, float], lab2: tuple[float, float, float]) -> float:
    """CIEDE2000 (Sharma, Wu & Dalal 2005)."""
    L1, a1, b1 = lab1
    L2, a2, b2 = lab2
    c1, c2 = math.hypot(a1, b1), math.hypot(a2, b2)
    cbar = (c1 + c2) / 2
    g = 0.5 * (1 - math.sqrt(cbar ** 7 / (cbar ** 7 + 25 ** 7)))
    a1p, a2p = (1 + g) * a1, (1 + g) * a2
    c1p, c2p = math.hypot(a1p, b1), math.hypot(a2p, b2)
    h1p = math.degrees(math.atan2(b1, a1p)) % 360 if c1p else 0.0
    h2p = math.degrees(math.atan2(b2, a2p)) % 360 if c2p else 0.0
    dLp = L2 - L1
    dCp = c2p - c1p
    if c1p * c2p == 0:
        dhp = 0.0
    elif abs(h2p - h1p) <= 180:
        dhp = h2p - h1p
    elif h2p - h1p > 180:
        dhp = h2p - h1p - 360
    else:
        dhp = h2p - h1p + 360
    dHp = 2 * math.sqrt(c1p * c2p) * math.sin(math.radians(dhp / 2))
    Lbar = (L1 + L2) / 2
    cbarp = (c1p + c2p) / 2
    if c1p * c2p == 0:
        hbarp = h1p + h2p
    elif abs(h1p - h2p) <= 180:
        hbarp = (h1p + h2p) / 2
    elif h1p + h2p < 360:
        hbarp = (h1p + h2p + 360) / 2
    else:
        hbarp = (h1p + h2p - 360) / 2
    t = (1 - 0.17 * math.cos(math.radians(hbarp - 30)) + 0.24 * math.cos(math.radians(2 * hbarp))
         + 0.32 * math.cos(math.radians(3 * hbarp + 6)) - 0.20 * math.cos(math.radians(4 * hbarp - 63)))
    d_theta = 30 * math.exp(-(((hbarp - 275) / 25) ** 2))
    rc = 2 * math.sqrt(cbarp ** 7 / (cbarp ** 7 + 25 ** 7))
    sl = 1 + 0.015 * (Lbar - 50) ** 2 / math.sqrt(20 + (Lbar - 50) ** 2)
    sc = 1 + 0.045 * cbarp
    sh = 1 + 0.015 * cbarp * t
    rt = -math.sin(math.radians(2 * d_theta)) * rc
    return math.sqrt((dLp / sl) ** 2 + (dCp / sc) ** 2 + (dHp / sh) ** 2 + rt * (dCp / sc) * (dHp / sh))


def color_distance(a: str, b: str) -> float:
    return delta_e(hex_to_lab(a), hex_to_lab(b))


def match_label(de: float) -> str:
    if de < 2:
        return "vrijwel gelijk"
    if de < 5:
        return "dichtbij"
    if de < 10:
        return "verwant"
    return "andere kleur"
