"""Instellingen die je in de app wijzigt: grens voor "bijna op", standaardnozzle, droogtermijnen,
back-ups en het adres voor QR-labels.

De standaard komt uit de omgevingsvariabelen (Settings); een rij in de tabel `settings` overschrijft
die. Leegmaken (null) zet een instelling terug op de standaard.
"""

from __future__ import annotations

import datetime as dt
import json
import sqlite3
from dataclasses import dataclass, field
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import variants

KEYS = ("low_stock", "default_nozzle", "dry_days", "backup_keep", "backup_hour", "public_url", "printer")

# Printer voor het printadvies: behuizing en maximale temperaturen (zie app/advice.py).
PRINTER_DEFAULT = {"name": None, "enclosed": False, "max_nozzle": 260, "max_bed": 100}


@dataclass
class Prefs:
    low_stock: int
    default_nozzle: str
    dry_days: dict = field(default_factory=dict)
    backup_keep: int = 14
    backup_hour: int = 3
    public_url: Optional[str] = None
    printer: dict = field(default_factory=lambda: dict(PRINTER_DEFAULT))


def defaults(settings: Any) -> dict:
    return {
        "low_stock": settings.low_stock, "default_nozzle": settings.default_nozzle,
        "dry_days": dict(settings.dry_days), "backup_keep": settings.backup_keep,
        "backup_hour": settings.backup_hour, "public_url": settings.public_url,
        "printer": dict(PRINTER_DEFAULT),
    }


def stored(c: sqlite3.Connection) -> dict:
    out = {}
    for r in c.execute("SELECT key, value FROM settings ORDER BY key"):
        if r[0] in KEYS:
            try:
                out[r[0]] = json.loads(r[1])
            except ValueError:
                continue
    return out


def load(c: sqlite3.Connection, settings: Any) -> Prefs:
    values = defaults(settings)
    own = stored(c)
    for k, v in own.items():
        if k == "dry_days":
            values[k] = {**values[k], **v}  # afwijkingen per materiaal bovenop de standaardtabel
        else:
            values[k] = v
    return Prefs(**values)


def out(c: sqlite3.Connection, settings: Any) -> dict:
    p = load(c, settings)
    own = stored(c)
    return {
        "low_stock": p.low_stock, "default_nozzle": p.default_nozzle, "dry_days": p.dry_days,
        "backup_keep": p.backup_keep, "backup_hour": p.backup_hour, "public_url": p.public_url,
        "printer": p.printer, "defaults": defaults(settings), "changed": sorted(own),
    }


class PrefsIn(BaseModel):
    """Gedeeltelijk bijwerken: alleen de meegegeven velden; null = terug naar de standaard."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    low_stock: Optional[int] = Field(None, ge=0, le=10000)
    default_nozzle: Optional[str] = None
    dry_days: Optional[dict] = None
    backup_keep: Optional[int] = Field(None, ge=0, le=365)
    backup_hour: Optional[int] = Field(None, ge=0, le=23)
    public_url: Optional[str] = Field(None, max_length=200)
    printer: Optional[dict] = None

    @field_validator("default_nozzle")
    @classmethod
    def _nozzle(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None or v == "" else variants.normalize_nozzle(v)

    @field_validator("dry_days")
    @classmethod
    def _dry(cls, v: Optional[dict]) -> Optional[dict]:
        if v is None:
            return None
        if len(v) > 60:
            raise ValueError("Droogtermijnen: hooguit 60 materialen")
        table = {}
        for key, days in v.items():
            name = str(key).strip().upper()
            if not name or len(name) > 20:
                raise ValueError("Droogtermijnen: materiaalnaam van 1 tot 20 tekens")
            if isinstance(days, bool) or not isinstance(days, int) or not 0 <= days <= 3650:
                raise ValueError(f"Droogtermijn voor {name}: een heel aantal dagen van 0 tot 3650 (0 = nooit)")
            table[name] = days
        return table

    @field_validator("printer")
    @classmethod
    def _printer(cls, v: Optional[dict]) -> Optional[dict]:
        if v is None:
            return None
        from .advice import PrinterIn
        return PrinterIn(**v).model_dump()

    @field_validator("public_url")
    @classmethod
    def _url(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        if not (v.startswith("http://") or v.startswith("https://")) or len(v) < 10 or " " in v:
            raise ValueError("Adres voor QR-labels: begint met http:// of https://, bv. https://filament.voorbeeld.nl")
        return v.rstrip("/")


def save(c: sqlite3.Connection, data: dict, settings: Any) -> None:
    """`data`: alleen de meegegeven velden (model_dump(exclude_unset=True))."""
    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")
    base = defaults(settings)
    for key, value in data.items():
        if key == "dry_days" and value is not None:
            # Alleen afwijkingen van de standaard bewaren, zodat nieuwe standaardwaarden doorwerken.
            value = {k: d for k, d in value.items() if base["dry_days"].get(k) != d}
            if not value:
                value = None
        if key == "printer" and value == base["printer"]:
            value = None
        if value is None:
            c.execute("DELETE FROM settings WHERE key = ?", (key,))
        else:
            c.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)"
                " ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, json.dumps(value, ensure_ascii=False, sort_keys=True), now),
            )
