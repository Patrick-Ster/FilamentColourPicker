"""FastAPI-app: API, statische frontend en login voor toegang van buitenaf."""

from __future__ import annotations

import asyncio
import datetime as dt
import hmac
import html
import json
import logging
import os
import posixpath
import re
import tempfile
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Optional
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import __version__, advice, auth, backup, bambu, db, drying, history, jobs, labels, photos, prefs, shopping, spools, stats, syncops, tags, today, transfer, variants
from . import slicer as slicer_mod
from .colors import color_distance, match_label, normalize_hex, wheel_sort_key
from .models import Filament, FilamentIn, default_profile, normalize_id
from .spools import DriedIn, LoadIn, PrintUsageIn, Spool, SpoolIn, UseIn, WeighIn

STATIC_DIR = Path(__file__).resolve().parent / "static"
LOGIN_TEMPLATE = Path(__file__).resolve().parent / "templates" / "login.html"
EXAMPLE_CSV = Path(__file__).resolve().parent.parent / "seed" / "example.csv"
# Bouwtijdstip, geschreven door de Dockerfile. Ontbreekt bij draaien vanuit een checkout.
BUILD_FILE = Path(__file__).resolve().parent / "BUILD"
PUBLIC_PATHS = {"/healthz", "/login", "/static/manifest.webmanifest", "/favicon.ico"}
PUBLIC_PREFIXES = ("/static/icons/", "/static/fonts/")
# Paden die een apparaat (RFID-lezer, Home Assistant) van buitenaf met SCANNER_TOKEN mag aanroepen.
DEVICE_PATHS = {"/api/scan", "/api/usage", "/api/jobs", "/api/jobs/start", "/api/jobs/finish"}
log = logging.getLogger("filament-wiel")
SlicerName = Literal["orca", "bambu", "anycubic"]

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
    auth_mode: str = "external"
    auth_username: Optional[str] = None
    auth_password: Optional[str] = None
    session_days: int = 30
    low_stock: int = spools.DEFAULT_LOW_STOCK
    # Geheim voor een losse RFID-lezer (ESP32) die van buiten het thuisnetwerk scans stuurt.
    # In het thuisnetwerk is het niet nodig (daar is ook geen login nodig).
    scanner_token: Optional[str] = None
    # Nozzle waarvoor de waarden op het filament zelf gelden; andere nozzles zijn varianten.
    default_nozzle: str = variants.DEFAULT_NOZZLE
    # Dagen dat een open spool mag liggen voordat hij gedroogd moet worden, per filamenttype.
    dry_days: dict = field(default_factory=lambda: dict(drying.DEFAULT_DAYS))
    # Back-ups: map (standaard <data>/backups), aantal automatische (0 = automatisch uit),
    # uur van de dag (lokale tijd) en wachttijd na opstarten voor een inhaalronde.
    backup_dir: Optional[Path] = None
    backup_keep: int = 14
    backup_hour: int = 3
    backup_delay: float = 60.0
    # Adres van de app zoals je hem van buitenaf opent (bv. het cloudflared-adres): voor QR-labels.
    public_url: Optional[str] = None

    @property
    def backups(self) -> Path:
        return self.backup_dir or self.data_dir / "backups"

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
            auth_mode=(os.environ.get("AUTH_MODE") or "external").strip().lower(),
            auth_username=os.environ.get("AUTH_USERNAME") or None,
            auth_password=os.environ.get("AUTH_PASSWORD") or None,
            session_days=int(os.environ.get("SESSION_DAYS") or 30),
            low_stock=int(os.environ.get("LOW_STOCK_GRAMS") or spools.DEFAULT_LOW_STOCK),
            scanner_token=os.environ.get("SCANNER_TOKEN") or None,
            default_nozzle=variants.normalize_nozzle(os.environ.get("DEFAULT_NOZZLE") or variants.DEFAULT_NOZZLE),
            dry_days=drying.parse_days(os.environ.get("DRY_DAYS")),
            backup_dir=Path(os.environ["BACKUP_DIR"]) if os.environ.get("BACKUP_DIR") else None,
            backup_keep=max(0, int(os.environ.get("BACKUP_KEEP") or 14)),
            backup_hour=min(23, max(0, int(os.environ.get("BACKUP_HOUR") or 3))),
            public_url=os.environ.get("PUBLIC_URL") or None,
        )


def build_info() -> Optional[str]:
    try:
        return BUILD_FILE.read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


def asset_token(build: Optional[str]) -> str:
    """Wisselt bij elke nieuwe versie/build: maakt de adressen van JS/CSS uniek per versie."""
    if build:
        raw = f"{__version__}-{build}"
    else:  # ontwikkeling zonder Docker: verandert zodra een frontendbestand verandert
        stamp = max((f.stat().st_mtime_ns for f in STATIC_DIR.rglob("*") if f.is_file()), default=0)
        raw = f"{__version__}-{stamp}"
    return "".join(ch if ch.isalnum() or ch in ".-" else "-" for ch in raw)


def render_index(build: Optional[str]) -> str:
    """index.html met versie en cache-busting.

    De browser mag JS/CSS van een oude versie niet hergebruiken: stylesheet en app.js krijgen
    `?v=<versie>`, en een import map geeft ook de modules die app.js importeert (wheel.js, …) dat
    achtervoegsel. De versieregel staat er al in, zodat hij ook zonder JavaScript zichtbaar is.
    """
    v = asset_token(build)
    page = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    modules = sorted(p.name for p in STATIC_DIR.glob("*.js"))
    importmap = json.dumps({"imports": {f"/static/{m}": f"/static/{m}?v={v}" for m in modules}})
    page = page.replace('href="/static/style.css"', f'href="/static/style.css?v={v}"')
    # iconen: zowel in de HTML als (via icons.js) in de JavaScript-modules
    page = page.replace("/static/icons.svg#", f"/static/icons.svg?v={v}#")
    page = page.replace("<head>", f'<head>\n  <meta name="asset-version" content="{v}">', 1)
    page = page.replace(
        '<script type="module" src="/static/app.js"></script>',
        f'<script type="importmap">{importmap}</script>\n  <script type="module" src="/static/app.js?v={v}"></script>',
    )
    label = f"Filament-wiel v{__version__}" + (f" · build {build}" if build else "")
    page = page.replace(
        '<span id="version"></span>',
        f'<span id="version" data-version="{html.escape(__version__)}" data-build="{html.escape(build or "")}">{html.escape(label)}</span>',
    )
    return page


def render_sw(build: Optional[str]) -> str:
    """Service worker met versie en de lijst bestanden die vooraf in de cache gaan."""
    v = asset_token(build)
    files = ["/", "/static/manifest.webmanifest", f"/static/style.css?v={v}", f"/static/icons.svg?v={v}"]
    files += [f"/static/{p.name}?v={v}" for p in sorted(STATIC_DIR.glob("*.js"))]
    files += [f"/static/fonts/{p.name}" for p in sorted((STATIC_DIR / "fonts").glob("*.woff2"))]
    files += ["/static/icons/icon-192.png", "/static/icons/favicon.png"]
    src = (Path(__file__).resolve().parent / "sw.js").read_text(encoding="utf-8")
    return src.replace("__VERSION__", v).replace("__PRECACHE__", json.dumps(files))


def _same_device(a: Path, b: Path) -> bool:
    """Staan twee mappen op hetzelfde bestandssysteem (dezelfde schijf)?"""
    try:
        return (a if a.exists() else a.parent).stat().st_dev == b.stat().st_dev
    except OSError:
        return False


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
        app.state.auth = auth.AuthConfig(
            mode=settings.auth_mode,
            username=settings.auth_username,
            password=settings.auth_password,
            session_days=settings.session_days,
            secret=auth.load_secret(settings.data_dir),
        )
        if settings.auth_mode != "off" and not app.state.auth.configured:
            log.warning("AUTH_USERNAME/AUTH_PASSWORD niet gezet: toegang van buitenaf wordt geweigerd.")
        task = asyncio.create_task(backup_loop())
        try:
            yield
        finally:
            if task:
                task.cancel()

    if settings.auth_mode not in ("external", "always", "off"):
        raise ValueError(f"AUTH_MODE moet external, always of off zijn, niet {settings.auth_mode!r}")
    app = FastAPI(title="Filament-wiel", version=__version__, lifespan=lifespan)
    build = build_info()
    app.state.settings = settings
    limiter = auth.FailureLimiter()

    def conn():
        return db.connection(settings.db_path)

    def pref() -> prefs.Prefs:
        """Instellingen zoals ze nu gelden: omgevingsvariabelen, aangepast via Meer → Instellingen."""
        with conn() as c:
            return prefs.load(c, settings)

    hub = tags.Hub()
    app.state.hub = hub

    def auto_backup() -> dict:
        if pref().backup_keep <= 0:
            return {"result": "off"}
        res = backup.run_auto(settings.db_path, settings.photos_dir, settings.backups, pref().backup_keep)
        if res["result"] == "error":
            log.error("Automatische back-up mislukt: %s", res["error"])
        else:
            log.info("Automatische back-up: %s %s", res["result"], res.get("name") or "")
        return res

    async def backup_loop():
        """Elke dag op BACKUP_HOUR; na opstarten een inhaalronde als de vorige >24 uur geleden is."""
        try:
            await asyncio.sleep(settings.backup_delay)
            if backup.due(settings.backups):
                await asyncio.to_thread(auto_backup)
            while True:
                now = dt.datetime.now().astimezone()
                await asyncio.sleep((backup.next_run(now, pref().backup_hour) - now).total_seconds())
                try:
                    await asyncio.to_thread(auto_backup)
                except Exception:  # noqa: BLE001 - de lus mag nooit stoppen
                    log.exception("Automatische back-up: onverwachte fout")
        except asyncio.CancelledError:
            pass
        except Exception:  # noqa: BLE001
            log.exception("Back-uplus gestopt")

    def scanner_ok(request: Request) -> bool:
        token = settings.scanner_token
        given = request.headers.get("x-scanner-token", "")
        return bool(token) and hmac.compare_digest(given.encode(), token.encode())

    # ---------- nagestuurde wijzigingen van de telefoon ----------
    # Vóór require_login gedefinieerd, dus binnen die controle: alleen ingelogde aanroepen komen hier.
    ops = syncops.OpStore(settings.data_dir / "sync-ops.db")

    @app.middleware("http")
    async def once_per_op_id(request: Request, call_next):
        op_id = request.headers.get("x-op-id")
        if not op_id or request.method not in syncops.MUTATING:
            return await call_next(request)
        if not syncops.OP_ID_RE.match(op_id):
            return JSONResponse({"detail": "Ongeldige X-Op-Id"}, status_code=400)
        await asyncio.to_thread(ops.lock.acquire)
        try:
            done = await asyncio.to_thread(ops.get, op_id)
            if done:
                return Response(done[2], status_code=done[0], media_type=done[1], headers={"X-Op-Replayed": "1"})
            response = await call_next(request)
            body = b"".join([chunk async for chunk in response.body_iterator])
            if response.status_code < 500:
                await asyncio.to_thread(ops.put, op_id, response.status_code, response.headers.get("content-type"), body)
            headers = {k: v for k, v in response.headers.items() if k.lower() != "content-length"}
            return Response(body, status_code=response.status_code, headers=headers)
        finally:
            ops.lock.release()

    # ---------- login ----------
    def wants_json(request: Request) -> bool:
        return request.url.path.startswith(("/api/", "/photos/"))

    @app.middleware("http")
    async def require_login(request: Request, call_next):
        cfg: auth.AuthConfig = request.app.state.auth
        request.state.user = None
        # Normaliseren zodat /static/icons/..%2Fapp.js niet als openbaar pad telt.
        path = posixpath.normpath(request.url.path)
        if path in PUBLIC_PATHS or path.startswith(PUBLIC_PREFIXES) or not auth.login_required(cfg, request):
            return await call_next(request)
        if path in DEVICE_PATHS and scanner_ok(request):
            return await call_next(request)
        if not cfg.configured:
            msg = "Toegang van buitenaf staat uit: stel AUTH_USERNAME en AUTH_PASSWORD in."
            if wants_json(request):
                return JSONResponse({"detail": msg}, status_code=403)
            return HTMLResponse(f"<!DOCTYPE html><meta charset=utf-8><title>Geen toegang</title><p>{msg}</p>", status_code=403)
        user = auth.read_session(cfg, request.cookies.get(auth.COOKIE_NAME))
        if user:
            request.state.user = user
            return await call_next(request)
        if wants_json(request):
            return JSONResponse({"detail": "Niet ingelogd"}, status_code=401)
        target = request.url.path + (f"?{request.url.query}" if request.url.query else "")
        return RedirectResponse(f"/login?next={quote(target)}", status_code=303)

    @app.middleware("http")
    async def no_stale_frontend(request: Request, call_next):
        # Zonder Cache-Control raden browsers zelf hoe lang ze app.js/style.css mogen hergebruiken,
        # waardoor ze na een update nog de oude frontend tonen. "no-cache" = elke keer even
        # controleren (ETag → 304), dus na een update meteen de nieuwe bestanden.
        response = await call_next(request)
        path = request.url.path
        if (path == "/" or path.startswith(("/static/", "/f/"))) and "cache-control" not in response.headers:
            response.headers["Cache-Control"] = "no-cache"
        return response

    def login_page(next_path: str, error: str = "", code: int = 200) -> HTMLResponse:
        page = LOGIN_TEMPLATE.read_text(encoding="utf-8")
        page = page.replace("{{error}}", html.escape(error)).replace("{{next}}", html.escape(next_path))
        return HTMLResponse(page, status_code=code, headers={"Cache-Control": "no-store"})

    @app.get("/login", include_in_schema=False)
    def login_form(request: Request, next: Optional[str] = None):
        next_path = auth.safe_next(next)
        cfg: auth.AuthConfig = request.app.state.auth
        if not auth.login_required(cfg, request) or auth.read_session(cfg, request.cookies.get(auth.COOKIE_NAME)):
            return RedirectResponse(next_path, status_code=303)
        return login_page(next_path)

    @app.post("/login", include_in_schema=False)
    def login_submit(
        request: Request,
        username: str = Form(""),
        password: str = Form(""),
        remember: Optional[str] = Form(None),
        next: Optional[str] = Form(None),
    ):
        cfg: auth.AuthConfig = request.app.state.auth
        next_path = auth.safe_next(next)
        ip = auth.client_ip(request)
        if limiter.blocked(ip):
            return login_page(next_path, "Te veel mislukte pogingen. Probeer het over een kwartier opnieuw.", 429)
        if not auth.check_credentials(cfg, username.strip(), password):
            limiter.fail(ip)
            log.warning("Mislukte login vanaf %s", ip)
            return login_page(next_path, "Onjuiste gebruikersnaam of wachtwoord.", 401)
        limiter.reset(ip)
        token, max_age = auth.make_session(cfg, remember=bool(remember))
        resp = RedirectResponse(next_path, status_code=303)
        resp.set_cookie(
            auth.COOKIE_NAME, token, max_age=max_age, httponly=True, samesite="lax",
            secure=auth.is_https(request), path="/",
        )
        return resp

    @app.post("/logout", include_in_schema=False)
    def logout():
        resp = RedirectResponse("/login", status_code=303)
        resp.delete_cookie(auth.COOKIE_NAME, path="/")
        return resp

    @app.get("/api/session")
    def session(request: Request):
        return {"user": request.state.user, "version": __version__, "build": build,
                "default_nozzle": pref().default_nozzle, "dry_days": pref().dry_days}

    # ---------- instellingen ----------
    @app.get("/api/settings")
    def get_settings():
        with conn() as c:
            return prefs.out(c, settings)

    @app.put("/api/settings")
    def put_settings(data: prefs.PrefsIn):
        changes = data.model_dump(exclude_unset=True)
        with conn() as c:
            nozzle = changes.get("default_nozzle")
            if nozzle and nozzle != pref().default_nozzle:
                n = c.execute("SELECT COUNT(*) FROM variants WHERE nozzle = ?", (nozzle,)).fetchone()[0]
                if n:
                    raise HTTPException(409, f"Er zijn nog {n} filament(en) met eigen waarden voor {nozzle}. "
                                             "Verwijder die varianten eerst, of kies een andere standaardnozzle.")
            prefs.save(c, changes, settings)
        with conn() as c:
            return prefs.out(c, settings)

    # ---------- helpers ----------
    def fetch(c, fid: str) -> Optional[Filament]:
        row = c.execute("SELECT * FROM filaments WHERE id = ?", (fid,)).fetchone()
        if not row:
            return None
        return Filament.from_row(
            row, spools.stock_map(c, pref().low_stock, fid, pref().dry_days).get(fid), variants.variant_map(c, fid).get(fid)
        )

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
        return {"status": "ok", "version": __version__, "build": build}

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
            stock = spools.stock_map(c, pref().low_stock, dry_days=pref().dry_days)
            vmap = variants.variant_map(c)
            rows = [Filament.from_row(r, stock.get(r["id"]), vmap.get(r["id"])) for r in c.execute(sql, params).fetchall()]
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

    def who(request: Request) -> str:
        return request.state.user or ("thuisnetwerk" if not auth.is_external(request) else "onbekend")

    def plain(f: Filament) -> dict:
        return f.model_dump(mode="json")

    @app.post("/api/filaments", response_model=Filament, status_code=status.HTTP_201_CREATED)
    def create_filament(data: FilamentIn, request: Request):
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
            created = fetch(c, fid)
            history.record(c, fid=fid, label=history.label_of(plain(created)), kind="create",
                           before={}, after={}, user=who(request))
            return created

    @app.put("/api/filaments/{fid}", response_model=Filament)
    def update_filament(fid: str, data: FilamentIn, request: Request):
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
            updated = fetch(c, new_id)
            old, new = plain(existing), plain(updated)
            before, after = history.diff(old, new)
            if new_id != fid:
                before["id"], after["id"] = fid, new_id
            history.record(c, fid=new_id, label=history.label_of(new), kind="update",
                           before=before, after=after, user=who(request))
            return updated

    @app.delete("/api/filaments/{fid}", status_code=status.HTTP_204_NO_CONTENT)
    def delete_filament(fid: str, request: Request):
        fid = resolve_id(fid)
        with conn() as c:
            existing = fetch(c, fid)
            if not existing:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
            c.execute("DELETE FROM filaments WHERE id = ?", (fid,))
            history.record(c, fid=None, label=history.label_of(plain(existing)), kind="delete",
                           before={}, after={}, user=who(request))
        photos.remove(settings.photos_dir, existing.photo)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ---------- voorraad (spools) ----------
    SPOOL_ORDER = "CASE status WHEN 'open' THEN 0 WHEN 'sealed' THEN 1 ELSE 2 END, id"

    def fetch_spool(c, sid: int) -> dict:
        row = c.execute("SELECT * FROM spools WHERE id = ?", (sid,)).fetchone()
        if not row:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen spool met dit nummer")
        return dict(row)

    def material_of(c, fid: str) -> str:
        row = c.execute("SELECT material FROM filaments WHERE id = ?", (fid,)).fetchone()
        return row["material"] if row else ""

    def spool_out(c, sid: int) -> Spool:
        row = fetch_spool(c, sid)
        return Spool.from_row(row, material_of(c, row["filament_id"]), pref().dry_days)

    def require_filament(c, raw: str) -> str:
        fid = resolve_id(raw)
        if not c.execute("SELECT 1 FROM filaments WHERE id = ?", (fid,)).fetchone():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
        return fid

    def update_spool(c, sid: int, changes: dict) -> None:
        changes = {**changes, "updated_at": _now(), "sid": sid}
        sets = ", ".join(f"{k} = :{k}" for k in changes if k != "sid")
        c.execute(f"UPDATE spools SET {sets} WHERE id = :sid", changes)

    @app.get("/api/filaments/{fid}/spools", response_model=list[Spool])
    def list_spools(fid: str):
        with conn() as c:
            fid = require_filament(c, fid)
            rows = c.execute(f"SELECT * FROM spools WHERE filament_id = ? ORDER BY {SPOOL_ORDER}", (fid,)).fetchall()
            material = material_of(c, fid)
            return [Spool.from_row(r, material, pref().dry_days) for r in rows]

    @app.post("/api/filaments/{fid}/spools", response_model=Spool, status_code=status.HTTP_201_CREATED)
    def create_spool(fid: str, data: SpoolIn):
        with conn() as c:
            fid = require_filament(c, fid)
            values = spools.normalize(data)
            values.update(filament_id=fid, weighed_at=None, created_at=_now())
            values["updated_at"] = values["created_at"]
            cols = ", ".join(values)
            cur = c.execute(f"INSERT INTO spools ({cols}) VALUES ({', '.join(':' + k for k in values)})", values)
            return spool_out(c, cur.lastrowid)

    @app.put("/api/spools/{sid}", response_model=Spool)
    def edit_spool(sid: int, data: SpoolIn):
        with conn() as c:
            current = fetch_spool(c, sid)
            update_spool(c, sid, spools.normalize(data, current))
            return spool_out(c, sid)

    @app.delete("/api/spools/{sid}", status_code=status.HTTP_204_NO_CONTENT)
    def delete_spool(sid: int):
        with conn() as c:
            fetch_spool(c, sid)
            c.execute("DELETE FROM spools WHERE id = ?", (sid,))
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    def log_usage(c, spool: dict, grams: int, source: str, job: Optional[str] = None) -> Optional[float]:
        """Verbruik vastleggen (met kosten als de spool een prijs heeft); geeft de kosten terug."""
        if grams <= 0:
            return None
        cost = spools.cost_of(spool, grams)
        c.execute(
            "INSERT INTO usage (spool_id, filament_id, grams, source, job, cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (spool["id"], spool["filament_id"], grams, source, job, cost, _now()),
        )
        return cost

    def consume(c, current: dict, remaining: int) -> dict:
        """Nieuw restant opslaan; een lege spool gaat uit de printer."""
        changes = spools.after_change(current, remaining)
        if changes.get("status") == "empty":
            changes.update(printer=None, slot=None)
        update_spool(c, current["id"], changes)
        return changes

    @app.post("/api/spools/{sid}/weigh", response_model=Spool)
    def weigh_spool(sid: int, data: WeighIn):
        """Restant = bruto gewicht − gewicht van de lege spool."""
        with conn() as c:
            current = fetch_spool(c, sid)
            tare = data.tare_weight if data.tare_weight is not None else current["tare_weight"]
            if tare is None:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Vul het gewicht van de lege spool in")
            changes = consume(c, current, data.gross - tare)
            update_spool(c, sid, {"tare_weight": tare, "weighed_at": _now()})
            # Verschil met het vorige restant telt als verbruik (alleen als het minder werd).
            log_usage(c, current, current["remaining"] - changes["remaining"], "weigh")
            return spool_out(c, sid)

    @app.post("/api/spools/{sid}/use", response_model=Spool)
    def use_spool(sid: int, data: UseIn):
        """Verbruik aftrekken, bv. het gewicht van een print uit de slicer."""
        with conn() as c:
            current = fetch_spool(c, sid)
            changes = consume(c, current, current["remaining"] - data.grams)
            log_usage(c, current, current["remaining"] - changes["remaining"], "manual")
            return spool_out(c, sid)

    # ---------- printers en automatisch verbruik ----------
    @app.post("/api/spools/{sid}/load", response_model=Spool)
    def load_spool(sid: int, data: LoadIn):
        """Spool in een printer (slot) zetten. Een spool die daar al zat, gaat eruit."""
        with conn() as c:
            current = fetch_spool(c, sid)
            if current["status"] == "empty":
                raise HTTPException(status.HTTP_409_CONFLICT, "Deze spool is op")
            if data.slot is None:
                c.execute("UPDATE spools SET printer = NULL, slot = NULL WHERE printer = ? COLLATE NOCASE AND slot IS NULL AND id <> ?",
                          (data.printer, sid))
            else:
                c.execute("UPDATE spools SET printer = NULL, slot = NULL WHERE printer = ? COLLATE NOCASE AND slot = ? AND id <> ?",
                          (data.printer, data.slot, sid))
            changes = {"printer": data.printer, "slot": data.slot}
            if current["status"] == "sealed":
                changes.update(status="open", opened_at=current["opened_at"] or spools.today())
            update_spool(c, sid, changes)
            return spool_out(c, sid)

    @app.post("/api/spools/{sid}/unload", response_model=Spool)
    def unload_spool(sid: int):
        with conn() as c:
            fetch_spool(c, sid)
            update_spool(c, sid, {"printer": None, "slot": None})
            return spool_out(c, sid)

    # ---------- drogen ----------
    @app.post("/api/spools/{sid}/dried", response_model=Spool)
    def spool_dried(sid: int, data: DriedIn = DriedIn()):
        """Spool is gedroogd (vandaag, of op `date`): de droogteller begint opnieuw."""
        with conn() as c:
            current = fetch_spool(c, sid)
            if current["status"] == "empty":
                raise HTTPException(status.HTTP_409_CONFLICT, "Deze spool is op")
            when = (data.date or dt.date.today()).isoformat()
            changes = {"dried_at": when}
            if current["status"] == "sealed":
                changes.update(status="open", opened_at=current["opened_at"] or when)
            update_spool(c, sid, changes)
            return spool_out(c, sid)

    @app.get("/api/drying")
    def drying_list():
        """Open spools die gedroogd moeten worden, langst over de termijn eerst."""
        with conn() as c:
            due = spools.due_spools(c, pref().dry_days)
            names = {r["id"]: r for r in c.execute(
                "SELECT id, brand, material, color_name, color_hex, dry_temp, dry_hours FROM filaments")}
        out = []
        for row, _, st in due:
            f = names[row["filament_id"]]
            out.append({
                "spool": Spool.from_row(row, f["material"], pref().dry_days).model_dump(),
                "filament_id": f["id"], "name": f'{f["brand"]} {f["material"]} {f["color_name"]}',
                "color_hex": f["color_hex"], "dry_temp": f["dry_temp"], "dry_hours": f["dry_hours"],
                "over": st.days - st.limit,
            })
        out.sort(key=lambda x: (-x["over"] / max(1, x["spool"]["dry"]["limit"]), x["filament_id"]))
        return out

    @app.get("/api/printers")
    def printers():
        """Spools die nu in een printer zitten, per printer en slot."""
        with conn() as c:
            rows = c.execute(
                "SELECT s.*, f.brand, f.material, f.color_name, f.color_hex FROM spools s"
                " JOIN filaments f ON f.id = s.filament_id WHERE s.printer IS NOT NULL ORDER BY s.printer, s.slot"
            ).fetchall()
        out: dict[str, list] = {}
        for r in rows:
            out.setdefault(r["printer"], []).append({
                "slot": r["slot"], "spool_id": r["id"], "filament_id": r["filament_id"], "remaining": r["remaining"],
                "name": f'{r["brand"]} {r["material"]} {r["color_name"]}', "color_hex": r["color_hex"],
            })
        return [{"printer": p, "spools": v} for p, v in out.items()]

    @app.get("/api/today")
    def today_overview():
        """Wat vraagt nu aandacht: in de printer, bijna op, drogen, recent verbruik."""
        with conn() as c:
            low = today.low_stock(c, pref().low_stock, pref().dry_days)
            recent = today.recent_usage(c)
            open_jobs = [job_out(c, r["id"]) for r in c.execute(
                "SELECT id FROM jobs WHERE status IN ('planned', 'printing') ORDER BY status = 'printing' DESC, created_at DESC, id DESC LIMIT 20")]
        return {"printers": printers(), "low": low, "drying": drying_list(), "recent": recent, "jobs": open_jobs,
                "backup": backup.problem(settings.backups, pref().backup_keep > 0)}

    # ---------- printopdrachten uit de slicer ----------
    def job_out(c, jid: int) -> dict:
        row = c.execute("SELECT * FROM jobs WHERE id = ?", (jid,)).fetchone()
        if not row:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen printopdracht met dit nummer")
        fil = c.execute(
            "SELECT jf.*, f.brand, f.material, f.color_name, f.color_hex FROM job_filaments jf"
            " LEFT JOIN filaments f ON f.id = jf.filament_id WHERE jf.job_id = ? ORDER BY jf.idx", (jid,)).fetchall()
        out = dict(row)
        out["filaments"] = [{
            "idx": r["idx"], "profile": r["profile"], "filament_id": r["filament_id"], "grams": r["grams"],
            "name": f'{r["brand"]} {r["material"]} {r["color_name"]}' if r["brand"] else None,
            "color_hex": r["color_hex"], "spool_id": r["spool_id"], "used": r["used"],
        } for r in fil]
        out["grams"] = round(sum(r["grams"] for r in fil), 2)
        out["unmatched"] = sum(1 for r in fil if not r["brand"])
        return out

    def existing_ids(c, ids) -> set:
        ids = [i for i in ids if i]
        if not ids:
            return set()
        q = ",".join("?" * len(ids))
        return {r[0] for r in c.execute(f"SELECT id FROM filaments WHERE id IN ({q})", ids)}

    def match_profiles(c, slots) -> None:
        """Profielnaam zonder F###: zoek het filament op zijn veld Slicerprofiel (ook met nozzle-achtervoegsel)."""
        todo = [s for s in slots if not s["filament_id"] and s["profile"]]
        if not todo:
            return
        by_name = {}
        for r in c.execute("SELECT id, slicer_profile FROM filaments WHERE slicer_profile IS NOT NULL"
                           " AND slicer_profile != '' ORDER BY archived, id"):
            by_name.setdefault(r[1].strip().casefold(), r[0])
        for s in todo:
            name = s["profile"].strip().casefold()
            base = re.sub(r"\s+\d\.\d{1,2}(\s*mm)?$", "", name)
            s["filament_id"] = by_name.get(name) or by_name.get(base)

    @app.post("/api/jobs", status_code=status.HTTP_201_CREATED)
    def create_job(data: jobs.JobIn):
        """Nieuwe printopdracht: uit het nabewerkingsscript van de slicer (lines) of handmatig (filaments)."""
        if data.lines is not None:
            meta = jobs.parse_meta(data.lines)
            slots = jobs.slots(meta)
            source, slicer_name, est = "slicer", meta.slicer, meta.est_seconds
            if not slots:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                                    "Geen filamentgewicht gevonden in de G-code (verwacht '; filament used [g] = …')")
        elif data.filaments:
            slots = [{"idx": i, "profile": f.profile, "filament_id": f.filament_id, "grams": round(f.grams, 2)}
                     for i, f in enumerate(data.filaments)]
            source, slicer_name, est = "manual", None, data.est_seconds
        else:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Geef lines (G-code) of filaments op")
        name = jobs.clean_name(data.name) or "Print"
        printer = (data.printer or "").strip() or None
        with conn() as c:
            if source == "slicer":
                match_profiles(c, slots)
            known = existing_ids(c, [s["filament_id"] for s in slots])
            if source == "manual":
                missing = [s["filament_id"] for s in slots if s["filament_id"] and s["filament_id"] not in known]
                if missing:
                    raise HTTPException(status.HTTP_404_NOT_FOUND, f"Onbekend filament: {', '.join(missing)}")
            # Opnieuw slicen van hetzelfde bestand: de oude, nog niet gestarte opdracht vervalt.
            c.execute("DELETE FROM jobs WHERE status = 'planned' AND source = ? AND name = ?"
                      " AND IFNULL(printer, '') = IFNULL(?, '') COLLATE NOCASE", (source, name, printer))
            cur = c.execute(
                "INSERT INTO jobs (name, printer, source, slicer, est_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (name, printer, source, slicer_name, est, _now()))
            jid = cur.lastrowid
            for s in slots:
                c.execute("INSERT INTO job_filaments (job_id, idx, profile, filament_id, grams) VALUES (?, ?, ?, ?, ?)",
                          (jid, s["idx"], s["profile"], s["filament_id"] if s["filament_id"] in known else None, s["grams"]))
            job = job_out(c, jid)
        hub.publish({"type": "job", "event": "planned", "job": job})
        return job

    @app.get("/api/jobs")
    def list_jobs(status_: Optional[str] = Query(default=None, alias="status"), limit: int = 50):
        limit = max(1, min(limit, 200))
        wanted = [x for x in (status_ or "").split(",") if x in ("planned", "printing", "done", "cancelled")]
        with conn() as c:
            sql = "SELECT id FROM jobs"
            if wanted:
                sql += f" WHERE status IN ({','.join('?' * len(wanted))})"
            sql += " ORDER BY created_at DESC, id DESC LIMIT ?"
            return [job_out(c, r["id"]) for r in c.execute(sql, (*wanted, limit))]

    @app.get("/api/jobs/{jid}")
    def get_job(jid: int):
        with conn() as c:
            return job_out(c, jid)

    @app.put("/api/jobs/{jid}/filaments/{idx}")
    def set_job_filament(jid: int, idx: int, data: jobs.JobSlotIn):
        """Filament bij een slot kiezen (profielnaam zonder sample-ID) of corrigeren."""
        with conn() as c:
            job = job_out(c, jid)
            if job["status"] in ("done", "cancelled"):
                raise HTTPException(status.HTTP_409_CONFLICT, "Deze print is al afgerond")
            if data.filament_id and not existing_ids(c, [data.filament_id]):
                raise HTTPException(status.HTTP_404_NOT_FOUND, f"Onbekend filament: {data.filament_id}")
            n = c.execute("UPDATE job_filaments SET filament_id = ? WHERE job_id = ? AND idx = ?",
                          (data.filament_id, jid, idx)).rowcount
            if not n:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filamentslot met dit nummer")
            return job_out(c, jid)

    @app.delete("/api/jobs/{jid}", status_code=status.HTTP_204_NO_CONTENT)
    def delete_job(jid: int):
        with conn() as c:
            job = job_out(c, jid)
            if job["status"] == "done":
                raise HTTPException(status.HTTP_409_CONFLICT, "Afgeronde prints blijven bewaard (verbruik is al afgeboekt)")
            c.execute("DELETE FROM jobs WHERE id = ?", (jid,))
        hub.publish({"type": "job", "event": "deleted", "job": {"id": jid}})
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    def pick_job(c, printer: Optional[str], states: tuple[str, ...]) -> dict:
        """Meest waarschijnlijke opdracht voor een printer: eerst 'printing', dan de nieuwste 'planned'."""
        q = ",".join("?" * len(states))
        params: list = list(states)
        sql = f"SELECT id FROM jobs WHERE status IN ({q})"
        if printer:
            sql += " AND (printer IS NULL OR printer = ? COLLATE NOCASE)"
            params.append(printer)
        sql += " ORDER BY status = 'printing' DESC, (printer IS NOT NULL) DESC, created_at DESC, id DESC LIMIT 1"
        row = c.execute(sql, params).fetchone()
        if not row:
            where = f" voor {printer}" if printer else ""
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"Geen geplande print{where}: slice eerst met het nabewerkingsscript")
        return job_out(c, row["id"])

    def start_job(c, job: dict, printer: Optional[str]) -> dict:
        if job["status"] not in ("planned", "printing"):
            raise HTTPException(status.HTTP_409_CONFLICT, "Deze print is al afgerond")
        c.execute("UPDATE jobs SET status = 'printing', started_at = COALESCE(started_at, ?), printer = COALESCE(printer, ?) WHERE id = ?",
                  (_now(), printer, job["id"]))
        return job_out(c, job["id"])

    @app.post("/api/jobs/start")
    def start_any(data: jobs.JobStartIn):
        """Home Assistant: print gestart → opdracht op 'bezig'."""
        printer = (data.printer or "").strip() or None
        with conn() as c:
            job = job_out(c, data.job_id) if data.job_id else pick_job(c, printer, ("planned",))
            job = start_job(c, job, printer)
        hub.publish({"type": "job", "event": "started", "job": job})
        return job

    @app.post("/api/jobs/{jid}/start")
    def start_one(jid: int):
        with conn() as c:
            job = start_job(c, job_out(c, jid), None)
        hub.publish({"type": "job", "event": "started", "job": job})
        return job

    def spool_for_job(c, fid: str, printer: Optional[str]) -> Optional[dict]:
        row = c.execute(
            "SELECT * FROM spools WHERE filament_id = ? AND status <> 'empty'"
            " ORDER BY (printer IS NOT NULL AND printer = ? COLLATE NOCASE) DESC, printer IS NULL,"
            " CASE status WHEN 'open' THEN 0 ELSE 1 END, id LIMIT 1",
            (fid, printer or "")).fetchone()
        return dict(row) if row else None

    def finish_job(c, job: dict, fraction: float) -> dict:
        """Afboeken per filament (gepland gewicht × fraction) en de opdracht sluiten."""
        if job["status"] not in ("planned", "printing"):
            raise HTTPException(status.HTTP_409_CONFLICT, "Deze print is al afgerond")
        used, missing = [], []
        for f in job["filaments"]:
            grams = round(f["grams"] * fraction)
            if grams <= 0:
                continue
            if not f["filament_id"]:
                missing.append({"idx": f["idx"], "profile": f["profile"], "grams": grams, "reason": "geen filament gekozen"})
                continue
            sp = spool_for_job(c, f["filament_id"], job["printer"])
            if not sp:
                missing.append({"idx": f["idx"], "filament_id": f["filament_id"], "grams": grams, "reason": "geen spool met voorraad"})
                continue
            changes = consume(c, sp, sp["remaining"] - grams)
            took = sp["remaining"] - changes["remaining"]
            cost = log_usage(c, sp, took, "print", job["name"])
            c.execute("UPDATE job_filaments SET spool_id = ?, used = ? WHERE job_id = ? AND idx = ?",
                      (sp["id"], took, job["id"], f["idx"]))
            used.append({"idx": f["idx"], "filament_id": f["filament_id"], "spool_id": sp["id"], "grams": took,
                         "remaining": changes["remaining"], "cost": cost, "short": grams - took})
        state = "done" if fraction > 0 else "cancelled"
        c.execute("UPDATE jobs SET status = ?, fraction = ?, finished_at = ? WHERE id = ?",
                  (state, fraction, _now(), job["id"]))
        return {"job": job_out(c, job["id"]), "used": used, "missing": missing}

    @app.post("/api/jobs/finish")
    def finish_any(data: jobs.JobFinishIn):
        """Home Assistant: print klaar (fraction 1) of afgebroken (fraction = deel dat geprint is)."""
        printer = (data.printer or "").strip() or None
        with conn() as c:
            job = job_out(c, data.job_id) if data.job_id else pick_job(c, printer, ("planned", "printing"))
            result = finish_job(c, job, data.fraction)
        hub.publish({"type": "job", "event": "finished", **result})
        return result

    @app.post("/api/jobs/{jid}/finish")
    def finish_one(jid: int, data: Optional[jobs.JobFinishIn] = None):
        fraction = data.fraction if data else 1.0
        with conn() as c:
            result = finish_job(c, job_out(c, jid), fraction)
        hub.publish({"type": "job", "event": "finished", **result})
        return result

    @app.get("/api/slicer/script.{kind}", include_in_schema=False)
    def slicer_script(kind: str, url: str = "", printer: str = ""):
        """Nabewerkingsscript voor OrcaSlicer / Anycubic Slicer Next, met adres (en token) ingevuld."""
        files = {"py": ("filament_wiel_job.py", "text/x-python"), "ps1": ("filament_wiel_job.ps1", "text/plain")}
        if kind not in files:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Onbekend script")
        if not re.fullmatch(r"https?://[A-Za-z0-9.\-:\[\]]+(/[\w./-]*)?", url or ""):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Geef het adres van de app mee (url=https://…)")
        if len(printer) > 80 or any(ch in printer for ch in "\"'`$\r\n"):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Ongeldige printernaam")
        fname, mime = files[kind]
        src = (Path(__file__).resolve().parent / "slicer_scripts" / fname).read_text(encoding="utf-8")
        src = (src.replace("__URL__", url.rstrip("/")).replace("__PRINTER__", printer)
                  .replace("__TOKEN__", settings.scanner_token or ""))
        return Response(src, media_type=f"{mime}; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="{fname}"', "Cache-Control": "no-store"})

    def spool_for_usage(c, data: PrintUsageIn) -> dict:
        if data.uid:
            tag = tags.resolve(c, clean_uid(data.uid))
            if not tag:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Onbekende tag")
            if tag.spool_id is not None:
                return fetch_spool(c, tag.spool_id)
            rows = c.execute(
                "SELECT * FROM spools WHERE filament_id = ? AND status <> 'empty'"
                " ORDER BY printer IS NULL, CASE status WHEN 'open' THEN 0 ELSE 1 END, id",
                (tag.filament_id,),
            ).fetchall()
            if not rows:
                raise HTTPException(status.HTTP_409_CONFLICT, f"{tag.filament_id} heeft geen spool met voorraad")
            return dict(rows[0])
        if not data.printer:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Geef printer (en slot) of uid op")
        if data.slot is not None:
            rows = c.execute("SELECT * FROM spools WHERE printer = ? COLLATE NOCASE AND slot = ?", (data.printer, data.slot)).fetchall()
        else:
            rows = c.execute("SELECT * FROM spools WHERE printer = ? COLLATE NOCASE", (data.printer,)).fetchall()
        if not rows:
            where = f"{data.printer}" + (f" slot {data.slot}" if data.slot is not None else "")
            raise HTTPException(status.HTTP_409_CONFLICT, f"Geen spool in {where}: zet er een in via de app")
        if len(rows) > 1:
            raise HTTPException(status.HTTP_409_CONFLICT, f"Er zitten {len(rows)} spools in {data.printer}: geef het slot op")
        return dict(rows[0])

    @app.post("/api/usage")
    def print_usage(data: PrintUsageIn):
        """Verbruik na een print aftrekken (Home Assistant, script, slicer-nabewerking)."""
        grams = max(1, round(data.grams))
        with conn() as c:
            current = spool_for_usage(c, data)
            if current["status"] == "empty":
                raise HTTPException(status.HTTP_409_CONFLICT, f"Spool #{current['id']} staat al op leeg")
            changes = consume(c, current, current["remaining"] - grams)
            cost = log_usage(c, current, current["remaining"] - changes["remaining"], "print", data.job)
            spool = spool_out(c, current["id"])
        hub.publish({"type": "usage", "filament_id": spool.filament_id, "spool_id": spool.id,
                     "grams": grams, "remaining": spool.remaining, "job": data.job, "cost": cost})
        return {"spool": spool.model_dump(), "filament_id": spool.filament_id, "grams": grams,
                "remaining": spool.remaining, "empty": spool.status == "empty", "cost": cost}

    @app.get("/api/tare")
    def default_tare(brand: str = ""):
        """Laatst gebruikte gewicht van een lege spool voor dit merk (om het formulier voor te vullen)."""
        with conn() as c:
            row = c.execute(
                "SELECT s.tare_weight FROM spools s JOIN filaments f ON f.id = s.filament_id"
                " WHERE f.brand = ? COLLATE NOCASE AND s.tare_weight IS NOT NULL"
                " ORDER BY s.updated_at DESC, s.id DESC LIMIT 1",
                (brand.strip(),),
            ).fetchone()
            shops = [r[0] for r in c.execute(
                "SELECT shop FROM spools WHERE shop IS NOT NULL AND shop <> '' GROUP BY shop COLLATE NOCASE"
                " ORDER BY MAX(updated_at) DESC LIMIT 30")]
        return {"brand": brand.strip(), "tare_weight": row[0] if row else None, "low_stock": pref().low_stock,
                "shops": shops}

    @app.get("/api/stats")
    def statistics(months: str = "12"):
        """Verbruik per maand/materiaal/filament. `months`: 1–120, of `all`."""
        if months == "all":
            n = None
        else:
            try:
                n = int(months)
            except ValueError:
                n = 0
            if not 1 <= n <= stats.MAX_MONTHS:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "months: 1–120 of all")
        with conn() as c:
            return stats.build(c, n)

    # ---------- bestellijst ----------
    @app.get("/api/shopping")
    def shopping_get():
        """Bestellijst: bijna op/op/binnenkort op plus met de hand toegevoegd, met laatste en goedkoopste aankoop."""
        with conn() as c:
            return {"items": shopping.shopping_list(c, pref().low_stock, pref().dry_days)}

    @app.get("/api/shopping.txt")
    def shopping_text(lang: str = "nl"):
        with conn() as c:
            items = shopping.shopping_list(c, pref().low_stock, pref().dry_days)
        return Response(shopping.as_text(items, en=lang == "en"), media_type="text/plain; charset=utf-8")

    @app.put("/api/shopping/{raw_id}")
    def shopping_put(raw_id: str, data: shopping.ShoppingIn):
        fid = resolve_id(raw_id)
        with conn() as c:
            if not c.execute("SELECT 1 FROM filaments WHERE id = ?", (fid,)).fetchone():
                raise HTTPException(404, "Filament niet gevonden")
            shopping.mark(c, fid, ordered=data.ordered, manual=data.manual)
        with conn() as c:
            items = shopping.shopping_list(c, pref().low_stock, pref().dry_days)
        return {"items": items}

    @app.get("/api/stock.csv")
    def stock_csv():
        """Boodschappenlijst: per filament met voorraadgegevens het restant, laagste eerst."""
        with conn() as c:
            stock = spools.stock_map(c, pref().low_stock, dry_days=pref().dry_days)
            rows = c.execute("SELECT * FROM filaments WHERE archived = 0").fetchall()
            prices = spools.last_prices(c)
        items = [(Filament.from_row(r, stock.get(r["id"]))) for r in rows if r["id"] in stock]
        order = {"empty": 0, "low": 1, "ok": 2}
        items.sort(key=lambda f: (order[f.stock.state], f.stock.remaining, f.id))
        body = transfer.stock_csv(items, prices)
        stamp = dt.date.today().isoformat()
        return Response(
            body, media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="voorraad-{stamp}.csv"', "Cache-Control": "no-store"},
        )

    # ---------- export / import ----------
    def all_spools(c) -> dict[str, list[dict]]:
        spool_tags: dict[int, list[str]] = {}
        for t in c.execute("SELECT uid, spool_id FROM tags WHERE spool_id IS NOT NULL ORDER BY uid"):
            spool_tags.setdefault(t["spool_id"], []).append(t["uid"])
        out: dict[str, list[dict]] = {}
        for r in c.execute(f"SELECT * FROM spools ORDER BY filament_id, {SPOOL_ORDER}"):
            row = {k: r[k] for k in spools.SPOOL_FIELDS}
            row[transfer.TAGS_KEY] = spool_tags.get(r["id"], [])
            out.setdefault(r["filament_id"], []).append(row)
        return out

    def all_filament_tags(c) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        for t in c.execute("SELECT uid, filament_id FROM tags WHERE filament_id IS NOT NULL ORDER BY uid"):
            out.setdefault(t["filament_id"], []).append(t["uid"])
        return out

    # ---------- RFID/NFC-tags ----------
    def put_tag(c, uid: str, fid: Optional[str], sid: Optional[int], now: str, tray_uid: Optional[str] = None) -> None:
        """Tag (opnieuw) koppelen; een tag die elders zat verhuist."""
        c.execute(
            "INSERT INTO tags (uid, filament_id, spool_id, created_at, tray_uid) VALUES (?, ?, ?, ?, ?)"
            " ON CONFLICT (uid) DO UPDATE SET filament_id = excluded.filament_id, spool_id = excluded.spool_id,"
            " tray_uid = COALESCE(excluded.tray_uid, tags.tray_uid)",
            (uid, fid, sid, now, tray_uid),
        )

    def tag_or_404(c, uid: str) -> tags.Tag:
        tag = tags.resolve(c, uid)
        if not tag:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Onbekende tag")
        return tag

    def clean_uid(raw: str) -> str:
        try:
            return tags.normalize_uid(raw)
        except ValueError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from None

    @app.get("/api/filaments/{fid}/tags", response_model=list[tags.Tag])
    def filament_tags(fid: str):
        """Tags van dit filament én van zijn spools."""
        with conn() as c:
            return tags.for_filament(c, require_filament(c, fid))

    @app.get("/api/tags/{uid}", response_model=tags.Tag)
    def get_tag(uid: str):
        with conn() as c:
            return tag_or_404(c, clean_uid(uid))

    @app.post("/api/tags", response_model=tags.Tag)
    def link_tag(data: tags.TagIn):
        """Koppel een tag aan een filament of spool. Een al gekoppelde tag verhuist."""
        with conn() as c:
            fid = require_filament(c, data.filament_id) if data.filament_id is not None else None
            if data.spool_id is not None:
                fetch_spool(c, data.spool_id)
            put_tag(c, data.uid, fid, data.spool_id, _now(), data.tray_uid)
            if data.tray_uid:
                # De andere tag van dezelfde Bambu-spool gaat mee.
                c.execute("UPDATE tags SET filament_id = ?, spool_id = ? WHERE tray_uid = ? AND uid <> ?",
                          (fid, data.spool_id, data.tray_uid, data.uid))
            return tag_or_404(c, data.uid)

    @app.delete("/api/tags/{uid}", status_code=status.HTTP_204_NO_CONTENT)
    def unlink_tag(uid: str):
        with conn() as c:
            uid = clean_uid(uid)
            tag_or_404(c, uid)
            c.execute("DELETE FROM tags WHERE uid = ?", (uid,))
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    def bambu_suggestions(c, info: bambu.BambuInfo) -> list[dict]:
        """Bestaande filamenten die bij een Bambu-tag passen: zelfde type, dichtstbijzijnde kleur."""
        if not info.color_hex:
            return []
        want = slicer_mod.material_type(info.prefill()["material"])[0]
        out = []
        for r in c.execute("SELECT id, brand, material, color_name, color_hex FROM filaments WHERE archived = 0"):
            if slicer_mod.material_type(r["material"])[0] != want:
                continue
            de = color_distance(info.color_hex, r["color_hex"])
            if de < 10:
                out.append({"id": r["id"], "name": f'{r["brand"]} {r["material"]} {r["color_name"]}',
                            "color_hex": r["color_hex"], "delta_e": round(de, 1), "label": match_label(de),
                            "_bambu": "bambu" in r["brand"].lower()})
        out.sort(key=lambda x: (not x["_bambu"], x["delta_e"]))
        return [{k: v for k, v in x.items() if k != "_bambu"} for x in out[:3]]

    @app.post("/api/scan")
    async def scan(data: tags.ScanIn):
        """Een scan van een losse lezer (ESP32). Open browsers tonen het filament direct."""
        info = bambu.parse(bambu.parse_blocks(data.blocks)) if data.blocks else None
        auto = False
        with conn() as c:
            tag = tags.resolve(c, data.uid)
            if not tag and info and info.tray_uid:
                # Andere kant van een Bambu-spool waarvan één tag al gekoppeld is.
                sib = c.execute("SELECT filament_id, spool_id FROM tags WHERE tray_uid = ? LIMIT 1", (info.tray_uid,)).fetchone()
                if sib:
                    put_tag(c, data.uid, sib["filament_id"], sib["spool_id"], _now(), info.tray_uid)
                    tag, auto = tags.resolve(c, data.uid), True
            if tag:
                c.execute("UPDATE tags SET last_seen_at = ?, tray_uid = COALESCE(tray_uid, ?) WHERE uid = ?",
                          (_now(), info.tray_uid if info else None, data.uid))
            suggestions = bambu_suggestions(c, info) if info and not tag else []
        event = {
            "type": "scan", "uid": data.uid, "label": tags.pretty_uid(data.uid), "known": tag is not None,
            "filament_id": tag.filament_id if tag else None, "spool_id": tag.spool_id if tag else None,
            "source": data.source,
        }
        if auto:
            event["auto_linked"] = True
        if info and not tag:
            event["bambu"] = {**info.model_dump(), "prefill": info.prefill()}
            event["suggestions"] = suggestions
        hub.publish(event)
        return {**event, "listeners": hub.listeners}

    @app.get("/api/events", include_in_schema=False)
    async def events(request: Request):
        """Server-Sent Events: scans van de losse lezer, live naar elke open browser."""

        async def stream():
            q = hub.subscribe()
            try:
                yield "retry: 3000\n\n"
                while True:
                    try:
                        data = await asyncio.wait_for(q.get(), timeout=15)
                        kind = json.loads(data).get("type", "scan")
                        yield f"event: {kind}\ndata: {data}\n\n"
                    except asyncio.TimeoutError:
                        if await request.is_disconnected():
                            break
                        yield ": ping\n\n"  # houdt Cloudflare en proxies wakker
            finally:
                hub.unsubscribe(q)

        return StreamingResponse(
            stream(), media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @app.get("/t/{uid}", include_in_schema=False)
    def tag_link(uid: str):
        """Link op een NFC-tag (handig voor iPhone): stuurt door naar het gekoppelde filament."""
        try:
            uid = tags.normalize_uid(uid)
        except ValueError:
            return RedirectResponse("/", status_code=303)
        with conn() as c:
            tag = tags.resolve(c, uid)
            if tag:
                c.execute("UPDATE tags SET last_seen_at = ? WHERE uid = ?", (_now(), uid))
        if not tag:
            return RedirectResponse(f"/?tag={quote(uid)}", status_code=303)
        target = f"/f/{quote(tag.filament_id)}"
        if tag.spool_id is not None:
            target += f"?spool={tag.spool_id}"
        return RedirectResponse(target, status_code=303)

    # ---------- kleur zoeken ----------
    @app.get("/api/match")
    def match_color(hex: str, limit: int = 5, archived: bool = False, in_stock: bool = False):
        """Filamenten die het dichtst bij een kleur liggen (CIEDE2000), dichtstbijzijnde eerst."""
        try:
            target = normalize_hex(hex if hex.startswith("#") else f"#{hex}")
        except ValueError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from None
        limit = max(1, min(limit, 50))
        with conn() as c:
            stock = spools.stock_map(c, pref().low_stock, dry_days=pref().dry_days)
            rows = [Filament.from_row(r, stock.get(r["id"])) for r in c.execute("SELECT * FROM filaments")]
        out = []
        for f in rows:
            if f.archived and not archived:
                continue
            if in_stock and f.stock.state not in ("ok", "low"):
                continue
            # multicolor: de dichtstbijzijnde van alle kleuren telt
            de, best = min((color_distance(target, h), h) for h in [f.color_hex, *(f.extra_colors or [])])
            out.append({"id": f.id, "name": f"{f.brand} {f.material} {f.color_name}", "color_hex": f.color_hex,
                        "matched_hex": best, "delta_e": round(de, 2), "label": match_label(de), "stock": f.stock.state})
        out.sort(key=lambda m: (m["delta_e"], m["id"]))
        return {"hex": target, "matches": out[:limit]}

    # ---------- synchronisatie met de telefoon ----------
    @app.get("/api/sync/snapshot")
    def sync_snapshot():
        """Kopie van de database voor de app op de telefoon (offline werken). Foto's los via /photos/{naam}."""
        fd, name = tempfile.mkstemp(prefix="snapshot-", suffix=".db", dir=settings.data_dir)
        os.close(fd)
        tmp = Path(name)
        try:
            version = syncops.snapshot(settings.db_path, tmp)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise
        return FileResponse(tmp, media_type="application/vnd.sqlite3", filename="filaments.db",
                            headers={"X-Schema-Version": str(version), "X-App-Version": __version__, "Cache-Control": "no-store"},
                            background=BackgroundTask(tmp.unlink, missing_ok=True))

    # ---------- printadvies ----------
    def advice_inputs(c) -> tuple[list[dict], dict, dict]:
        stock = spools.stock_map(c, pref().low_stock, dry_days=pref().dry_days)
        fils = [Filament.from_row(r, stock.get(r["id"])).model_dump() for r in c.execute("SELECT * FROM filaments ORDER BY id")]
        prices = {fid: p["last"]["price_per_kg"] for fid, p in shopping.purchases(c).items() if p["last"]}
        return fils, prices, pref().printer

    @app.get("/api/advice/options")
    def advice_options():
        return {"purposes": advice.purposes(), "relations": [{"id": k, "label": v} for k, v in advice.RELATIONS.items()],
                "printer": pref().printer}

    @app.post("/api/advice")
    def post_advice(data: advice.AdviceIn):
        """Filamenten uit de voorraad voor een toepassing en/of bij een kleur, met uitleg (vaste regels)."""
        with conn() as c:
            fils, prices, printer = advice_inputs(c)
        return advice.advise(fils, data, printer, prices)


    # ---------- kalibratie per nozzle ----------
    def clean_nozzle(raw: Optional[str]) -> Optional[str]:
        if raw is None or not raw.strip():
            return None
        try:
            return variants.normalize_nozzle(raw)
        except ValueError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from None

    @app.put("/api/filaments/{fid}/variants/{nozzle}", response_model=Filament)
    def put_variant(fid: str, nozzle: str, data: variants.VariantIn, request: Request):
        """Afwijkende waarden voor een andere nozzle opslaan (leeg = zelfde als standaard)."""
        nozzle = clean_nozzle(nozzle)
        if nozzle is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nozzle ontbreekt")
        if nozzle == pref().default_nozzle:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                                f"{nozzle} is de standaardnozzle: pas de waarden van het filament zelf aan")
        with conn() as c:
            fid = require_filament(c, fid)
            count = c.execute("SELECT COUNT(*) FROM variants WHERE filament_id = ? AND nozzle <> ?", (fid, nozzle)).fetchone()[0]
            if count >= variants.MAX_VARIANTS:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Maximaal {variants.MAX_VARIANTS} nozzles per filament")
            old = variants.variant_map(c, fid).get(fid, {}).get(nozzle, {})
            row = {**variants.to_row(data), "filament_id": fid, "nozzle": nozzle, "updated_at": _now()}
            cols = ", ".join(row)
            sets = ", ".join(f"{k} = excluded.{k}" for k in row if k not in ("filament_id", "nozzle"))
            c.execute(
                f"INSERT INTO variants ({cols}) VALUES ({', '.join(':' + k for k in row)})"
                f" ON CONFLICT (filament_id, nozzle) DO UPDATE SET {sets}", row,
            )
            result = fetch(c, fid)
            before, after = history.diff(old, result.variants.get(nozzle, {}), variants.VARIANT_FIELDS)
            history.record(c, fid=fid, label=history.label_of(plain(result)), kind="variant", nozzle=nozzle,
                           before=before, after=after, user=who(request))
            return result

    @app.delete("/api/filaments/{fid}/variants/{nozzle}", response_model=Filament)
    def delete_variant(fid: str, nozzle: str, request: Request):
        nozzle = clean_nozzle(nozzle)
        with conn() as c:
            fid = require_filament(c, fid)
            old = variants.variant_map(c, fid).get(fid, {}).get(nozzle, {})
            if not c.execute("DELETE FROM variants WHERE filament_id = ? AND nozzle = ?", (fid, nozzle)).rowcount:
                raise HTTPException(status.HTTP_404_NOT_FOUND, f"Geen waarden voor nozzle {nozzle}")
            result = fetch(c, fid)
            history.record(c, fid=fid, label=history.label_of(plain(result)), kind="variant-delete", nozzle=nozzle,
                           before={k: old.get(k) for k in variants.VARIANT_FIELDS if old.get(k) is not None},
                           after={}, user=who(request))
            return result

    # ---------- logboek en kalibratiegeschiedenis ----------
    @app.get("/api/history", response_model=list[history.Entry])
    def history_all(limit: int = 200, before_id: Optional[int] = None):
        """Laatste wijzigingen over alle filamenten (nieuwste eerst)."""
        limit = max(1, min(limit, 500))
        with conn() as c:
            sql = "SELECT * FROM history" + (" WHERE id < ?" if before_id else "") + " ORDER BY id DESC LIMIT ?"
            rows = c.execute(sql, ((before_id, limit) if before_id else (limit,))).fetchall()
        return [history.from_row(r) for r in rows]

    @app.get("/api/filaments/{fid}/history", response_model=list[history.Entry])
    def history_filament(fid: str):
        with conn() as c:
            fid = require_filament(c, fid)
            rows = c.execute("SELECT * FROM history WHERE filament_id = ? ORDER BY id DESC LIMIT 500", (fid,)).fetchall()
        return [history.from_row(r) for r in rows]

    @app.post("/api/history/{hid}/restore", response_model=Filament)
    def history_restore(hid: int, request: Request):
        """Kalibratiewaarden terugzetten naar wat ze vóór deze wijziging waren."""
        with conn() as c:
            row = c.execute("SELECT * FROM history WHERE id = ?", (hid,)).fetchone()
            if not row:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Onbekende wijziging")
            entry = history.from_row(row)
            if not entry.calibration or not entry.filament_id:
                raise HTTPException(status.HTTP_409_CONFLICT, "Deze wijziging bevat geen kalibratie om terug te zetten")
            fid = entry.filament_id
            current = fetch(c, fid)
            if current is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Filament bestaat niet meer")
            restore = {k: v for k, v in entry.before.items() if k in history.CALIBRATION}
            if entry.kind == "variant" and entry.nozzle:
                old = current.variants.get(entry.nozzle, {})
                merged_v = {**old, **restore}
                vals = {k: merged_v.get(k) for k in variants.VARIANT_FIELDS}
                row_v = {**vals, "filament_id": fid, "nozzle": entry.nozzle, "updated_at": _now()}
                sets = ", ".join(f"{k} = excluded.{k}" for k in row_v if k not in ("filament_id", "nozzle"))
                c.execute(
                    f"INSERT INTO variants ({', '.join(row_v)}) VALUES ({', '.join(':' + k for k in row_v)})"
                    f" ON CONFLICT (filament_id, nozzle) DO UPDATE SET {sets}", row_v,
                )
                before, after = history.diff(old, {k: v for k, v in vals.items() if v is not None}, variants.VARIANT_FIELDS)
            else:
                sets = ", ".join(f"{k} = :{k}" for k in restore)
                c.execute(f"UPDATE filaments SET {sets}, updated_at = :now WHERE id = :fid", {**restore, "now": _now(), "fid": fid})
                before, after = history.diff(plain(current), plain(fetch(c, fid)), history.CALIBRATION)
            result = fetch(c, fid)
            history.record(c, fid=fid, label=history.label_of(plain(result)), kind="restore", nozzle=entry.nozzle,
                           before=before, after={**after, "_van": hid}, user=who(request))
            return result

    # ---------- slicerprofielen ----------
    @app.get("/api/filaments/{fid}/profile.json")
    def slicer_profile(fid: str, slicer: SlicerName = "orca", nozzle: Optional[str] = None):
        """Filamentprofiel om te importeren in OrcaSlicer / Bambu Studio / Anycubic Slicer Next."""
        nozzle = clean_nozzle(nozzle)
        with conn() as c:
            fid = require_filament(c, fid)
            f = fetch(c, fid).model_dump(mode="json")
        f = slicer_mod.for_nozzle(f, nozzle, pref().default_nozzle)
        name = slicer_mod.file_name(f)
        return Response(
            slicer_mod.dumps(slicer_mod.profile(f, slicer)), media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}", "Cache-Control": "no-store"},
        )

    @app.get("/api/profiles.zip")
    def slicer_profiles(slicer: SlicerName = "orca", archived: bool = False, nozzle: Optional[str] = None):
        """Alle filamentprofielen in één zip (standaard zonder gearchiveerde)."""
        nozzle = clean_nozzle(nozzle)
        with conn() as c:
            vmap = variants.variant_map(c)
            rows = [Filament.from_row(r, variants=vmap.get(r["id"])).model_dump(mode="json")
                    for r in c.execute("SELECT * FROM filaments ORDER BY id")]
        rows = [slicer_mod.for_nozzle(f, nozzle, pref().default_nozzle) for f in rows if archived or not f["archived"]]
        stamp = dt.date.today().isoformat()
        return Response(
            slicer_mod.bundle(rows, slicer), media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="filamentprofielen-{slicer}-{stamp}.zip"', "Cache-Control": "no-store"},
        )

    @app.get("/api/export")
    def export(format: Literal["json", "csv"] = "json"):
        with conn() as c:
            vmap = variants.variant_map(c)
            rows = [Filament.from_row(r, variants=vmap.get(r["id"])).model_dump(mode="json")
                    for r in c.execute("SELECT * FROM filaments ORDER BY id")]
            spool_map = all_spools(c)
            tag_map = all_filament_tags(c)
        for r in rows:
            r["spools"] = spool_map.get(r["id"], [])
            r["tags"] = tag_map.get(r["id"], [])
        stamp = dt.date.today().isoformat()
        if format == "csv":
            body, media = transfer.export_csv(rows), "text/csv; charset=utf-8"
        else:
            body, media = transfer.export_json(rows), "application/json; charset=utf-8"
        return Response(
            body, media_type=media,
            headers={"Content-Disposition": f'attachment; filename="filament-wiel-{stamp}.{format}"', "Cache-Control": "no-store"},
        )

    @app.get("/api/example.csv", include_in_schema=False)
    def example_csv():
        if not EXAMPLE_CSV.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Voorbeelddata niet gevonden")
        return FileResponse(EXAMPLE_CSV, media_type="text/csv; charset=utf-8", filename="voorbeeld.csv")

    @app.post("/api/import")
    async def import_filaments(request: Request, file: UploadFile = File(...), dry_run: bool = True):
        data = await file.read(transfer.MAX_IMPORT_BYTES + 1)
        try:
            rows, columns, fmt = transfer.parse(data, file.filename or "")
        except transfer.ImportError_ as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from None
        if not dry_run:
            # Veiligheidskopie: een import kan veel filamenten tegelijk veranderen.
            try:
                await asyncio.to_thread(backup.create, settings.db_path, settings.photos_dir, settings.backups,
                                        "voor-import", keep_auto=pref().backup_keep)
            except Exception as exc:  # noqa: BLE001
                log.exception("Veiligheidskopie voor import mislukt")
                raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR,
                                    f"Veiligheidskopie mislukt, import niet uitgevoerd: {exc}") from None
        with conn() as c:
            existing = {r["id"]: dict(r) for r in c.execute("SELECT * FROM filaments")}
            highest = max((int(i[1:]) for i in existing), default=0)
            result = transfer.plan(
                rows, columns, existing, highest + 1, first_line=2 if fmt == "csv" else 1,
                existing_spools=all_spools(c), existing_tags=all_filament_tags(c),
                existing_variants=variants.variant_map(c),
            )
            if not dry_run:
                now = _now()
                cols = ", ".join(COLUMNS)
                marks = ", ".join(f":{k}" for k in COLUMNS)
                updatable = [k for k in COLUMNS if k not in ("photo", "created_at")]
                assignments = ", ".join(f"{k} = :{k}" for k in updatable)
                for r in result["rows"]:
                    if r["action"] not in ("new", "changed"):
                        continue
                    values = _row_values(FilamentIn(**r["values"]), r["id"])
                    values["updated_at"] = now
                    old_f = fetch(c, r["id"])
                    if r["action"] == "new":
                        values["photo"] = None
                        values["created_at"] = now
                        c.execute(f"INSERT INTO filaments ({cols}) VALUES ({marks})", values)
                    else:
                        values["old_id"] = r["id"]
                        c.execute(f"UPDATE filaments SET {assignments} WHERE id = :old_id", values)
                    if r.get("spools") is not None:
                        # Voorraad uit het bestand vervangt de huidige spools van dit filament.
                        # Tags op spools gaan mee naar de spool op dezelfde plek in de lijst
                        # (export en lijst gebruiken dezelfde volgorde).
                        old_tags = [
                            [t["uid"] for t in c.execute("SELECT uid FROM tags WHERE spool_id = ?", (sp["id"],))]
                            for sp in c.execute(
                                f"SELECT id FROM spools WHERE filament_id = ? ORDER BY {SPOOL_ORDER}", (r["id"],)
                            ).fetchall()
                        ]
                        c.execute("DELETE FROM spools WHERE filament_id = ?", (r["id"],))
                        for i, sp in enumerate(r["spools"]):
                            sp = dict(sp)
                            # Tags uit het bestand; oudere back-ups zonder tags: de vorige op deze plek.
                            uids = sp.pop(transfer.TAGS_KEY, None)
                            if uids is None:
                                uids = old_tags[i] if i < len(old_tags) else []
                            sv = {**sp, "filament_id": r["id"], "created_at": now, "updated_at": now}
                            cur = c.execute(
                                f"INSERT INTO spools ({', '.join(sv)}) VALUES ({', '.join(':' + k for k in sv)})", sv
                            )
                            for uid in uids:
                                put_tag(c, uid, None, cur.lastrowid, now)
                    new_f = fetch(c, r["id"])
                    if old_f is None:
                        history.record(c, fid=r["id"], label=history.label_of(plain(new_f)), kind="import",
                                       before={}, after={"nieuw": True}, user=who(request))
                    else:
                        before, after = history.diff(plain(old_f), plain(new_f))
                        history.record(c, fid=r["id"], label=history.label_of(plain(new_f)), kind="import",
                                       before=before, after=after, user=who(request))
                    if r.get("variants") is not None:
                        c.execute("DELETE FROM variants WHERE filament_id = ?", (r["id"],))
                        for nozzle, vals in r["variants"].items():
                            vrow = {**{k: vals.get(k) for k in variants.VARIANT_FIELDS},
                                    "filament_id": r["id"], "nozzle": nozzle, "updated_at": now}
                            c.execute(f"INSERT INTO variants ({', '.join(vrow)}) VALUES ({', '.join(':' + k for k in vrow)})", vrow)
                    if r.get("tags") is not None:
                        c.execute("DELETE FROM tags WHERE filament_id = ?", (r["id"],))
                        for uid in r["tags"]:
                            put_tag(c, uid, r["id"], None, now)
        for r in result["rows"]:
            r.pop("values", None)
            r.pop("spools", None)
            r.pop("tags", None)
            r.pop("variants", None)
        result["format"] = fmt
        result["dry_run"] = dry_run
        return result

    # ---------- foto's ----------
    @app.post("/api/filaments/{fid}/photo", response_model=Filament)
    async def upload_photo(fid: str, file: UploadFile = File(...)):
        fid = resolve_id(fid)
        data = await file.read(photos.MAX_UPLOAD_BYTES + 1)
        try:
            jpeg = photos.process(data)
        except photos.PhotoError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from None
        with conn() as c:
            existing = fetch(c, fid)
            if not existing:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
            name = photos.new_name(fid)
            (settings.photos_dir / name).write_bytes(jpeg)
            c.execute("UPDATE filaments SET photo = ?, updated_at = ? WHERE id = ?", (name, _now(), fid))
            updated = fetch(c, fid)
        photos.remove(settings.photos_dir, existing.photo)
        return updated

    @app.delete("/api/filaments/{fid}/photo", response_model=Filament)
    def delete_photo(fid: str):
        fid = resolve_id(fid)
        with conn() as c:
            existing = fetch(c, fid)
            if not existing:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Geen filament met dit ID")
            c.execute("UPDATE filaments SET photo = NULL, updated_at = ? WHERE id = ?", (_now(), fid))
            updated = fetch(c, fid)
        photos.remove(settings.photos_dir, existing.photo)
        return updated

    @app.get("/photos/{name}", include_in_schema=False)
    def get_photo(name: str):
        path = photos.safe_path(settings.photos_dir, name)
        if not path or not path.is_file():
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Foto niet gevonden")
        # Bestandsnaam verandert bij elke nieuwe foto, dus lang cachen is veilig.
        return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=31536000, immutable"})

    # ---------- back-ups ----------
    def backup_status() -> dict:
        folder = settings.backups.resolve()
        data = settings.data_dir.resolve()
        return {
            "dir": str(settings.backups),
            "same_disk": folder == data or data in folder.parents or _same_device(folder, data),
            "auto": pref().backup_keep > 0, "keep": pref().backup_keep, "hour": pref().backup_hour,
            "last": backup.read_status(settings.backups) or None,
            "problem": backup.problem(settings.backups, pref().backup_keep > 0),
            "backups": [{k: v for k, v in b.items() if k != "fingerprint"} for b in backup.list_backups(settings.backups)],
        }

    @app.get("/api/backups")
    def list_backups():
        return backup_status()

    @app.post("/api/backups", status_code=status.HTTP_201_CREATED)
    async def create_backup():
        try:
            made = await asyncio.to_thread(backup.create, settings.db_path, settings.photos_dir, settings.backups,
                                           "handmatig", keep_auto=pref().backup_keep)
        except OSError as exc:
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Back-up mislukt: {exc}") from None
        return {k: v for k, v in made.items() if k != "fingerprint"}

    def backup_path(name: str) -> Path:
        try:
            return backup.path_for(settings.backups, name)
        except (backup.BackupError, FileNotFoundError):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Back-up niet gevonden") from None

    @app.get("/api/backups/{name}")
    def download_backup(name: str):
        return FileResponse(backup_path(name), media_type="application/zip", filename=name,
                            headers={"Cache-Control": "no-store"})

    @app.delete("/api/backups/{name}", status_code=status.HTTP_204_NO_CONTENT)
    def delete_backup(name: str):
        backup_path(name).unlink(missing_ok=True)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    async def do_restore(path: Path) -> dict:
        try:
            result = await asyncio.to_thread(backup.restore, path, settings.db_path, settings.photos_dir,
                                             settings.backups, pref().backup_keep)
        except backup.BackupError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from None
        except OSError as exc:
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Terugzetten mislukt: {exc}") from None
        log.warning("Back-up teruggezet (%s); veiligheidskopie %s", path.name, result["safety"])
        hub.publish({"type": "restored", **result})
        return result

    @app.post("/api/backups/restore")
    async def restore_upload(file: UploadFile = File(...)):
        """Terugzetten uit een geüpload zipbestand (bv. van een andere schijf of computer)."""
        try:
            settings.backups.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, f"Back-upmap niet bruikbaar: {exc}") from None
        tmp = settings.backups / f".upload-{os.getpid()}-{id(file)}.zip"
        try:
            size = 0
            with open(tmp, "wb") as out:
                while chunk := await file.read(1024 * 1024):
                    size += len(chunk)
                    if size > backup.MAX_UPLOAD:
                        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Bestand is te groot")
                    out.write(chunk)
            return await do_restore(tmp)
        finally:
            tmp.unlink(missing_ok=True)

    @app.post("/api/backups/{name}/restore")
    async def restore_backup(name: str):
        return await do_restore(backup_path(name))

    # ---------- frontend ----------
    index_html = render_index(build)

    @app.get("/", include_in_schema=False)
    def index():
        return HTMLResponse(index_html)

    def own_url(request: Request) -> str:
        """Adres waarop deze aanvraag binnenkwam; achter cloudflared is dat https."""
        proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
        host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
        return f"{'https' if proto == 'https' else 'http'}://{host.split(',')[0].strip()}"

    @app.get("/labels", include_in_schema=False)
    def labels_page(
        request: Request,
        format: str = "a4-24",
        which: Literal["all", "stock", "selected"] = "all",
        material: str = "",
        archived: bool = False,
        start: int = 1,
        temps: bool = False,
        color: bool = False,
        base: Optional[str] = None,
        w: Optional[float] = None,
        h: Optional[float] = None,
        id: list[str] = Query(default=[]),
    ):
        """Printbare pagina met een QR-label per filament (A4-stickervel of labelprinter)."""
        if "format" not in request.query_params:
            color = True  # eerste bezoek: kleurbolletje standaard aan
        sheet = labels.sheet_for(format, w, h)
        fallback = pref().public_url or own_url(request)
        target = labels.clean_base(base, fallback)
        chosen = sorted({fid for fid in (normalize_id(i) for i in id) if fid})
        with conn() as c:
            rows = [dict(r) for r in c.execute(
                "SELECT id, brand, material, color_name, color_hex, nozzle_temp_first, nozzle_temp, bed_temp, archived"
                " FROM filaments ORDER BY id")]
            stock = spools.stock_map(c, pref().low_stock) if which == "stock" else {}
        visible = [r for r in rows if archived or not r["archived"]]
        materials = sorted({r["material"] for r in visible}, key=str.casefold)
        picked = visible
        if which == "selected":
            picked = [r for r in rows if r["id"] in chosen]
        elif which == "stock":
            picked = [r for r in picked if stock.get(r["id"]) and stock[r["id"]].state in ("ok", "low")]
        if material:
            picked = [r for r in picked if r["material"].casefold() == material.casefold()]
        page = labels.render_page(
            filaments=picked, all_filaments=[r for r in rows if r in visible or r["id"] in chosen], materials=materials, sheet=sheet,
            fmt=format if format in labels.FORMATS else "a4-24", which=which, material=material, archived=archived,
            start=start, show_temps=temps, show_color=color, base=target, chosen=chosen, version=__version__,
        )
        return HTMLResponse(page, headers={"Cache-Control": "no-store"})

    @app.get("/f/{fid}", include_in_schema=False)
    def deep_link(fid: str):
        # De frontend leest het ID uit de URL en selecteert het filament.
        return HTMLResponse(index_html)

    sw_js = render_sw(build)

    @app.get("/sw.js", include_in_schema=False)
    def service_worker():
        # Altijd opnieuw controleren: zo pikt de app een nieuwe versie bij de volgende start op.
        return Response(sw_js, media_type="text/javascript; charset=utf-8",
                        headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon():
        return FileResponse(STATIC_DIR / "icons" / "favicon.png", media_type="image/png")

    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    return app


app = create_app()
