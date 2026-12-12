"""Overzicht "Vandaag": wat vraagt nu aandacht.

- bijna op / op: filamenten (niet gearchiveerd) met voorraadstatus low of empty, minst over eerst;
- recent verbruik: de usage-regels van de laatste 48 uur (max. 50), nieuwste eerst. De app rekent zelf
  "vandaag" uit in de tijdzone van het toestel; de server bewaart tijden in UTC.

Spools in de printer en spools die moeten drogen komen uit dezelfde functies als /api/printers en
/api/drying (zie main.py).
"""

from __future__ import annotations

import datetime as dt
from typing import Optional

from . import forecast, spools

RECENT_HOURS = 48
RECENT_MAX = 50


def low_stock(conn, low: int, dry_days: Optional[dict] = None) -> list[dict]:
    """Op, bijna op, en (state "soon") genoeg voorraad maar bij dit verbruik binnen SOON_DAYS dagen op."""
    stock = spools.stock_map(conn, low, dry_days=dry_days)
    rows = conn.execute(
        "SELECT id, brand, material, color_name, color_hex FROM filaments WHERE archived = 0"
    ).fetchall()
    out = []
    for r in rows:
        st = stock.get(r["id"])
        if not st:
            continue
        state = st.state
        if state == "ok" and st.days_left is not None and st.days_left <= forecast.SOON_DAYS:
            state = "soon"
        if state in ("low", "empty", "soon"):
            out.append({
                "filament_id": r["id"], "name": f'{r["brand"]} {r["material"]} {r["color_name"]}',
                "color_hex": r["color_hex"], "state": state, "remaining": st.remaining, "spools": st.spools,
                "days_left": st.days_left,
            })
    # op eerst, dan bijna op, dan binnenkort op; daarbinnen minst over; gelijke stand op ID
    rank = {"empty": 0, "low": 1, "soon": 2}
    out.sort(key=lambda x: (rank[x["state"]], x["remaining"], x["filament_id"]))
    return out


def recent_usage(conn, now: Optional[dt.datetime] = None) -> list[dict]:
    now = now or dt.datetime.now(dt.timezone.utc)
    since = (now - dt.timedelta(hours=RECENT_HOURS)).isoformat(timespec="seconds")
    rows = conn.execute(
        "SELECT u.id, u.filament_id, u.spool_id, u.grams, u.source, u.job, u.cost, u.created_at,"
        " f.brand, f.material, f.color_name, f.color_hex"
        " FROM usage u LEFT JOIN filaments f ON f.id = u.filament_id"
        " WHERE u.created_at >= ? ORDER BY u.created_at DESC, u.id DESC LIMIT ?",
        (since, RECENT_MAX),
    ).fetchall()
    return [{
        "id": r["id"], "filament_id": r["filament_id"], "spool_id": r["spool_id"], "grams": r["grams"],
        "source": r["source"], "job": r["job"], "cost": r["cost"], "created_at": r["created_at"],
        "name": f'{r["brand"]} {r["material"]} {r["color_name"]}' if r["brand"] else r["filament_id"],
        "color_hex": r["color_hex"],
    } for r in rows]
