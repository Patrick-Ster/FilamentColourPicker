"""RFID/NFC-tags: koppelen aan een filament of spool, scans opzoeken en live doorgeven.

Een scan komt binnen via de telefoon (Web NFC in Chrome op Android), via een losse lezer
(ESP32 + PN532 die ``POST /api/scan`` doet) of via een link op de tag (``/t/<uid>``).
Open browsers krijgen scans van de losse lezer binnen via Server-Sent Events (``/api/events``).
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Optional

from pydantic import BaseModel, Field, field_validator, model_validator

_SEP = re.compile(r"[\s:\-]")
_UID = re.compile(r"^[0-9A-Z]{4,64}$")


def normalize_uid(raw: str) -> str:
    """'04:a2:1b:7c' / '04-A2-1B-7C' / '04a21b7c' → '04A21B7C'. ValueError bij onzin."""
    uid = _SEP.sub("", str(raw or "")).upper()
    if not _UID.match(uid):
        raise ValueError("Ongeldige tag-ID: alleen letters/cijfers, 4–64 tekens")
    return uid


def pretty_uid(uid: str) -> str:
    """'04A21B7C' → '04:A2:1B:7C' (alleen bij hex met even lengte)."""
    if re.fullmatch(r"[0-9A-F]+", uid) and len(uid) % 2 == 0:
        return ":".join(uid[i:i + 2] for i in range(0, len(uid), 2))
    return uid


_TRAY = re.compile(r"^[0-9A-F]{8,64}$")


def _tray(v: Optional[str]) -> Optional[str]:
    if v is None or v == "":
        return None
    t = _SEP.sub("", v).upper()
    if not _TRAY.match(t):
        raise ValueError("Ongeldig tray-ID")
    return t


class TagIn(BaseModel):
    uid: str
    filament_id: Optional[str] = None
    spool_id: Optional[int] = None
    tray_uid: Optional[str] = None   # Bambu: zelfde op beide tags van een spool

    @field_validator("tray_uid")
    @classmethod
    def _tray_uid(cls, v: Optional[str]) -> Optional[str]:
        return _tray(v)

    @field_validator("uid")
    @classmethod
    def _uid(cls, v: str) -> str:
        return normalize_uid(v)

    @model_validator(mode="after")
    def _one_target(self):
        if (self.filament_id is None) == (self.spool_id is None):
            raise ValueError("Koppel de tag aan een filament óf aan een spool")
        return self


class ScanIn(BaseModel):
    uid: str
    source: Optional[str] = None  # bv. "esp32-werkbank"; alleen informatief
    # Bambu-spooltag: gelezen blokken {"1": "32 hex", …}; zie app/bambu.py en docs/esp32.
    blocks: Optional[dict[str, str]] = Field(default=None, max_length=24)

    @field_validator("uid")
    @classmethod
    def _uid(cls, v: str) -> str:
        return normalize_uid(v)


class Tag(BaseModel):
    uid: str
    label: str
    filament_id: Optional[str]   # bij een spooltag: het filament van die spool
    spool_id: Optional[int]
    kind: str                    # "filament" | "spool"
    last_seen_at: Optional[str]


def resolve(conn, uid: str) -> Optional[Tag]:
    row = conn.execute(
        "SELECT t.uid, t.spool_id, t.last_seen_at, COALESCE(t.filament_id, s.filament_id) AS filament_id"
        " FROM tags t LEFT JOIN spools s ON s.id = t.spool_id WHERE t.uid = ?",
        (uid,),
    ).fetchone()
    return from_row(row) if row else None


def from_row(row) -> Tag:
    return Tag(
        uid=row["uid"],
        label=pretty_uid(row["uid"]),
        filament_id=row["filament_id"],
        spool_id=row["spool_id"],
        kind="spool" if row["spool_id"] is not None else "filament",
        last_seen_at=row["last_seen_at"],
    )


def for_filament(conn, fid: str) -> list[Tag]:
    rows = conn.execute(
        "SELECT t.uid, t.spool_id, t.last_seen_at, COALESCE(t.filament_id, s.filament_id) AS filament_id"
        " FROM tags t LEFT JOIN spools s ON s.id = t.spool_id"
        " WHERE t.filament_id = ? OR s.filament_id = ? ORDER BY t.spool_id IS NOT NULL, t.created_at",
        (fid, fid),
    ).fetchall()
    return [from_row(r) for r in rows]


class Hub:
    """Verdeelt scan-gebeurtenissen over alle open browsers (één proces, zoals in de container)."""

    def __init__(self) -> None:
        self._queues: set[asyncio.Queue] = set()

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=50)
        self._queues.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self._queues.discard(q)

    @property
    def listeners(self) -> int:
        return len(self._queues)

    def publish(self, event: dict) -> None:
        data = json.dumps(event)
        for q in list(self._queues):
            try:
                q.put_nowait(data)
            except asyncio.QueueFull:  # browser hangt: oudste weggooien
                q.get_nowait()
                q.put_nowait(data)
