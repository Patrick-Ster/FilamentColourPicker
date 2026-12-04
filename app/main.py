"""FastAPI-app: API, statische frontend en (optioneel) basic auth."""

from __future__ import annotations

import base64
import binascii
import datetime as dt
import json
import os
import secrets
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Request, Response, status
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import db
from .colors import wheel_sort_key
from .models import Filament, FilamentIn, default_profile, normalize_id

STATIC_DIR = Path(__file__).resolve().parent / "static"

COLUMNS = (
    "id", "brand", "material", "color_name", "color_hex", "extra_colors", "finish",
    "slicer_profile", "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio",
    "pressure_advance", "retraction_length", "retraction_speed", "max_volumetric_speed",
    "dry_temp", "dry_hours", "calibrated_at", "notes", "photo", "archived",
    "created_at", "updated_at",
)


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    basic_auth_user: Optional[str] = None
    basic_auth_password: Optional[str] = None

    @property
    def db_path(self) -> Path:
        return self.data_dir / "filaments.db"

    @property
    def photos_dir(self) -> Path:
        return self.data_dir / "photos"

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            data_dir=Path(os.environ.get("DATA_DIR", "/data")),
            basic_auth_user=os.environ.get("BASIC_AUTH_USER") or None,
            basic_auth_password=os.environ.get("BASIC_AUTH_PASSWORD") or None,
        )


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def _row_values(data: FilamentIn, fid: str) -> dict:
    """Zet gevalideerde invoer om naar kolomwaarden (zonder timestamps/foto)."""
    d = data.model_dump()
    d["id"] = fid
    d["extra_colors"] = json.dumps(d["extra_colors"]) if d["extra_colors"] else None
    d["calibrated_at"] = d["calibrated_at"].isoformat() if d["calibrated_at"] else None
    d["archived"] = 1 if d["archived"] else 0
    if not d["slicer_profile"]:
        d["slicer_profile"] = default_profile(fid, d["brand"], d["material"], d["color_name"])
    return d


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        settings.photos_dir.mkdir(parents=True, exist_ok=True)
        db.migrate(settings.db_path)
        yield

    app = FastAPI(title="Filament-wiel", lifespan=lifespan)
    app.state.settings = settings

    def conn():
        return db.connection(settings.db_path)

    # ---------- basic auth ----------
    if settings.basic_auth_user and settings.basic_auth_password:
        expected_user = settings.basic_auth_user.encode()
        expected_pw = settings.basic_auth_password.encode()

        @app.middleware("http")
        async def basic_auth(request: Request, call_next):
            # /healthz blijft open zodat de Docker-healthcheck zonder wachtwoord werkt.
            if request.url.path == "/healthz":
                return await call_next(request)
            header = request.headers.get("authorization", "")
            ok = False
            if header.lower().startswith("basic "):
                try:
                    user, _, pw = base64.b64decode(header[6:]).partition(b":")
                    ok = secrets.compare_digest(user, expected_user) & secrets.compare_digest(pw, expected_pw)
                except (binascii.Error, ValueError):
                    ok = False
            if not ok:
                return Response(
                    status_code=401,
                    headers={"WWW-Authenticate": 'Basic realm="Filament-wiel", charset="UTF-8"'},
                )
            return await call_next(request)

    # ---------- helpers ----------
    def fetch(c, fid: str) -> Optional[Filament]:
        row = c.execute("SELECT * FROM filaments WHERE id = ?", (fid,)).fetchone()
        return Filament.from_row(row) if row else None

    def resolve_id(raw: str) -> str:
        fid = normalize_id(raw)
        if fid is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
        return fid

    # ---------- API ----------
    @app.get("/healthz")
    def healthz():
        with conn() as c:
            c.execute("SELECT 1").fetchone()
        return {"status": "ok"}

    @app.get("/api/filaments", response_model=list[Filament])
    def list_filaments(
        material: Optional[str] = None,
        q: Optional[str] = None,
        archived: Literal["false", "true", "all"] = "false",
        sort: Literal["id", "hue"] = "id",
    ):
        where, params = [], []
        if material:
            where.append("material = ? COLLATE NOCASE")
            params.append(material.strip())
        if archived == "false":
            where.append("archived = 0")
        elif archived == "true":
            where.append("archived = 1")
        if q and q.strip():
            # Elk woord moet ergens voorkomen; een exacte ID-match (f12 → F012) telt altijd.
            text_clauses, text_params = [], []
            for term in q.strip().split():
                text_clauses.append(
                    "(id LIKE ? OR brand LIKE ? OR material LIKE ? OR color_name LIKE ?"
                    " OR slicer_profile LIKE ? OR notes LIKE ?)"
                )
                text_params.extend([f"%{term}%"] * 6)
            clause = " AND ".join(text_clauses)
            fid = normalize_id(q)
            if fid:
                clause = f"id = ? OR ({clause})"
                text_params.insert(0, fid)
            where.append(f"({clause})")
            params.extend(text_params)
        sql = "SELECT * FROM filaments"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY id"
        with conn() as c:
            rows = [Filament.from_row(r) for r in c.execute(sql, params).fetchall()]
        if sort == "hue":
            rows.sort(key=lambda f: (wheel_sort_key(f.color_hex), f.id))
        return rows

    def _next_id(c) -> str:
        # Hoogste nummer + 1 (ook gearchiveerde tellen mee), zodat een ID van een
        # verwijderd sample niet ongemerkt opnieuw wordt uitgegeven.
        row = c.execute("SELECT MAX(CAST(substr(id, 2) AS INTEGER)) FROM filaments").fetchone()
        n = (row[0] or 0) + 1
        if n > 999:
            raise HTTPException(status.HTTP_409_CONFLICT, "Alle ID's tot F999 zijn in gebruik")
        return f"F{n:03d}"

    @app.get("/api/next-id")
    def next_id():
        with conn() as c:
            return {"id": _next_id(c)}

    @app.get("/api/filaments/{fid}", response_model=Filament)
    def get_filament(fid: str):
        fid = resolve_id(fid)
        with conn() as c:
            f = fetch(c, fid)
        if not f:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
        return f

    @app.post("/api/filaments", response_model=Filament, status_code=status.HTTP_201_CREATED)
    def create_filament(data: FilamentIn):
        with conn() as c:
            fid = data.id
            if fid is None:
                fid = _next_id(c)
            if fetch(c, fid):
                raise HTTPException(status.HTTP_409_CONFLICT, f"ID {fid} bestaat al")
            values = _row_values(data, fid)
            values["photo"] = None
            values["created_at"] = values["updated_at"] = _now()
            cols = ", ".join(COLUMNS)
            marks = ", ".join(f":{k}" for k in COLUMNS)
            c.execute(f"INSERT INTO filaments ({cols}) VALUES ({marks})", values)
            return fetch(c, fid)

    @app.put("/api/filaments/{fid}", response_model=Filament)
    def update_filament(fid: str, data: FilamentIn):
        fid = resolve_id(fid)
        new_id = data.id or fid
        with conn() as c:
            existing = fetch(c, fid)
            if not existing:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
            if new_id != fid and fetch(c, new_id):
                raise HTTPException(status.HTTP_409_CONFLICT, f"ID {new_id} bestaat al")
            values = _row_values(data, new_id)
            values["updated_at"] = _now()
            values["old_id"] = fid
            updatable = [k for k in COLUMNS if k not in ("photo", "created_at")]
            assignments = ", ".join(f"{k} = :{k}" for k in updatable)
            c.execute(f"UPDATE filaments SET {assignments} WHERE id = :old_id", values)
            return fetch(c, new_id)

    @app.delete("/api/filaments/{fid}", status_code=status.HTTP_204_NO_CONTENT)
    def delete_filament(fid: str):
        fid = resolve_id(fid)
        with conn() as c:
            existing = fetch(c, fid)
            if not existing:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
            c.execute("DELETE FROM filaments WHERE id = ?", (fid,))
        if existing.photo:
            (settings.photos_dir / Path(existing.photo).name).unlink(missing_ok=True)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ---------- frontend ----------
    index_file = STATIC_DIR / "index.html"

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(index_file)

    @app.get("/f/{fid}", include_in_schema=False)
    def deep_link(fid: str):
        # De frontend leest het ID uit de URL en selecteert het filament.
        return FileResponse(index_file)

    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    return app


app = create_app()
