"""Back-ups: zip met database, foto's en manifest; automatisch, handmatig en terugzetten.

Een back-up is ``filament-wiel-JJJJMMDD-UUMMSS-<soort>.zip`` met:
- ``filaments.db``: consistente kopie via de SQLite-backup-API (ook terwijl de app schrijft);
- ``photos/F012-xxxxxxxx.jpg``: alle foto's;
- ``manifest.json``: versie, schemaversie, tijdstip, soort, aantallen en een vingerafdruk.

Soorten: ``auto`` (dagelijks; de nieuwste N blijven bewaard), ``handmatig`` (blijft tot je hem
verwijdert), ``voor-terugzetten`` en ``voor-import`` (veiligheidskopie, de nieuwste 5 blijven).
Een automatische back-up wordt overgeslagen als er sinds de vorige back-up niets veranderd is.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
import sqlite3
import tempfile
import threading
import zipfile
from pathlib import Path
from typing import Optional

from . import __version__, db, photos

NAME_RE = re.compile(r"^filament-wiel-(\d{8}-\d{6})(?:-(\d+))?-(auto|handmatig|voor-terugzetten|voor-import)\.zip$")
KINDS = ("auto", "handmatig", "voor-terugzetten", "voor-import")
KEEP_SAFETY = 5
STATUS_FILE = "status.json"
MAX_UNPACKED = 4 * 1024**3  # grens tegen zip-bommen bij terugzetten
MAX_UPLOAD = 2 * 1024**3

_lock = threading.Lock()


class BackupError(ValueError):
    pass


# ---------- maken ----------
def _copy_db(db_path: Path, dest: Path) -> None:
    src = sqlite3.connect(db_path, timeout=30)
    try:
        out = sqlite3.connect(dest)
        try:
            src.backup(out)
            # Kopie zonder WAL: één los bestand dat overal te openen is.
            out.execute("PRAGMA journal_mode = DELETE")
        finally:
            out.close()
    finally:
        src.close()


def _photo_files(photos_dir: Path) -> list[Path]:
    if not photos_dir.is_dir():
        return []
    return sorted(p for p in photos_dir.iterdir() if p.is_file() and photos.NAME_RE.match(p.name))


def _counts(db_file: Path) -> dict:
    c = sqlite3.connect(db_file)
    try:
        out = {}
        for table in ("filaments", "spools", "usage", "jobs"):
            try:
                out[table] = c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            except sqlite3.Error:
                pass
        out["schema"] = db.current_version(c)
        return out
    finally:
        c.close()


def _fingerprint(db_file: Path, files: list[Path]) -> str:
    """Verandert als de inhoud van de database of de set foto's verandert."""
    h = hashlib.sha256()
    c = sqlite3.connect(db_file)
    try:
        # Inhoud, niet de bytes: hetzelfde gegevensbestand kan andere pagina-indeling hebben.
        for line in c.iterdump():
            h.update(line.encode())
    finally:
        c.close()
    for p in files:
        h.update(f"{p.name}:{p.stat().st_size}".encode())
    return h.hexdigest()


def _new_name(dest_dir: Path, kind: str, now: dt.datetime) -> str:
    stamp = now.strftime("%Y%m%d-%H%M%S")
    # Volgnummer uniek per seconde, over alle soorten heen: anders sorteren twee back-ups uit dezelfde
    # seconde (bv. "voor-import" en "handmatig") willekeurig.
    taken = {int(m.group(2) or 1) for p in dest_dir.glob(f"filament-wiel-{stamp}-*.zip")
             if (m := NAME_RE.match(p.name)) and m.group(1) == stamp}
    if not taken:
        return f"filament-wiel-{stamp}-{kind}.zip"
    return f"filament-wiel-{stamp}-{max(taken) + 1}-{kind}.zip"


def create(db_path: Path, photos_dir: Path, dest_dir: Path, kind: str = "handmatig",
           skip_unchanged: bool = False, keep_auto: int = 14) -> Optional[dict]:
    """Maak een back-up. Met ``skip_unchanged``: None als er niets veranderd is sinds de vorige."""
    if kind not in KINDS:
        raise ValueError(kind)
    with _lock:
        dest_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest_dir, prefix=".tmp-") as tmp:
            tmp_db = Path(tmp) / "filaments.db"
            _copy_db(db_path, tmp_db)
            files = _photo_files(photos_dir)
            fp = _fingerprint(tmp_db, files)
            if skip_unchanged:
                latest = next(iter(list_backups(dest_dir)), None)
                if latest and latest.get("fingerprint") == fp:
                    return None
            now = dt.datetime.now().astimezone()
            manifest = {
                "app": "filament-wiel", "version": __version__, "kind": kind,
                "created_at": now.isoformat(timespec="seconds"),
                "counts": {**_counts(tmp_db), "photos": len(files)},
                "fingerprint": fp,
            }
            name = _new_name(dest_dir, kind, now)
            part = Path(tmp) / name
            with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
                z.write(tmp_db, "filaments.db")
                for p in files:  # JPEG comprimeert niet verder
                    z.write(p, f"photos/{p.name}", compress_type=zipfile.ZIP_STORED)
            os.replace(part, dest_dir / name)  # pas zichtbaar als hij compleet is
        prune(dest_dir, keep_auto)
        return describe(dest_dir / name)


# ---------- lijst / opruimen ----------
def describe(path: Path) -> dict:
    m = NAME_RE.match(path.name)
    info = {"name": path.name, "kind": m.group(3) if m else None, "size": path.stat().st_size}
    try:
        with zipfile.ZipFile(path) as z:
            manifest = json.loads(z.read("manifest.json"))
        info.update(created_at=manifest.get("created_at"), version=manifest.get("version"),
                    counts=manifest.get("counts", {}), fingerprint=manifest.get("fingerprint"))
    except (zipfile.BadZipFile, KeyError, ValueError, OSError):
        stamp = dt.datetime.strptime(m.group(1), "%Y%m%d-%H%M%S") if m else None
        info.update(created_at=stamp.isoformat() if stamp else None, version=None, counts={},
                    fingerprint=None, damaged=True)
    return info


def list_backups(dest_dir: Path) -> list[dict]:
    """Nieuwste eerst."""
    try:
        paths = [p for p in dest_dir.iterdir() if p.is_file() and NAME_RE.match(p.name)]
    except OSError:  # map bestaat (nog) niet of is niet leesbaar
        return []
    paths.sort(key=lambda p: (NAME_RE.match(p.name).group(1), int(NAME_RE.match(p.name).group(2) or 1)), reverse=True)
    return [describe(p) for p in paths]


def prune(dest_dir: Path, keep_auto: int = 14) -> list[str]:
    """Ruim oude automatische en veiligheidskopieën op; handmatige blijven staan."""
    keep = {"auto": keep_auto, "voor-terugzetten": KEEP_SAFETY, "voor-import": KEEP_SAFETY}
    removed, seen = [], {}
    for b in list_backups(dest_dir):
        kind = b["kind"]
        if kind not in keep:
            continue
        seen[kind] = seen.get(kind, 0) + 1
        if seen[kind] > max(keep[kind], 1):
            (dest_dir / b["name"]).unlink(missing_ok=True)
            removed.append(b["name"])
    return removed


def path_for(dest_dir: Path, name: str) -> Path:
    if not NAME_RE.match(name):
        raise BackupError("Ongeldige naam")
    path = dest_dir / name
    if not path.is_file():
        raise FileNotFoundError(name)
    return path


# ---------- status van de automatische back-up ----------
# Ook in het geheugen: is de map niet schrijfbaar, dan moet de fout toch zichtbaar worden.
_memory: dict[str, dict] = {}


def read_status(dest_dir: Path) -> dict:
    if str(dest_dir) in _memory:
        return dict(_memory[str(dest_dir)])
    try:
        return json.loads((dest_dir / STATUS_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def write_status(dest_dir: Path, **status) -> None:
    _memory[str(dest_dir)] = status
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        tmp = dest_dir / (STATUS_FILE + ".tmp")
        tmp.write_text(json.dumps(status, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, dest_dir / STATUS_FILE)
    except OSError:
        pass  # staat in het geheugen; de fout zelf zit al in status["error"]


def run_auto(db_path: Path, photos_dir: Path, dest_dir: Path, keep: int = 14) -> dict:
    """Eén automatische ronde; schrijft het resultaat in status.json en geeft dat terug."""
    at = dt.datetime.now().astimezone().isoformat(timespec="seconds")
    try:
        made = create(db_path, photos_dir, dest_dir, "auto", skip_unchanged=True, keep_auto=keep)
    except Exception as exc:  # noqa: BLE001 - elke fout moet zichtbaar worden in de app
        status = {"at": at, "result": "error", "error": f"{type(exc).__name__}: {exc}"}
    else:
        status = {"at": at, "result": "created" if made else "unchanged", "name": made["name"] if made else None}
    write_status(dest_dir, **status)
    return status


def problem(dest_dir: Path, enabled: bool, now: Optional[dt.datetime] = None) -> Optional[str]:
    """Korte waarschuwing voor de app, of None als alles in orde is."""
    if not enabled:
        return None
    status = read_status(dest_dir)
    if status.get("result") == "error":
        return f"Automatische back-up mislukt: {status.get('error')}"
    at = status.get("at")
    if not at:
        return None  # nog nooit gedraaid (net geïnstalleerd): de eerste ronde volgt vanzelf
    now = now or dt.datetime.now().astimezone()
    try:
        age = now - dt.datetime.fromisoformat(at)
    except ValueError:
        return None
    if age > dt.timedelta(hours=50):
        return f"Automatische back-up liep al {age.days} dagen niet"
    return None


def next_run(now: dt.datetime, hour: int) -> dt.datetime:
    run = now.replace(hour=hour, minute=0, second=0, microsecond=0)
    return run if run > now else run + dt.timedelta(days=1)


def due(dest_dir: Path, now: Optional[dt.datetime] = None) -> bool:
    """Inhaalronde bij opstarten: als de laatste ronde langer dan 24 uur geleden is (of nooit)."""
    at = read_status(dest_dir).get("at")
    if not at:
        return True
    now = now or dt.datetime.now().astimezone()
    try:
        return now - dt.datetime.fromisoformat(at) > dt.timedelta(hours=24)
    except ValueError:
        return True


# ---------- terugzetten ----------
def _check_zip(z: zipfile.ZipFile) -> tuple[list[zipfile.ZipInfo], dict]:
    names = {i.filename: i for i in z.infolist()}
    if "filaments.db" not in names:
        raise BackupError("Geen back-up van Filament-wiel (filaments.db ontbreekt)")
    if sum(i.file_size for i in z.infolist()) > MAX_UNPACKED:
        raise BackupError("Back-up is uitgepakt te groot")
    try:
        manifest = json.loads(z.read("manifest.json")) if "manifest.json" in names else {}
    except ValueError:
        manifest = {}
    # Alleen foto's met een geldige naam; alle andere paden (../, mappen) worden genegeerd.
    pics = [i for n, i in names.items()
            if n.startswith("photos/") and n.count("/") == 1 and photos.NAME_RE.match(n[7:])]
    return pics, manifest


def _check_db(path: Path, max_schema: int) -> dict:
    try:
        c = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            if c.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise BackupError("Database in de back-up is beschadigd")
            tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if not {"filaments", "schema_version"} <= tables:
                raise BackupError("Geen database van Filament-wiel")
            schema = c.execute("SELECT MAX(version) FROM schema_version").fetchone()[0] or 0
        finally:
            c.close()
    except sqlite3.DatabaseError as exc:
        raise BackupError(f"Database in de back-up is niet te openen: {exc}") from None
    if schema > max_schema:
        raise BackupError(f"Back-up komt uit een nieuwere versie van de app (schema {schema}); werk de app eerst bij")
    return {"schema": schema}


def max_schema() -> int:
    return max(n for n, _ in db._migration_files(db.MIGRATIONS_DIR))


def restore(zip_path: Path, db_path: Path, photos_dir: Path, dest_dir: Path, keep_auto: int = 14) -> dict:
    """Zet een back-up terug. Maakt eerst een veiligheidskopie van de huidige gegevens."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    try:
        z = zipfile.ZipFile(zip_path)
    except (zipfile.BadZipFile, OSError):
        raise BackupError("Geen geldig zipbestand") from None
    with z, tempfile.TemporaryDirectory(dir=dest_dir, prefix=".restore-") as tmp:
        pics, manifest = _check_zip(z)
        tmp_db = Path(tmp) / "filaments.db"
        with z.open("filaments.db") as src, open(tmp_db, "wb") as out:
            while chunk := src.read(1024 * 1024):
                out.write(chunk)
        _check_db(tmp_db, max_schema())
        safety = create(db_path, photos_dir, dest_dir, "voor-terugzetten", keep_auto=keep_auto)
        with _lock:
            # Inhoud overzetten via de backup-API: veilig terwijl de app de database open heeft.
            src = sqlite3.connect(tmp_db)
            dst = sqlite3.connect(db_path, timeout=30)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            schema = db.migrate(db_path)
            photos_dir.mkdir(parents=True, exist_ok=True)
            keep = set()
            for info in pics:
                name = info.filename[7:]
                keep.add(name)
                target = photos_dir / name
                part = photos_dir / f".{name}.part"
                with z.open(info) as src_f, open(part, "wb") as out:
                    while chunk := src_f.read(1024 * 1024):
                        out.write(chunk)
                os.replace(part, target)
            for p in _photo_files(photos_dir):
                if p.name not in keep:
                    p.unlink(missing_ok=True)
        counts = _counts(db_path)
    return {"safety": safety["name"] if safety else None, "from": manifest.get("created_at"),
            "version": manifest.get("version"), "schema": schema, "counts": {**counts, "photos": len(pics)}}
