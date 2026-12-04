# Handsoff — Filament-wiel

## The goal
Self-hosted webapp (één Docker-container, FastAPI + SQLite) met per filament de gekalibreerde
printinstellingen. Hoofdscherm: draaibaar kleurenwiel + zoeken op sample-ID (`F012`).
Bouwvolgorde (spec §10): (1) backend + datamodel + API-tests, (2) Docker, (3) wiel + zoeken + kaart,
(4) beheerformulier + foto's, (5) import/export, (6) speciale kleuren + mobiel.

## Where things stand
Onderdelen 1, 2 en 3 zijn af, plus **login voor toegang van buitenaf** (vervangt basic auth) en
**standaardweergave = ringen**. Zie de secties onderaan; de laatste sectie is de actuele stand.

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
Zie de laatste sectie (onderdeel 3).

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

---

## Onderdeel 3 — Wiel, zoeken en detailkaart

### Where things stand
Af. **56 pytest-tests** en **23 browserchecks** (Playwright, `tests/e2e/wheel.e2e.js`) slagen, zonder
console-fouten. Gecontroleerd tegen de 15 voorbeeldfilamenten uit `seed/example.csv`:

| Check | Resultaat |
|---|---|
| `f12` intypen → wiel draait naar F012, kaart toont profiel + "niet gekalibreerd" | OK |
| `F404` → "Geen filament met dit ID" | OK |
| `petg` → resultatenlijst (4), klik selecteert | OK |
| Gearchiveerd (TPU) vindbaar met zoeken, kaart zonder wielselectie | OK |
| Pijltjestoetsen ← → | OK |
| Scrollwiel: 1 klik = 1 segment | OK |
| Klik op segment → draait naar de pijl | OK |
| Slepen kwart slag → snapt naar segment onder de pijl | OK |
| Ringen ↔ filter, onthouden na herladen | OK |
| Zoeken in filterweergave wisselt naar het juiste materiaal | OK |
| `/f/f9` opent F009 | OK |
| Kopieerknop (ook via http in het LAN, met terugvaloptie) | OK |
| 360 px breed: geen horizontale scroll | OK |

Screenshots: `docs/screenshots/` (desktop ringen, desktop filter, mobiel 360 px licht en donker).

### Files involved
| Bestand | Inhoud |
|---|---|
| `app/static/index.html` | opbouw: zoekbalk, weergaveschakelaar, materiaalknoppen, wiel, kaart |
| `app/static/wheel.js` | `Wheel`-klasse (SVG): ringen, rotatie, snappen, slepen/scroll/klik/toetsen, afwerkingen |
| `app/static/app.js` | data laden, weergaven, zoeken, detailkaart, verwijderen, deep links |
| `app/static/style.css` | layout, licht/donker thema, mobiel |
| `seed/example.csv` | 15 voorbeeldfilamenten (alle afwerkingen, 6 materialen, 1 gearchiveerd) |
| `tests/e2e/wheel.e2e.js` | browsertest (los te draaien met Node + Playwright, zie onder) |
| `app/models.py`, `tests/test_api.py` | definitie "gekalibreerd" aangepast |

### What changed
**Wiel (`wheel.js`)**
- Elke ring heeft een **eigen rotatie**. Slepen draait de ring waarop je begint; na loslaten snapt die
  (ease-out, 260 ms) en wordt het segment onder de pijl geselecteerd. Dat is iets ruimer dan de spec
  ("draaien selecteert in de buitenste ring"): je kunt ook binnenringen draaien. Scroll en pijltjes werken
  op de ring van de huidige selectie (standaard de buitenste).
- Klik versus sleep: onder 3° beweging telt het als klik.
- Tijdens slepen toont het midden live het ID onder de pijl; de kaart wisselt pas bij loslaten.
- **Neutralen**: komen achteraan (sortering van de API, `sort=hue`) met een scheidingslijn aan beide kanten
  van de sector. Zelfde regel in JS als in `app/colors.py`.
- **Afwerkingen**: silk = glansverloop, transparent = dambordpatroon + halfdoorzichtige kleur + strepen,
  glitter = stippen, multicolor = segment opgedeeld in alle kleuren. Matte = gewone kleur.
- Dunne contour om elke ring, zodat zwart in donker thema en wit in licht thema zichtbaar blijft.
- Selectie: dikke rand om het segment + ID en materiaal in het midden.

**Weergaven (`app.js`)**
- Ringen: één ring per materiaal, grootste groep buiten; legenda "Buiten → binnen: PETG (4) · PLA (4) …".
  Materialen worden hoofdletterongevoelig gegroepeerd.
- Filter: knoppen `Alle (14)`, `PETG (4)`, …; gekozen materiaal wordt ook onthouden. Extra t.o.v. de spec:
  een knop **Alle**.
- Standaard (nog niets onthouden): **ringen onder 60 filamenten, filter vanaf 60**. Open beslissing §8.2
  verandert hier alleen nog een regel.

**Zoeken**
- Lijkt de invoer op een ID (`f12`, `F012`, `F 12`) → na 350 ms of direct bij Enter springt het wiel ernaartoe.
  De korte wachttijd voorkomt dat je tijdens het typen van "f12" eerst langs F001 springt.
- Vrije tekst: alle woorden moeten voorkomen in ID/merk/materiaal/kleur/profiel/notities. Max. 8 resultaten,
  gearchiveerde onderaan met label. ↑ ↓ Enter Esc werken.
- `/` focust het zoekveld.
- Selectie zet de URL op `/f/F012` (`replaceState`), dus de adresbalk is altijd een deelbare link.

**Kaart**
- Kleurbol (conic-gradient bij multicolor), naam, ID, badges (materiaal, afwerking, "niet gekalibreerd",
  "gearchiveerd"), slicerprofiel met kopieerknop, alle waarden met `—` als ze leeg zijn, notities, foto
  (als die er is).
- Getallen in Nederlandse notatie (`0,95`).
- **Verwijderen** werkt (met bevestiging) en selecteert daarna de buur in het wiel.
- **Bewerken en Dupliceren staan uit** (grijs, tooltip "Volgt in onderdeel 4").

**Backend**
- "Gekalibreerd" betekent nu: minstens één van flow ratio, pressure advance, max volumetric speed of
  retractielengte is ingevuld. Temperaturen tellen niet meer mee: dat zijn basisinstellingen, geen
  uitkomst van een kalibratietest. Test toegevoegd.

### What failed + why
- **Transparante en multicolor segmenten waren zwart.** Het randpad over die segmenten had geen `fill`,
  en SVG vult dan standaard zwart. Opgelost met `fill="none"`.
- **Zwart segment onzichtbaar in donker thema** (zwart op bijna-zwart). Opgelost met een contour om
  elke ring.
- **F012 kreeg geen badge "niet gekalibreerd"** terwijl er alleen temperaturen waren ingevuld.
  De definitie was te ruim; aangepast (zie hierboven).
- Een browsercheck ("klik op segment") faalde eerst door de test zelf: Playwright klikt op het midden van
  de bounding box van een gebogen segment, en dat punt ligt soms op de buurman. De test rekent nu het echte
  middelpunt van het segment uit. In de app zelf was er niets mis.

### Browsertest draaien
```bash
DATA_DIR=./data uvicorn app.main:app --port 8090
```
Vul de database met de voorbeelddata (import volgt in onderdeel 5; nu via `POST /api/filaments`), dan:
```bash
SHOTS_DIR=/tmp/shots/ node tests/e2e/wheel.e2e.js
```
De test verwacht de 15 filamenten uit `seed/example.csv`.

### Next step
**Onderdeel 4: beheerformulier + foto's.**
- Formulier voor toevoegen/bewerken/dupliceren met alle velden, voorgesteld ID (`/api/next-id`) en
  voorgestelde profielnaam, kleurkiezer + hexveld, materiaal met suggesties, validatiefouten in het
  Nederlands bij het juiste veld, archiveren.
- `POST /api/filaments/{id}/photo` (Pillow, max. 1200 px, EXIF-rotatie), `GET /photos/{bestand}`,
  foto verwijderen bij verwijderen van het filament (staat al in de API), kleur pikken uit de foto.
- Knop "Nieuw filament" in de topbar.

---

## Tussenstap — Login voor toegang van buitenaf + standaardweergave

### The goal
Beslissingen §8 van de gebruiker:
- Van buitenaf bereikbaar via **cloudflared in Home Assistant**, met een **loginpagina**; geen login
  als je de app in het thuisnetwerk via het IP-adres opent.
- Standaardweergave: **ringen**.

### Where things stand
Af. **79 pytest-tests** slagen (waarvan 23 nieuw voor login), de 23 browserchecks slagen nog steeds
(LAN, zonder login). Ook in Docker met een bridge-netwerk getest:

| Situatie | Resultaat |
|---|---|
| `http://<ip>:8090` vanuit het LAN | 200, geen login |
| Via tunnel (Cloudflare-headers), niet ingelogd | 303 → `/login?next=/f/F001` |
| Inloggen | 303 → terug naar `/f/F001`, cookie gezet |
| Via tunnel met cookie | 200 |
| Uitloggen | terug naar `/login`, cookie weg |
| Fout wachtwoord | "Onjuiste gebruikersnaam of wachtwoord." |

Screenshots: `docs/screenshots/login-mobile.png`, `docs/screenshots/mobile-ingelogd.png`.

### Files involved
| Bestand | Wat |
|---|---|
| `app/auth.py` | nieuw: extern/intern bepalen, sessiecookie, rem op raden, `safe_next` |
| `app/templates/login.html` | nieuw: loginpagina (zelfstandig, licht/donker) |
| `app/main.py` | basic auth vervangen door login-middleware, `/login`, `/logout`, `/api/session` |
| `app/static/app.js`, `index.html`, `style.css` | standaard ringen; knop Uitloggen (alleen als je ingelogd bent) |
| `Dockerfile` | `--proxy-headers` eruit, `--no-server-header` erin |
| `docker-compose.yml` | `AUTH_USERNAME` / `AUTH_PASSWORD` (+ uitgecommentarieerd `AUTH_MODE`, `SESSION_DAYS`) |
| `tests/test_auth.py` | nieuw; `tests/conftest.py` en `tests/test_api.py` draaien nu als LAN-client |

### What changed
**Hoe de app "van buitenaf" herkent** (`app/auth.py`):
- Login verplicht als het request een proxy-header heeft (`Cf-Connecting-Ip`, `Cf-Ray`,
  `X-Forwarded-For`, `Forwarded`) **of** als het directe IP-adres niet privé/loopback/link-local is.
- cloudflared draait zelf in je LAN, dus het directe adres is privé; de headers die Cloudflare zelf zet
  en die een bezoeker niet kan weghalen, maken het verkeer toch "extern". Daarom zijn beide controles nodig.
- Iemand in het LAN kan alleen zichzelf een login opleggen door zulke headers mee te sturen, niet omzeilen.
- **Faalt veilig**: zonder `AUTH_USERNAME`/`AUTH_PASSWORD` geeft toegang van buitenaf een 403 met uitleg,
  zodat de tunnel nooit per ongeluk een open app publiceert.
- `uvicorn` draait nu **zonder** `--proxy-headers`. Anders zou uvicorn het client-adres vervangen door wat
  in `X-Forwarded-For` staat.

**Sessie:**
- Cookie `fw_session`: HttpOnly, SameSite=Lax, `Secure` als de bezoeker via https komt (Cloudflare).
- HMAC-ondertekend. De sleutel komt uit `SESSION_SECRET` of uit een willekeurige sleutel in
  `/data/session_secret` (chmod 600), dus sessies overleven een herstart en rebuild.
- Het wachtwoord zit in de sleutel: wachtwoord wijzigen logt iedereen uit.
- "Ingelogd blijven" (standaard aan) = 30 dagen (`SESSION_DAYS`). Uit = cookie tot de browser sluit
  (max. 12 uur).
- **Rem op raden**: na 10 mislukte pogingen per IP (het echte bezoekers-IP uit `Cf-Connecting-Ip`)
  15 minuten geblokkeerd (429). Mislukte logins komen in de containerlog.
- Geen open redirect: `next` mag alleen een lokaal pad zijn.

**Gedrag zonder login:** pagina's sturen door naar `/login`; `/api/*` en `/photos/*` geven 401 JSON.
Altijd open: `/healthz` en `/login`.

**`AUTH_MODE`**: `external` (standaard), `always` (ook in het LAN), `off` (nooit; alleen als je
bijvoorbeeld Cloudflare Access ervoor zet).

**Standaardweergave:** `ringen`, ook boven de 60 filamenten. De laatst gekozen weergave wordt nog steeds
onthouden.

### What failed + why
- Testadres `203.0.113.7` (documentatiebereik) telt in Python's `ipaddress` als "privé", waardoor tests
  met een "publiek" IP geen login vroegen. Echte publieke IP's in de tests gezet. In de praktijk speelt dit
  niet: een bezoeker via de tunnel wordt al aan de Cloudflare-headers herkend.
- De testclient stuurt een `Secure`-cookie niet terug over `http`; die test draait nu over `https`.
- Op mobiel stond Uitloggen op een eigen regel. Nu naast de titel, met het zoekveld eronder.

### Instellen met cloudflared in Home Assistant
1. In `docker-compose.yml` (of de Portainer-stack) `AUTH_USERNAME` en een sterk `AUTH_PASSWORD` invullen
   en de stack opnieuw deployen.
2. In de cloudflared-add-on een hostname toevoegen die naar `http://<ip-van-docker-host>:8090` wijst
   (bij de Cloudflared-add-on van Tobias Brenner: `additional_hosts`).
3. Openen via de publieke hostname → loginpagina. Via `http://<ip>:8090` thuis → direct de app.

### Next step
**Onderdeel 4: beheerformulier + foto's** (zie de vorige sectie). Het ID-formaat hangt af van het
antwoord op de open vraag over de nummering van de samples (§8.3).
