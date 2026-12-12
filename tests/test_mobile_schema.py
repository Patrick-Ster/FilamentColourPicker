"""Het schema van de server, als momentopname voor de app (mobile/shared).

De app past dezelfde migrations/*.sql toe en vergelijkt het resultaat met dit bestand
(MigratorTest in mobile/shared). Verandert een migratie, dan faalt deze test tot het bestand is
bijgewerkt:  UPDATE_SCHEMA=1 python -m pytest tests/test_mobile_schema.py
"""

import json
import os
import sqlite3
from pathlib import Path

from app import db

SNAPSHOT = Path(__file__).resolve().parent.parent / "mobile/shared/src/jvmTest/resources/server-schema.json"


def server_schema(tmp_path: Path) -> list:
    path = tmp_path / "schema.db"
    db.migrate(path)
    with sqlite3.connect(path) as conn:
        rows = conn.execute(
            "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
        ).fetchall()
        version = conn.execute("SELECT MAX(version) FROM schema_version").fetchone()[0]
    return {"version": version, "objects": [list(r) for r in rows]}


def test_snapshot_matches_migrations(tmp_path):
    current = server_schema(tmp_path)
    text = json.dumps(current, indent=1, ensure_ascii=False) + "\n"
    if os.environ.get("UPDATE_SCHEMA"):
        SNAPSHOT.write_text(text, encoding="utf-8")
    assert SNAPSHOT.exists(), "Momentopname ontbreekt: draai met UPDATE_SCHEMA=1"
    assert SNAPSHOT.read_text(encoding="utf-8") == text, "Schema veranderd: draai met UPDATE_SCHEMA=1 en controleer de app (mobile/shared)"
