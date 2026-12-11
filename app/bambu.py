"""Bambu Lab-spooltags (MIFARE Classic 1K) uitlezen.

Bron: de openbare documentatie van de Bambu Research Group (github.com/Bambu-Research-Group/RFID-Tag-Guide,
BambuLabRfid.md en deriveKeys.py). De sleutels per sector worden met HKDF-SHA256 uit de tag-UID
afgeleid; de lezer (ESP32 + PN532) doet dat zelf en stuurt de gelezen blokken als hex naar
`POST /api/scan`. Hier worden ze alleen geïnterpreteerd. Afleiden staat hier ook (`keys()`), voor tests
en om met een andere lezer te kunnen controleren.

Alleen lezen. De tags zijn met RSA ondertekend (sectoren 10–15); schrijven of namaken kan en hoort niet.
Alle getallen zijn little-endian. Velden met een vraagteken in de documentatie (nozzlediameter,
filamentlengte) worden niet gebruikt.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import struct
from typing import Optional

from pydantic import BaseModel

# Uit deriveKeys.py: zout (master) en context voor de A-sleutels.
_MASTER = bytes.fromhex("9a759cf2c4f7caff222cb9769b41bc96")
_CONTEXT = b"RFID-A\0"
SECTORS = 16
# Blokken die de lezer stuurt (sectoren 0–4, zonder sleutelblokken).
BLOCKS = (1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17)


def hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    """RFC 5869."""
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    out, t, i = b"", b"", 1
    while len(out) < length:
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest()
        out += t
        i += 1
    return out[:length]


def keys(uid: str | bytes) -> list[str]:
    """16 A-sleutels (één per sector, 6 bytes) als hex, hoofdletters."""
    raw = bytes.fromhex(uid) if isinstance(uid, str) else uid
    okm = hkdf_sha256(raw, _MASTER, _CONTEXT, 6 * SECTORS)
    return [okm[i:i + 6].hex().upper() for i in range(0, 6 * SECTORS, 6)]


class BambuInfo(BaseModel):
    """Wat er van een Bambu-tag te gebruiken is (alles optioneel: blokken kunnen ontbreken)."""

    material_id: Optional[str] = None     # bv. GFA00
    variant_id: Optional[str] = None      # bv. A00-K0
    filament_type: Optional[str] = None   # bv. PLA
    detail: Optional[str] = None          # bv. PLA Basic
    color_hex: Optional[str] = None
    extra_colors: list[str] = []
    weight: Optional[int] = None          # netto gram
    diameter: Optional[float] = None
    dry_temp: Optional[int] = None
    dry_hours: Optional[float] = None
    bed_temp: Optional[int] = None
    nozzle_min: Optional[int] = None
    nozzle_max: Optional[int] = None
    tray_uid: Optional[str] = None        # zelfde op beide tags van één spool
    produced: Optional[str] = None        # 2024-03-15 10:21

    # Voorstel voor een nieuw filament in deze app.
    def prefill(self) -> dict:
        material, finish = material_and_finish(self.detail, self.filament_type)
        nozzle = None
        if self.nozzle_min and self.nozzle_max:
            nozzle = int(round((self.nozzle_min + self.nozzle_max) / 2 / 5) * 5)
        notes = []
        if self.nozzle_min and self.nozzle_max:
            notes.append(f"Tag: nozzle {self.nozzle_min}–{self.nozzle_max} °C")
        if self.material_id:
            notes.append(f"Bambu {self.material_id}{f' / {self.variant_id}' if self.variant_id else ''}")
        d = {
            "brand": "Bambu Lab", "material": material, "finish": finish,
            "color_hex": self.color_hex, "nozzle_temp": nozzle, "bed_temp": self.bed_temp,
            "dry_temp": self.dry_temp, "dry_hours": self.dry_hours,
            "notes": " · ".join(notes) or None,
        }
        if len(self.extra_colors) >= 1:
            d["finish"] = "multicolor"
            d["extra_colors"] = self.extra_colors
        return {k: v for k, v in d.items() if v is not None}


# "PLA Basic" → ("PLA", None), "PLA Silk" → ("PLA", "silk"), "PETG Translucent" → ("PETG", "transparent").
_FINISH_WORDS = {
    "silk": "silk", "matte": "matte", "translucent": "transparent", "transparent": "transparent",
    "sparkle": "glitter", "galaxy": "glitter", "glitter": "glitter",
}
_DROP_WORDS = {"basic", "hf", "tough", "plus"}


def material_and_finish(detail: Optional[str], ftype: Optional[str]) -> tuple[str, Optional[str]]:
    text = (detail or ftype or "").strip()
    if not text:
        return "PLA", None
    words = text.split()
    finish = None
    keep = []
    for w in words:
        lw = w.lower()
        if lw in _FINISH_WORDS and finish is None:
            finish = _FINISH_WORDS[lw]
            if lw in ("silk",):
                keep.append(w)   # "PLA Silk" blijft het materiaal (slicerprofiel PLA Silk)
            continue
        if lw in _DROP_WORDS:
            continue
        keep.append(w)
    if text.lower().startswith("support for"):
        keep = [ftype or "PLA", "Support"]
    material = " ".join(keep).strip() or (ftype or "PLA")
    return material[:40], finish


def _text(b: bytes) -> Optional[str]:
    t = b.split(b"\0", 1)[0].decode("ascii", "ignore").strip()
    return t or None


def _rgba(b: bytes) -> str:
    return "#" + b[:3].hex().upper()


def _u16(b: bytes, pos: int) -> int:
    return struct.unpack_from("<H", b, pos)[0]


def parse_blocks(raw: dict) -> dict[int, bytes]:
    """{"5": "hex…"} → {5: bytes}; onbekende of ongeldige blokken worden genegeerd."""
    out: dict[int, bytes] = {}
    for k, v in (raw or {}).items():
        try:
            n = int(k)
        except (TypeError, ValueError):
            continue
        if n not in BLOCKS or not isinstance(v, str):
            continue
        h = re.sub(r"[\s:]", "", v)
        if not re.fullmatch(r"[0-9a-fA-F]{32}", h):
            continue
        out[n] = bytes.fromhex(h)
    return out


def parse(blocks: dict[int, bytes]) -> Optional[BambuInfo]:
    """None als het geen Bambu-tag lijkt (geen materiaal-ID 'GF…' en geen type)."""
    info = BambuInfo()
    if b := blocks.get(1):
        info.variant_id, info.material_id = _text(b[:8]), _text(b[8:])
    if b := blocks.get(2):
        info.filament_type = _text(b)
    if b := blocks.get(4):
        info.detail = _text(b)
    if not (info.material_id or "").startswith("GF") and not info.filament_type:
        return None
    if b := blocks.get(5):
        if b[3] != 0 or b[:3] != b"\0\0\0":
            info.color_hex = _rgba(b)
        w = _u16(b, 4)
        info.weight = w if 0 < w <= 10000 else None
        d = struct.unpack_from("<f", b, 8)[0]
        info.diameter = round(d, 2) if 1.0 < d < 3.5 else None
    if b := blocks.get(6):
        dt, dh, _bed_type, bed, tmax, tmin = struct.unpack_from("<6H", b, 0)
        info.dry_temp = dt if 30 <= dt <= 120 else None
        info.dry_hours = float(dh) if 0 < dh <= 48 else None
        info.bed_temp = bed if 0 < bed <= 130 else None
        if 150 <= tmin <= tmax <= 450:
            info.nozzle_min, info.nozzle_max = tmin, tmax
    if b := blocks.get(9):
        if any(b):
            info.tray_uid = b.hex().upper()
    if b := blocks.get(12):
        t = _text(b)
        m = re.fullmatch(r"(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})", t or "")
        info.produced = f"{m[1]}-{m[2]}-{m[3]} {m[4]}:{m[5]}" if m else None
    if b := blocks.get(16):
        fmt, count = _u16(b, 0), _u16(b, 2)
        if fmt == 2 and count >= 2:
            # Tweede kleur staat omgekeerd (ABGR).
            abgr = b[4:8]
            info.extra_colors = ["#" + bytes([abgr[3], abgr[2], abgr[1]]).hex().upper()]
    return info
