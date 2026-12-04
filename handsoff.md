# Handsoff — Filament-wiel

## The goal
Self-hosted webapp (één Docker-container, FastAPI + SQLite) met per filament de gekalibreerde
printinstellingen. Hoofdscherm: draaibaar kleurenwiel + zoeken op sample-ID (`F012`).
Bouwvolgorde (spec §10): (1) backend + datamodel + API-tests, (2) Docker, (3) wiel + zoeken + kaart,
(4) beheerformulier + foto's, (5) import/export, (6) speciale kleuren + mobiel.

## Where things stand
**Onderdeel 2 (Docker) is af** — zie de sectie "Onderdeel 2" onderaan.

**Onderdeel 1 (backend + datamodel + API-tests) is af.** 55 tests slagen (`pytest`).
Handmatig gecontroleerd met een echte uvicorn-server: `/healthz`, POST zonder ID → `F001`, GET via `f1`.

Werkt:
- Migratiesysteem (`schema_version` + genummerde SQL-bestanden, één transactie per migratie).
- CRUD: `GET/POST /api/filaments`, `GET/PUT/DELETE /api/filaments/{id}`, `GET /api/next-id`, `GET /healthz`.
- Lijst-filters: `material` (hoofdletterongevoelig), `q` (alle woorden moeten matchen in id/merk/materiaal/
  kleurnaam/profiel/notities; `f12` matcht ook exact `F012`), `archived=false|true|all` (standaard `false`),
  `sort=id|hue`.
- `/` en `/f/{id}` serveren `index.html` (nu een placeholder).
- Basic auth via `BASIC_AUTH_USER` / `BASIC_AUTH_PASSWORD`; `/healthz` blijft open voor de Docker-healthcheck.

Nog niet gebouwd (hoort bij latere onderdelen): foto-upload + `/photos/{bestand}` (4), export/import (5),
`seed/example.csv` (5), de hele frontend (3).

## Files involved
| Bestand | Inhoud |
|---|---|
| `app/main.py` | `create_app(settings)`, `Settings` (env: `DATA_DIR`, `BASIC_AUTH_*`), alle routes |
| `app/db.py` | SQLite-verbinding, `migrate()` |
| `app/models.py` | `FilamentIn` (validatie), `Filament` (uitvoer), `normalize_id`, `default_profile` |
| `app/colors.py` | `normalize_hex`, `hex_to_hsl`, `is_neutral`, `wheel_sort_key` |
| `migrations/001_init.sql` | tabel `filaments` + indexen |
| `app/static/index.html` | placeholder |
| `tests/test_api.py`, `tests/test_colors.py`, `tests/conftest.py` | tests |
| `requirements.txt`, `requirements-dev.txt`, `pytest.ini`, `.gitignore` | |

## What changed
Alles nieuw (repo was leeg). Keuzes die niet letterlijk in de spec stonden:
- **ID-normalisatie overal**: `f12`, `F12`, `f012` → `F012` (ook in API-paden en bij POST/PUT).
- **POST zonder `id`** krijgt automatisch het volgende ID.
- **`next-id` = hoogste nummer + 1** (gearchiveerde tellen mee), niet het laagste gat. Zo krijgt een nieuw
  filament nooit het nummer van een verwijderd sample dat misschien nog in de bak ligt.
- **PUT met ander `id` hernoemt** het record (409 als het nieuwe ID al bestaat).
- **Leeg `slicer_profile`** → standaardnaam `{id} {merk} {type} {kleurnaam}`, ook bij PUT.
- **Lege strings → `null`** (formulier/CSV-vriendelijk). Onbekende velden → 422.
- **`extra_colors`** accepteert een JSON-array of een string `#FF0000;#00FF00`; max 8; hex genormaliseerd.
  `finish=multicolor` zonder extra kleuren → 422.
- **Grenzen** uit §4; zelf gekozen waar de spec niets zei: `dry_temp` 20–120 °C, `dry_hours` 0–96.
- **Neutraal** = saturatie < 0,15 **of** lichtheid < 0,10 **of** > 0,95 (bijna-zwart met een tintje, zoals
  `#101820`, hoort visueel bij zwart). Neutralen sorteren licht → donker.
- **`calibrated`** (afgeleid veld in de uitvoer): `true` zodra één van de temperatuur/flow/PA/retractie/MVS-
  velden gevuld is. De frontend gebruikt dit voor de badge "niet gekalibreerd".
- Timestamps in UTC ISO-8601.

## What failed + why
- **Alle requests gaven `TypeError: get_logger() takes 1 positional argument`.** fastapi 0.165.1 (nieuwste)
  hangt af van `opentelemetry-api` en roept `opentelemetry._logs.get_logger` aan met een signatuur die in
  `opentelemetry-api 1.46.0` is veranderd. Opgelost door `opentelemetry-api==1.45.3` vast te pinnen in
  `requirements.txt`. Bij een latere fastapi-upgrade de pin opnieuw bekijken.
- Eerste neutraal-drempel (L < 0,08) ving `#101820` (L ≈ 0,094) niet; verhoogd naar 0,10.
- Waarschuwing (geen fout): Starlette meldt dat `httpx` in de TestClient deprecated is ten gunste van `httpx2`.

## Next step
**Onderdeel 3: wiel + zoeken + detailkaart** (frontend in `app/static/`).

Nog open beslissingen (spec §8): toegang van buitenaf (basic auth aan?), standaardweergave ringen/filter,
en of de bestaande samplenummering op `F###` aansluit.

### Lokaal draaien (zonder Docker)
```bash
python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
pytest
DATA_DIR=./data uvicorn app.main:app --port 8090
```

---

## Onderdeel 2 — Docker

### Where things stand
Af en getest met een echte Docker-daemon:
- `docker compose up -d` → container wordt **healthy** (HEALTHCHECK op `/healthz`).
- Draait als **uid 1000 (`app`)**, niet als root.
- Filament `F012` aangemaakt → blijft bestaan na `docker compose restart` **en** na `docker compose down` +
  `up --force-recreate` (named volume `filament-data`).
- `PORT=8091` + `BASIC_AUTH_USER/PASSWORD` via `docker run`: healthy, zonder login 401, met login 200.
- `TZ=Europe/Amsterdam` werkt (container-tijd in CET).

### Files involved
`Dockerfile`, `.dockerignore`, `docker-compose.yml`.

### What changed
- `Dockerfile`: `python:3.12-slim`, dependencies in een eigen laag (snelle rebuilds), non-root user `app`
  (uid/gid 1000), `/data` als volume, `HEALTHCHECK` met Python's `urllib` (geen curl nodig in slim),
  `uvicorn` op `${PORT}` met `--proxy-headers` (voor achter een reverse proxy).
- `docker-compose.yml`: precies de spec, plus uitgecommentarieerde `BASIC_AUTH_*`-regels.
- `.dockerignore`: houdt `.venv`, `.git`, tests, data en markdown uit de image.

### What failed + why
- **Docker Hub gaf `429 Too Many Requests`** bij het ophalen van `python:3.12-slim` (anonieme pull-limiet
  in deze cloudomgeving). Voor de test opgehaald via `mirror.gcr.io/library/python:3.12-slim` en lokaal
  getagd. Het `Dockerfile` zelf gebruikt gewoon `python:3.12-slim`; thuis/in Portainer speelt dit niet.
- In deze sandbox kan een build-container niet zonder de proxy + CA-certificaat van de sandbox bij PyPI.
  De test-build gebruikte daarom een kopie van de build-context met dat certificaat erbij. **Niets daarvan
  staat in de repo**; de echte `Dockerfile` heeft dit niet nodig.

### Gebruik in Portainer
Stacks → Add stack → *Repository* → deze GitHub-repo, compose path `docker-compose.yml`. Of lokaal:
```bash
docker compose up -d --build
```
Back-up: het volume `filament-data` (of later de JSON-export).

### Next step
Onderdeel 3: wiel + zoeken + detailkaart.
