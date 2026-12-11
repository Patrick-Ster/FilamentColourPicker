"""Statistieken over verbruik: per maand, per materiaal, per filament, met kosten en verbruikstempo.

Bron is de tabel `usage` (print via Home Assistant, handmatig verbruik en het verschil bij wegen).
Kosten zijn alleen bekend voor verbruik van spools met een prijs; `cost_grams` zegt over hoeveel gram.
"""

from __future__ import annotations

import datetime as dt
from typing import Optional

from .spools import money

MAX_MONTHS = 120
TOP_FILAMENTS = 15


def month_key(d: dt.date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def months_back(today: dt.date, n: int) -> list[str]:
    """De laatste n maanden t/m deze maand, oudste eerst: ['2026-01', …, '2026-12']."""
    y, m = today.year, today.month
    out = []
    for _ in range(n):
        out.append(f"{y:04d}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return out[::-1]


def build(conn, months: Optional[int] = 12, today: Optional[dt.date] = None) -> dict:
    """`months=None`: alles sinds het eerste verbruik."""
    today = today or dt.date.today()
    first = conn.execute("SELECT MIN(created_at) FROM usage").fetchone()[0]
    if months is None:
        if first:
            f = dt.date.fromisoformat(first[:10])
            n = (today.year - f.year) * 12 + today.month - f.month + 1
        else:
            n = 1
        months = max(1, min(MAX_MONTHS, n))
    keys = months_back(today, months)
    start = keys[0] + "-01"

    rows = conn.execute(
        "SELECT u.filament_id, u.grams, u.cost, u.source, u.created_at, f.material, f.brand, f.color_name, f.color_hex"
        " FROM usage u LEFT JOIN filaments f ON f.id = u.filament_id WHERE u.created_at >= ?",
        (start,),
    ).fetchall()

    per_month = {k: {"month": k, "grams": 0, "cost": 0.0, "prints": 0} for k in keys}
    per_mat: dict[str, dict] = {}
    per_fil: dict[str, dict] = {}
    totals = {"grams": 0, "cost": 0.0, "cost_grams": 0, "prints": 0, "entries": 0}
    first_in_range: Optional[str] = None
    for r in rows:
        k = r["created_at"][:7]
        if k not in per_month:
            continue
        g, cost = r["grams"], r["cost"]
        is_print = r["source"] == "print"
        pm = per_month[k]
        pm["grams"] += g
        pm["prints"] += is_print
        totals["grams"] += g
        totals["prints"] += is_print
        totals["entries"] += 1
        if cost is not None:
            pm["cost"] += cost
            totals["cost"] += cost
            totals["cost_grams"] += g
        if first_in_range is None or r["created_at"] < first_in_range:
            first_in_range = r["created_at"]
        mat = (r["material"] or "onbekend").strip()
        mk = mat.lower()
        m = per_mat.setdefault(mk, {"material": mat, "grams": 0, "cost": 0.0})
        m["grams"] += g
        m["cost"] += cost or 0
        fid = r["filament_id"]
        if fid and r["material"] is not None:
            f = per_fil.setdefault(fid, {
                "id": fid, "name": f'{r["brand"]} {r["material"]} {r["color_name"]}', "color_hex": r["color_hex"],
                "grams": 0, "cost": 0.0, "first": r["created_at"],
            })
            f["grams"] += g
            f["cost"] += cost or 0
            f["first"] = min(f["first"], r["created_at"])

    # Tempo per filament: gram per week over de periode sinds het eerste verbruik (minstens 1 week),
    # en hoe lang het huidige restant daarmee nog meegaat.
    remaining = {
        r["filament_id"]: r["rem"]
        for r in conn.execute("SELECT filament_id, SUM(remaining) AS rem FROM spools WHERE status != 'empty' GROUP BY filament_id")
    }
    filaments = sorted(per_fil.values(), key=lambda f: (-f["grams"], f["id"]))[:TOP_FILAMENTS]
    for f in filaments:
        since = max(dt.date.fromisoformat(f.pop("first")[:10]), dt.date.fromisoformat(start))
        weeks = max(1.0, (today - since).days / 7)
        f["rough"] = (today - since).days < 14   # te weinig gegevens voor een betrouwbaar tempo
        f["per_week"] = round(f["grams"] / weeks, 1)
        f["remaining"] = remaining.get(f["id"])
        f["weeks_left"] = round(f["remaining"] / f["per_week"], 1) if f["remaining"] and f["per_week"] > 0 else None
        f["cost"] = money(f["cost"])

    for pm in per_month.values():
        pm["cost"] = money(pm["cost"])
    materials = sorted(per_mat.values(), key=lambda m: (-m["grams"], m["material"].lower()))
    for m in materials:
        m["cost"] = money(m["cost"])
    totals["cost"] = money(totals["cost"])
    totals["per_month"] = round(totals["grams"] / months, 1)
    return {
        "months": list(per_month.values()),
        "materials": materials,
        "filaments": filaments,
        "totals": totals,
        "from": start,
        "to": today.isoformat(),
        "period_months": months,
        "first_usage": first,
        "first_in_range": first_in_range,
    }
