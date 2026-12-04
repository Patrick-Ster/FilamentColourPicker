"""SQLite-verbinding en schemamigraties.

Migraties zijn genummerde SQL-bestanden in ``migrations/`` (``001_init.sql``,
``002_...sql``). De tabel ``schema_version`` houdt bij welke al zijn toegepast;
bij het opstarten worden de ontbrekende in volgorde uitgevoerd.
"""

from __future__ import annotations

import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
_MIGRATION_RE = re.compile(r"^(\d+)_.*\.sql$")


def connect(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


@contextmanager
def connection(db_path: Path) -> Iterator[sqlite3.Connection]:
    conn = connect(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _migration_files(migrations_dir: Path) -> list[tuple[int, Path]]:
    found: list[tuple[int, Path]] = []
    for path in migrations_dir.iterdir():
        m = _MIGRATION_RE.match(path.name)
        if m:
            found.append((int(m.group(1)), path))
    found.sort()
    versions = [v for v, _ in found]
    if len(versions) != len(set(versions)):
        raise RuntimeError(f"Dubbel migratienummer in {migrations_dir}")
    return found


def current_version(conn: sqlite3.Connection) -> int:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_version ("
        " version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))"
    )
    row = conn.execute("SELECT MAX(version) FROM schema_version").fetchone()
    return row[0] or 0


def migrate(db_path: Path, migrations_dir: Path = MIGRATIONS_DIR) -> int:
    """Voer ontbrekende migraties uit. Geeft de schemaversie na afloop terug."""
    conn = sqlite3.connect(db_path, isolation_level=None)
    try:
        version = current_version(conn)
        for number, path in _migration_files(migrations_dir):
            if number <= version:
                continue
            sql = path.read_text(encoding="utf-8")
            # Eén transactie per migratie: half toegepaste migraties bestaan niet.
            conn.execute("BEGIN")
            try:
                for statement in _split_sql(sql):
                    conn.execute(statement)
                conn.execute("INSERT INTO schema_version (version) VALUES (?)", (number,))
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            version = number
        return version
    finally:
        conn.close()


def _split_sql(sql: str) -> list[str]:
    """Splits een script op statements (executescript zou zelf committen)."""
    statements: list[str] = []
    buffer = ""
    for line in sql.splitlines(keepends=True):
        if line.strip().startswith("--"):
            continue
        buffer += line
        if sqlite3.complete_statement(buffer):
            if buffer.strip():
                statements.append(buffer.strip())
            buffer = ""
    if buffer.strip():
        statements.append(buffer.strip())
    return statements
