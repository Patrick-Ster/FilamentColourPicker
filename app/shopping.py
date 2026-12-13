"""Bestellijst: wat moet je kopen, en waar kocht je het de vorige keer.

Op de lijst staan:
- filamenten die op, bijna op of binnenkort op zijn (zelfde regels als Vandaag), en
- filamenten die je met de hand op de lijst zet (`manual`).
Per filament de laatste aankoop (prijs, winkel, gewicht, datum) en de goedkoopste prijs per kg die je ooit
betaalde, als dat bij een andere aankoop was. Afvinken als besteld zet `ordered_at`; zodra er daarna een spool
bijkomt, vervalt de rij (de bestelling is binnen) en staat het filament er alleen nog op als het weer bijna op is.
"""
from __future__ import annotations

import datetime as dt
from typing import Optional

from pydantic import BaseModel, ConfigDict

from . import spools, today

class ShoppingIn(BaseModel):
    """PUT /api/shopping/{id}: afvinken als besteld en/of met de hand op de lijst. Weggelaten = ongewijzigd."""
    model_config = ConfigDict(extra="forbid")
    ordered: Optional[bool] = None
    manual: Optional[bool] = None


RANK = {"empty": 0, "low": 1, "soon": 2, "manual": 3}


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def clear_received(conn) -> None:
    """Rijen opruimen waarvoor na het afvinken of op de lijst zetten een nieuwe spool is toegevoegd."""
    conn.execute(
        "DELETE FROM shopping WHERE EXISTS (SELECT 1 FROM spools s WHERE s.filament_id = shopping.filament_id"
        " AND s.created_at > COALESCE(shopping.ordered_at, shopping.created_at))"
    )


def purchases(conn) -> dict[str, dict]:
    """Per filament: laatste aankoop met prijs en goedkoopste prijs per kg (als die ergens anders/anders was)."""
    out: dict[str, dict] = {}
    for r in conn.execute(
        "SELECT filament_id, price, shop, net_weight, created_at FROM spools"
        " WHERE price IS NOT NULL AND net_weight > 0 ORDER BY created_at, id"
    ):
        per_kg = spools.money(r["price"] * 1000 / r["net_weight"])
        buy = {"price": r["price"], "shop": r["shop"], "net_weight": r["net_weight"], "price_per_kg": per_kg,
               "date": r["created_at"][:10]}
        p = out.setdefault(r["filament_id"], {"last": None, "best": None})
        p["last"] = buy
        if p["best"] is None or per_kg < p["best"]["price_per_kg"]:
            p["best"] = buy
    for p in out.values():
        if p["best"] is p["last"] or p["best"]["price_per_kg"] >= p["last"]["price_per_kg"]:
            p["best"] = None
    return out


def shopping_list(conn, low: int, dry_days: Optional[dict] = None) -> list[dict]:
    clear_received(conn)
    rows = {r["filament_id"]: r for r in conn.execute("SELECT * FROM shopping")}
    auto = {x["filament_id"]: x for x in today.low_stock(conn, low, dry_days)}
    ids = set(auto) | {fid for fid, r in rows.items() if r["manual"]}
    if not ids:
        return []
    stock = spools.stock_map(conn, low, dry_days=dry_days)
    bought = purchases(conn)
    marks = ",".join("?" * len(ids))
    out = []
    for f in conn.execute(f"SELECT id, brand, material, color_name, color_hex, archived FROM filaments WHERE id IN ({marks})", tuple(ids)):
        fid = f["id"]
        a = auto.get(fid)
        st = stock.get(fid)
        row = rows.get(fid)
        p = bought.get(fid, {})
        out.append({
            "filament_id": fid, "name": f'{f["brand"]} {f["material"]} {f["color_name"]}', "brand": f["brand"],
            "material": f["material"], "color_name": f["color_name"], "color_hex": f["color_hex"],
            "state": a["state"] if a else "manual", "manual": bool(row and row["manual"]),
            "remaining": st.remaining if st else None, "spools": st.spools if st else 0,
            "days_left": st.days_left if st else None,
            "ordered_at": row["ordered_at"] if row else None,
            "last": p.get("last"), "best": p.get("best"),
        })
    # Nog te bestellen eerst; daarbinnen op, bijna op, binnenkort op, met de hand; minst over eerst.
    out.sort(key=lambda x: (x["ordered_at"] is not None, RANK[x["state"]],
                            x["remaining"] if x["remaining"] is not None else 10**9, x["filament_id"]))
    return out


def mark(conn, fid: str, *, ordered: Optional[bool] = None, manual: Optional[bool] = None) -> None:
    """Afvinken als besteld en/of met de hand op de lijst zetten. Een rij zonder beide verdwijnt."""
    row = conn.execute("SELECT * FROM shopping WHERE filament_id = ?", (fid,)).fetchone()
    now = _now()
    new_manual = int(manual) if manual is not None else (row["manual"] if row else 0)
    if ordered is None:
        new_ordered = row["ordered_at"] if row else None
    elif ordered:
        new_ordered = row["ordered_at"] if row and row["ordered_at"] else now
    else:
        new_ordered = None
    if not new_manual and not new_ordered:
        conn.execute("DELETE FROM shopping WHERE filament_id = ?", (fid,))
        return
    conn.execute(
        "INSERT INTO shopping (filament_id, manual, ordered_at, created_at) VALUES (?, ?, ?, ?)"
        " ON CONFLICT (filament_id) DO UPDATE SET manual = excluded.manual, ordered_at = excluded.ordered_at",
        (fid, new_manual, new_ordered, row["created_at"] if row else now),
    )


def as_text(items: list[dict], when: Optional[dt.date] = None, en: bool = False) -> str:
    """Platte tekst om te delen of te kopiëren, per winkel van de laatste aankoop. en: Engels."""
    when = when or dt.date.today()
    todo = [x for x in items if not x["ordered_at"]]
    groups: dict[str, list[dict]] = {}
    for x in todo:
        groups.setdefault((x["last"] or {}).get("shop") or "", []).append(x)
    lines = [f"{'Shopping list Filament wheel' if en else 'Bestellijst Filament-wiel'} ({when.isoformat()})"]
    for shop in sorted(groups, key=lambda s: (s == "", s.lower())):
        lines.append("")
        lines.append(f"{shop}:" if shop else ("Shop unknown:" if en else "Winkel onbekend:"))
        for x in groups[shop]:
            last = x["last"]
            price = f"{last['price']:.2f}" if last else ""
            extra = (f" — last € {price}" + (f" for {last['net_weight']} g" if last["net_weight"] != 1000 else "") if en else
                     f" — laatst € {price.replace('.', ',')}" + (f" voor {last['net_weight']} g" if last["net_weight"] != 1000 else "")) if last else ""
            lines.append(f"- {x['filament_id']} {x['name']}{extra}")
    if not todo:
        lines.append("")
        lines.append("Nothing to order." if en else "Niets te bestellen.")
    return "\n".join(lines) + "\n"
