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
