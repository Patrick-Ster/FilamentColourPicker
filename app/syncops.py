"""Synchronisatie met de app op de telefoon.

De server is de ene database. De telefoon houdt een kopie bij om offline te kunnen werken
(`GET /api/sync/snapshot`) en stuurt wat er offline is gewijzigd later als gewone API-aanroepen.

Elke nagestuurde wijziging heeft een eigen nummer in de header ``X-Op-Id``. Valt de verbinding weg
nadat de server de wijziging al heeft uitgevoerd, dan stuurt de telefoon hem opnieuw; de server
herkent het nummer en geeft het eerder bewaarde antwoord terug in plaats van het nog eens te doen.
Die antwoorden staan in een los bestand (``sync-ops.db``), niet in de database van de filamenten,
zodat ze niet in back-ups en kopieën terechtkomen.
"""

from __future__ import annotations

import re
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

OP_ID_RE = re.compile(r"^[A-Za-z0-9:_-]{8,100}$")
KEEP_DAYS = 30
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}


class OpStore:
    """Antwoorden op nagestuurde wijzigingen, per X-Op-Id."""

    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()   # één nagestuurde wijziging tegelijk: zo nooit twee keer dezelfde

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.path, timeout=10)
        c.execute("CREATE TABLE IF NOT EXISTS ops (op_id TEXT PRIMARY KEY, status INTEGER NOT NULL,"
                  " media_type TEXT, body BLOB NOT NULL, at TEXT NOT NULL)")
        return c

    def get(self, op_id: str) -> Optional[tuple[int, Optional[str], bytes]]:
        c = self._conn()
        try:
            row = c.execute("SELECT status, media_type, body FROM ops WHERE op_id = ?", (op_id,)).fetchone()
            return (row[0], row[1], bytes(row[2])) if row else None
        finally:
            c.close()

    def put(self, op_id: str, status: int, media_type: Optional[str], body: bytes) -> None:
        now = datetime.now(timezone.utc)
        c = self._conn()
        try:
            with c:
                c.execute("INSERT OR REPLACE INTO ops (op_id, status, media_type, body, at) VALUES (?, ?, ?, ?, ?)",
                          (op_id, status, media_type, body, now.isoformat(timespec="seconds")))
                c.execute("DELETE FROM ops WHERE at < ?", ((now - timedelta(days=KEEP_DAYS)).isoformat(timespec="seconds"),))
        finally:
            c.close()


def snapshot(db_path: Path, dest: Path) -> int:
    """Kopie van de database in één los bestand (zonder WAL). Geeft de schemaversie terug."""
    src = sqlite3.connect(db_path, timeout=30)
    try:
        out = sqlite3.connect(dest)
        try:
            src.backup(out)
            out.execute("PRAGMA journal_mode = DELETE")
            return out.execute("SELECT MAX(version) FROM schema_version").fetchone()[0] or 0
        finally:
            out.close()
    finally:
        src.close()
