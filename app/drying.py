"""Droogbeheer: wanneer moet een open spool weer gedroogd worden?

Een open spool neemt vocht op. Hoe snel dat een probleem wordt, hangt af van het materiaal: nylon
binnen een week, PETG in een paar weken, PLA pas na maanden. De teller loopt vanaf de laatste van
`opened_at` en `dried_at`. Dichte (vacuüm verpakte) en lege spools tellen niet mee.

De standaardtermijnen zijn bewust ruim; per materiaal aan te passen met `DRY_DAYS`, bijvoorbeeld
`DRY_DAYS=PETG=21,PLA=0` (0 = nooit waarschuwen).
"""

from __future__ import annotations

import datetime as dt
from typing import Optional

from pydantic import BaseModel, ConfigDict

from .slicer import material_type

# Dagen open (of sinds drogen) voordat de app waarschuwt, per slicer-filamenttype.
DEFAULT_DAYS: dict[str, int] = {
    "PA": 7, "PA-CF": 7, "PVA": 7,
    "TPU": 14, "PC": 14,
    "PETG": 30, "PETG-CF": 30, "PET": 30, "ASA": 45, "ABS": 45, "HIPS": 45,
    "PLA": 90, "PLA-CF": 60,
}


def parse_days(raw: Optional[str]) -> dict[str, int]:
    """`"PETG=21, pla=0"` → standaardtabel met die afwijkingen. Ongeldige delen worden genegeerd."""
    table = dict(DEFAULT_DAYS)
    for part in (raw or "").split(","):
        key, sep, val = part.partition("=")
        key = key.strip().upper()
        if not sep or not key:
            continue
        try:
            days = int(val.strip())
        except ValueError:
            continue
        if days >= 0:
            table[key] = days
    return table


def limit_for(material: str, table: dict[str, int]) -> Optional[int]:
    """Termijn in dagen voor dit materiaal; None = niet bewaken."""
    ftype, _ = material_type(material)
    days = table.get(ftype)
    return days or None


class DryState(BaseModel):
    model_config = ConfigDict(frozen=True)

    since: Optional[str] = None   # datum vanaf waar geteld wordt (geopend of gedroogd)
    days: Optional[int] = None    # dagen sindsdien
    limit: Optional[int] = None   # termijn voor dit materiaal
    due: bool = False             # moet gedroogd worden


def _date(v) -> Optional[dt.date]:
    if not v:
        return None
    try:
        return dt.date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def state(spool: dict, material: str, table: dict[str, int], today: Optional[dt.date] = None) -> DryState:
    if spool.get("status") != "open":
        return DryState()
    dates = [d for d in (_date(spool.get("opened_at")), _date(spool.get("dried_at"))) if d]
    limit = limit_for(material, table)
    if not dates:
        return DryState(limit=limit)
    since = max(dates)
    days = max(0, ((today or dt.date.today()) - since).days)
    return DryState(since=since.isoformat(), days=days, limit=limit, due=bool(limit) and days >= limit)
