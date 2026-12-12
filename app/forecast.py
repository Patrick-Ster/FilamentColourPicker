"""Voorspelling: wanneer is een filament op, op basis van het verbruik van de laatste 90 dagen.

Verbruik per dag = gram verbruikt in het venster / aantal dagen sinds het eerste verbruik in dat venster
(minstens 14, zodat twee prints op één dag geen extreme voorspelling geven). Alleen met genoeg gegevens:
minstens twee verbruiksregels en 20 gram. Het Kotlin-equivalent staat in mobile/shared (Forecast.kt).
"""

from __future__ import annotations

import datetime as dt
from typing import Optional

WINDOW_DAYS = 90
MIN_SPAN_DAYS = 14
MIN_ROWS = 2
MIN_GRAMS = 20
MAX_DAYS = 3650
SOON_DAYS = 14  # "binnenkort op" bij Vandaag


def rates(conn, today: Optional[dt.date] = None, fid: Optional[str] = None) -> dict[str, float]:
    """Gram per dag per filament (alleen filamenten met genoeg verbruik)."""
    today = today or dt.date.today()
    since = (today - dt.timedelta(days=WINDOW_DAYS)).isoformat()
    sql = (
        "SELECT filament_id, SUM(grams) AS used, COUNT(*) AS n, MIN(created_at) AS first FROM usage"
        " WHERE grams > 0 AND filament_id IS NOT NULL AND created_at >= ?"
    )
    params: tuple = (since,)
    if fid:
        sql += " AND filament_id = ?"
        params += (fid,)
    sql += " GROUP BY filament_id"
    out = {}
    for r in conn.execute(sql, params):
        if r["n"] < MIN_ROWS or r["used"] < MIN_GRAMS:
            continue
        try:
            first = dt.date.fromisoformat(r["first"][:10])
        except (TypeError, ValueError):
            continue
        span = max(MIN_SPAN_DAYS, (today - first).days)
        out[r["filament_id"]] = r["used"] / span
    return out


def estimate(remaining: int, rate: Optional[float]) -> tuple[Optional[int], Optional[int]]:
    """(dagen tot op, gram per week) of (None, None)."""
    if not rate or rate <= 0 or remaining <= 0:
        return None, None
    return min(MAX_DAYS, int(remaining / rate)), int(rate * 7 + 0.5)
