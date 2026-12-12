"""Voorraad: spools per filament.

Het restant wordt bepaald door te wegen: bruto gewicht − gewicht van de lege spool. Tussendoor kan
een verbruik in grammen worden afgetrokken (bv. het gewicht uit de slicer); de volgende weging
corrigeert eventuele afwijkingen weer.

Status: `sealed` (dicht), `open` (aangebroken), `empty` (op). Een lege spool telt niet meer mee in
de voorraad, maar blijft bewaard als historie.
"""

from __future__ import annotations

import datetime as dt
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import drying, forecast
from .drying import DryState

SpoolStatus = Literal["sealed", "open", "empty"]
StockState = Literal["unknown", "empty", "low", "ok"]
DEFAULT_LOW_STOCK = 150

# Velden die bij export/import horen (zonder id en tijdstempels van de rij zelf).
SPOOL_FIELDS = ("net_weight", "tare_weight", "remaining", "status", "weighed_at", "opened_at", "dried_at", "price", "shop", "notes")
PRICE_FIELDS = ("price", "shop")
STATUS_ORDER = {"open": 0, "sealed": 1, "empty": 2}


def parse_price(v: str) -> Any:
    """"€ 22,99", "1.234,50", "22.99" → getal; anders de tekst terug (dan faalt de validatie)."""
    t = v.replace("€", "").replace("EUR", "").replace(" ", "").strip()
    if not t:
        return None
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    try:
        return float(t)
    except ValueError:
        return v


def cost_of(spool: dict, grams: float) -> Optional[float]:
    """Kosten van `grams` filament van deze spool, of None zonder prijs."""
    price, net = spool.get("price"), spool.get("net_weight")
    if price is None or not net or grams <= 0:
        return None
    return money(price * grams / net)


def money(v: float) -> float:
    """Op centen, halverwege naar boven (zoals de browser het toont): 0,495 → 0,50."""
    return float(Decimal(repr(v)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _empty_to_none(data: Any) -> Any:
    if isinstance(data, dict):
        return {k: (None if isinstance(v, str) and v.strip() == "" else v) for k, v in data.items()}
    return data


class SpoolIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    net_weight: int = Field(default=1000, ge=1, le=10000)
    tare_weight: Optional[int] = Field(default=None, ge=0, le=3000)
    remaining: Optional[int] = Field(default=None, ge=0, le=10000)
    status: SpoolStatus = "sealed"
    opened_at: Optional[dt.date] = None
    dried_at: Optional[dt.date] = None
    price: Optional[float] = Field(default=None, ge=0, le=10000)   # betaald voor deze spool (€)
    shop: Optional[str] = Field(default=None, max_length=100)
    notes: Optional[str] = Field(default=None, max_length=1000)

    @model_validator(mode="before")
    @classmethod
    def _blank(cls, data: Any) -> Any:
        data = _empty_to_none(data)
        if isinstance(data, dict) and isinstance(data.get("price"), str):
            data["price"] = parse_price(data["price"])
        return data


class SpoolImport(SpoolIn):
    """Een spool uit een JSON-export; `weighed_at` mag mee."""

    weighed_at: Optional[str] = Field(default=None, max_length=40)


class WeighIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    gross: int = Field(ge=0, le=13000)
    tare_weight: Optional[int] = Field(default=None, ge=0, le=3000)


class UseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grams: int = Field(ge=1, le=10000)


class DriedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    date: Optional[dt.date] = None

    @model_validator(mode="before")
    @classmethod
    def _blank(cls, data: Any) -> Any:
        return _empty_to_none(data)


class LoadIn(BaseModel):
    """Spool in een printer zetten; slot voor meerkleurensystemen (AMS, ACE), anders leeg."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    printer: str = Field(min_length=1, max_length=60)
    slot: Optional[int] = Field(default=None, ge=1, le=32)


class PrintUsageIn(BaseModel):
    """Verbruik na een print, bv. vanuit Home Assistant.

    Welke spool: `uid` (gescande spool- of filamenttag), anders `printer` + `slot`. Zonder slot moet er
    precies één spool in die printer staan. `grams` mag een kommagetal zijn (wordt afgerond).
    """

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    grams: float = Field(gt=0, le=10000)
    printer: Optional[str] = Field(default=None, max_length=60)
    slot: Optional[int] = Field(default=None, ge=1, le=32)
    uid: Optional[str] = Field(default=None, max_length=80)
    job: Optional[str] = Field(default=None, max_length=200)

    @model_validator(mode="before")
    @classmethod
    def _blank(cls, data: Any) -> Any:
        data = _empty_to_none(data)
        # Home Assistant stuurt templates vaak als tekst: "12.5", "2", "none".
        if isinstance(data, dict):
            for k in ("grams", "slot"):
                v = data.get(k)
                if isinstance(v, str):
                    v = v.strip().replace(",", ".")
                    data[k] = None if v.lower() in ("none", "unknown", "unavailable", "null") else v
        return data


class Spool(BaseModel):
    id: int
    filament_id: str
    net_weight: int
    tare_weight: Optional[int] = None
    remaining: int
    status: SpoolStatus
    weighed_at: Optional[str] = None
    opened_at: Optional[str] = None
    dried_at: Optional[str] = None
    notes: Optional[str] = None
    printer: Optional[str] = None
    slot: Optional[int] = None
    price: Optional[float] = None
    shop: Optional[str] = None
    price_per_kg: Optional[float] = None
    value: Optional[float] = None   # waarde van het restant
    percent: int
    dry: DryState = Field(default_factory=DryState)
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, row: Any, material: Optional[str] = None, dry_days: Optional[dict] = None) -> "Spool":
        d = {k: v for k, v in dict(row).items() if not k.startswith("_")}
        if material is not None:
            d["dry"] = drying.state(d, material, dry_days or drying.DEFAULT_DAYS)
        d["percent"] = max(0, min(100, round(100 * d["remaining"] / d["net_weight"]))) if d["net_weight"] else 0
        if d.get("price") is not None and d["net_weight"]:
            d["price_per_kg"] = money(d["price"] * 1000 / d["net_weight"])
            d["value"] = cost_of(d, d["remaining"]) or 0.0
        return cls(**d)


class Stock(BaseModel):
    """Samenvatting per filament voor wiel en kaart."""

    state: StockState = "unknown"
    spools: int = 0      # spools die niet op zijn
    remaining: int = 0   # gram, opgeteld over die spools
    dry: int = 0         # open spools die gedroogd moeten worden
    value: Optional[float] = None  # € waarde van het restant (alleen spools met prijs); None = geen prijzen
    days_left: Optional[int] = None  # voorspelling: dagen tot op bij het huidige verbruik (forecast.py)
    per_week: Optional[int] = None   # gemiddeld verbruik in gram per week


def today() -> str:
    return dt.date.today().isoformat()


def normalize(data: SpoolIn, current: Optional[dict] = None) -> dict:
    """Kolomwaarden voor opslaan, met de afgeleide regels voor restant en status."""
    d = data.model_dump()
    for k in ("opened_at", "dried_at"):
        d[k] = d[k].isoformat() if d[k] else None
    if d["status"] == "empty":
        d["remaining"] = 0
    elif d["remaining"] is None:
        d["remaining"] = current["remaining"] if current else d["net_weight"]
    if d["status"] == "open" and not d["opened_at"]:
        d["opened_at"] = (current or {}).get("opened_at") or today()
    return d


def after_change(spool: dict, remaining: int) -> dict:
    """Status bijwerken na wegen of verbruik."""
    changes = {"remaining": max(0, remaining)}
    if changes["remaining"] == 0:
        changes["status"] = "empty"
    elif spool["status"] == "sealed" and changes["remaining"] < spool["net_weight"]:
        changes["status"] = "open"
    elif spool["status"] == "empty":
        changes["status"] = "open"
    if changes.get("status") == "open" and not spool.get("opened_at"):
        changes["opened_at"] = today()
    return changes


def stock_from(total: int, active: int, remaining: int, low: int) -> Stock:
    if not total:
        return Stock()
    if not active:
        return Stock(state="empty")
    return Stock(state="low" if remaining <= low else "ok", spools=active, remaining=remaining)


def stock_map(conn, low: int, fid: Optional[str] = None, dry_days: Optional[dict] = None) -> dict[str, Stock]:
    sql = (
        "SELECT filament_id, COUNT(*) AS total, SUM(status != 'empty') AS active,"
        " SUM(CASE WHEN status != 'empty' THEN remaining ELSE 0 END) AS rem,"
        " SUM(CASE WHEN status != 'empty' AND price IS NOT NULL AND net_weight > 0 THEN price * remaining / net_weight END) AS val"
        " FROM spools"
    )
    params: tuple = ()
    if fid:
        sql += " WHERE filament_id = ?"
        params = (fid,)
    sql += " GROUP BY filament_id"
    out = {}
    for r in conn.execute(sql, params):
        st = stock_from(r["total"], r["active"] or 0, r["rem"] or 0, low)
        if r["val"] is not None:
            st.value = money(r["val"])
        out[r["filament_id"]] = st
    for fid_, n in due_counts(conn, dry_days, fid).items():
        if fid_ in out:
            out[fid_].dry = n
    for fid_, rate in forecast.rates(conn, fid=fid).items():
        st = out.get(fid_)
        if st and st.state in ("ok", "low"):
            st.days_left, st.per_week = forecast.estimate(st.remaining, rate)
    return out


def due_spools(conn, dry_days: Optional[dict] = None, fid: Optional[str] = None) -> list[tuple[dict, str, DryState]]:
    """Open spools die gedroogd moeten worden: (spool, materiaal, toestand)."""
    sql = "SELECT s.*, f.material AS _material FROM spools s JOIN filaments f ON f.id = s.filament_id WHERE s.status = 'open'"
    params: tuple = ()
    if fid:
        sql += " AND s.filament_id = ?"
        params = (fid,)
    table = dry_days or drying.DEFAULT_DAYS
    out = []
    for r in conn.execute(sql, params):
        d = dict(r)
        st = drying.state(d, d["_material"], table)
        if st.due:
            out.append((d, d["_material"], st))
    return out


def due_counts(conn, dry_days: Optional[dict] = None, fid: Optional[str] = None) -> dict[str, int]:
    counts: dict[str, int] = {}
    for d, _, _ in due_spools(conn, dry_days, fid):
        counts[d["filament_id"]] = counts.get(d["filament_id"], 0) + 1
    return counts


def summary(spools: list[dict]) -> str:
    """Korte tekst voor de importvoorbeeldweergave: '1 spool · 460 g'."""
    if not spools:
        return "geen"
    active = [s for s in spools if s.get("status") != "empty"]
    grams = sum(s.get("remaining") or 0 for s in active)
    parts = [f"{len(spools)} spool" + ("s" if len(spools) != 1 else "")]
    if active:
        parts.append(f"{grams} g")
    if len(active) != len(spools):
        parts.append(f"{len(spools) - len(active)} op")
    return " · ".join(parts)


def last_prices(conn) -> dict[str, dict]:
    """Laatst gekochte spool met prijs per filament: {fid: {price, price_per_kg, shop, net_weight}}."""
    out: dict[str, dict] = {}
    for r in conn.execute(
        "SELECT filament_id, price, shop, net_weight FROM spools WHERE price IS NOT NULL AND net_weight > 0"
        " ORDER BY created_at, id"
    ):
        out[r["filament_id"]] = {
            "price": r["price"], "shop": r["shop"], "net_weight": r["net_weight"],
            "price_per_kg": money(r["price"] * 1000 / r["net_weight"]),
        }
    return out
