# Handsoff — Filament-wiel

## The goal
Self-hosted webapp (één Docker-container, FastAPI + SQLite) met per filament de gekalibreerde
printinstellingen. Hoofdscherm: draaibaar kleurenwiel + zoeken op sample-ID (`F012`).
Bouwvolgorde (spec §10): (1) backend + datamodel + API-tests, (2) Docker, (3) wiel + zoeken + kaart,
(4) beheerformulier + foto's, (5) import/export, (6) speciale kleuren + mobiel.

## Where things stand
**Alle zes onderdelen zijn af** (bouwvolgorde compleet, acceptatiecriteria §9 nagelopen), daarna **voorraad per spool** (onderdeel 7) en een **visuele restyle** (onderdeel 8), plus **login voor toegang van buitenaf** (vervangt basic auth) en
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
1. In de Portainer-stack bij *Environment variables* `AUTH_PASSWORD` (en eventueel `AUTH_USERNAME`,
   standaard `admin`) invullen en de stack opnieuw deployen. Niet in `docker-compose.yml` zelf: dat
   bestand staat op GitHub. Lokaal kan het ook in een `.env`-bestand naast de compose (staat in `.gitignore`).
2. In de cloudflared-add-on een hostname toevoegen die naar `http://<ip-van-docker-host>:8090` wijst
   (bij de Cloudflared-add-on van Tobias Brenner: `additional_hosts`).
3. Openen via de publieke hostname → loginpagina. Via `http://<ip>:8090` thuis → direct de app.

### Next step
Onderdeel 4 (zie hieronder). §8.3 is beslist: de bak heeft nog geen nummers, dus `F###` blijft.

---

## Onderdeel 4 — Beheerformulier en foto's

### The goal
Filamenten toevoegen, bewerken, dupliceren, archiveren en verwijderen vanuit de app, met validatie,
foto-upload en kleur pikken uit de foto (spec §3.3, §3.4, §5).

### Where things stand
Af.
- **88 pytest-tests** slagen, waarvan 9 nieuw voor foto's.
- **27 nieuwe browserchecks** (`tests/e2e/form.e2e.js`) slagen.
- De **23 wielchecks** slagen nog.
- Foto-upload ook getest in de Docker-image (non-root, volume): upload → 200, JPEG wordt geserveerd.

| Check | Resultaat |
|---|---|
| Nieuw: ID voorgesteld (F016), verplichte velden gemeld | OK |
| Profielnaam volgt merk/type/kleur tot je hem zelf aanpast | OK |
| Hexveld ↔ kleurkiezer gekoppeld | OK |
| Grenzen (nozzle max 350) met Nederlandse melding bij het veld | OK |
| Decimale komma (`0,97`) | OK |
| Foto kiezen → na opslaan geüpload en verkleind tot 1200×800 | OK |
| Kleur pikken: tik in de foto → `#DC2829` (origineel `#DC2828`, verschil door JPEG) | OK |
| ID-conflict bij hernoemen → "ID F001 bestaat al" bij het ID-veld | OK |
| Dupliceren: nieuw ID, merk/type/temperaturen mee, kleur/flow/PA leeg | OK |
| Multicolor: extra kleuren toevoegen, segment in 3 delen in het wiel | OK |
| Archiveren → uit het wiel; Terugzetten → weer erin | OK |
| Esc met wijzigingen → bevestiging, niets opgeslagen | OK |
| Mobiel 360 px: formulier schermvullend, geen horizontale scroll | OK |

Screenshots: `docs/screenshots/formulier-desktop.png`, `formulier-mobiel.png`, `formulier-mobiel-foto.png`.

### Files involved
| Bestand | Wat |
|---|---|
| `app/photos.py` | nieuw: verwerken (EXIF-rotatie, max. 1200 px, JPEG q85, zonder EXIF/GPS), veilige paden |
| `app/main.py` | `POST/DELETE /api/filaments/{id}/photo`, `GET /photos/{naam}` |
| `app/models.py` | definitie "gekalibreerd" aangescherpt (zie onder) |
| `app/static/form.js` | nieuw: `Editor`-klasse (formulier in `<dialog>`) |
| `app/static/app.js` | knop + Nieuw, Bewerken/Dupliceren/Archiveren op de kaart, na opslaan herladen en selecteren |
| `app/static/index.html`, `style.css` | dialoog, formulieropmaak, mobiel schermvullend |
| `tests/test_photos.py`, `tests/e2e/form.e2e.js` | nieuw |

### What changed
**Formulier** (`form.js`, opent als dialoog; op een telefoon schermvullend):
- Groepen: Filament · Slicerprofiel · Temperaturen · Kalibratie · Drogen · Notities en foto · Gearchiveerd.
- **ID**: bij nieuw/dupliceren het volgende vrije nummer; `f16` wordt `F016`. Bij bewerken kun je
  hernoemen, met een waarschuwing dat sample en slicerprofiel dan ook moeten veranderen.
- **Merk** met suggesties uit je bestaande merken. **Materiaal** met suggesties uit §3.4 plus je
  eigen materialen.
- **Kleur**: kleurkiezer en hexveld, aan elkaar gekoppeld; `3eb489` en `#abc` worden genormaliseerd.
- **Afwerking** als keuzelijst. Bij Multicolor verschijnt een lijst met extra kleuren.
- **Slicerprofiel** volgt automatisch `{id} {merk} {type} {kleur}` zolang je het niet zelf aanpast.
  Knop "Standaard" zet de voorgestelde naam terug.
- **Kalibratiedatum** met knop "Vandaag".
- **Getallen** zijn tekstvelden met numeriek toetsenbord, komma en punt allebei goed (zie What failed).
- **Validatie** eerst in de browser, daarna de server. Serverfouten (422) worden per veld in het
  Nederlands getoond; een ID-conflict (409) bij het ID-veld. Het formulier scrolt naar de eerste fout.
- **Sluiten** (✕, Annuleren, Esc) vraagt om bevestiging als er iets gewijzigd is.
- Op een touchscreen geen autofocus, zodat het toetsenbord het formulier niet meteen bedekt.

**Dupliceren** neemt merk, materiaal, afwerking, kleur (als startpunt), temperaturen, retractie,
max volumetric speed en drogen over. Kleurnaam, flow ratio, pressure advance, kalibratiedatum,
notities en foto blijven leeg: die horen bij één spoel.

**"Gekalibreerd"** betekent nu: flow ratio of pressure advance is ingevuld. Retractie en max
volumetric speed tellen niet meer mee, omdat ze bij dupliceren worden overgenomen. Anders zou een vers
duplicaat ten onrechte "gekalibreerd" heten.

**Kaart**: Bewerken en Dupliceren werken nu. Nieuwe knop **Archiveren / Terugzetten**.

**Foto's**:
- De upload gebeurt na het opslaan van het filament, zodat het ook bij een nieuw filament werkt.
- Bestandsnaam `F016-<8 hex>.jpg`. Een nieuwe foto krijgt een nieuwe URL, dus de browser mag lang
  cachen. De oude foto wordt verwijderd.
- Grenzen: max. 20 MB, max. 60 megapixel (beschermt tegen een afbeelding die als "decompression
  bomb" geheugen opvreet). PNG met transparantie krijgt een witte achtergrond.
- `/photos/` serveert alleen namen in de vorm `F###-xxxxxxxx.jpg`, dus geen toegang tot
  `filaments.db` of `session_secret`. Getest.
- **Kleur pikken** gebeurt in de browser: het gemiddelde van 7×7 pixels rond de plek waar je tikt.
  Werkt al vóór het opslaan, op de lokaal gekozen foto.

### What failed + why
- **`type="number"` en de decimale komma**: Chrome (Engelse locale) gaf voor `0,97` een lege waarde
  door, zonder melding. Het getal zou zo stil verloren gaan. Vervangen door tekstvelden met
  `inputmode="decimal"` en eigen parsing.
- **Extra kleuren zichtbaar bij afwerking Normaal**: `.editor .field { display:flex }` overschreef
  het `hidden`-attribuut. Opgelost met `.editor [hidden] { display:none !important }`.
- **Eenheden op een eigen regel** (label als flexbox). Label en eenheid staan nu in één `<span>`.
  "Nozzle overige lagen" ingekort tot "Nozzle overig", zodat de velden op één lijn staan.
- **Dubbele listener**: een tekstvervanging plaatste de klik-handler van "+ Nieuw" ook in `render()`
  (zou bij elke render een extra handler toevoegen). Meteen gevonden en verwijderd.
- **Testfouten (niet in de app)**: de selector `button[type=submit]` raakte ook de verborgen
  uitlogknop, en een gesloten `<dialog>` is nooit "visible". Allebei in de test aangepast.
- **Docker-daemon was gestopt** na een herstart van de cloudomgeving. Opnieuw gestart; geen gevolgen
  voor de code.
- **Niet ondersteund: HEIC.** Pillow leest HEIC (iPhone-formaat) niet zonder extra plugin. iOS Safari
  zet foto's bij uploaden normaal om naar JPEG; lukt dat niet, dan krijg je een duidelijke foutmelding.

### Browsertests draaien
```bash
DATA_DIR=./data uvicorn app.main:app --port 8090
```
Voorbeelddata laden (tot onderdeel 5 via `POST /api/filaments`), dan:
```bash
node tests/e2e/wheel.e2e.js
```
```bash
SAMPLE_JPG=/pad/naar/foto.jpg node tests/e2e/form.e2e.js
```
`form.e2e.js` verwacht een verse database met precies de 15 voorbeeldfilamenten. De foto moet een rood
vlak in het midden hebben (de test controleert het kleur pikken).

### Next step
**Onderdeel 5: import/export.**
- `GET /api/export?format=json|csv`.
- `POST /api/import?dry_run=true|false`, met per regel nieuw / gewijzigd / overgeslagen (+ reden).
- Voorbeeldweergave in de app vóór opslaan; knoppen voor export en import in de app.
- `seed/example.csv` wordt dan importeerbaar via de app.
- Het tijdelijke seed-script is dan niet meer nodig.

---

## Tussenstap — wachtwoord uit `docker-compose.yml`

### What changed
- `docker-compose.yml` had `AUTH_PASSWORD=verander-mij` letterlijk staan, dus op GitHub. Nu
  `AUTH_PASSWORD=${AUTH_PASSWORD:-}` en `AUTH_USERNAME=${AUTH_USERNAME:-admin}`; de waarden komen uit
  de Portainer-stackvariabelen of een `.env`-bestand.
- Leeg wachtwoord = toegang van buitenaf geweigerd (403), thuis werkt alles. Gecontroleerd met
  `docker compose config`.
- `.env` staat in `.gitignore`.

### Next step
Onderdeel 5: import/export (ongewijzigd).

---

## Tussenstap — Data op `/mnt/internemedia`, stack via Portainer Web editor

### The goal
Gebruiker zet de stack op via **Portainer → Web editor** (compose plakken, geen repository) en wil de
data in **`/mnt/internemedia`**.

### Where things stand
Af en getest met Docker:

| Check | Resultaat |
|---|---|
| Bind mount naar een nog niet bestaande map (Docker maakt hem als root) | healthy, map wordt van 1000:1000 |
| App-proces | uid/gid 1000, niet root |
| `filaments.db`, `photos/`, `session_secret` op de host | aanwezig, eigenaar 1000 |
| Nieuwe container op dezelfde map | data nog aanwezig |
| `PUID=1001 PGID=1001` | proces en bestanden 1001 |
| Map read-only | stopt met duidelijke foutmelding + oplossing |
| `docker build https://github.com/Patrick-Ster/FilamentColourPicker.git#main` | broncode wordt opgehaald; `pip install` faalt alleen in deze sandbox (geen internet in build-containers) |

### Files involved
`entrypoint.sh` (nieuw), `Dockerfile`, `docker-compose.portainer.yml` (nieuw), `docker-compose.yml`,
`.gitattributes` (nieuw).

### What changed
- **`entrypoint.sh`**:
  - start als root, maakt `/data/photos` aan en zet de eigenaar van `/data` op `PUID:PGID`
    (standaard 1000:1000), alleen als dat nog niet klopt;
  - controleert of de map schrijfbaar is;
  - start daarna uvicorn met `setpriv` als die gebruiker. De app zelf draait nooit als root.
- **`Dockerfile`**: `USER app` vervangen door de entrypoint (`chmod 755` in de image, dus ook goed als
  git het uitvoerbit kwijtraakt).
- **`docker-compose.portainer.yml`**: om te plakken in de Web editor.
  `build.context: https://github.com/Patrick-Ster/FilamentColourPicker.git#main`, volume
  `/mnt/internemedia/filament-wiel:/data`, `PUID`/`PGID`, wachtwoord via stackvariabele.
- **`docker-compose.yml`**: blijft voor bouwen vanuit een checkout; `PUID`/`PGID` toegevoegd.
- **`.gitattributes`**: `.sh` en `Dockerfile` altijd met LF, anders breekt de entrypoint
  (`/bin/sh^M`) bij een checkout op Windows.

### What failed + why
- **Daemon gestopt** na een herstart van de cloudomgeving; opnieuw gestart.
- Een read-only map zonder `photos/` zou op `mkdir` vastlopen zonder duidelijke melding (`set -e`);
  `mkdir` mag nu falen, waarna de schrijfcontrole de duidelijke fout geeft.

### Aandachtspunten
- Is `/mnt/internemedia` een losse schijf die bij het opstarten nog niet gemount is, dan maakt Docker
  de map aan op de systeemschijf en begint de app met een lege database. Zorg dat de schijf in
  `/etc/fstab` staat.
- **NTFS/exFAT**: eigenaar zetten lukt niet (waarschuwing in de log), maar meestal is de map dan voor
  iedereen schrijfbaar en werkt het toch.
- **Netwerkschijf (NFS/SMB)**: SQLite is daar onbetrouwbaar (locking). Gebruik dan een lokale schijf.
- **Bijwerken**: Portainer bouwt niet vanzelf opnieuw. Stack openen → "Update the stack" (Re-pull
  image and redeploy). Lukt dat niet, dan via de host `docker compose build --no-cache`.

### Next step
Onderdeel 5: import/export (ongewijzigd).

---

## Onderdeel 5 — Import en export

### The goal
Alles exporteren als JSON en CSV, en CSV/JSON importeren met een voorbeeldweergave (nieuw / gewijzigd /
overgeslagen) vóór het opslaan (spec §3.5, §5).

### Where things stand
Af.
- **104 pytest-tests** slagen, waarvan 16 nieuw in `tests/test_transfer.py`.
- **18 browserchecks** in `tests/e2e/transfer.e2e.js` slagen.
- De wiel- (23) en formuliertests slagen nog. Die gebruiken nu een database die via de import is gevuld.
- In de Docker-image gecontroleerd: `/api/example.csv` 200, import 15 nieuw, export 200.

| Check | Resultaat |
|---|---|
| Voorbeelddata → preview "Nieuw: 15", database nog leeg | OK |
| Importeren → 14 segmenten in het wiel (1 gearchiveerd), melding "15 toegevoegd" | OK |
| Export CSV `filament-wiel-2026-12-04.csv`, export JSON met 15 filamenten | OK |
| Excel-CSV (`;`, `0,99`) met alleen `id;flow_ratio;notes` → diff "0,98 → 0,99" | OK |
| Foute waarde → "flow ratio: mag maximaal 1,2 zijn", regel overgeslagen | OK |
| Regel zonder ID en zonder verplichte velden → fout, verbruikt geen nummer | OK |
| Alleen F001 aangepast, brand e.d. ongemoeid | OK |
| Oude back-up terugzetten → "Gewijzigd: 1, Ongewijzigd: 14" | OK |
| Mobiel 360 px: topbar en dialoog passen | OK |

Screenshots: `docs/screenshots/import-voorbeeld.png`, `docs/screenshots/import-mobiel.png`.

### Files involved
| Bestand | Wat |
|---|---|
| `app/transfer.py` | nieuw: export JSON/CSV, bestand lezen, importplan per regel |
| `app/main.py` | `GET /api/export`, `POST /api/import`, `GET /api/example.csv` |
| `app/static/transfer.js` | nieuw: dialoog Import/export |
| `app/static/app.js`, `index.html`, `style.css` | knop ⇅ Import/export, verversen na import, badges/diff-opmaak |
| `app/static/form.js` | foutmelding "Verplicht" ook bij een lege verplichte waarde (`string_type`) |
| `Dockerfile`, `.dockerignore` | `seed/` gaat mee in de image (voor de knop Voorbeelddata) |
| `tests/test_transfer.py`, `tests/e2e/transfer.e2e.js` | nieuw |

### What changed
**Export** (`GET /api/export?format=json|csv`, download `filament-wiel-JJJJ-MM-DD.{json,csv}`):
- Alle filamenten, ook gearchiveerde.
- **JSON** = back-up: `{"version": 1, "exported_at", "filaments": [...]}`, inclusief `photo`,
  `created_at` en `updated_at` ter informatie.
- **CSV** = dezelfde kolommen als `seed/example.csv`. `extra_colors` als `#A;#B`, `archived` als 0/1,
  getallen met punt. UTF-8 **met BOM**, zodat Excel ë/³ goed toont.
- Foto's zitten niet in de export. Back-up van foto's = de map `/mnt/internemedia/filament-wiel/photos`.

**Import** (`POST /api/import?dry_run=true|false`, multipart `file`):
- Per regel `new` / `changed` (met lijst oud → nieuw) / `unchanged` / `error` (met reden). Foute regels
  worden overgeslagen, de rest wordt in één transactie opgeslagen.
- **Kolommen die niet in het bestand staan, blijven ongemoeid.** Zo kun je met een CSV van alleen
  `id;flow_ratio` je kalibratiewaarden bijwerken. Een lege cel in een aanwezige kolom maakt het veld leeg.
- Stond een slicerprofiel op de standaardnaam en zit die kolom niet in het bestand, dan verandert de
  naam mee met merk/type/kleur. Een zelfgekozen naam blijft staan.
- Regels zonder ID krijgen het volgende vrije nummer; een foute regel verbruikt geen nummer.
- Dubbel ID in één bestand → de tweede regel is een fout.
- **CSV**: `,` `;` of tab; decimale komma; UTF-8 (met/zonder BOM) of Windows-1252 (oude Excel);
  kolomnamen hoofdletterongevoelig; lege regels genegeerd.
  `archived`: 1/0, ja/nee, true/false, x. `finish`: "normaal" of leeg = gewoon.
- **JSON**: een lijst, of `{"filaments": [...]}` (de eigen export).
- Onbekende kolommen → melding "genegeerd". `photo`, `calibrated`, `created_at` en `updated_at` worden
  stil genegeerd, zodat een eigen export terugzetten geen meldingen geeft.
- Ontbreken verplichte kolommen (merk, materiaal, kleurnaam, kleur) → waarschuwing. Nieuwe filamenten
  geven dan een fout, bestaande worden gewoon bijgewerkt.
- Grenzen: 5 MB, 2000 regels.
- Foutmeldingen in het Nederlands met decimale komma ("mag maximaal 1,2 zijn").

**App**:
- Knop **⇅ Import/export** in de topbalk (op mobiel alleen het icoon).
- In de dialoog: Exporteren (JSON / CSV), Importeren (Bestand kiezen / **Voorbeelddata**), met tellers,
  waarschuwingen, per regel de wijzigingen of fouten, en de knop "Importeren (2 nieuw, 1 gewijzigd)".
- Na het importeren wordt het wiel ververst en blijft de selectie staan.
- Een lege app verwijst naar Import/export voor voorbeelddata. Het `docker exec`-commando om
  voorbeelddata te laden is daarmee niet meer nodig.

### What failed + why
- **Lege verplichte cel gaf "Input should be a valid string"**: pydantic meldt `string_type` als de
  waarde `None` is, niet `missing`. Wordt nu "ontbreekt" (import) of "Verplicht" (formulier).
- **"Geen ID: krijgt F016" verscheen ook bij een foute regel**, en die regel verbruikte het nummer, zodat
  de volgende geldige regel F017 kreeg. Een nummer wordt nu pas verbruikt als de regel geldig is; een
  foute regel toont "(geen ID)".
- **Foutmelding met punt** ("1.2") → komma ("1,2").
- **Uitlogknop en de nieuwe knop hadden allebei `margin-left: auto`**, waardoor ze uit elkaar zouden
  schuiven. Alleen de eerste knop rechts heeft nog `auto`.

### Next step
**Onderdeel 6: afwerking speciale kleuren en mobiel** (spec §10), plus de acceptatiecriteria (§9) nalopen.
- Speciale afwerkingen zijn al onderscheidbaar (onderdeel 3). Nog te doen:
  - een legenda/uitleg van de patronen;
  - de kleurbol op de kaart laten passen bij silk/glitter/transparant (nu alleen bij multicolor anders);
  - "mat" ook zichtbaar maken.
- Testen met 60+ filamenten (bruikbaarheid wiel, zoals de spec vraagt).
- Touch op een echte telefoon: slepen/scrollen, en de pagina blijft scrollbaar naast het wiel.
- PWA-manifest + icoon (snelkoppeling op het beginscherm van de telefoon).
- Opruimen: de tijdelijke `docker exec`-instructie vervalt; README met installatie en gebruik.

---

## Onderdeel 6 — Speciale kleuren, mobiel, acceptatiecriteria, README

### The goal
Afwerking (spec §10 stap 6): speciale afwerkingen goed herkenbaar, bruikbaar op een telefoon en met 60+
filamenten, de acceptatiecriteria uit §9 nalopen, en een README met installatie en gebruik.

### Where things stand
Af. De bouwvolgorde uit de spec is hiermee compleet.
- **105 pytest-tests** slagen.
- **Alle vier browsersuites** slagen via `scripts/e2e.sh`: transfer, many (nieuw), wheel, form.
- **Docker-image** gecontroleerd:
  - healthy;
  - manifest `application/manifest+json`;
  - iconen en favicon openbaar van buitenaf;
  - `/static/app.js` van buitenaf → 303 naar login.

**Acceptatiecriteria §9:**

| Criterium | Resultaat | Hoe getest |
|---|---|---|
| `docker compose up` → app draait, data blijft na herstart | OK | image + volume, healthcheck; onderdeel 2 |
| Zoeken `F012` en `f12` → juiste filament | OK | pytest + wheel.e2e |
| `/f/F012` opent direct dat filament | OK | wheel.e2e |
| Wiel: slepen, scrollen, klikken, ← →, snapt naar segment | OK | wheel.e2e (muis), many.e2e (touch via CDP) |
| Gesorteerd op tint, neutrale kleuren in eigen sector | OK | test_colors + wheel.e2e |
| Ringen/Filter wisselen, keuze onthouden | OK | wheel.e2e (localStorage na reload) |
| Silk/transparant/glitter/multicolor herkenbaar | OK | screenshots `afwerkingen.png`, legenda |
| Toevoegen, bewerken, dupliceren, archiveren, verwijderen + validatie | OK | form.e2e + pytest |
| Foto uploaden, verkleinen, kleur pikken | OK | test_photos + form.e2e (`sample.jpg`) |
| Import met voorbeeldweergave, export JSON/CSV | OK | test_transfer + transfer.e2e |
| Bruikbaar op 360 px | OK | many.e2e mobiel, `veel-mobiel.png` |
| Login alleen van buitenaf | OK | test_auth |
| Bruikbaar met 60+ filamenten | OK | many.e2e: 80 filamenten, 7 materialen |

Niet getest op een échte telefoon: touch is getest met CDP-touch-events in Chromium. Safari/iOS niet getest.

Screenshots: `docs/screenshots/veel-ringen.png`, `veel-filter.png`, `veel-mobiel.png`, `afwerkingen.png`.

### Files involved
| Bestand | Wat |
|---|---|
| `app/static/wheel.js` | touch: horizontaal vegen draait het wiel |
| `app/static/app.js` | kleurbol per afwerking, legenda, zoekveld volgt selectie |
| `app/static/index.html` | legenda, hints muis/touch, manifest/iconen/theme-color |
| `app/static/style.css` | `touch-action: pan-y`, legenda, hints, matte bol |
| `app/static/manifest.webmanifest`, `app/static/icons/*` | nieuw: PWA-manifest en iconen |
| `app/templates/login.html` | favicon + apple-touch-icon |
| `app/main.py` | openbare paden voor manifest/iconen, padnormalisatie, `/favicon.ico` |
| `scripts/make_icons.py` | nieuw: genereert de iconen (Pillow) |
| `scripts/e2e.sh` | nieuw: draait alle browsertests met tijdelijke servers |
| `tests/test_auth.py` | test openbare iconen/manifest, rest niet |
| `tests/e2e/many.e2e.js`, `tests/e2e/sample.jpg` | nieuw: 80 filamenten + touch; testfoto |
| `README.md` | nieuw: installatie, configuratie, gebruik, import/export, back-up, problemen, ontwikkeling |

### What changed
**Touch / mobiel**
- Het wiel had `touch-action: none`, waardoor je op een telefoon de pagina niet kon scrollen als je
  vinger op het wiel stond (en dat is de volle breedte). Nu `pan-y`:
  - **verticaal vegen** scrollt de pagina;
  - **horizontaal vegen** draait de ring waar je begint (afstand langs de boog → hoek);
  - **tikken** selecteert.
- Muis blijft hoekgebaseerd slepen.
- Hint past zich aan: muis "Sleep of scroll…", touch "Veeg links/rechts…".
- Het zoekveld toont het ID van het gekozen filament (behalve tijdens typen).

**Speciale afwerkingen**
- Kleurbol op de kaart en in zoekresultaten per afwerking:
  - silk: glansverloop;
  - glitter: stippen;
  - transparant: strepen + doorschijnend;
  - multicolor: kleurwaaier;
  - matte: vlak, zonder glans.
- **Legenda** onder het wiel met alleen de afwerkingen die in beeld zijn.
- Matte blijft in het wiel bewust gewoon (anders te druk); verschil staat op de kaart.

**PWA**
- Manifest + iconen (192/512, maskable, apple-touch-icon, favicon): "Toevoegen aan beginscherm" opent
  de app zonder adresbalk.
- Manifest en iconen zijn openbaar, zodat de telefoon ze ook vóór de login kan ophalen.

**Beveiliging**
- Bij het openbaar maken van `/static/icons/` bleek dat `/static/icons/..%2Fapp.js` met een prefix-check
  langs de login zou komen. Het pad wordt nu eerst genormaliseerd (`posixpath.normpath`). Gecontroleerd
  met ruwe socket-requests: alle varianten → 303.

**README**: installatie via Portainer Web editor (data op `/mnt/internemedia/filament-wiel`,
`AUTH_PASSWORD` als stackvariabele), configuratie, cloudflared, gebruik, CSV-kolommen, back-up,
probleemoplossing, ontwikkeling en API-overzicht.

### What failed + why
- **Pagina scrollde niet op mobiel**: `touch-action: none` op een wiel van volle breedte. Opgelost met
  `pan-y` + horizontaal vegen (zie boven).
- **Padtrucje langs de login** (`..%2F`): gevonden en gedicht vóór het commit; test toegevoegd.
- **Playwright `fullPage`-screenshot zet touch-emulatie uit**: daarna gaven tests rare resultaten. Dit is
  een eigenschap van de testtool, geen bug in de app. De tests maken nu alleen viewport-screenshots.
- **Klik op een smal segment (4,5° bij 80 filamenten)** miste in de test via het midden van de
  bounding box. De test rekent nu het middelpunt van het segment uit: 5/5 raak.

### Next step
Bouwvolgorde is af. Mogelijke vervolgstappen (alleen als je ze wilt):
- **Testen op je eigen telefoon** (vooral iOS/Safari) en melden wat niet lekker voelt.
- QR-labels printen per sample die naar `/f/F012` wijzen.
- Automatische back-up van `/mnt/internemedia/filament-wiel` (bv. via een Home Assistant-automatisering
  of cron).
- Spoelvoorraad/gewicht bijhouden (valt buiten de huidige spec).

---

## Onderdeel 7 — Voorraad per spool (optie B: wegen)

### The goal
Per filament bijhouden hoeveel filament er nog is. Gekozen: per spool, restant bepalen door te wegen
(weegschaal aanwezig, meestal één spool per filament). Niet gekozen: alleen een teller (A), automatisch
vanuit de printer (C), Spoolman (aparte app; automatisch aftrekken werkt alleen met Klipper/OctoPrint).
Prijs/winkel en ACE-slot zijn weggelaten (niet gevraagd).

### Where things stand
Af.
- **124 pytest-tests** slagen, waarvan 20 nieuw in `tests/test_spools.py` en 1 migratietest.
- **Alle vijf browsersuites** slagen via `scripts/e2e.sh`: transfer, many, wheel, form en **stock** (nieuw, 35 checks).
- Niet gecontroleerd in een Docker-build. De image neemt `app/` en `migrations/` al in zijn geheel mee.
- Bij het starten migreert een bestaande database automatisch naar schema 2, en de data blijft staan. Dat is getest.

Screenshots: `docs/screenshots/voorraad-kaart.png`, `voorraad-overzicht.png`, `voorraad-wegen-mobiel.png`.

### Files involved
| Bestand | Wat |
|---|---|
| `migrations/002_spools.sql` | nieuw: tabel `spools` (FK naar filaments, `ON UPDATE/DELETE CASCADE`) |
| `app/spools.py` | nieuw: modellen, restant/status-regels, voorraadsamenvatting per filament |
| `app/models.py` | `Filament.stock` (state unknown/empty/low/ok, aantal spools, restant) |
| `app/main.py` | spool-API, `/api/tare`, `/api/stock.csv`, `LOW_STOCK_GRAMS`, spools in JSON-export/import |
| `app/transfer.py` | spools in JSON-export, import met diff "voorraad: 1 spool · 460 g → …", voorraad-CSV |
| `app/static/stock.js` | nieuw: voorraadblok op de kaart, dialogen wegen/verbruik/spool, overzicht |
| `app/static/app.js`, `index.html`, `style.css`, `wheel.js` | voorraadfilter, knop ▤ Voorraad, gedimde segmenten, opmaak |
| `tests/test_spools.py`, `tests/test_api.py`, `tests/e2e/stock.e2e.js`, `scripts/e2e.sh` | tests |
| `README.md` | sectie Voorraad, `LOW_STOCK_GRAMS`, API-regels |

### What changed
**Datamodel** (`spools`):

| Veld | Betekenis |
|---|---|
| `net_weight` | netto filament op een volle spool (standaard 1000 g) |
| `tare_weight` | gewicht van de lege spool |
| `remaining` | restant in gram |
| `status` | `sealed` / `open` / `empty` |
| `weighed_at`, `opened_at`, `dried_at`, `notes` | datums en notities |

**Regels**
- **Nieuwe spool:** restant = netto gewicht. Status open zonder datum geeft opened_at = vandaag.
- **Wegen** (`POST /api/spools/{nr}/weigh`):
  - restant = bruto − lege spool, minimaal 0;
  - zonder bekend gewicht van de lege spool volgt 422 "Vul het gewicht van de lege spool in";
  - status dicht gaat naar open als het restant onder het netto gewicht ligt;
  - restant 0 betekent op.
- **Verbruik** (`POST /api/spools/{nr}/use`): restant − gram, met dezelfde statusregels.
- **Status op** zet het restant op 0. De spool telt niet meer mee, maar blijft als historie bewaard.
- **Gewicht lege spool:** wordt voorgevuld met de laatst gebruikte waarde voor hetzelfde merk (`/api/tare`).
- **Voorraad per filament:**
  - `unknown`: geen spools;
  - `empty`: alle spools op;
  - `low`: restant ≤ `LOW_STOCK_GRAMS` (standaard 150);
  - `ok`: anders.
- **ID wijzigen of filament verwijderen:** de spools gaan mee of worden mee verwijderd (FK-cascade).

**App**
- **Kaart, blok Voorraad:** per spool status, restant, "van 1.000 g · 46%", balk en datums, met de knoppen
  **Gewogen**, **− Verbruik** en **Wijzigen**. Lege spools staan ingeklapt.
- **Weegdialoog:** focus op het weegschaalveld en direct "Restant: 460 g (46%)".
- **Gewichten invoeren:** "1.000", "640" en "640,4" worden allemaal begrepen.
- **Wiel:** segmenten van filament dat op is, zijn gedimd. Het filter *Alle / Op voorraad / Bijna op of
  op* wordt onthouden en verschijnt pas zodra er voorraad is.
- **Zoekresultaten:** tonen "bijna op" of "op".
- **▤ Voorraad:** overzicht met op en bijna op bovenaan. Een klik opent het filament. Daarnaast een CSV-boodschappenlijst.
- **Pijltjestoetsen:** draaien het wiel niet zolang er een dialoog open is (geldt nu voor alle dialogen).

**Export/import**
- **JSON-export:** bevat per filament `spools`. Een eigen back-up terugzetten levert "ongewijzigd" op.
- **JSON-import met `spools`:** vervangt de spools van dat filament. Zonder die sleutel blijft de voorraad ongemoeid.
- **Ongeldige spool:** de regel wordt een fout, bijvoorbeeld "spool 1: netto gewicht: moet minimaal 1 zijn".
- **CSV-export:** zonder voorraad, want dat past niet in één regel per filament.

### What failed + why
- **Migratietest verwachtte schema 1.** Bijgewerkt naar 2, en er is een test bijgekomen voor de upgrade
  van een bestaande v1-database.
- **Weegdialoog op mobiel werd schermvullend.** De dialoog kreeg `height: auto`. Bij een modale
  `<dialog>` (position fixed, inset 0) rekt dat uit tot de volle hoogte. Opgelost met `height: fit-content`.
- **De CSV-knop in het overzicht zag eruit als een blauwe link.** De `a.btn`-stijl gold alleen in de importdialoog en geldt nu overal.
- **`HTTP_422_UNPROCESSABLE_ENTITY` is deprecated in Starlette.** Vervangen door `HTTP_422_UNPROCESSABLE_CONTENT`.

### Next step
- **Stack bijwerken in Portainer** ("Update the stack" met re-pull/redeploy). Bij het opstarten migreert de
  database zelf.
- **Eén keer een lege spool per merk wegen.** Daarna vult de app dat gewicht zelf in.
- **Mogelijke uitbreidingen** (alleen als je ze wilt):
  - een melding in Home Assistant bij "bijna op", via `/api/stock.csv` of een JSON-endpoint;
  - drooghistorie: herinnering wanneer PETG/TPU opnieuw gedroogd moet worden.

---

## Onderdeel 8 — Visuele restyle

### The goal
De interface zag er basic uit (systeemlettertype, platte lijst, tekstknoppen). Opwaarderen zonder
functionaliteit te veranderen en zonder externe afhankelijkheden (geen CDN: de app draait in het LAN).

### Where things stand
Af.
- **124 pytest-tests** en **alle vijf browsersuites (114 checks)** slagen.
- Licht en donker thema zijn gecontroleerd op desktop (1360 px) en mobiel (375 px), net als de loginpagina.
- Screenshots: `docs/screenshots/desktop-rings.png`, `mobile-360.png`, `desktop-dark.png`, `login.png`,
  `voorraad-overzicht.png`. Oudere screenshots (formulier, import) tonen nog de vorige stijl.

### Files involved
| Bestand | Wat |
|---|---|
| `app/static/style.css` | volledig herschreven: design tokens, componenten, licht/donker |
| `app/static/fonts/*.woff2` + `LICENSE.txt` | nieuw: Inter, Space Grotesk, JetBrains Mono (latin, variabel, 111 kB samen; SIL OFL) |
| `app/static/icons.svg` | nieuw: sprite met 28 Lucide-iconen (ISC) |
| `app/static/index.html` | kop: logo, zoekveld met icoon en `/`-hint, iconknoppen |
| `app/static/app.js` | kaart: kop met kleurverloop, waarden als tegels, `--sel` = gekozen kleur, inloopanimatie |
| `app/static/stock.js`, `transfer.js`, `form.js` | iconen in knoppen, overzicht met samenvattingstegels en balkjes |
| `app/static/wheel.js` | gekleurde ring in de naaf, afgeronde pijl |
| `app/templates/login.html` | zelfde stijl, logo, lettertypes |
| `app/main.py` | `/static/fonts/` openbaar (nodig voor de loginpagina) |
| `tests/test_auth.py`, `tests/e2e/wheel.e2e.js` | fonts openbaar / rest niet; selector `.card-hero` |

### What changed
- **Kleur van de selectie als accent:** de gekozen filamentkleur (`--sel`) kleurt:
  - de gloed achter het wiel;
  - de kop van de kaart;
  - de ring in de naaf van het wiel;
  - de rand van de notities.

  De rest van de interface is neutraal (warm papier licht, bijna-zwart donker), zodat de filamentkleuren het meeste opvallen.
- **Typografie:** Inter voor tekst, Space Grotesk voor titels/getallen/ID in het wiel, JetBrains Mono voor ID-chip en slicerprofiel.
- **Kop:** doorschijnend met blur, logo-icoon en een zoekveld met loep en `/`-sneltoets.
  - Knoppen *Voorraad* en *Import/export* zijn rustige iconknoppen; *Nieuw* is de primaire knop.
  - Op mobiel passen logo en knoppen op één regel; "Nieuw" wordt dan een `+`.
- **Wiel:** staat op een eigen paneel, met een schaduw onder de ringen. Het segmentfilter is een strakke segmented control.
  - In donker thema tekenen ringranden en segmentranden zich af, zodat zwart filament zichtbaar blijft.
- **Kaart:**
  - kop met grote kleurbol, merk in kleine hoofdletters, naam groot, ID-chip;
  - **waarden als tegels met icoon**: Nozzle, Bed, Flow ratio, Pressure adv., Retractie, Max vol. speed, Drogen, Gekalibreerd. Volledige namen staan in de tooltip;
  - eenheden klein naast het getal;
  - Verwijderen is een rood icoon rechts.
- **Voorraad:**
  - groene of oranje verloopbalk;
  - *Gewogen* als primaire knop, *Wijzigen* als potloodicoon;
  - in het overzicht drie tegels (bijgehouden, bijna op, totaal in kg) en een balkje per filament.
- **Dialogen:** grotere hoeken, wazige achtergrond, labels van fieldsets in kleine hoofdletters, focusring.
- **Beweging:** de kaart schuift subtiel in bij een andere keuze; dialogen en toast faden in.
  Bij `prefers-reduced-motion` staat alle beweging uit.

### What failed + why
- **Formulier op mobiel 354,6 px in plaats van 360 px breed.** De openingsanimatie had een `scale(.985)`, en de test mat tijdens de animatie. De schaalstap is verwijderd: een schermvullende dialoog hoort niet te krimpen.
- **Wieltest vond de kaarttitel niet.** De klasse `.card-head` heet nu `.card-hero`; de selector in de test is aangepast.
- **Labels in de tegels braken over twee regels** ("Nozzle 1e laag / rest"). Ze zijn ingekort, en de volledige naam staat in de tooltip.

### Next step
- **Stack bijwerken in Portainer** (zie "Tussenstap — update faalde" hieronder) en de nieuwe stijl op je telefoon bekijken.
- **Feedback:** laat weten wat je anders wilt, zoals de accentkleur, hoeveel nadruk de kleur van het geselecteerde filament krijgt, of compactere tegels.

---

## Tussenstap — update faalde: "pull access denied for filament-wiel"

### The goal
Bijwerken van de stack in Portainer laten werken.

### Where things stand
Opgelost in `docker-compose.portainer.yml` en `docker-compose.yml`. De stack in Portainer moet
één keer opnieuw geplakt worden, want de Web editor haalt de compose niet zelf van GitHub.

### Files involved
`docker-compose.portainer.yml`, `docker-compose.yml`, `README.md` (Bijwerken, Problemen).

### What changed
- `pull_policy: build` toegevoegd aan de service:
  - `docker compose pull` slaat de service nu over ("Skipped") in plaats van Docker Hub te proberen;
  - `docker compose up` bouwt de image bij elke update opnieuw vanaf GitHub.
- README: bij "Update the stack" maakt de schakelaar "Re-pull image" nu niet meer uit.

### What failed + why
- **"Re-pull image and redeploy" faalde.** Compose probeerde `filament-wiel:latest` van Docker Hub te
  halen, maar die image bestaat alleen lokaal (hij wordt gebouwd).
- **Fout advies van mijn kant.** In eerdere secties en de README stond "Re-pull image and redeploy" als
  update-instructie.
- **Lokaal nagebootst** met Docker 29.9 en Compose 5.7:
  - zonder `pull_policy`: dezelfde fout;
  - met `pull_policy: build`: pull "Skipped", en `up -d` bouwt opnieuw met de gewijzigde inhoud.

### Next step
1. **Compose vervangen:** in Portainer de stack openen → **Editor**, de inhoud vervangen door de
   nieuwe `docker-compose.portainer.yml` (of alleen de regel `pull_policy: build` onder
   `image: filament-wiel:latest` toevoegen).
2. **Bijwerken:** **Update the stack**.

---

## Tussenstap — restyle nagelopen: dialogen, donker thema, screenshots

### The goal
De restyle afmaken: formulier, import en weegdialoog controleren op desktop en mobiel, in licht en
donker thema, en de verouderde screenshots vervangen.

### Where things stand
Af.
- **124 pytest-tests** en **alle browsersuites (114 checks)** slagen.
- **Bekeken in licht en donker:**
  - formulier (desktop en mobiel, ook het fotogedeelte);
  - import met een voorbeeld van fouten en wijzigingen;
  - weegdialoog op mobiel;
  - filterweergave;
  - zoekresultaten.
- **Geen JS-fouten.**

### Files involved
- `app/static/style.css`
- `docs/screenshots/`:
  - `formulier-desktop.png`, `formulier-mobiel.png`, `formulier-mobiel-foto.png`;
  - `import-voorbeeld.png`, `import-mobiel.png`;
  - `desktop-filter.png`, `mobile-dark.png`;
  - `voorraad-wegen-mobiel.png`, `voorraad-kaart.png`.

### What changed
- **Donker thema:** kleurbolletjes krijgen een lichte rand, zodat zwart filament in de zoekresultaten zichtbaar blijft.
- **Vinkjes** (bv. "Gearchiveerd"):
  - in de stijl van de app (`accent-color`, 1,1 rem);
  - uitlijning met het label gecorrigeerd;
  - de uitleg staat eronder.
- **Screenshots:** de verouderde zijn vervangen door de nieuwe stijl. `login-mobile.png` en `mobile-ingelogd.png`
  zijn nog uit de oude stijl; `login.png` toont de nieuwe loginpagina.

### What failed + why
- **Eerste screenshotrun faalde:** de voorbeelddata werd geïmporteerd voordat de testserver klaar was,
  waardoor de database leeg bleef. Opnieuw gevuld, daarna wel goed.

### Next step
- **Eenmalig de compose in Portainer aanpassen** (`pull_policy: build`, zie de vorige tussenstap) en de stack bijwerken.
- **Op je telefoon bekijken** en feedback geven op de stijl.

---

## Tussenstap — versie rechtsonder

### The goal
In de app zien welke versie draait, zodat na een update in Portainer te controleren is of die gelukt is.

### Where things stand
Af. **126 pytest-tests** en **alle browsersuites** slagen. In de browser gecontroleerd op desktop en
mobiel (rechtsonder onder de kaart, Nederlandse tijd).

### Files involved
| Bestand | Wat |
|---|---|
| `app/__init__.py` | `__version__ = "1.2.1"` |
| `Dockerfile` | schrijft `app/BUILD` met het bouwtijdstip (UTC), na `COPY app` |
| `app/main.py` | `version` en `build` in `/api/session` en `/healthz`, FastAPI-versie |
| `app/static/index.html`, `app.js`, `style.css` | voettekst `Filament-wiel v1.2.1 · build 5 dec 2026, 14:02` |
| `CHANGELOG.md` | nieuw: 1.0.0 (bouwvolgorde), 1.1.0 (voorraad), 1.2.0 (restyle), 1.2.1 |
| `tests/test_api.py`, `tests/test_auth.py` | versietests; exacte dict-vergelijkingen versoepeld |
| `.gitignore` | `app/BUILD` |

### What changed
- **Versieregel rechtsonder:**
  - een kleine regel in monospace, rechts onder de inhoud (geen zwevend label dat knoppen kan afdekken);
  - de tooltip toont het exacte bouwtijdstip;
  - draai je zonder Docker (ontwikkeling), dan staat er alleen het versienummer.
- **Bouwtijdstip:** verandert bij elke build waarin de code veranderd is. Docker draait die `RUN`-stap
  opnieuw zodra `COPY app` iets nieuws oplevert. Na "Update the stack" zie je dus aan de tijd of de nieuwe code erin zit.
- **Versienummer:** dat verhoog ik voortaan bij elke release en noteer ik in `CHANGELOG.md`.

### What failed + why
- **Vijf bestaande tests faalden.** Ze vergeleken `/healthz` en `/api/session` met een exacte dict
  (`{"status": "ok"}`) en vielen over de nieuwe velden. Ze controleren nu alleen de relevante sleutel.
- **Niet getest:** een echte Docker-build van de Dockerfile-regel. Het is een standaard
  `date`-commando in de image; je ziet het resultaat na de eerstvolgende update rechtsonder.

### Next step
- **Compose in Portainer aanpassen** (`pull_policy: build`) en **Update the stack**. Rechtsonder moet
  daarna `v1.2.1` met de bouwtijd van vandaag staan.

---

## Tussenstap — versie niet zichtbaar: browsercache (v1.2.2)

### The goal
De versieregel zichtbaar maken, en voorkomen dat browsers na een update de oude frontend blijven tonen.

### Where things stand
Opgelost in v1.2.2. **127 pytest-tests** en **alle browsersuites** slagen. Cache-headers gecontroleerd op
een echte uvicorn-server.

### Files involved
- `app/main.py`: middleware `no_stale_frontend`;
- `app/__init__.py`: versie 1.2.2;
- `CHANGELOG.md`, `README.md`;
- `tests/test_api.py`.

### What changed
- **Frontend altijd controleren:** `/`, `/f/…` en `/static/…` krijgen `Cache-Control: no-cache`. De
  browser controleert dan elke keer met de ETag of een bestand veranderd is (304 als het gelijk is) en
  haalt na een update meteen de nieuwe versie op.
- **Niet aangeraakt:** de API heeft geen cacheheader. Foto's houden hun eigen `immutable`, want hun
  bestandsnaam verandert bij een nieuwe foto.

### What failed + why
- **Versieregel ontbrak na de update naar 1.2.1.**
  - De server draaide wel 1.2.1: `/healthz` gaf `"version": "1.2.1", "build": "2026-12-05T05:09Z"`.
  - De containerlog toonde geen enkel verzoek naar `/static/…`. De browser (Firefox) gebruikte dus
    `app.js` en `style.css` uit zijn cache zonder te controleren.
  - Oorzaak: zonder `Cache-Control` mogen browsers zelf een geldigheidsduur schatten (heuristisch cachen),
    op basis van `Last-Modified`.
- **Bij het verhogen van de versie maakte mijn script `app/__init__.py` leeg.** Het bestand werd
  geopend om te schrijven voordat het gelezen was. Hersteld; de tests vingen het meteen op.

### Next step
1. **Eén keer Ctrl+F5 in de browser.** Dan verschijnt de versieregel direct, nog met 1.2.1.
2. **Update the stack** naar 1.2.2. Daarna is Ctrl+F5 na updates niet meer nodig.


## Tussenstap — versie nog steeds niet zichtbaar: cache-busting (v1.2.3)

### The goal
De versieregel rechtsonder moet na een update altijd verschijnen, ongeacht wat de browser of een
tussenliggende cache (Cloudflare) nog heeft bewaard.

### Where things stand
v1.2.3 gepusht. De versie wordt server-side in `index.html` gezet en alle JS/CSS-adressen bevatten
`?v=<versie>-<build>`. 128 pytest-tests en 114 browserchecks groen.

### Files involved
- `app/main.py`: `asset_token()`, `render_index()`; `/` en `/f/{id}` geven `HTMLResponse`.
- `app/static/app.js`: `showVersion()` leest `data-version`/`data-build` uit de pagina.
- `app/__init__.py`: 1.2.3.
- `tests/test_api.py`: `test_index_has_version_and_cache_busting`.
- `CHANGELOG.md`, `README.md`.

### What changed
- De pagina wordt bij het opstarten één keer opgebouwd: stylesheet en `app.js` krijgen `?v=…`, en een
  `<script type="importmap">` zet hetzelfde achtervoegsel op de modules die `app.js` importeert
  (een import map werkt op de opgeloste URL van `import "./wheel.js"`).
- De versietekst staat al in de HTML; JavaScript vervangt hem alleen door de buildtijd in lokale tijd.
- Zonder Docker-build (geen `app/BUILD`) is het token gebaseerd op de nieuwste wijzigingstijd in
  `app/static`, zodat ontwikkelen ook niet last heeft van de cache.

### What failed + why
- v1.2.2 (`Cache-Control: no-cache`) loste het bij de gebruiker niet op. Óf de stack draaide nog 1.2.1
  (geen rebuild), óf er zat nog een oude kopie in de cache die vóór de header werd opgeslagen. Met
  unieke adressen per versie speelt dat laatste niet meer.

### Next step
Gebruiker: stack bijwerken, `/healthz` controleren (moet `1.2.3` zijn) en de pagina openen. Toont
healthz een oudere versie, dan bouwt Portainer niet opnieuw. Verwijder in dat geval de image
`filament-wiel` en werk de stack opnieuw bij.


## Tussenstap — kaart en wiel bij weinig gegevens (v1.2.4)

### The goal
De app ziet er bij één filament zonder instellingen niet kaal of kapot uit.

### Where things stand
v1.2.4 gepusht. 128 pytest-tests en 114 browserchecks zijn groen. De gebruiker vond de layout lelijk
(lichte modus, 1 filament, geen instellingen). De eerdere screenshots tonen hetzelfde ontwerp, maar in
donkere modus en met 14 voorbeeldfilamenten.

### Files involved
- `app/static/app.js`: `stat()` geeft een object terug; `statsBlock()`; knop "Invullen" opent de editor.
- `app/static/wheel.js`: `wedgePath()` tekent een volle ring als twee cirkels.
- `app/static/style.css`: `.stats-empty`, `.stats-missing`, dunnere `.seg-highlight`.
- `app/static/icons.svg`: `i-sliders-horizontal`.
- `app/__init__.py` (1.2.4), `CHANGELOG.md`, `README.md`.

### What changed
- Lege tegels zijn vervangen door een samenvatting of een lege-staat-melding.
- Een volle ring heeft geen naad meer.

### What failed + why
- Het wiel tekende één segment van 359,99° als wig. Daardoor liep er een zichtbare lijn van de
  buitenrand naar de hub.

### Next step
Vragen of de gebruiker een thema-schakelaar (licht/donker/automatisch) wil. Nu volgt de app de
systeeminstelling.


## Onderdeel 9 — themaschakelaar licht/donker/automatisch (v1.3.0)

### The goal
De gebruiker kan het donkere ontwerp gebruiken terwijl het systeem op licht staat, en omgekeerd.

### Where things stand
v1.3.0 gepusht. 129 pytest-tests en 114 browserchecks zijn groen. Met de hand getest: de knop wisselt
auto → licht → donker, de keuze blijft na herladen bewaard en op 360 px is er geen horizontale scroll.

### Files involved
- `app/static/index.html`, `app/templates/login.html`: inline themascript in `<head>`
  (`window.setTheme`/`getTheme`, `data-theme` op `<html>`, `color-scheme`, `theme-color`); knop
  `#theme-btn` in de kopbalk.
- `app/static/style.css`: de `@media (prefers-color-scheme: dark)`-blokken zijn vervangen door
  `:root[data-theme="dark"]` en `[data-theme="dark"] …`; compacte kopbalk ≤ 380 px.
- `app/static/app.js`: `initTheme()` met `THEMES` (icoon, label, volgende).
- `app/static/icons.svg`: `i-sun`, `i-moon`, `i-sun-moon`.
- `tests/test_api.py`: `test_theme_toggle_present`.
- `app/__init__.py` (1.3.0), `CHANGELOG.md`, `README.md`.

### What changed
- Het donkere thema hangt niet meer rechtstreeks aan de media query. Een klein script bepaalt het
  effectieve thema (eigen keuze, anders het systeem) en zet `data-theme`. Bij "automatisch" volgt het
  live een wijziging in de systeeminstelling.
- Het script staat inline vóór de stylesheet: geen witte flits bij het laden in donker.

### What failed + why
- Het eerste ontwerp liet de kopbalk op 360 px naar drie regels springen (5 knoppen). Dat is opgelost
  met kleinere padding onder 380 px. Op 320 px breed loopt hij nog over twee regels; dat is
  acceptabel.
- Zonder JavaScript is het thema altijd licht. De app werkt zonder JavaScript toch niet.

### Next step
De gebruiker werkt de stack bij en kiest het thema met de knop naast uitloggen. Daarna wachten op
feedback over het ontwerp.


## Tussenstap — lege themaknop (v1.3.1)

### The goal
De themaknop (en elk later toegevoegd icoon) is na een update direct zichtbaar.

### Where things stand
v1.3.1 gepusht. 130 pytest-tests en 114 browserchecks zijn groen. In de browser gecontroleerd: de sprite
wordt geladen als `/static/icons.svg?v=…` en er zijn geen lege iconen.

### Files involved
- `app/static/icons.js` (nieuw): `ICONS`-adres met versie uit `<meta name="asset-version">`, `icon()`.
- `app/static/app.js`, `stock.js`, `form.js`, `transfer.js`: gebruiken `icon()` uit `icons.js`.
- `app/main.py` `render_index()`: zet de meta `asset-version` en versioneert `icons.svg#` in de HTML.
- `tests/test_api.py`: `test_icon_sprite_versioned_and_complete`, die ook controleert of elk gebruikt
  icoon in de sprite staat.

### What changed
- Ook de iconensprite heeft nu een uniek adres per versie, net als JS en CSS sinds 1.2.3.

### What failed + why
- In 1.3.0 was de themaknop leeg. De browser (of Cloudflare) gebruikte nog een `icons.svg` van vóór
  1.2.2, toen er geen `Cache-Control` meeging, en daarin ontbraken `i-sun`/`i-moon`/`i-sun-moon`.
  Cache-busting dekte alleen JS en CSS.

### Next step
Gebruiker: stack bijwerken en controleren of de knop een zon/maan toont.


## Onderdeel 10 — RFID/NFC-tags (v1.4.0)

### The goal
Een tag scannen (telefoon of losse lezer) toont direct het juiste filament: het wiel draait ernaartoe.
Tags kunnen op het sample (filament) of op een spool zitten.

### Where things stand
v1.4.0 gepusht. 150 pytest-tests en 145 browserchecks (6 suites, nieuw: `tags.e2e.js`) zijn groen.
Telefoon-NFC is in de browsertest nagebootst (nep-`NDEFReader`), niet op een echte Android-telefoon
getest. De ESP32-sketch is niet gecompileerd en niet op hardware getest.

### Files involved
- `migrations/003_tags.sql`: tabel `tags` (uid PK, filament_id óf spool_id, CASCADE, last_seen_at).
- `app/tags.py`: `normalize_uid`/`pretty_uid`, `TagIn`, `ScanIn`, `Tag`, `resolve`, `for_filament`,
  `Hub` (verdeelt scans over open browsers).
- `app/main.py`:
  - routes `GET /api/filaments/{id}/tags`, `GET/DELETE /api/tags/{uid}`, `POST /api/tags` (upsert,
    tag verhuist), `POST /api/scan`, `GET /api/events` (SSE, ping elke 15 s), `GET /t/{uid}` (redirect);
  - `Settings.scanner_token` (`SCANNER_TOKEN`); middleware laat `/api/scan` met geldig token door;
  - import behoudt spooltags op dezelfde plek in de lijst.
- `app/static/tags.js`: klasse `Tags` (Web NFC scannen, EventSource, koppeldialoog, tag-regel op de
  kaart, link op tag schrijven).
- `app/static/app.js`: `showScanned()` (wiel draaien + spool laten oplichten via `flashSpool()`),
  `?spool=` en `?tag=` bij het starten.
- `app/static/index.html`: knop `#nfc-btn`, dialoog `#tag`.
- `app/static/style.css`: tag-stijlen; radio's uitgesloten van de invoerstijl; `.btn[hidden]`.
- `app/static/icons.svg`: `i-nfc`, `i-tag`, `i-disc`.
- `docs/esp32/filament-scanner.ino`: ESP32 + PN532 (I2C), POST naar `/api/scan`, LED-feedback.
- `tests/test_tags.py` (20 tests), `tests/e2e/tags.e2e.js` (31 checks), `scripts/e2e.sh`.
- `docker-compose.yml`, `docker-compose.portainer.yml`: `SCANNER_TOKEN`.
- `README.md` (sectie RFID/NFC-tags), `CHANGELOG.md`, `app/__init__.py` (1.4.0).

### What changed
- **Scannen:**
  - telefoon via de knop Scan (alleen zichtbaar waar `NDEFReader` bestaat);
  - losse lezer via `POST /api/scan`, live naar alle open browsers;
  - link `/t/<uid>` op de tag.
- **Bekende tag:** wiel draait met animatie, er komt een melding, en bij een spooltag licht de spool op.
- **Onbekende tag:** het koppelvenster opent met het ID ingevuld.
- **Scan terwijl een ander venster open is:** alleen een melding.
- **Koppelvenster:**
  - wacht op een scan van telefoon of lezer, of handmatig ID;
  - filament kiezen;
  - sample of een spool kiezen;
  - optioneel de link op de tag schrijven.
- **Toegang:** vanuit het thuisnetwerk geen token nodig. Van buitenaf alleen met `X-Scanner-Token`,
  en dat token geeft alleen toegang tot `/api/scan`.

### What failed + why
- **Koppelen gaf 422:** de `api()`-helper zet geen `Content-Type`, dus de server las de body als
  tekst. Opgelost met een expliciete header.
- **Scanknop bleef zichtbaar ondanks `hidden`:** `.btn` heeft `display:inline-flex`. Opgelost met
  `.btn[hidden]`.
- **Keuzerondjes waren opgeblazen:** de algemene invoerstijl gold ook voor radio's. Radio's zijn
  uitgesloten.
- **Animatiecheck in de test faalde:** de test bemonsterde te traag. Nu met een MutationObserver
  (10 tussenstanden gemeten).
- **Bekende beperkingen:**
  - Bambu-spooltags (MIFARE Classic) worden door veel telefoons niet gelezen en zijn niet
    beschrijfbaar. De PN532 leest wel het UID.
  - Tags zitten niet in de JSON/CSV-export.
  - De live-verbinding werkt binnen één proces. De container draait één uvicorn-proces, dus dat
    is in orde.

### Next step
- Gebruiker: stack bijwerken.
- Testen:
  - op Android met NTAG-stickers;
  - of met de ESP32-sketch (eerst `curl -X POST …/api/scan` uit de README).
- Daarna eventueel tags opnemen in de JSON-back-up.


## Onderdeel 11a — tags in de back-up (v1.4.1)

### The goal
Na het terugzetten van een JSON-back-up zijn alle tagkoppelingen er weer.

### Where things stand
Klaar. 155 pytest-tests zijn groen.

### Files involved
- `app/transfer.py`: `TAGS_KEY`, `_plan_tags()`; `_plan_spools` accepteert `tags` per spool; `plan()`
  vergelijkt filamenttags (`existing_tags`).
- `app/main.py`:
  - `all_spools()` geeft `tags` per spool;
  - `all_filament_tags()`;
  - export voegt `tags` toe;
  - import zet tags terug via `put_tag()`;
  - `link_tag` gebruikt ook `put_tag()`.
- `tests/test_tags.py`: 5 nieuwe tests (export, herstel, lege database, oude back-up, ongeldig ID).
- `README.md`, `CHANGELOG.md`.

### What changed
- **JSON-export:** `"tags": [...]` op filament- en spoolniveau.
- **Import:** vervangt de filamenttags door die uit het bestand. Tags per spool gaan naar de nieuw
  aangemaakte spool. Zonder `tags`-sleutel blijft het oude gedrag: de tags van de spool op dezelfde
  plek blijven staan.

### What failed + why
Niets.

### Next step
Onderdeel 11b: slicerprofielen exporteren (OrcaSlicer / Bambu Studio / Anycubic Slicer Next).


## Onderdeel 11b — slicerprofielen exporteren (v1.5.0)

### The goal
Gekalibreerde waarden niet meer overtypen: profielen downloaden en importeren in de slicer.

### Where things stand
Klaar. 175 pytest-tests en 152 browserchecks (7 suites) zijn groen. Niet getest: importeren in een
echte OrcaSlicer, Bambu Studio of Anycubic Slicer Next (die draaien niet in deze omgeving).

### Files involved
- `app/slicer.py` (nieuw): `material_type()`, `base_profile()`, `profile()`, `file_name()`,
  `bundle()`.
- `app/main.py`: `GET /api/filaments/{id}/profile.json`, `GET /api/profiles.zip`; `SlicerName`.
- `app/static/app.js`: downloadknop `#download-profile`, `SLICERS`, `slicerPref()`.
- `app/static/transfer.js`: sectie Slicerprofielen (keuze slicer in localStorage, zip-link).
- `app/static/style.css`.
- `tests/test_slicer.py` (20 tests), `tests/e2e/slicer.e2e.js`, `scripts/e2e.sh`.

### What changed
- **Formaat:** het gebruikersprofiel heeft `"from": "User"` en `"inherits"` verwijst naar het
  algemene profiel van het materiaal. Waarden staan als lijsten met strings. Alleen ingevulde
  velden worden overschreven.
- **Bed:** de bedtemperatuur gaat naar de plaattypen hot, textured en engineering, en voor
  PLA-achtigen ook naar de koele plaat.
- **Notitie:** `filament_notes` bevat het ID, de kalibratiedatum en de notities.

### What failed + why
- **500-fout bij Literal-parameter:** het type stond lokaal in `create_app`. Door
  `from __future__ import annotations` kon FastAPI de stringannotatie dan niet oplossen. Het type
  staat nu op moduleniveau.
- **Risico:** de namen van de basisprofielen (`Generic X @System` / `Generic X`) zijn gebaseerd op de
  OrcaSlicer-documentatie en de naamgeving van Bambu. Bestaat een basis niet in de geïnstalleerde
  slicer, dan kan de import een waarschuwing geven.

### Next step
Onderdeel 11c: verbruik automatisch aftrekken via Home Assistant (spool "in de printer").


## Onderdeel 11c — printer en automatisch verbruik (v1.6.0)

### The goal
Na een print automatisch het verbruik van de juiste spool aftrekken (via Home Assistant), zonder te
wegen.

### Where things stand
Klaar. 186 pytest-tests en 173 browserchecks (8 suites) zijn groen. De Home Assistant-automatisering
staat alleen in de documentatie en is niet in een echte HA-installatie getest.

### Files involved
- `migrations/004_printer_usage.sql`: `spools.printer`, `spools.slot`, tabel `usage`.
- `app/spools.py`: `LoadIn`, `PrintUsageIn` (accepteert strings van HA-templates), `Spool.printer/slot`.
- `app/main.py`:
  - `log_usage()`, `consume()`;
  - `POST /api/spools/{id}/load|unload`, `GET /api/printers`, `POST /api/usage`;
  - `DEVICE_PATHS` met token;
  - de SSE-eventnaam volgt `type`.
- `app/static/stock.js`: knoppen In printer / Uit printer, `openLoad()` (datalist, waarschuwing bij
  een bezette plek), printerbadge.
- `app/static/tags.js` (`onUsage`), `app/static/app.js` (`usageArrived()`).
- `app/static/icons.svg` (`i-printer`), `app/static/style.css`.
- `docs/home-assistant.md` (nieuw).
- `tests/test_usage.py` (11 tests), `tests/e2e/printer.e2e.js`.
- `README.md`, `CHANGELOG.md`.

### What changed
- **In printer zetten:** zet een dichte spool op open. Een andere spool op dezelfde plek gaat eruit.
- **Usage:**
  - kiest de spool op volgorde: tag, dan printer + slot, dan de enige spool in die printer;
  - rondt grammen af;
  - een lege spool gaat uit de printer;
  - logt het verbruik en publiceert een `usage`-event.
- **Verbruikslog:** wegen logt het verschil met het vorige restant als verbruik; handmatig
  verbruik logt als `manual`.

### What failed + why
- **Test "uit printer":** controleerde te vroeg, terwijl de kaart opnieuw laadde. De test wacht nu op
  de knop.
- **Onzeker:** de namen van HA-entities en -attributen verschillen per integratie. De docs zeggen
  dat je ze moet controleren.

### Next step
Onderdeel 11d: instellingen per nozzle/printer.


## Onderdeel 11d — kalibratie per nozzle (v1.7.0)

### The goal
Verschillende flow, PA en temperaturen per nozzle bijhouden en direct de juiste waarden zien.

### Where things stand
Klaar. 202 pytest-tests en 178 browserchecks (9 suites) zijn groen.

### Files involved
- `migrations/005_nozzle_variants.sql`: tabel `variants` (filament_id + nozzle als sleutel,
  kalibratievelden, CASCADE).
- `app/variants.py` (nieuw): `normalize_nozzle`, `VariantIn`, `VariantImport`, `variant_map`, `merged`.
- `app/models.py`: `Filament.variants`.
- `app/main.py`:
  - `Settings.default_nozzle` (`DEFAULT_NOZZLE`);
  - `/api/session` geeft `default_nozzle`;
  - `PUT/DELETE /api/filaments/{id}/variants/{nozzle}`;
  - profielroutes met `nozzle`;
  - export/import van varianten.
- `app/slicer.py`: `for_nozzle()`.
- `app/transfer.py`: `VARIANTS_KEY`, `_plan_variants()`, vergelijking in `plan()`.
- `app/static/nozzles.js` (nieuw): klasse `Nozzles` (chips, uitleg, bewerkdialoog).
- `app/static/app.js`: `renderCard` toont samengevoegde waarden (`card0` blijft het origineel voor
  bewerken); `variantSaved()`; `profileUrl` met nozzle; `renderCard(f, {animate})`.
- `app/static/transfer.js`: zip met nozzle.
- `app/static/index.html` (`#variant`), `style.css`, `icons.svg` (crosshair, info).
- `tests/test_variants.py` (15 tests), `tests/e2e/nozzle.e2e.js`.
- Bestaande tests: `variants` toegevoegd aan de lijst met alleen-lezen velden bij PUT.

### What changed
- **Varianten** bevatten alleen ingevulde waarden. De standaardnozzle kan geen variant zijn.
- **Profielnaam** voor een andere nozzle: `<profiel> <nozzle>`. Heeft het filament nog geen eigen
  waarden voor die nozzle, dan zegt de notitie in het profiel dat.

### What failed + why
- **Bestaande tests faalden:** het nieuwe uitvoerveld `variants` werd door tests teruggestuurd naar
  PUT. `extra=forbid` weigerde dat.
- **Kaart flitste bij wisselen van nozzle:** de inloop-animatie startte elke keer opnieuw. Bij
  nozzlewissels staat die nu uit.

### Next step
Onderdeel 11e: kleur zoeken (dichtstbijzijnde filamenten op kleurverschil, ΔE).


## Onderdeel 11e — kleur zoeken (v1.8.0)

### The goal
Snel zien welk filament het best past bij een kleur (van een onderdeel, foto of hexcode).

### Where things stand
Klaar. 211 pytest-tests en 188 browserchecks (10 suites) zijn groen.

### Files involved
- `app/colors.py`: `hex_to_lab()`, `delta_e()` (CIEDE2000), `color_distance()`, `match_label()`.
- `app/main.py`: `GET /api/match` (hex, limit ≤ 50, archived, in_stock; multicolor via extra kleuren).
- `app/static/colormatch.js` (nieuw): dialoog met kleurkiezer, hex, EyeDropper (indien aanwezig),
  foto-canvas (gemiddelde van 9×9 px) en resultaten; laatste kleur en voorraadfilter in localStorage.
- `app/static/index.html` (`#match-btn`, `#match`), `app.js`, `style.css`, `icons.svg` (palette,
  pipette, camera).
- `tests/test_match.py` (CIEDE2000-referentieparen van Sharma et al. 2005, endpoint, filters),
  `tests/e2e/match.e2e.js`.

### What changed
- Nieuwe knop **Kleur** in de kopbalk. Het resultaat toont twee vlakjes naast elkaar (gezocht en
  filament), een label en de ΔE.

### What failed + why
- **Hexveld rekte uit tot de volle breedte:** de algemene invoerregel `.editor input:not(...)` heeft
  een hogere specificiteit. Opgelost met `!important` op de breedte.

### Next step
Onderdeel 11f: kalibratiegeschiedenis.


## Onderdeel 11f + 11g — kalibratiegeschiedenis en logboek (v1.9.0)

### The goal
Terugzien wat er aan een filament veranderd is (vooral kalibratiewaarden), een slechte kalibratie
terug kunnen draaien, en één logboek van alle wijzigingen (feature 6 en 9 samen, zelfde tabel).

### Where things stand
Klaar. 219 pytest-tests en alle browsertests (11 suites, ~196 checks) zijn groen.

### Files involved
- `migrations/006_history.sql`: tabel `history` (filament_id met ON UPDATE CASCADE / ON DELETE SET
  NULL, label, kind, nozzle, before/after als JSON, user, created_at).
- `app/history.py` (nieuw): `diff()`, `record()` (slaat lege wijzigingen over), `Entry`, `from_row()`;
  welke velden kalibratie zijn (`CALIBRATION`).
- `app/main.py`: vastleggen bij create/update/delete/import/variant/variant-delete/restore;
  `GET /api/history`, `GET /api/filaments/{fid}/history`, `POST /api/history/{hid}/restore`.
- `app/static/history.js` (nieuw), `app.js` (knop `#history-btn`), `transfer.js` (sectie Logboek via
  `onLog`), `index.html` (`#history`), `style.css` (`.hist*`), `icons.svg` (history).
- `tests/test_history.py`, `tests/e2e/history.e2e.js`, `scripts/e2e.sh`, `tests/test_api.py`.

### What changed
- Kaart: knop Geschiedenis. Import/export: knop Logboek. Terugzetten alleen voor kalibratievelden;
  merk/kleur/notities worden nooit automatisch teruggezet.
- Gebruiker = login-naam, of "thuisnetwerk" bij toegang zonder login.

### What failed + why
- **Circulaire import transfer.js ↔ app.js:** opgelost met een `onLog`-callback.
- **Import-regel toonde "nieuw → true":** wordt nu als tekst "Nieuw filament uit een import" getoond.
- **Niet getest:** geschiedenis bij gelijktijdige bewerking door twee browsers (laatste schrijft wint,
  beide wijzigingen staan wel in het logboek).

### Next step
Onderdeel 11h: droogbeheer (open sinds / laatst gedroogd, waarschuwing voor hygroscopische materialen).


## Onderdeel 11h — droogbeheer (v1.10.0)

### The goal
Zien welke open spools vocht getrokken kunnen hebben en gedroogd moeten worden, en dat met één klik
afvinken.

### Where things stand
Klaar. 226 pytest-tests en alle browsertests (12 suites) zijn groen. Geen databasemigratie nodig:
`opened_at` en `dried_at` bestonden al op spools.

### Files involved
- `app/drying.py` (nieuw): termijnen per filamenttype (`DEFAULT_DAYS`), `parse_days()` voor
  `DRY_DAYS`, `limit_for()`, `state()` → `DryState(since, days, limit, due)`.
- `app/spools.py`: `Spool.dry`, `Stock.dry`, `due_spools()`, `due_counts()`, `DriedIn`;
  `stock_map(..., dry_days)`.
- `app/main.py`: `Settings.dry_days`, `material_of()`, `POST /api/spools/{sid}/dried`,
  `GET /api/drying`; `/api/session` geeft `dry_days`.
- `app/static/stock.js` (melding, knop Gedroogd, badge, lijst in overzicht), `app.js` (filter `dry`,
  `afterStockChange(id, {quiet})`), `index.html` (filteroptie), `style.css` (`.dry-*`).
- `docker-compose.yml`, `docker-compose.portainer.yml` (`DEFAULT_NOZZLE`, `DRY_DAYS`).
- `tests/test_drying.py` (7 tests), `tests/e2e/drying.e2e.js`, `scripts/e2e.sh`,
  `tests/test_spools.py` (verwachting `stock` met `dry`).

### What changed
- Teller loopt vanaf de laatste van geopend/gedroogd; dichte en lege spools tellen niet.
- Gedroogd op een dichte spool zet hem op open (je opent hem om te drogen).
- Gedroogd vanuit het overzicht laat de gekozen kaart staan (`quiet`).

### What failed + why
- **E2E-filtercheck zocht `[data-id]` in het wiel:** segmenten hebben die niet. De test telt nu `.seg`.
- **Screenshot van de kaart was leeg:** hij werd tijdens de inloopanimatie gemaakt; de test wacht nu.
- **Termijnen zijn vuistregels**, geen meetwaarden. Wie in een droogbox bewaart, zet ze hoger met
  `DRY_DAYS`.

### Next step
Onderdeel 11i: prijs en kosten (prijs per spool, €/kg, kosten bij verbruik, voorraadwaarde).


## Onderdeel 11i — prijs en kosten (v1.11.0)

### The goal
Weten wat het filament kost: per spool, per kilo, per print/verbruik, en hoeveel geld er op de plank
ligt. Plus de laatste prijs en winkel in de boodschappenlijst.

### Where things stand
Klaar. 233 pytest-tests en alle browsertests (13 suites) zijn groen.

### Files involved
- `migrations/007_prices.sql`: `spools.price`, `spools.shop`, `usage.cost`.
- `app/spools.py`: `parse_price()`, `cost_of()`, `money()` (halverwege naar boven), `last_prices()`;
  velden `price`, `shop`, `price_per_kg`, `value` op `Spool`; `Stock.value`.
- `app/main.py`: `log_usage()` slaat kosten op en geeft ze terug; `/api/usage` en het SSE-event
  `usage` bevatten `cost`; `/api/tare` geeft `shops`; CSV met prijzen.
- `app/transfer.py`: `stock_csv(items, prices)`; importvergelijking negeert prijsvelden als het
  bestand ze niet heeft.
- `app/static/stock.js` (`euro()`, `parseEuro()`, formulier, weergave, overzicht), `app.js`
  (printmelding), `style.css`.
- `tests/test_prices.py` (7 tests), `tests/e2e/prices.e2e.js`, `tests/test_spools.py`,
  `tests/test_api.py` (migratie 7), `scripts/e2e.sh`.

### What changed
- Prijs is per spool (prijzen veranderen; elke spool houdt zijn eigen inkoopprijs).
- De CSV-boodschappenlijst heeft 4 extra kolommen; scheidingsteken blijft `,`.

### What failed + why
- **Kosten 0,49 i.p.v. 0,50:** Python `round()` rondt 0,495 (binair net onder) naar beneden, de browser
  naar boven. Nu `Decimal` met ROUND_HALF_UP via `money()`, zodat server en scherm gelijk zijn.
- **Testverwachting voorraadwaarde fout:** een dichte spool telt volledig mee (€ 22,50 + € 10 =
  € 32,50). De test is aangepast, niet de code.
- **Prijsfout bleef staan na corrigeren:** wordt nu bij invoer gewist.

### Next step
Onderdeel 11j: statistieken (verbruik per maand en per materiaal, kosten, verbruikstempo per spool).


## Onderdeel 11j — statistieken (v1.12.0)

### The goal
Inzicht in verbruik: hoeveel en wat per maand, per materiaal en per filament, wat het kost, en wanneer
een filament op raakt.

### Where things stand
Klaar. 237 pytest-tests en alle browsertests (14 suites) zijn groen. Geen migratie: alles komt uit
`usage` (sinds v1.6.0, kosten sinds v1.11.0).

### Files involved
- `app/stats.py` (nieuw): `months_back()`, `build()` (maanden met nullen aangevuld, materialen,
  top-15 filamenten met `per_week`, `remaining`, `weeks_left`, `rough`).
- `app/main.py`: `GET /api/stats?months=` (1–120 of `all`).
- `app/static/stats.js` (nieuw): dialoog `#stats`; SVG-kolommen (≤ 24 px, afgeronde top, hairline-grid,
  label alleen op de hoogste maand, tooltip op aanwijzen en toetsenbordfocus), HTML-balken per
  materiaal, tabel per filament, tabelweergave van de maanden.
- `app/static/stock.js` (knop Statistieken in het overzicht), `app.js`, `index.html`, `icons.svg`
  (chart-column), `style.css` (`--series-1` licht/donker, `.chart*`, `.hbars`, `.stats-*`).
- `tests/test_stats.py` (4 tests), `tests/e2e/stats.e2e.js`, `scripts/e2e.sh`;
  `tests/e2e/drying.e2e.js` (wacht nu op de tekst).

### What changed
- Reekskleur blauw `#257de0` (licht) / `#338ced` (donker), gecontroleerd met de paletvalidator tegen
  beide oppervlakken. Eén reeks per grafiek, dus geen legenda.
- Tempo per filament = gram ÷ weken sinds het eerste verbruik in de periode (minimaal 1 week).

### What failed + why
- **Test ging uit van bewaard verbruik na verwijderen:** `usage.filament_id` is `ON DELETE CASCADE`
  (migratie 004). Gedrag behouden en gedocumenteerd; de test controleert nu dat het verdwijnt.
- **Hover-test raakte de rechthoek niet:** de kolom ligt erboven in dezelfde groep. De test wijst nu
  de groep aan.
- **Droogtest af en toe rood:** las de spoolsectie tijdens het opnieuw opbouwen. Wacht nu op de tekst.
- **Tempo bij weinig gegevens te optimistisch/pessimistisch:** alles op één dag → 1 week. Nu gemarkeerd
  als ruwe schatting (*) bij < 14 dagen.

### Next step
Onderdeel 11k: Bambu-spooltags lezen. Eerst nagaan wat technisch haalbaar en verantwoord is
(MIFARE Classic met afgeleide sleutels) voordat er code komt.


## Onderdeel 11k — Bambu-spooltags lezen (v1.13.0)

### The goal
Een Bambu Lab-spool scannen en direct de juiste gegevens hebben: bestaand filament herkennen of een
nieuw filament met spool aanmaken uit wat er op de tag staat.

### Where things stand
Klaar in software; **niet getest op echte hardware of echte Bambu-tags**. 246 pytest-tests en alle
browsertests (15 suites) zijn groen.

Haalbaarheid vooraf nagegaan: de tagindeling en de sleutelafleiding zijn openbaar gedocumenteerd door de
Bambu Research Group (BambuLabRfid.md, deriveKeys.py). Alleen lezen; de tags zijn RSA-ondertekend en
worden niet beschreven of nagemaakt.

### Files involved
- `app/bambu.py` (nieuw): `hkdf_sha256()`, `keys()`, `parse_blocks()`, `parse()` → `BambuInfo`,
  `material_and_finish()`, `BambuInfo.prefill()`.
- `migrations/008_tag_tray.sql`: `tags.tray_uid` + index.
- `app/tags.py`: `ScanIn.blocks`, `TagIn.tray_uid`.
- `app/main.py`: `/api/scan` parseert blokken, herkent de tweede tag via tray-ID, stuurt `bambu`
  (met `prefill`) en `suggestions` mee; `put_tag(..., tray_uid)`; `POST /api/tags` neemt de andere tag
  van dezelfde spool mee; `bambu_suggestions()`.
- `app/static/tags.js` (Bambu-kaart, suggesties, nieuwe spool, Nieuw filament), `form.js`
  (`open(..., {prefill, then})`), `app.js` (`newFromTag()`), `style.css` (`.bambu-*`).
- `docs/esp32/filament-scanner.ino`: `bambuKeys()` (HKDF via `mbedtls_md_hmac`), `readBambu()`.
- `tests/test_bambu.py` (9 tests), `tests/e2e/bambu.e2e.js`, `scripts/e2e.sh`, `tests/test_api.py`
  (migratie 8).

### What changed
- Unieke ID's per tag blijven de sleutel; het tray-ID koppelt alleen de twee tags van één spool.
- Nieuwe-spooloptie staat standaard aan bij een Bambu-tag met gewicht.

### What failed + why
- **Kruiscontrole met het referentiescript (pycryptodomex) is geweigerd:** het uitvoeren van een
  gedownload script werd door de sessie geblokkeerd. In plaats daarvan:
  (1) de HKDF-implementatie is getest met de officiële testvectoren uit RFC 5869 (case 1 en 3);
  (2) de parameters (ikm = UID, salt = master, info = "RFID-A\0", 16 × 6 bytes) zijn regel voor regel
  vergeleken met deriveKeys.py;
  (3) de C-versie in de sketch is op de host gecompileerd (OpenSSL in plaats van mbedtls) en geeft
  voor 3 UID's exact dezelfde sleutels als de Python-versie.
  Een controle tegen een echte Bambu-tag ontbreekt nog.
- **Selectievakje-label viel uiteen:** `.check` is flex; de tekst staat nu in één span.
- **Onzeker in de bron:** velden met een vraagteken (nozzlediameter, filamentlengte) worden niet
  gebruikt. De betekenis van "bed temperature type" is onbekend en wordt genegeerd.
- **Niet gedaan:** tray-ID in de JSON-back-up; lezen via telefoon (Web NFC kan geen beveiligde
  MIFARE-sectoren lezen).

### Next step
Alle elf features uit het voorstel zijn af. Volgende stap: in de echte omgeving testen
(Portainer-update, ESP32-lezer met een Bambu-spool, Home Assistant-automatisering, slicerimport) en
gevonden problemen oplossen.

---

## Onderdeel 12a/12b — Telefoonbediening en installeerbare app (v1.14.0)

### The goal
De app op de telefoon prettig bruikbaar maken en installeerbaar als app (PWA), als eerste stap van de
telefoon-redesign en als basis voor een eventuele Android-app later.

Problemen uit de Pixel 7-audit:
- de kopbalk nam ~37% van het scherm in (twee rijen plus zoekveld, sticky);
- knoppen zonder labels;
- geen installatie en geen offline-gebruik.

### Where things stand
Klaar, getest, gepusht als v1.14.0.
- pytest: 251 geslaagd.
- Browsertests: 16 suites geslaagd, waaronder de nieuwe `mobile.e2e.js` (24 controles).

Nog niet getest:
- op een echte telefoon via het cloudflared-adres;
- de installatieprompt (headless Chromium vuurt `beforeinstallprompt` niet af);
- iOS Safari.

### Files involved
- `app/sw.js` (nieuw, sjabloon): service worker.
  - Cache-first voor `/static/` en `/photos/`.
  - Network-first voor pagina's en `GET /api/*`; offline-antwoorden krijgen de kop `X-Offline: 1`.
  - Nooit gecachet: events, exports, csv/zip en import.
  - Oude shell-caches worden opgeruimd bij een nieuwe versie.
- `app/main.py`:
  - `render_sw()` vult de versie en de precache-lijst in (dezelfde `?v=`-URL's als de pagina);
  - route `/sw.js` met `Cache-Control: no-cache` en `Service-Worker-Allowed: /`;
  - de route zit achter de login.
- `app/static/pwa.js` (nieuw): klasse `Pwa`.
  - Registratie en update-detectie: een wachtende worker geeft een melding, en `update()` stuurt skip-waiting en herlaadt.
  - Installatieprompt.
  - Offline-status via `noteResponse()`.
  - `Pwa.clear()` wist de caches.
- `app/static/mobile.js` (nieuw): klasse `Mobile`.
  - Onderbalk en menu **Meer** (bladmenu met themakeuze, installeren/iOS-hint/https-hint/bijwerken, uitloggen, versie).
  - Kopbalk wegschuiven bij scrollen.
- `app/static/app.js`:
  - `api()` vangt netwerkfouten op ("Geen verbinding: wijziging niet opgeslagen") en meldt antwoorden aan `pwa`;
  - `updateChrome()`, `logout()` (wist eerst de caches), `openFromShortcut()` voor `?open=`;
  - de NFC-scanstatus wordt doorgegeven aan de onderbalk.
- `app/static/index.html`:
  - `viewport-fit=cover`;
  - logotekst in een span;
  - `#install-btn`, `#update-btn`, `#offline-bar`, `nav.bottom-nav`, `dialog#more`.
- `app/static/style.css`:
  - `.offline-bar`, `#more`/`.sheet`/`.more-*`;
  - `@media (max-width: 700px)`: één rij bovenin, onderbalk, safe-area, toast boven de balk.
- `app/static/icons.svg`: ellipsis, download-cloud, wifi-off, refresh-cw, smartphone.
- `app/static/manifest.webmanifest`: `id`, `shortcuts` (4), `categories`.
- Tests:
  - `tests/test_pwa.py` (5 tests, nieuw);
  - `tests/e2e/mobile.e2e.js` (nieuw);
  - aangepast: `transfer.e2e.js`, `tags.e2e.js`, `match.e2e.js` (telefoonknoppen zitten nu in de onderbalk);
  - `scripts/e2e.sh`.
- `README.md` (sectie "Op de telefoon en als app"), `CHANGELOG.md`, `app/__init__.py` (1.14.0).

### What changed
- Onder 700 px:
  - de kopbalk is één rij van 59 px (eerst ~2 rijen plus zoekveld);
  - alle knoppen staan in een vaste onderbalk met labels.
- Met Web NFC (Chrome op Android) staat **Scan** in de balk en gaat **Kleur zoeken** naar Meer; zonder NFC andersom.
- Thema kiezen gaat op de telefoon met drie knoppen (Auto/Licht/Donker) in plaats van rondklikken.
- Desktop: ongewijzigd, plus de knoppen **Installeren** en **Bijwerken** als die van toepassing zijn.
- Offline:
  - wiel en kaarten laden uit de cache, met een gele offline-balk boven de onderbalk;
  - een wijziging zonder verbinding geeft een foutmelding in plaats van een stille fout.

### What failed + why
- **Drie bestaande browsertests faalden:** ze tikten in een telefoonformaat op `#transfer-btn`, `#nfc-btn` of `#match-btn`, en die zijn nu verborgen. De tests gebruiken nu de onderbalk en het menu Meer. Het gedrag van de app zelf was correct.
- **Een pytest faalde:** ik gebruikte een TEST-NET-IP (203.0.113.x) als "extern adres", maar de app ziet dat als lokaal. Vervangen door hetzelfde publieke test-IP als in `test_auth.py`.
- **De onderbalk was te doorzichtig:** tekst van de kaart scheen erdoorheen. De achtergrond gaat van 88% naar 96% dekkend.
- **Beperking:** installeren, offline en Web NFC werken alleen in een veilige context (https/localhost). Via `http://192.168.x.x` toont Meer een uitleg in plaats van de installatieknop.

### Next step
Onderdeel 12c: de filamentkaart op de telefoon als onderblad (half open / helemaal open, slepen), met
tabbladen Instellingen · Voorraad · Geschiedenis, zodat je niet meer onder het wiel hoeft te scrollen.
Daarna 12d: spoolkaart met één hoofdactie plus een "⋯"-menu, en een voorraadrand en droogmarkering op het wiel.

---

## Onderdeel 12c — Filamentkaart als onderblad met tabbladen (v1.15.0)

### The goal
Op de telefoon hoef je niet meer onder het wiel te scrollen om de kaart te zien. De kaart wordt een
onderblad dat je opentrekt, en de inhoud is in tabbladen verdeeld in plaats van één lange kolom.

### Where things stand
Klaar, getest, gepusht als v1.15.0.
- pytest: 251 geslaagd.
- Browsertests: 16 suites geslaagd. `mobile.e2e.js` heeft nu ook 22 controles voor het onderblad.
- Op een Pixel 7-formaat past de pagina nu op één scherm (minder dan 120 px scrollen). Eerst moest je
  ongeveer een schermhoogte omlaag naar de kaart.
- Nog niet getest op een echte telefoon. Het gedrag van slepen (snelheid, drempel) moet nog op een
  echt toestel gevoeld worden.

### Files involved
- `app/static/sheet.js` (nieuw): klasse `CardSheet`.
  - Standen peek/full.
  - Slepen via pointer-events op de kop. De richting volgt uit de snelheid (> 0,35 px/ms) of uit de positie (boven/onder het midden).
  - Tik op kop of tab.
  - Tabbladen met pijltjestoetsen (WAI-ARIA).
  - Geschiedenisstap voor de Android-terugknop, Escape, tik op de achtergrond.
  - Meet de kophoogte in `--peek`.
- `app/static/app.js`:
  - `renderCard()` maakt `.sheet-head` (greep, hero, tabbladen) en `.card-panel`-secties (settings, stock, notes);
  - `sheet.rendered()` na elke render; een gescande spool opent op Voorraad;
  - `reveal()` na bewuste keuzes (zoeken met Enter of een resultaat, voorraadoverzicht, kleur zoeken, statistieken, logboek, opslaan, scan);
  - `showFilament()` behoudt `history.state` bij `replaceState`;
  - de knoppen Wiel en Zoeken klappen het blad in.
- `app/static/index.html`: `#sheet-backdrop`.
- `app/static/style.css`:
  - `.card > :not(.sheet-head)`;
  - onderbladstijl onder 700 px: vast boven de onderbalk, hoogte `--peek` of `--sheet-max`, kleinere kop, tabbladen met onderstreping in de filamentkleur, tellers en stip;
  - inhoud in peek op `visibility: hidden`, zodat schermlezers en Tab er niet bij komen;
  - toast boven het blad; offline-balk terug in de pagina.
- Tests:
  - `tests/e2e/mobile.e2e.js` (onderblad, slepen via CDP-touch-events, terugknop, tabbladen, Escape, desktopcontrole);
  - `form.e2e.js`, `stock.e2e.js`, `tags.e2e.js`: openen eerst het blad.
- `README.md`, `CHANGELOG.md`, `app/__init__.py` (1.15.0).

### What changed
- Telefoon:
  - het wiel staat volledig in beeld, met de kop van het filament eronder (143 px);
  - tik of sleep opent het blad tot vlak onder het zoekveld, met een gedimde achtergrond;
  - de kop en tabbladen blijven bovenaan staan tijdens scrollen in het blad.
- Desktop/tablet (> 700 px): geen zichtbare wijziging. Greep en tabbladen zijn verborgen en alle secties staan onder elkaar.
- Na Enter in het zoekveld wordt het ID genormaliseerd getoond ("f6" wordt "F006").

### What failed + why
- **Slepen-test faalde eerst:** Playwright's muisemulatie stuurt in een touch-context (`hasTouch`) geen pointermove tijdens het slepen. De test gebruikt nu echte touch-events via CDP (`Input.dispatchTouchEvent`). Daarmee werkt omhoog en omlaag slepen; de code zelf hoefde niet te veranderen.
- **"Inhoud verborgen in peek" faalde:** Playwright ziet elementen die door `overflow: hidden` zijn afgesneden nog als zichtbaar. Opgelost met `visibility: hidden` op de inhoud in peek. Dat is ook beter voor toegankelijkheid.
- **Test "kopbalk wegschuiven" faalde:** de pagina scrolt nu bijna niet meer (het doel van dit onderdeel). De test maakt de pagina tijdelijk langer en controleert apart dat het wiel past.
- **Drie oudere telefoontests faalden:** ze klikten op knoppen in de kaart (Bewerken, Gewogen, tags), en die zitten nu in het dichte blad. De tests openen nu eerst het blad of het tabblad Voorraad.

### Next step
Onderdeel 12d:
- spoolkaart met één hoofdactie (Gewogen of Verbruik) plus een "⋯"-menu voor de rest;
- voorraadrand en droogmarkering per segment op het wiel;
- eventueel een overzicht "Vandaag" (bijna op, drogen nodig, laatste prints).

---

## Onderdeel 12d — Spoolmenu, voorraadmarkeringen in het wiel, overzicht Vandaag (v1.16.0)

### The goal
De laatste stap van de telefoon-redesign:
- de spoolkaart rustiger maken (één hoofdactie plus een ⋯-menu in plaats van 5–6 knoppen die over
  twee regels lopen);
- in het wiel meteen laten zien wat bijna op is en wat moet drogen;
- één scherm "Vandaag" met wat nu aandacht vraagt.

### Where things stand
Klaar, getest, gepusht als v1.16.0.
- pytest: 255 geslaagd (+4 in `tests/test_today.py`).
- Browsertests: 17 suites geslaagd. Nieuw is `today.e2e.js` (menu, markeringen, Vandaag, telefoon, kopbalk).
- Niet getest op een echte telefoon of met echte Home Assistant-prints.
- De hele e2e-run duurt nu bijna 5 minuten. Bij nog meer suites moet de run in de achtergrond of in delen.

### Files involved
- `app/static/menu.js` (nieuw): ⋯-menu volgens het WAI-ARIA menu-button-patroon.
  - Delegatie op document-niveau via `initMenus()`.
  - Focus op het eerste item; pijltjes, Home/End, Escape (focus terug), Tab en buitenklik sluiten.
  - Klapt omhoog als er onder te weinig ruimte is (onderbalk of onderkant kaart).
  - Zet `.menu-host` op het kaartonderdeel, zodat het menu boven de volgende onderdelen ligt.
- `app/static/stock.js` (`spoolItem`): zichtbaar Gewogen, Verbruik en, als de termijn voorbij is,
  Gedroogd. In het menu: In/uit printer, Gedroogd (vandaag), Spool wijzigen. Menu-items houden
  `data-sp`, dus de bestaande klikafhandeling werkt ongewijzigd.
- `app/static/wheel.js` (`_segment`):
  - `seg-low`: boog langs de buitenrand met een witte onderlaag;
  - `seg-dry`: stip;
  - de tooltip noemt "bijna op" en "moet drogen".
- `app/today.py` (nieuw): `low_stock()`, `recent_usage()` (48 uur, max. 50).
- `app/main.py`: `GET /api/today`, die `printers()` en `drying_list()` hergebruikt.
- `app/static/today.js` (nieuw): klasse `Today` met kerncijfers (lokale tijdzone), secties, Gedroogd-knop, open-op-tik en `refresh()` bij een live usage-event.
- `app/static/app.js`:
  - `todayView`, `#today-btn`, `?open=today`, Meer → Vandaag;
  - `initMenus()`;
  - de legenda toont de markeringen;
  - `usageArrived` ververst Vandaag.
- `app/static/index.html` (`#today-btn`, `dialog#today`), `mobile.js` (Meer-item), `manifest.webmanifest` (snelkoppeling Vandaag).
- `app/static/style.css`:
  - `.menu*`, `.seg-low*`, `.seg-dry`, legenda-markeringen, `.today-*`;
  - kopbalk één rij vanaf 701 px.
- Tests:
  - nieuw: `tests/test_today.py`, `tests/e2e/today.e2e.js`;
  - aangepast: `tests/test_pwa.py` (snelkoppelingen), `printer.e2e.js` en `stock.e2e.js` (acties via het menu), `scripts/e2e.sh`.
- `README.md` (Voorraad, Drogen, Printer, nieuwe sectie Vandaag), `CHANGELOG.md`, `app/__init__.py`.

### What changed
- Spoolkaart: van maximaal 6 knoppen naar 2–3 plus ⋯. De knop Gedroogd blijft zichtbaar zolang de
  termijn voorbij is, omdat dat dan de actie is die telt.
- Wiel: markeringen draaien mee met de ring en hebben `pointer-events: none` (tikken en slepen werken
  als voorheen). De ring-indeling is ongewijzigd.
- Vandaag:
  - bereikbaar via de topbalk, Meer en de app-snelkoppeling;
  - "vandaag" wordt in de browser berekend, omdat de server UTC opslaat;
  - de server geeft de laatste 48 uur.
- Kopbalk:
  - op 1200 px liep hij door de extra knop over twee rijen; nu blijft hij één rij;
  - het zoekveld krimpt (minimaal 200 px);
  - knoplabels vallen weg op 701–1100 px, de logotekst op 701–860 px.

### What failed + why
- **Het menu viel onder de knoppen eronder** (Playwright: "#archive intercepts pointer events"). Elk
  kaartonderdeel heeft door de instapanimatie (`animation-fill-mode: both` op opacity/transform) een
  eigen stapelcontext, dus `z-index` van het menu werkt alleen binnen het eigen onderdeel. Opgelost
  door het onderdeel met het open menu tijdelijk `position: relative; z-index: 6` te geven (`.menu-host`).
- **Kopbalk over twee rijen op 1200 px** na het toevoegen van Vandaag. Gevonden in de desktopscreenshot
  en opgelost met `nowrap` plus breakpoints. De e2e controleert nu 1200, 1024 en 760 px.
- **Twee oudere tests klikten direct** op In printer / Wijzigen. Die zitten nu in het menu; de tests
  openen het menu eerst (`menuAct()` in `printer.e2e.js`).

### Next step
De telefoon-redesign (12a–12d) is af. Mogelijke vervolgstappen:
1. In de echte omgeving testen: Portainer-update, installeren via het cloudflared-adres op Android,
   offline gedrag, slepen van het onderblad, ⋯-menu op touch.
2. De gepauzeerde slicer-koppeling: post-processing-script voor Anycubic Slicer Next/OrcaSlicer,
   `/api/jobs`, en "print klaar" uit Home Assistant per filament afboeken. Vandaag krijgt dan ook
   geplande en lopende prints.
3. Later eventueel de Android-app (Capacitor) met native NFC voor Bambu-tags.

---

## Onderdeel 13 — Slicer-koppeling: geplande prints (v1.17.0)

### The goal
Na het slicen in Anycubic Slicer Next of OrcaSlicer weet de app wat er geprint gaat worden (per
filamentslot profiel + gram). Na de print boekt Home Assistant of de knop Klaar per filament de juiste
grammen af, ook bij meerkleurenprints, zonder gewichtsensor in HA.

### Where things stand
Af en gepusht als v1.17.0:
- 271 pytest-tests en alle 19 e2e-suites groen; jobs en transfer zijn opnieuw gedraaid na de laatste wijziging.
- Het Python- en PowerShell 7-script zijn getest tegen een draaiende server met Orca- en Bambu-stijl
  G-code.
- **Niet getest:** de echte slicer, de echte Home Assistant en Windows PowerShell 5.1.

### Files involved
- Nieuw:
  - `migrations/009_jobs.sql`
  - `app/jobs.py` (G-code-parser, modellen)
  - `app/slicer_scripts/filament_wiel_job.py|.ps1`
  - `tests/test_jobs.py`
  - `tests/e2e/jobs.e2e.js`
- Gewijzigd:
  - `app/main.py` (routes `/api/jobs*`, `/api/slicer/script.*`, `jobs` in `/api/today`, `match_profiles`, DEVICE_PATHS)
  - `app/static/today.js` (sectie Prints, printkaart, acties, slotkeuze; "Prints vandaag" telt per print)
  - `app/static/app.js` en `app/static/tags.js` (SSE-event `job`, meldingen)
  - `app/static/transfer.js` (sectie Slicer-koppeling met downloads, installatie-uitleg en HA-YAML)
  - `app/static/style.css` (`.job*`, `.code`, `.howto`)
  - `README.md`, `docs/home-assistant.md`, `CHANGELOG.md`, `app/__init__.py`
  - `scripts/e2e.sh`, `tests/test_api.py`, `tests/test_today.py`

### What changed
- **Script** (alleen standaardbibliotheek / ingebouwde PowerShell):
  - leest de eerste en laatste 512 KB van de G-code en stuurt alleen de commentaarregels met
    instellingen/statistieken;
  - eindigt altijd met exitcode 0, zodat de slicer nooit blokkeert;
  - adres, printer en token worden bij het downloaden ingevuld.
- **Parser** begrijpt:
  - `filament_settings_id` (C-escaped lijst);
  - `filament used [g]` per slot, met `total filament used [g]` als fallback;
  - de tijd in Orca-stijl en in Bambu-stijl (`total estimated time`);
  - `generated by`.
- **Koppeling** loopt via de F###-prefix of het veld Slicerprofiel (ook met nozzle-achtervoegsel).
  Wat niet koppelt, kies je op de kaart.
- **Afboeken:**
  - per slot gram × fraction (0–1);
  - spoolkeuze in deze volgorde: in deze printer → andere printer → open spool;
  - in het verbruikslog als bron "print" met de printnaam;
  - fraction 0 = geannuleerd.
- **Opnieuw slicen** van hetzelfde bestand op dezelfde printer vervangt de oude geplande print.

### What failed + why
- **Script liet `; generated by … 20:15:03` weg.** De regel bevat geen " = " of ": ". Opgelost door
  regels met `; generated by ` expliciet mee te nemen.
- **Broncode van de OrcaSlicer-PostProcessor niet bereikbaar** (geen GitHub-API-toegang voor die repo).
  Daarom hangt het script niet af van slicer-omgevingsvariabelen, behalve het optionele
  `SLIC3R_PP_OUTPUT_NAME`; alles komt uit de G-code zelf.
- **e2e:**
  - twee fouten in de test zelf: te weinig profielen voor drie slots, en de verwachting "27,8 g" terwijl
    de UI afrondt op "28 g";
  - echte bug: de printkaart liep op de telefoon rechts buiten beeld. Oorzaak: een grid-item met
    `min-width: auto` en een select zonder breedtegrens. Opgelost met `minmax(0,1fr)`, `min-width: 0`,
    `width: 100%` en `overflow-wrap`.
- **"Prints vandaag" telde een meerkleurenprint als 2–3 prints** (één verbruiksregel per filament).
  Telt nu per printnaam en minuut.

### Next step
1. In de echte omgeving:
   - Portainer-update naar v1.17.0;
   - script downloaden en in Anycubic Slicer Next zetten (Proces → Overig → Nabewerkingsscripts);
   - een print slicen en exporteren of versturen, en kijken of hij bij Vandaag verschijnt;
   - controleren of het script ook draait bij printen via de Anycubic-cloud.
2. HA-automatisering met de echte entity's van de Kobra 3 (alleen met jouw toestemming instellen).
3. Daarna eventueel: Android-app (Capacitor), of prints automatisch starten via Cad-studio/HA.

### Geparkeerd: Home Assistant-koppeling (later, na afronding app)
Op 11-12-2026 alleen uitgelezen, niets ingesteld in HA:
- **Printer:** Anycubic **Kobra S1** + ACE Pro (niet Kobra 3), integratie "Anycubic Cloud & LAN" (`anycubic_cloud`), MQTT uit.
- **Trigger:** `sensor.kamer_allard_anycubic_kobra_s_1_printtaakstatus`; waarden gezien: `preheating`, `levelling`, `printing`, `finished`, `failed`.
- **Voortgang:** `sensor.kamer_allard_anycubic_kobra_s_1_printtaakvoortgang` staat na `failed` op 0. Dus bij `failed` niet automatisch afboeken, maar een melding op de OnePlus 12 sturen en het percentage handmatig invullen in Vandaag.
- **ACE-slots:** `sensor.kamer_allard_anycubic_kobra_s_1_ace_pro_ace_slot_1..4` (materiaal, `color_hex`); geladen slot in `…_ace_pro_ace_geladen_slot`.
- **Eigen spoolvoorraad van de integratie** (`…_resterende_spoelvoorraad`) staat los van de app.
- **CAD-Studio-prints** (`automation.cad_studio_print_starten_met_slotkeuze`, `anycubic_cloud.print_and_upload_no_cloud_save`) lopen niet via het nabewerkingsscript, dus zonder geplande print. Later `POST /api/jobs` toevoegen.
- **Nog nodig van de gebruiker:** app-adres vanuit HA en de printernaam in de app. Daarna, alleen met toestemming:
  - `rest_command` toevoegen (beheerde YAML-wijziging + herstart);
  - automatisering "Filament-wiel – geplande print" maken.

---

## Onderdeel 14 — Automatische back-up en terugzetten (v1.18.0)

### The goal
De gegevens zijn meer dan een lijst samples: kalibratiegeschiedenis, logboek, spools, verbruik, prijzen,
prints en foto's. Die moeten automatisch veilig gesteld worden en met één klik terug te zetten zijn,
zonder handwerk in de datamap.

### Where things stand
Af en gepusht als v1.18.0:
- 282 pytest-tests geslaagd, waarvan 11 nieuw in `tests/test_backup.py`;
- browsertest `backup.e2e.js` (18 controles) geslaagd;
- `transfer.e2e.js` opnieuw geslaagd na de aanpassing;
- alle andere e2e-suites geslaagd in de volledige run.

Niet getest:
- een echte Docker-build: er draait geen Docker-daemon in deze omgeving. Het entrypoint is wel los getest als root met `setpriv`.
- een back-upmap op een tweede schijf of NAS bij jou.
- de waarschuwing bij Vandaag in de browser. Alleen de API is getest; de weergave is een paar regels.

### Files involved
- Nieuw:
  - `app/backup.py`
  - `tests/test_backup.py`
  - `tests/e2e/backup.e2e.js`
- Gewijzigd:
  - `app/main.py`: instellingen, achtergrondtaak, routes `/api/backups*`, veiligheidskopie vóór import, `backup` in `/api/today`
  - `app/static/transfer.js`: sectie Back-up; de importknop heeft nu `name="import-file"`
  - `app/static/today.js`: waarschuwing
  - `app/static/tags.js` en `app/static/app.js`: event `restored`, daarna herladen
  - `app/static/style.css`
  - `app/sw.js`: `/api/backups` nooit uit de cache
  - `entrypoint.sh`: `BACKUP_DIR` klaarzetten
  - `docker-compose.yml` en `docker-compose.portainer.yml`: voorbeeld met een tweede volume
  - `README.md`: configuratietabel, sectie Back-up
  - `CHANGELOG.md`, `app/__init__.py`, `scripts/e2e.sh`
  - `tests/test_today.py`, `tests/e2e/transfer.e2e.js`

### What changed
- **Back-up-zip:**
  - `filaments.db`, een consistente kopie via de SQLite-backup-API (ook terwijl de app schrijft);
  - `photos/`;
  - `manifest.json` met versie, schema, aantallen en een vingerafdruk.
  - Hij wordt eerst als tijdelijk bestand geschreven en pas na voltooiing hernoemd. Een half bestand staat dus nooit in de lijst.
- **Automatisch:**
  - dagelijks om `BACKUP_HOUR` (standaard 3:00);
  - overgeslagen als de vingerafdruk gelijk is aan die van de vorige back-up;
  - inhaalronde een minuut na het opstarten als de laatste ronde meer dan 24 uur geleden was;
  - de laatste `BACKUP_KEEP` (14) blijven bewaard; `0` zet het uit.
- **Soorten:**
  - auto;
  - handmatig (blijft altijd staan);
  - vóór terugzetten en vóór import (de laatste 5 van elk blijven).
- **Terugzetten:**
  - controles: zip, aanwezigheid van `filaments.db`, `integrity_check`, de juiste tabellen, schema niet nieuwer dan de app, grens op de uitgepakte grootte;
  - eerst een veiligheidskopie, dan de inhoud overzetten via de backup-API in de draaiende database, migraties en foto's vervangen;
  - alleen foto-namen die aan het patroon `F###-xxxxxxxx.jpg` voldoen; paden met `../` worden genegeerd;
  - andere open vensters krijgen een SSE-event en laden opnieuw.
- **Waarschuwingen:**
  - bij Vandaag als de automatische back-up mislukte of meer dan 50 uur niet liep;
  - bij Import/export als de back-ups op dezelfde schijf als de data staan (zelfde map of zelfde `st_dev`).

### What failed + why
- **`transfer.e2e.js` brak:** de selector `#transfer input[type=file]` vond eerst het nieuwe back-upveld. Opgelost met aparte namen (`import-file`, `backup-file`).
- **Gat bij een onschrijfbare back-upmap (zelf gevonden bij het testen van het entrypoint):**
  - `status.json` kon dan ook niet geschreven worden;
  - de fout bleef onzichtbaar en de achtergrondlus kon stoppen.
  - Opgelost: de status staat ook in het geheugen, de lus vangt elke fout af, en de routes geven een nette 500 met reden. Test toegevoegd.
- **Entrypoint-test in de scratchpad faalde:** uid 1000 kon die map niet in. Dat ligt aan de testomgeving, niet aan de app; opnieuw getest in `/tmp`.
- **Verwachting in een test zat fout:** schema 10 verwacht, het is 9.
- **"0 MB" bij kleine back-ups:** toont nu kB.

### Next step
1. Jij:
   - Portainer-update naar v1.18.0;
   - bij Import/export → Back-up kijken of er een minuut na de start een automatische back-up staat;
   - liefst een tweede schijf of NAS-map koppelen als `/backups` met `BACKUP_DIR=/backups` (zie README → Back-up);
   - één keer **Terugzetten** proberen, bijvoorbeeld de net gemaakte back-up.
2. Daarna: QR-labels per sample (laatste onderdeel om de app af te maken).
3. Geparkeerd: Home Assistant-koppeling (zie onderdeel 13), Android-app.

---

## Onderdeel 15 — QR-labels (v1.19.0)

### The goal
Per sample een sticker met een QR-code die het filament in de app opent: het laatste onderdeel om de
app af te maken. Te printen op gangbare A4-stickervellen of op een labelprinter.

### Where things stand
Af en gepusht als v1.19.0:
- 289 pytest-tests geslaagd, waarvan 7 nieuw in `tests/test_labels.py`;
- browsertest `labels.e2e.js` geslaagd (18 controles), plus de volledige e2e-run (20 suites, 389 controles).

De browsertest leest de QR-codes echt uit met jsQR, ook op het kleinste formaat (21,8 mm) met een lang
https-adres. Hij drukt ook af naar PDF en controleert het aantal pagina's en het paginaformaat:
- A4 (210 × 297 mm);
- labelprinter 62 × 29 mm.

Niet getest:
- echt afdrukken op een stickervel en of de randen precies passen. De maten zijn de standaardmaten van die vellen; leveranciers wijken soms een fractie af;
- scannen met een echte telefooncamera van papier.

### Files involved
- Nieuw:
  - `app/labels.py`
  - `tests/test_labels.py`
  - `tests/e2e/labels.e2e.js`
- Gewijzigd:
  - `app/main.py`: route `/labels`, instelling `PUBLIC_URL`, `own_url` die achter cloudflared https herkent
  - `app/static/app.js`: QR-knop op de kaart, actie `labels`
  - `app/static/mobile.js`: Meer → QR-labels printen
  - `app/static/transfer.js`: sectie QR-labels
  - `app/static/icons.svg`: icoon `qr-code`
  - `app/sw.js`: `/labels` niet via de service worker
  - `requirements.txt`: `segno==1.6.6`
  - `docker-compose.yml` en `docker-compose.portainer.yml`: `PUBLIC_URL`
  - `README.md`, `CHANGELOG.md`, `app/__init__.py`, `scripts/e2e.sh`

### What changed
- **De pagina `/labels`** wordt op de server opgebouwd: een gewoon GET-formulier, met de QR-codes als inline SVG.
  - Afdrukmaten via CSS `@page` en mm-maten.
  - Op het scherm stippellijnen als hulp; die worden niet afgedrukt.
- **QR-code:**
  - foutcorrectie M en een rand van 2 modules;
  - inhoud `<adres>/f/F012`;
  - adres in deze volgorde: de parameter `base`, dan `PUBLIC_URL`, dan het eigen adres (achter cloudflared met https).
  - Bij een thuisnetwerkadres verschijnt een waarschuwing.
- **Formaten:**
  - A4 24 per vel (70 × 37 mm);
  - A4 14 per vel (99,1 × 38,1 mm);
  - A4 40 per vel (48,5 × 25,4 mm);
  - labelprinter 20–150 mm.
  - Op de A4-vellen kun je bij een later label beginnen.
- **Onthouden in de browser:** formaat, maten, temperaturen, kleurbolletje en adres.
- **Bediening:**
  - keuzelijsten en vinkjes passen meteen toe; getypte velden met Enter of **Bijwerken**;
  - **Afdrukken** past nog niet toegepaste wijzigingen eerst toe.
- **Telefoon:** het voorbeeld is verkleind; de afdruk blijft op ware grootte.

### What failed + why
- **Getypte maat ging verloren:** het formulier herlaadde bij het verlaten van een veld, dus de breedte werd toegepast terwijl je de hoogte nog typte.
  - Gevonden door de browsertest (62 × 30 in plaats van 62 × 29).
  - Opgelost: getypte velden passen pas toe met Enter of een knop.
- **Maten niet onthouden vanaf A4:** de velden voor breedte en hoogte bestonden alleen bij het labelprinterformaat. Ze staan nu altijd in het formulier, verborgen wanneer ze niet gelden.
- **Fouten in de tests zelf:**
  - de hex-kleur werd hoofdletterafhankelijk vergeleken;
  - het aantal vellen bij "begin bij 20" was verkeerd berekend (49 plekken = 3 vellen);
  - de lijst met vinkjes stond al open en de klik sloot hem.
- **Op de telefoon liep het vel buiten beeld:** opgelost met een verkleind voorbeeld (`zoom`).

### Next step
De geplande onderdelen van de app zijn hiermee af. Wat overblijft:
1. **Jij, in de echte omgeving:**
   - Portainer-update naar v1.19.0;
   - `PUBLIC_URL` zetten op je cloudflared-adres;
   - één testvel op gewoon papier afdrukken en tegen het stickervel leggen;
   - een label scannen met de telefoon.
2. **De openstaande praktijktests uit de onderdelen 12–14:**
   - telefoon/PWA;
   - de slicer-koppeling in Anycubic Slicer Next;
   - back-up terugzetten.
3. **Geparkeerd:** Home Assistant-koppeling (onderdeel 13), Android-app.

## Onderdeel 16 — Ontwerp Android-app (klikbaar prototype)

### The goal
Een ontwerp voor de geplande Android-app (Capacitor-schil om de bestaande webapp), vóór er code komt: welke schermen, welke navigatie en wat de app native moet kunnen dat de PWA niet kan.

### Where things stand
- Ontwerp-canvas met 7 borden staat klaar (privé): https://claude.ai/artifact/74RW1T3NviRSy8tue7vFiX
- Borden 1–6 zijn klikbaar (Play), bord 7 is statisch.
- Nog geen app-code; niets in de repo veranderd behalve dit handsoff-stuk.

### Files involved
- Canvas-bestanden (niet in de repo): `project/canvas.json`, `Main`, `Verbinden`, `Filament`, `Voorraad`, `Vandaag`, `Scannen`, `Android` (`.dc.html`).
- `handsoff.md`.

### What changed
- **Huisstijl:** die van de webapp (crème/zwart, Inter, Space Grotesk, JetBrains Mono voor F-nummers, radii 8/14/22). Android-patronen: onderbalk met 5 tabs, actieve tab als pil, tabbladen, meldingen.
- **1 Verbinden:** server op het thuisnetwerk vinden, of het `PUBLIC_URL`/Cloudflare-adres invullen. Inloggen alleen van buitenaf. Optie: thuis automatisch het lokale adres gebruiken.
- **2 Wiel:** nagebouwd op het echte wiel uit `app/static/wheel.js`:
  - donut van segmenten, één ring per materiaal (buiten → binnen), elke ring draait apart;
  - vaste pijl op 12 uur, witte naaf met ID en materiaal, gekleurde ring in de filamentkleur;
  - silk-glans, oranje boog bij bijna op, blauwe stip bij moet drogen, lege filamenten vervaagd, aparte sector voor neutralen;
  - Ringen/Filter-schakelaar met materiaalchips en legenda zoals op de site.
  - Eerste versie had losse bolletjes op een cirkel; aangepast na opmerking van de gebruiker.
- **3 Filament:** kopbalk in de filamentkleur; tabbladen Instellingen (per printer), Voorraad (spoelen, ±50 g) en Notities; knoppen Naar slicer / Print starten.
- **4 Voorraad:** zoeken, filter Alles / Bijna op / Op, lijst met balk en gewicht.
- **5 Vandaag:** lopende print, back-upwaarschuwing met "Nu back-uppen", bijna-op-lijst.
- **6 Scannen:** native NFC (Bambu-tags, NTAG-stickers) en QR-labels via de camera; resultaatkaart met "gewicht bijwerken". Dit is de belangrijkste reden voor een native app.
- **7 Buiten de app:** widget 4×2, snelkoppelingen bij het app-icoon en drie meldingskanalen (print loopt, voorraad, server/back-up).

### What failed + why
- Niets mislukt. Niet gedaan: een render- of screenshotcontrole. De borden zijn alleen gecontroleerd door de broncode te lezen op maten en overloop.
- **Aannames, nog te bevestigen:**
  - Bambu-tags uitlezen vereist MIFARE Classic-ondersteuning; de OnePlus 12 heeft NFC, maar of de sleutelafleiding werkt is nog niet getest.
  - Meldingen vragen push vanaf de server, of periodiek ophalen.
  - "Print starten" hangt af van de geparkeerde HA/printer-koppeling.

### Next step
1. Jij: het ontwerp doorlopen en per bord commentaar zetten (wat weg, wat erbij).
2. Daarna de Capacitor-schil bouwen. Eerst het verbindscherm en de webapp erin, dan NFC, dan widget en meldingen.

## Onderdeel 17 — Android-app, eerste versie (v1.20.0, app 0.1.0)

### The goal
Een installeerbare Android-app volgens het ontwerp (onderdeel 16). De belangrijkste meerwaarde boven de PWA: NFC met Bambu-spooltags, afdrukken van labels en automatisch wisselen tussen thuis- en extern adres.

### Where things stand
- APK gebouwd door GitHub Actions; run 1 geslaagd.
  - Download: https://github.com/Patrick-Ster/FilamentColourPicker/releases/download/android-latest/filament-wiel.apk (1,6 MB).
  - Ondertekend met de debug-sleutel uit de Actions-cache; er zijn nog geen secrets ingesteld.
- Nog niet op een echte telefoon getest.
- Gekozen: geen Capacitor maar een kleine native Kotlin-app met één WebView.
  - Waarom: het serveradres wordt pas in de app ingevuld, en Capacitor is gebouwd voor een vast adres of lokale bestanden.
  - Gevolg: geen frameworks; alleen `androidx.core` voor FileProvider.

### Files involved
- `android/`: Gradle-project (AGP 8.13.0, Kotlin 2.2.20, Gradle 8.14.3 wrapper; minSdk 26, target/compile 35).
- Kotlin, in `android/app/src/main/java/nl/filamentwiel/app/`:
  - `MainActivity.kt`: WebView, bruggen, uploads, downloads, afdrukken, terug, systeembalken.
  - `ServerConfig.kt`: adressen, `/healthz`-controle, zoeken in het netwerk (/24, poort 8090).
  - `NfcReader.kt`: reader mode; NDEF lezen en schrijven; Bambu-blokken.
  - `BambuKeys.kt`: HKDF-sleutels, gelijk aan `app/bambu.py`.
- Verbindscherm: `android/app/src/main/assets/setup/` (HTML/CSS/JS).
- Kotlin-tests: `android/app/src/test/…`: `BambuKeysTest`, `ServerConfigTest`.
- `.github/workflows/android.yml`: tests, lint, APK, artefact en release `android-latest`.
- Webapp:
  - `app/static/android.js` (nieuw);
  - `index.html` en `labels.py` laden het;
  - `mobile.js`: Meer → Serveradres van de app.
- `tests/e2e/android.e2e.js` (toegevoegd aan `scripts/e2e.sh`), `README.md`, `android/README.md`, `CHANGELOG.md`.

### What changed
- **Verbinden:**
  - thuisadres en extern adres, met controle via `/healthz`;
  - zoekt servers op het eigen wifi;
  - bij openen eerst het thuisadres (1,5 s), anders het externe adres;
  - offline-scherm met de reden per adres.
- **NFC:** reader mode zolang de app open is.
  - `android.js` bootst `NDEFReader` na, dus `tags.js` werkt ongewijzigd.
  - Tag tegen de telefoon terwijl er niet gescand wordt:
    - een link `/f/…` of `/t/…` opent het filament;
    - anders gaat de tag via `POST /api/scan` (bron `android-app`), net als bij de ESP32-lezer.
  - Bambu-tag: de blokken gaan altijd via `/api/scan`, zodat de server de kaart en de suggesties maakt.
- **Overige webfuncties:**
  - `window.print()` opent het Android-printmenu;
  - uploads bieden camera en galerij;
  - downloads gaan via DownloadManager, met de cookie;
  - externe links openen in de browser of de bijbehorende app;
  - de terugknop sluit eerst een open `<dialog>`.
- **Thema:** de systeembalken volgen het thema van de webapp (`setDark`).
- **Pagina's buiten de app:** geen gedragswijziging in een gewone browser; door de test gecontroleerd.

### What failed + why
- **Lokaal geen Android-build mogelijk:** dl.google.com, en daarmee Google Maven, is in deze omgeving geblokkeerd.
  - Oplossing: bouwen in GitHub Actions.
  - Lokaal wel gecontroleerd: Kotlin gecompileerd tegen `android-all` (Robolectric, Maven Central), met stubs voor BuildConfig en FileProvider. Dit vond twee echte fouten (nullable `getSystemService`), die zijn hersteld.
- **Verbindscherm toonde alle drie de schermdelen tegelijk:** `section { display:flex }` overschreef `hidden`. Gevonden met een screenshot en hersteld met `[hidden]{display:none!important}`.
- **Fout in de e2e-test zelf:** de koppeldialoog van een opwarm-scan blokkeerde een klik.
- **Waarschuwingen in CI** (geen fouten): Node 20-acties zijn verouderd; setup-java v4 krijgt geen updates meer.
- **Niet getest, alleen op een echte telefoon te doen:**
  - NFC en MIFARE Classic op de OnePlus 12;
  - de WebView met login via cloudflared;
  - downloads, camera en afdrukken;
  - het zoeken in het netwerk.

### Checks
- pytest: 289 geslaagd.
- e2e: 21 suites, 410 OK, 0 FAIL; `android.e2e.js` heeft 23 checks.
- Kotlin: 9 unittests.
- Verbindscherm in Chromium: 11 checks, licht en donker.
- CI: tests, lint en assemble geslaagd.

### Next step
1. **Jij:**
   - APK installeren;
   - verbinden thuis en via 4G;
   - een gewone tag en een Bambu-spool scannen;
   - een label afdrukken of als pdf opslaan;
   - een export downloaden;
   - een foto maken bij een filament.
   Meld wat niet werkt.
2. **Vaste sleutel:** keystore maken en de vier secrets zetten (zie `android/README.md`). Daarna één keer opnieuw installeren.
3. **Daarna (ontwerpbord 7):** widget, snelkoppelingen bij het app-icoon en meldingen.

## Onderdeel 18 — Widget, snelkoppelingen en meldingen (v1.21.0, app 0.2.0)

### The goal
Ontwerpbord 7 bouwen in de Android-app: widget 4×2, snelkoppelingen bij het app-icoon en meldingen in drie kanalen.

### Where things stand
- Code staat op main (2382ce3 plus de fixes 43b502f en 7b24e55).
- CI-run 48963535350 geslaagd. APK 0.2.0 (1.619.786 bytes) staat bij release `android-latest`.
- Lokaal geslaagd: Kotlin-typecheck, 17 unittests, pytest en de volledige e2e-suite.
- Nog niet op een echte telefoon getest.

### Files involved
- `android/app/src/main/java/nl/filamentwiel/app/`:
  - `Today.kt` (nieuw);
  - `Sync.kt` (nieuw: `Sync` + `SyncJob`);
  - `Notifier.kt` (nieuw);
  - `FilamentWidget.kt` (nieuw);
  - `ActionReceiver.kt` (nieuw);
  - `MainActivity.kt`.
- `android/app/src/main/res/`:
  - `layout/widget.xml`;
  - `xml/widget_info.xml` en `xml/shortcuts.xml`;
  - `drawable/`: `widget_*`, `ic_notification`, `ic_sc_*`;
  - `values/colors.xml`, `values-night/colors.xml`, `values/strings.xml`.
- `android/app/src/main/AndroidManifest.xml`, `android/app/build.gradle.kts`.
- `android/app/src/test/java/nl/filamentwiel/app/TodayTest.kt`.
- Webapp: `app/static/app.js`, `tests/e2e/android.e2e.js`, `app/__init__.py`.
- Docs: `CHANGELOG.md`, `README.md`, `android/README.md`.

### What changed
- **Widget** (4×2, licht en donker):
  - de print die loopt: printer, %, resterende tijd (h:mm) en kleurbolletje van het filament, met voortgangsbalk;
  - "N bijna op of op" met tot 5 kleurbolletjes;
  - knop Spoel scannen, plus tijdstip van de laatste ophaling of de foutmelding;
  - klikdoelen: de widget opent Vandaag, de voorraadregel Voorraad, de knop het scannen.
- **Snelkoppelingen:** Spoel scannen, Zoek F-nummer en Vandaag.
  - Ze geven de extra `open` mee; MainActivity laadt dan `<server>/?open=…`.
  - Dat werkt ook als de app al open is (`onNewIntent`) en als hij nog moet verbinden (`pendingOpen`).
  - Alleen bekende waarden en eenvoudige paden worden geaccepteerd, omdat de activity exported is.
- **Meldingen** (drie kanalen):
  - *Print loopt nu:* blijvende melding met voortgang en een aftellende chronometer naar de geschatte eindtijd, plus één keer "zou klaar moeten zijn".
  - *Voorraad:* een filament dat nieuw bijna op is, of van bijna op naar op gaat. Knoppen Voorraad en Openen (`/f/F014`). Bij meer dan 3 tegelijk komt er één samenvatting.
  - *Server en back-up:* bij een nieuw of veranderd `backup`-probleem, met knop Nu back-uppen (`POST /api/backups` via ActionReceiver). De melding verdwijnt als het probleem opgelost is.
- **Achtergrond:** JobScheduler.
  - Elke 15 minuten, blijft gepland na een herstart.
  - Extra rondes: bij het sluiten van de app, bij het toevoegen van de widget en rond de geschatte eindtijd van een print.
  - Haalt `GET /api/today` op met de cookie van de WebView. Eerst wordt het laatst werkende adres geprobeerd, daarna `pick()`.
- **Eerste ronde na installeren:** geen voorraadmeldingen (alleen de basislijn opslaan); een back-upprobleem wordt wel gemeld.
- **Toestemming:** Android 13+ vraagt één keer om toestemming voor meldingen, na de eerste geslaagde verbinding.
- **Webapp:** `/?open=search` zet de cursor in het zoekveld. Twee e2e-checks toegevoegd.

### What failed + why
- **"Op lijst zetten" (ontwerpbord) niet gebouwd:** de server heeft geen boodschappenlijst om iets op te zetten. In de plaats daarvan staat de knop **Voorraad**.
- **"Genoeg voor ~2 kleine prints" (ontwerpbord) niet gebouwd:** de server heeft geen gegevens om dit te berekenen. De melding toont alleen de resterende grammen.
- **Voortgang is een schatting:** verstreken tijd gedeeld door `est_seconds`. De server kent de echte printerstatus niet.
- **Achter Cloudflare Access haalt de widget onderweg niets op:** `/healthz` stuurt daar door naar een inlogpagina. Thuis werkt het wel.
- **Eerste CI-build mislukt:** mijn kleurvervanging maakte van `#00000000` in `ic_notification.xml` de ongeldige kleur `#FFFFFFFF00` (aapt: "incompatible with attribute strokeColor"). Hersteld.
- **De foutmelding was eerst onzichtbaar:** het filter in de workflow ving ook `> Task`-regels, en GitHub toont maar 10 meldingen per stap. Het filter slaat die regels nu over en toont alleen de echte fout met context.
- **Nog niet geverifieerd:**
  - hoe de widget eruitziet op een echt startscherm (er is lokaal geen Android SDK om een layout te renderen);
  - de werking van de jobs op een OnePlus, waar de accubesparing achtergrondtaken kan uitstellen.

### Checks
- Kotlin (ktcheck): compileert. 17 unittests geslaagd (TodayTest 8, ServerConfigTest 6, BambuKeysTest 3).
- pytest: 289 geslaagd.
- e2e: 412 OK, "Alle browsertests geslaagd".
- Alle XML-resources zijn well-formed.
- CI: tests, lint en assemble geslaagd.
- In de APK: versionName 0.2.0, POST_NOTIFICATIONS, de widgetprovider en de snelkoppelingen in het manifest.

### Next step
1. **Jij:** APK 0.2.0 installeren en de widget plaatsen. Daarna testen:
   - een print op "printing" zetten (via de slicer of handmatig) en de widget en de melding bekijken;
   - de snelkoppelingen proberen;
   - een filament onder de drempel laten zakken en binnen 15 minuten een melding verwachten.
2. **OnePlus:** zet de accu-optimalisatie voor Filament-wiel uit als meldingen uitblijven.
3. **Daarna:** vaste keystore-secrets zetten; mogelijk echte printerstatus via Home Assistant (alleen met jouw toestemming).

## Onderdeel 19 — Zelfstandige app, stap 1: ontwerp en gedeelde module

### The goal
De app laten werken zonder eigen server: alle gegevens op de telefoon, en de server als optie.
Gekozen route: B, native met Kotlin Multiplatform, zodat iOS later dezelfde logica kan gebruiken.
Deze stap: het ontwerp vastleggen en de basis neerzetten.

### Where things stand
- Het ontwerp staat in `mobile/ONTWERP.md`.
- Gemaakt en getest:
  - de module `mobile/shared` met de database-laag en de migraties van de server;
  - de eerste `LocalApi`-endpoints;
  - een Android-implementatie van de database.
- In de app is nog niets zichtbaar veranderd: de lokale modus wordt in stap 6 aangesloten.
- CI-run 48992703152 is geslaagd. APK 1.821.150 bytes; de shared-klassen zitten erin, sqlite-jdbc niet.

### Files involved
- `android/` → `mobile/` (git mv).
- Nieuw:
  - `mobile/ONTWERP.md`;
  - `mobile/shared/build.gradle.kts`;
  - `mobile/shared/src/commonMain/kotlin/nl/filamentwiel/core/`: `db/Sql.kt`, `db/Migrator.kt`, `api/Http.kt`, `api/Router.kt`, `api/LocalApi.kt`, `model/Ids.kt`;
  - `mobile/shared/src/jvmMain/.../db/JdbcSql.kt`;
  - `mobile/shared/src/jvmTest/`: `MigratorTest.kt`, `LocalApiTest.kt`, `resources/server-schema.json`;
  - `mobile/app/src/main/java/nl/filamentwiel/app/AndroidSql.kt`;
  - `tests/test_mobile_schema.py`.
- Gewijzigd:
  - `mobile/settings.gradle.kts`, `mobile/build.gradle.kts`, `mobile/app/build.gradle.kts`;
  - `.github/workflows/android.yml`;
  - `README.md`, `mobile/README.md`.

### What changed
- **Ontwerpkeuzes** (onderbouwing in `ONTWERP.md`):
  - **De bestaande webapp blijft de interface.** Hij komt in de app te zitten. Een fetch-shim stuurt `/api/…` naar `LocalApi` in Kotlin, met dezelfde paden, JSON en foutteksten als FastAPI. De reden voor de shim: de WebView geeft bij `shouldInterceptRequest` de body van een POST niet mee.
  - **Hetzelfde databasebestand en back-upformaat als de server** (zip met `manifest.json`, `filaments.db`, `photos/`). Import van server naar app en terugzetten van app naar server werken daardoor zonder omzetting.
  - **Migraties:** `migrations/*.sql` blijft de enige bron. Een Gradle-taak zet ze om naar `Migrations.kt`.
  - **Geen SQLDelight:** de `SqlCursor` daarvan geeft geen kolomnamen. Er is een eigen klein `Sql`-interface met per platform een implementatie.
  - **Instellingen** staan in de app-instellingen, niet in de database, zodat het schema gelijk blijft aan dat van de server.
  - **`shared` heeft alleen een JVM-target.** Android gebruikt de jar direct, en zo bouwt en test de module zonder Android SDK. iOS-targets volgen later.
- **`Migrator`:** dezelfde logica als `app/db.py`:
  - tabel `schema_version`;
  - één transactie per migratie;
  - splitsen per regel zoals `_split_sql`;
  - weigert een database van een nieuwere versie.
- **Schemabewaking:**
  - pytest maakt en bewaakt de momentopname van het serverschema;
  - de Kotlin-test controleert dat de app exact hetzelfde schema maakt (inclusief de SQL-tekst per tabel en index).
- **`LocalApi`:**
  - router met `{param}`-paden;
  - 404 "Not Found" en 405 "Method Not Allowed" zoals Starlette;
  - elke aanroep is één transactie;
  - endpoints: `/api/session` (met `mode: "local"`), `/healthz`, `/api/next-id`.
- **`AndroidSql`:**
  - bindt parameters met hun echte type (`rawQuery` zou alles als tekst binden);
  - foreign keys aan, WAL;
  - past bij het openen de migraties toe.
- **CI** draait nu ook `:shared:jvmTest` en reageert op wijzigingen in `migrations/`.

### What failed + why
- **StackOverflow in alle tests:** mijn private hulpfunctie `CharSequence.indexOf` riep zichzelf aan, omdat `toString()` weer een CharSequence is. Verwijderd; de functie werkt nu op een String.
- **Compileerfout in `AndroidSql`:** `rawQueryWithFactory` accepteert in API 35 geen `null` als editTable. Er wordt nu `""` meegegeven.
- **Lokaal geen volledige Android-build:** Google Maven is hier geblokkeerd. De app-code wordt lokaal getypecheckt tegen `android-all`; de echte build draait in CI.

### Checks
- `:shared:jvmTest`: 10/10 (MigratorTest 5, LocalApiTest 5), lokaal en in CI.
- App-unittests: 17/17. Typecheck van de app tegen `android-all` plus de shared-jar: OK.
- pytest: 290 geslaagd (+1 schematest).
- CI: tests, lint en assemble geslaagd.

### Next step
Stap 2, de kern van de lokale modus:
- filamenten: lijst, zoeken, ophalen, aanmaken, wijzigen, archiveren en verwijderen;
- varianten per nozzle, historie met terugzetten, foto's, kleur matchen.

Dat is de port van `models.py`, `colors.py`, `variants.py`, `history.py` en `photos.py`, met de bijbehorende pytest-gevallen als Kotlin-tests.

## Onderdeel 20 — Zelfstandige app, stap 2–5: de server-API in Kotlin

### The goal
De hele API van de server (`app/main.py` en modules) overzetten naar Kotlin in `mobile/shared`, zodat
de app zonder server kan werken. Zelfde paden, JSON, statuscodes en Nederlandse foutteksten, zodat de
webapp het verschil niet merkt. Bewijzen met de bestaande Python-tests in plaats van nieuwe Kotlin-tests.

### Where things stand
Klaar. `LocalApi` dekt alle routes van de server, inclusief import/export, back-ups (zelfde zip-formaat),
labels, slicerprofielen, tags/NFC/Bambu, jobs, Vandaag en statistieken. Tegen de Kotlin-API:
pytest 284 van 290 geslaagd (de 6 resterende zijn harnas-verschillen, zie hieronder), browsertests
(`E2E_KOTLIN=1`) groen op twee timing-fouten in de tests na, die nu zijn opgelost.

### Files involved
- `mobile/shared/src/commonMain/.../db/Sql.kt`, `api/Http.kt`
- `mobile/shared/src/jvmMain/.../Py.kt`, `db/JdbcSql.kt`
- `mobile/shared/src/jvmMain/.../model/`: `Colors.kt`, `Filaments.kt`, `Spools.kt`, `Jobs.kt`, `Tags.kt`,
  `Bambu.kt`, `Slicer.kt`, `Stats.kt`, `Transfer.kt`, `Backup.kt`, `Labels.kt`, `LabelAssets.kt`
- `mobile/shared/src/jvmMain/.../api/`: `LocalApi.kt`, `Support.kt`, `Frontend.kt`
- `mobile/shared/src/jvmTest/.../dev/DevServer.kt`, `mobile/shared/build.gradle.kts`
- `scripts/kotlin-server.sh`, `scripts/e2e.sh`, `tests/conftest.py`, `tests/e2e/stock.e2e.js`, `tests/e2e/jobs.e2e.js`

### What changed
- **Port per module:** `Filaments` (kolommen, invoermodel, stock), `Drying`, `Variants`, `History`
  (diff/terugzetten), `Spools` (normaliseren, prijzen, due/summary), `Jobs` (G-code-kop, slots),
  `Tags` (UID, resolve), `Bambu` (HKDF, blokken), `Slicer` (profielen, zip), `Stats`, `Transfer`
  (JSON/CSV export met BOM en CRLF, CSV-parser als toestandsmachine, plan/commit van de import),
  `Backup` (zip met manifest, db en foto's; terugzetten met integriteits- en schemacontrole en eerst
  een veiligheidsback-up), `Labels` (HTML-pagina met QR via nayuki qrcodegen).
- **Back-ups zonder SQLite-backup-API:** rij voor rij kopiëren via `Sql` (eerst alles wissen, dan in
  ouder-voor-kind-volgorde invoegen, dan `sqlite_sequence`). Geen `ATTACH`, want dat zet WAL op Android uit.
- **FastAPI-gedrag nagebootst:** 422 met `detail`-lijsten (`loc` body/query/path, `type` missing,
  extra_forbidden, …), Python-`repr`/`str` in foutteksten, `json.dumps` met spaties zoals Python.
- **Harnas:** `DevServer` (com.sun.net.httpserver) zet `LocalApi` achter HTTP met SSE voor `/api/events`.
  `FW_KOTLIN_URL=… pytest` stuurt de `client`-fixture naar die server (`POST /__reset` per test);
  `E2E_KOTLIN=1 sh scripts/e2e.sh` draait de browsertests ertegen.
- Twee browsertests wachten nu op een asynchrone fetch (printernaam in Import/export, voorraadfilter na
  herladen) in plaats van meteen te lezen.

### What failed + why
- **6 pytest-gevallen tegen Kotlin blijven rood, bewust:** geen ETag in de testserver; QR-masker van
  nayuki verschilt van segno (zelfde inhoud, andere pixels); host "testserver" in een labeltest; geen
  EXIF-draaiing in de JVM-testserver (de app doet het wel, `AndroidPhotos`); twee tests roepen de
  Python-hub direct aan.
- **`params += tp`** compileerde niet (dubbelzinnige plusAssign op een `MutableList<Any?>`): `addAll`.
- **Eerste CSV-lezer** was rommelig; herschreven als toestandsmachine.
- **e2e met Kotlin startte niet:** `sh` (dash) kent `pipefail` niet; het startscript draait nu met `bash`.
- **Browsertests flaky tegen Kotlin:** de JVM-server is iets trager; de tests lazen een veld voordat de
  fetch klaar was. Opgelost in de tests (wachten), niet in de app.

### Next step
Stap 6: de Kotlin-API in de Android-app gebruiken (onderdeel 21).

## Onderdeel 21 — Android-app 0.3.0: gegevens op de telefoon (v1.22.0)

### The goal
De app werkt standaard zonder server: alle gegevens op de telefoon, met dezelfde webapp. De eigen server
blijft een keuze. APK bouwen en naar de gebruiker sturen.

### Where things stand
Gebouwd en lokaal getypecheckt; browsertest van de brug groen. De APK komt uit CI (release `android-latest`).
Nog niet op een echte telefoon getest: dat is de eerste controle (zie Next step).

### Files involved
- `mobile/app/build.gradle.kts` (asset-kopie `app/static` → `assets/web/static`, versie 0.3.0)
- `mobile/app/src/main/AndroidManifest.xml`, `res/xml/backup_rules.xml`, `res/xml/data_extraction_rules.xml`
- `mobile/app/src/main/java/nl/filamentwiel/app/`: `LocalEngine.kt` (nieuw), `AndroidPhotos.kt` (nieuw),
  `MainActivity.kt`, `ServerConfig.kt`, `AndroidSql.kt`, `Sync.kt`, `ActionReceiver.kt`, `Notifier.kt`,
  `FilamentWidget.kt`
- `mobile/app/src/main/assets/setup/` (keuzescherm)
- `app/static/android.js`, `app/static/mobile.js`, `tests/e2e/local.e2e.js` (nieuw), `scripts/e2e.sh`
- `.github/workflows/android.yml`, `mobile/README.md`, `mobile/ONTWERP.md`, `CHANGELOG.md`, `app/__init__.py`

### What changed
- **Modus:** `ServerConfig.useLocal` (pref `mode`). Nieuwe installatie → telefoon; wie al een serveradres
  had → server. Wisselen via Meer → Opslag van de app (keuzescherm met "Op deze telefoon bijhouden" boven
  het serverformulier).
- **WebView in de telefoon-modus** laadt `https://appassets.androidplatform.net/`:
  - `shouldInterceptRequest` levert `/static/*` uit de assets, `/` en `/f/*` via `Frontend.renderIndex`,
    en alle andere GET's (foto's, labels, `/t/…`, downloads) uit `LocalApi`. 303-omleidingen worden een
    pagina met `location.replace` (een onderschept antwoord kan niet omleiden).
  - `window.FilamentLocal.call(id, method, url, type, base64)` voor `fetch("/api/…")`; antwoord via
    `__localReply`. Live-gebeurtenissen van de `Hub` gaan naar `__localEvent` (EventSource-vervanger).
  - Downloads: Android-"Opslaan als" (SAF), daarna het bestand opnieuw uit `LocalApi` halen en wegschrijven.
- **`LocalEngine`:** één achtergrondthread, database `files/filaments.db` (WAL, foreign keys, migraties),
  foto's/back-ups in `files/`. Back-upkopieën openen zonder WAL (`AndroidSql.openPlain`).
- **`AndroidPhotos`:** EXIF-draaiing, max. 1200 px, wit achter transparantie, JPEG 85, zonder EXIF.
- **Widget en meldingen** lezen in de telefoon-modus rechtstreeks uit `LocalApi`; dezelfde ronde maakt de
  dagelijkse automatische back-up als die aan de beurt is (>24 uur). "Nu back-uppen" werkt lokaal.
- **Android-back-up** aan: database, foto's en instellingen naar het Google-account; de back-upzips niet
  (wel bij overzetten naar een nieuwe telefoon).
- CI bouwt ook bij wijzigingen in `app/static`, slicer-scripts en voorbeeld-CSV (die zitten in de APK).

### What failed + why
- Typecheck faalde eerst op `BuildConfig.VERSION_CODE`: de stub in de lokale typecheck kende het veld
  niet (de echte BuildConfig wel). Stub aangevuld.
- Bekende beperkingen (bewust, in README): QR-labels in de telefoon-modus wijzen naar een adres dat
  alleen in de app bestaat; slicer-script (`POST /api/jobs`) en ESP32-lezer hebben een server nodig;
  geen synchronisatie tussen telefoon en server (overstappen met een back-up-zip).

### Next step
1. APK op de telefoon installeren (over 0.2.0 heen; lukt alleen met dezelfde sleutel) en testen:
   filament aanmaken, foto maken, spool wegen, NFC-scan, back-up maken en downloaden, terugzetten van
   een server-back-up.
2. Daarna: G-code/.3mf delen met de app (printopdrachten zonder server), QR-labels die buiten de app
   werken (bv. `filamentwiel://f/F012` of een vaste web-URL), vaste uploadsleutel.

## Onderdeel 22 — Nieuw op de hoofdpagina, formulier uitgelijnd (v1.22.1, app 0.3.1)

### The goal
Feedback van de eerste test op de telefoon: "Nieuw filament" zat verstopt in Meer; in het formulier
stonden linker- en rechtervakken niet naast elkaar en "Gekalibreerd op" werd afgekapt.

### Where things stand
Opgelost en getest in de browser (Pixel 7-emulatie, ook met 135% tekst). Op de telefoon getest door de
gebruiker in 0.3.0: filament aanmaken en foto maken werken. Wegen, NFC, back-up en terugzetten nog niet.

### Files involved
- `app/static/style.css`, `app/static/form.js`, `tests/e2e/mobile.e2e.js`
- `app/__init__.py`, `mobile/app/build.gradle.kts`, `CHANGELOG.md`

### What changed
- Telefoon (≤700 px): van de knoppen bovenin blijft **Nieuw** (met tekst) zichtbaar naast het zoekveld;
  de rest zit al in de onderbalk en Meer. Nieuw blijft ook in Meer staan.
- Formulier: in `.grid` duwt `margin-top: auto` het invoervak naar onderen, zodat vakken in dezelfde rij
  gelijk staan als één label twee regels heeft.
- "Gekalibreerd op" (datum + knop Vandaag) neemt op ≤600 px de hele rij (`.full-sm`).
- Browsertest: alleen Nieuw bovenin, zoekveld > 180 px, Nieuw opent het formulier, vakken op één lijn bij
  135% tekst, datumvak ≥ 160 px en knop binnen beeld.

### What failed + why
- In de browseremulatie liepen labels niet over twee regels: de telefoon van de gebruiker gebruikt grotere
  systeemletters (WebView-tekstzoom). Nagebootst met een grotere `font-size` op `<html>`.
- `form.e2e.js` twee keer op dezelfde database gedraaid gaf valse fouten (ID's al bezet); met een verse
  database 0 fouten.

### Next step
Verder testen op de telefoon: spool wegen, NFC-scan, back-up maken en opslaan, server-back-up terugzetten.

## Onderdeel 23 — Ontwerp-audit alle schermen (v1.22.2, app 0.3.2)

### The goal
Alle schermen en dialogen controleren op de telefoon, ook met grote systeemletters (zoals de telefoon
van de gebruiker), en het ontwerp verbeteren waar het nodig is.

### Where things stand
Klaar. De audit (`tests/e2e/audit.e2e.js`) opent 23 schermen in 4 combinaties (360/412 px, 100/135%
tekst, donker thema) en komt nu op 0 meldingen uit. Alle browsertests en pytest (290) slagen.

### Files involved
- `app/static/style.css` (alle ontwerpwijzigingen), `app/labels.py` en
  `mobile/shared/.../model/LabelAssets.kt` (zelfde CSS voor de labelpagina, server en app)
- `tests/e2e/audit.e2e.js` (nieuw), `tests/e2e/mobile.e2e.js`, `scripts/e2e.sh`
- `app/__init__.py`, `mobile/app/build.gradle.kts`, `CHANGELOG.md`

### What changed
- **Eerste ronde: 18 van 23 schermen met meldingen.** De belangrijkste problemen:
  - Formulieren: vakken naast elkaar stonden scheef, zodra een label of hint (bv. onder ID) een andere
    hoogte had. De oplossing uit onderdeel 22 (`margin-top: auto`) maakte dat bij hints zelfs erger.
    Nu staan label, vak, hint en fout elk in een eigen rij van het raster (subgrid). Op de telefoon kiest
    het raster `auto-fit` met minimaal 8rem per kolom. Met grote letters op een smal scherm wordt dat één
    kolom. Datumvelden krijgen altijd een eigen rij (`:has(input[type=date])`).
  - Variant-dialoog: "Retractiesnelheid" liep over het label ernaast. Lange woorden breken nu af
    (`overflow-wrap: anywhere`, `hyphens: auto`).
  - Kaart: het derde tabblad viel buiten beeld. Bij het kiezen ervan schoof de hele kaart opzij, want
    `overflow-y: auto` maakte de kaart ook horizontaal scrollbaar. Nu `overflow-x: hidden` en een
    container query die de tab-iconen weghaalt als het krap is.
  - Statistiektegels kapten labels af met "…": ze breken nu af. Het slicerprofiel brak per letter af
    (te smal naast de knoppen) en staat nu erboven.
  - Voetbalk (Voorraad: "Lijst als CSV", Spool wijzigen: "Verwijderen") viel links buiten beeld. Nu
    `flex-wrap`.
  - Tikdoelen onder 32 px: nozzlechips, segmentknoppen, `summary`, logboeklinks, tag-kruisje.
  - Labelpagina: het adresveld (19rem) liet de pagina horizontaal scrollen.
- **Audit-regels**, zodat een melding iets betekent:
  - Vrije tekst (naam, winkel) mag in het vak scrollen. Korte waarden (getal, datum, kleurcode, ID)
    moeten passen.
  - De datumbreedte wordt gemeten in het lettertype van het vak.
  - Een keuzelijst over de volle breedte met een lange optie is toegestaan.
  - Vaste balken (onderbalk, voetbalk) over gescrolde inhoud tellen niet als overlap.
- Desktop gecontroleerd met screenshots: gelijk, en de hint onder ID duwt Merk niet meer omlaag.

### What failed + why
- `mobile.e2e.js` verwachtte bij 135% twee kolommen. Op 412 px wordt dat nu bewust één kolom. De test
  accepteert nu "op één lijn" of "netjes onder elkaar".
- De audit opende eerst "Nieuw" en "In printer" niet:
  - Nieuw: de knop lag onder het open kaartblad, nu wordt hij via JS aangeklikt.
  - In printer: de eerste spool zat al in een printer, nu gebruikt de audit de tweede spool.
- Grote systeemletters van Android (WebView-tekstzoom) zijn in Playwright niet exact na te bootsen.
  `font-size` op `<html>` (135%) benadert het, omdat alle tekst in rem staat. Alleen de SVG-teksten
  van wiel en grafieken staan in px.

### Next step
APK 0.3.2 op de telefoon controleren, en verder testen: wegen, NFC, back-up en terugzetten.

## Onderdeel 24 — Instellingenscherm (v1.23.0)

### The goal
De zes instellingen die alleen via omgevingsvariabelen konden (bijna op, standaardnozzle, droogtermijnen,
back-up bewaren/uur, QR-adres) in de app zelf kunnen wijzigen. Nodig voor de telefoon-modus, waar geen
omgevingsvariabelen bestaan.

### Where things stand
Klaar, server en app (Kotlin) gelijk. Nog niet in een APK (komt mee in de eindbuild van deze ronde).

### Files involved
- `migrations/010_settings.sql`, `app/prefs.py`, `app/main.py`
- `mobile/shared/src/jvmMain/kotlin/nl/filamentwiel/core/model/Prefs.kt`, `api/LocalApi.kt`
- `mobile/app/src/main/java/nl/filamentwiel/app/Sync.kt`
- `app/static/settings.js` (nieuw), `index.html`, `app.js`, `mobile.js`, `transfer.js`, `style.css`
- `tests/test_settings.py`, `tests/e2e/settings.e2e.js`, `tests/e2e/audit.e2e.js`, `scripts/e2e.sh`, `tests/test_api.py`
- `README.md`, `CHANGELOG.md`, schema-snapshot `mobile/shared/src/jvmTest/resources/server-schema.json`

### What changed
- Tabel `settings (key, value JSON, updated_at)`. `prefs.load()` = standaard (omgevingsvariabele) met de
  opgeslagen waarden eroverheen; overal waar de code `settings.low_stock` enz. las, leest hij nu `pref()`.
- Droogtermijnen: alleen afwijkingen van de standaard worden bewaard, zodat nieuwe standaardtermijnen in
  een latere versie doorwerken. Eigen materialen kunnen erbij.
- `PUT /api/settings` is een gedeeltelijke update; `null` zet een veld terug. Validatie met Nederlandse
  foutmeldingen per veld (422). Standaardnozzle naar een nozzle waarvoor al varianten bestaan → 409.
- De back-uplus draait altijd en kijkt per ronde of back-up aan staat; aan/uit werkt zonder herstart.
  In de app leest `Sync` de bewaartermijn ook uit de instellingen.
- Webapp: dialoog Instellingen (desktop: schuifjes-icoon naast thema; telefoon: Meer). Velden gelijk aan
  de standaard gaan als `null` mee. Knop "Alles naar standaard" als er iets gewijzigd is.
- Tests: 7 pytest-gevallen (ook tegen Kotlin groen), browsertest `settings.e2e.js` (13 controles, ook
  tegen Kotlin), audit uitgebreid met het scherm (0 meldingen).

### What failed + why
- Eerste versie van de e2e-test ging uit van "bijna op" = 200 g en PA-CF als eigen materiaal; de standaard
  is 150 g en PA-CF staat al in de tabel. Test aangepast.
- `BACKUP_HOUR` uit Instellingen geldt op de server direct; in de app is er geen vaste klok, de back-up
  gebeurt bij de periodieke verversing (WorkManager) zodra hij aan de beurt is. Dat staat in de dialoog.

### Next step
Onderdeel 25: ongedaan maken bij verwijderen/archiveren.

## Onderdeel 25 — Ongedaan maken (v1.23.0)

### The goal
Verwijderen en archiveren terug kunnen draaien, in plaats van een bevestigingsvraag vooraf.

### Where things stand
Klaar voor filament verwijderen, spool verwijderen en archiveren/terugzetten. Tag ontkoppelen, nozzle-
variant verwijderen, printopdracht verwijderen en back-up verwijderen houden hun bevestigingsvraag.

### Files involved
- `app/static/undo.js` (nieuw), `app/static/app.js`, `app/static/stock.js`, `app/static/style.css`
- `tests/e2e/undo.e2e.js` (nieuw), `tests/e2e/stock.e2e.js`, `scripts/e2e.sh`, `CHANGELOG.md`

### What changed
- Uitgesteld verwijderen in de browser (geen serverwijziging, dus geen Kotlin-werk): het item verdwijnt
  meteen uit beeld, het DELETE-verzoek gaat na 7 s. `toast()` kan nu een knop tonen.
- Elk wachtend verzoek staat ook in `localStorage` (`pending-deletes`). Bij `pagehide` of
  `visibilitychange → hidden` wordt alles direct verstuurd (`keepalive`); valt dat verzoek weg, dan voert
  de volgende start het alsnog uit (`pending.resume()` vóór het eerste laden).
- Fout van de server bij het uitgestelde verwijderen → melding en het item komt terug. Netwerkfout →
  opnieuw bij de volgende start.
- Archiveren: de melding heeft *Ongedaan maken* dat meteen terugzet (archiveren was al omkeerbaar).

### What failed + why
- Eerste versie: `pending` werd gebruikt in de constructor van `Stock` vóór de definitie (TDZ-fout,
  lege pagina). Definitie naar boven verplaatst.
- Verzoek tijdens het verlaten van de pagina: Chromium liet het in de test soms vallen (wel in een los
  script, niet in de testreeks met service worker). Opgelost met de opslag in `localStorage` en
  `resume()`; de test controleert dat het filament na de navigatie weg is.
- `stock.e2e`: de voorraadstand in het wiel wordt nu pas na het echte verwijderen (7 s) bijgewerkt;
  test wacht daarop.

### Next step
Onderdeel 26: voorspelling "op over ~N weken".

## Onderdeel 26 — Voorspelling "op over ~N weken" (v1.23.0)

### The goal
Zien wanneer een filament op is, zodat je op tijd bestelt, in plaats van pas bij "bijna op".

### Where things stand
Klaar in server, Kotlin-API, webapp en Android-melding. In de widget alleen indirect (een filament dat
binnenkort op is telt mee in "N bijna op of op").

### Files involved
- `app/forecast.py` (nieuw), `app/spools.py`, `app/today.py`
- `mobile/shared/.../model/Forecast.kt` (nieuw), `model/Filaments.kt`, `model/Spools.kt`, `model/Stats.kt`
- `mobile/app/.../Today.kt`, `Notifier.kt`, `mobile/app/src/test/.../TodayTest.kt`
- `app/static/stock.js`, `today.js`, `style.css`, `icons.svg` (zandloper)
- `tests/test_forecast.py` (nieuw), `tests/test_spools.py`, `tests/e2e/forecast.e2e.js` (nieuw), `scripts/e2e.sh`
- `README.md`, `CHANGELOG.md`

### What changed
- Tempo = gram (grams > 0) in de laatste 90 dagen / max(14, dagen sinds het eerste verbruik in die 90 dagen).
  Alleen met ≥ 2 regels en ≥ 20 g. Weging-verschillen tellen mee (die staan ook in `usage`).
- `Stock` heeft `days_left` (max 3650) en `per_week`, alleen bij state ok/low.
- `/api/today` → `low`: ook state `soon` (ok, maar `days_left` ≤ 14), volgorde op → bijna op → binnenkort op;
  elk item heeft `days_left`.
- Webapp: regel met zandloper op de kaart (oranje bij ≤ 14 dagen), korte notatie (`~6 wk`) in het
  voorraadoverzicht, "binnenkort op" bij Vandaag.
- Android: `Today.Low.daysLeft`, melding "is binnenkort op · bij je huidige verbruik over ~10 dagen op";
  van binnenkort op naar bijna op geeft een nieuwe melding.
- Tests: 6 pytest-gevallen (ook tegen Kotlin groen), 1 Kotlin-unittest, browsertest 7 controles (Python en Kotlin).

### What failed + why
- Bestaande tests vergeleken de stock-dict exact; aangevuld met de twee nieuwe velden.
- Kotlin-pariteit leek eerst te falen: `pkill -f "a\|b"` doodde de oude testserver niet (in ERE is `\|`
  geen "of"), dus de tests liepen tegen de oude build. Na `pkill -f DevServer` groen.
- Datumgrens: `created_at` is UTC, "vandaag" is lokale tijd. Rond middernacht kan de spanne één dag
  verschillen; dat maakt de voorspelling hooguit een paar procent anders.

### Next step
Onderdeel 27: SpoolmanDB (merk/materiaal/kleur invullen, leeg spoolgewicht).

## Onderdeel 27 — Filamentdatabase (SpoolmanDB) (v1.23.0)

### The goal
Nieuw filament sneller en foutloos invullen: merk, materiaal, kleur, kleurcode, temperaturen en het
gewicht van de lege spool uit een bestaande open database halen.

### Where things stand
Klaar in de webapp (en daarmee in de Android-app). Geen server- of Kotlin-wijziging nodig.

### Files involved
- `scripts/spoolmandb.py` (nieuw, bouwt de compacte JSON), `app/static/spoolmandb.json` (nieuw, 382 kB / 68 kB gzip)
- `app/static/spoolmandb.js` (nieuw), `app/static/form.js`, `app/static/stock.js`, `app/static/style.css`
- `tests/e2e/spoolmandb.e2e.js` (nieuw), `scripts/e2e.sh`, `README.md`, `CHANGELOG.md`

### What changed
- Bron: github.com/Donkie/SpoolmanDB, MIT-licentie (bronvermelding in README, CHANGELOG en in het JSON-bestand).
  Script neemt alleen 1,75 mm, rekent `{color_name}` in de productnaam uit, neemt temperatuur (of het
  midden van het bereik, afgerond op 5), het 1000 g-gewicht en het gewicht van de lege spool.
  Afwerking: meerdere kleuren → multicolor (+ max. 3 extra kleuren), "silk" in de naam → silk,
  glitter/sparkle/galaxy → glitter, translucent → transparent, matte → matte.
- Zoeken in de browser: elke zoekterm moet het begin van een woord zijn; Nederlandse kleurnamen worden ook
  in het Engels gezocht (rood → red). Resultaat: kleurnaam in het Nederlands als het een gangbare kleur is
  ("Basic Red" → "Basic Rood"; "Silk Black Gold" blijft Engels om half vertalen te voorkomen).
- Formulier Nieuw filament: zoekvak bovenaan (combobox met pijltjes, Enter kiest, Escape sluit), focus
  daar bij openen op desktop. Na kiezen: melding wat er is ingevuld.
- Spool toevoegen en Gewogen: geen eerder gewicht van dit merk → gewicht lege spool uit de database
  (meest voorkomende waarde voor merk + materiaal), met uitleg bij het veld.

### What failed + why
- GitHub-API naar SpoolmanDB werd geweigerd (repository niet aan de sessie gekoppeld); de publieke clone
  via de git-proxy werkte wel.
- Eerste versie vertaalde "Silk Black Gold" naar "Silk Black Goud"; nu alleen vertalen als er vóór de
  kleur geen andere kleur staat.
- "polymaker multicolor" vond niets: het woord multicolor staat niet in de namen. Test zoekt nu op een
  bekende tweekleurige ("3dhojor silk black gold").

### Next step
Onderdeel 28: print registreren uit G-code/3MF (delen naar de app) en QR-labels die buiten de app werken.

## Onderdeel 28 — Print uit bestand (G-code/3MF, delen met de app) en QR-labels buiten de app (v1.23.0)

### The goal
Een print registreren zonder het nabewerkingsscript in de slicer, ook door een bestand met de Android-app
te delen; en QR-labels uit de app zonder server die echt iets openen.

### Where things stand
Klaar en getest (webapp + Kotlin), Android-code typecheckt en heeft unittests. Delen, de scanner en de
`filamentwiel://`-link zijn niet op een echt toestel getest (geen emulator in deze omgeving); dat moet
bij de eerste installatie van 0.4.0.

### Files involved
- `app/static/printfile.js` (nieuw), `app/static/app.js`, `today.js`, `mobile.js`, `index.html`, `style.css`
- `app/jobs.py`, `mobile/shared/.../model/Jobs.kt` (Bambu-kop), `app/labels.py`, `model/Labels.kt`, `api/LocalApi.kt`
- `mobile/app/.../Links.kt`, `QrScanner.kt` (nieuw), `MainActivity.kt`, `AndroidManifest.xml`, `build.gradle.kts`
- Tests: `tests/test_jobs.py`, `tests/e2e/printfile.e2e.js` (nieuw), `tests/e2e/android.e2e.js`,
  `mobile/app/src/test/.../LinksTest.kt` (nieuw), `mobile/shared/src/jvmTest/.../LocalApiTest.kt`
- `README.md`, `CHANGELOG.md`, `scripts/e2e.sh`

### What changed
- Webapp leest het bestand zelf (geen nieuwe API): G-code begin en eind (512 kB), 3MF via de centrale map
  van de zip en `DecompressionStream("deflate-raw")`, alleen `Metadata/plate_N.gcode`, met begin/eind
  bewaard tijdens het uitpakken. Commentaarregels gaan naar het bestaande `POST /api/jobs` (`lines`).
  Dialoog met plaatkeuze, naam en printer (onthouden).
- Android: intent-filters SEND/VIEW voor G-code/3MF (`text/x-gcode`, `model/3mf`, 3MF-xml-type,
  `application/octet-stream` bij delen). Het bestand gaat naar de cache (max 500 MB, token van 128 bit,
  na 1 uur opgeruimd) en de webapp haalt het op via `https://appassets.androidplatform.net/__shared/<token>`
  (onderschept, met CORS zodat het ook werkt als de app met een server verbonden is) → `window.__sharedPrint`.
- QR: in de app zonder server is het label-adres `filamentwiel:/` → QR `filamentwiel://f/F012`, met uitleg
  op de labelpagina. Intent-filter voor die link. Scanner: `play-services-code-scanner` 16.1.0
  (geen camerarechten), brug `FilamentAndroid.scanQr()` → `window.__qrResult(tekst, fout)`; de webapp
  herkent `…/f/F012`, `filamentwiel://f/F012` en `F012`.

### What failed + why
- Kotlin-labeltest faalde: `cleanBase` haalt de afsluitende `/` weg, waardoor de QR `filamentwiel:/f/F012`
  werd. Na `cleanBase` weer op `filamentwiel:/` gezet.
- `test_auto_skips_unchanged_and_prunes` faalde één keer tegen de Kotlin-testserver (Python-backuptool
  leest het databasebestand terwijl de JVM-server het open heeft); drie keer opnieuw: groen. Bestaand,
  geen gevolg van deze wijziging.
- ML Kit-klassen zitten in een AAR; voor de lokale typecheck zijn kleine stubs gemaakt (alleen in de
  scratchpad, niet in de repo). CI bouwt met de echte bibliotheek.

### Next step
Onderdeel 29: Engelse vertaling, rondleiding bij de eerste start, automatische back-up naar een map naar keuze (app).

## Onderdeel 29 — Engelse vertaling en rondleiding bij de eerste start (v1.23.0)

### The goal
De webapp ook in het Engels, en nieuwe gebruikers in een minuut laten zien waar alles zit.

### Where things stand
Klaar en getest in de browser (desktop en telefoon). Werkt ook in de Android-app (zelfde webapp);
de native teksten van de app (widget, meldingen, scanner) blijven Nederlands.

### Files involved
- `app/static/i18n.js` (nieuw: motor), `app/static/i18n-en.js` (nieuw: ~740 teksten en patronen)
- `app/static/tour.js` (nieuw), `app/static/settings.js` (Weergave: taal, rondleiding opnieuw), `app/static/app.js`,
  `app/static/index.html` (geen Nederlandse flits bij Engels), `app/static/style.css`, `app/static/tags.js` (legend "Koppelen aan")
- `app/labels.py`, `mobile/shared/.../model/Labels.kt` (labelpagina laadt de vertaling)
- `tests/e2e/i18n.e2e.js` (nieuw, 29 controles), `tests/e2e/stock.e2e.js`, `scripts/e2e.sh`, `README.md`, `CHANGELOG.md`

### What changed
- Vertalen gebeurt na het tekenen: een MutationObserver vertaalt tekstknopen en de attributen placeholder/title/
  aria-label/alt, plus `alert`/`confirm`/`prompt`. Opzoeken: exacte tekst → patroon (`{n}` getal, `{m}` maand,
  `{s}` vrije tekst die zelf weer vertaald wordt) → per stuk tussen " · " → "Kop: melding". Wat niet bekend is
  (filamentnamen, notities) blijft staan. Zo hoefde geen van de ~5000 regels schermcode te veranderen.
- De vertaallijst is gemaakt door alle browsertests te draaien met een haak die elke getoonde tekst opslaat
  (1238 unieke teksten). Daarvan blijven er na vertaling 412 gelijk: allemaal eigen namen, getallen, tag-ID's,
  codevoorbeelden of woorden die in het Engels hetzelfde zijn (Filter, Status, Slicer…).
- Rondleiding: schermvullend `<dialog>` met een spotlight (box-shadow) op het doel en een kaartje dat onder,
  boven, rechts of links past. Stap 1 heeft de taalkeuze; Engels kiezen vertaalt direct, zonder herladen.
  Start niet als je via een link/scan binnenkomt, en niet in automatische tests (`navigator.webdriver`),
  behalve met `tour-force` in localStorage.
- Legend "Op" in het tag-venster heet nu "Koppelen aan" ("Op" betekent elders "leeg").
- stock.e2e: de lege-spoolwaarde mag nu uit de filamentdatabase komen (gedrag sinds onderdeel 27).

### What failed + why
- Extra vertalingen werden eerst niet weggeschreven: een Python-vervanging zocht een regel die net anders was.
  Gevonden met de dekkingsmeting (aantal onvertaalde teksten bleef gelijk).
- De testserver houdt statische bestanden vast tot herstart; na wijzigen van JS de server opnieuw starten.
- Eerste versie zette het uitlegkaartje over het wiel heen (te groot voor boven/onder); nu ook links/rechts.
- Icoon "compass" bestond niet in de sprite (test_icon_sprite faalde) → "info".

### Next step
Onderdeel 30: automatische back-up ook naar een map naar keuze in de Android-app.

## Onderdeel 30 — Android: automatische back-up naar een map naar keuze (app 0.4.0, server 1.23.0)

### The goal
In de app zonder server staan de back-ups op dezelfde telefoon als de gegevens. Ze moeten ook naar een
plek die een kapotte of kwijtgeraakte telefoon overleeft.

### Where things stand
Klaar. Logica getest (unittest), instellingenscherm getest in de browser met een nagebootste app-brug.
Het echte systeemvenster en het schrijven naar Drive/SD-kaart zijn niet op een toestel getest.
Versies opgehoogd: server 1.23.0, app 0.4.0.

### Files involved
- `mobile/app/.../BackupFolder.kt` (nieuw), `MainActivity.kt` (brug + resultaat systeemvenster), `Sync.kt`
- `mobile/app/src/test/.../BackupFolderTest.kt` (nieuw, 2 tests)
- `app/static/settings.js`, `app/static/style.css`, `app/static/i18n-en.js`
- `tests/e2e/local.e2e.js` (5 nieuwe controles), `README.md` (Back-up), `CHANGELOG.md`
- `app/__init__.py` (1.23.0), `mobile/app/build.gradle.kts` (0.4.0)

### What changed
- Map kiezen via `ACTION_OPEN_DOCUMENT_TREE` met blijvende toestemming (`takePersistableUriPermission`);
  een eerdere map wordt losgelaten. Opgeslagen in SharedPreferences `backup_folder`.
- `BackupFolder.sync` (gesynchroniseerd, dus nooit twee tegelijk): kopieert back-ups die nog niet in de map
  staan, verwijdert daar alleen eigen `…-auto.zip` die in de app al zijn opgeruimd. Een bestand met een
  andere grootte dan het origineel (onderbroken kopie) wordt weggegooid en opnieuw gekopieerd.
  Draait na elke achtergrondronde van `Sync` (elk kwartier), direct na het kiezen en met "Nu kopiëren".
- Fouten (bv. toestemming kwijt) komen in het instellingenscherm: "Geen toegang meer tot de map; kies hem opnieuw".
- Brug `FilamentAndroid.backupFolder/chooseBackupFolder/syncBackupFolder/clearBackupFolder`, alleen op de lokale
  pagina; terugmelding via `window.__backupFolder(status)`.

### What failed + why
- Eerste ontwerp schreef naar `naam.part` en hernoemde daarna. Niet elke opslagdienst ondersteunt hernoemen
  (`renameDocument`), dus vervangen door de groottecontrole hierboven.
- Unittest verwachtte de verkeerde volgorde (namen sorteren op datum: handmatige van 30 nov vóór auto van 3 dec).

### Next step
Alles uit het advies is gebouwd. Eerst op de telefoon controleren: delen van een G-code/3MF met de app,
QR scannen (Meer → QR-code scannen), een map kiezen voor de back-up, Engels en de rondleiding. Daarna
eventueel: de Android-teksten zelf (widget, meldingen) ook in het Engels.

## Onderdeel 31 — Android-app in het Engels (meldingen, widget, verbindscherm)

### The goal
De Engelse keuze uit de webapp ook laten gelden voor wat de Android-app zelf toont.

### Where things stand
Klaar; unittests en browsertest groen. Niet op een toestel bekeken (meldingen/widget).

### Files involved
- `mobile/app/.../Lang.kt` (nieuw), `Notifier.kt`, `FilamentWidget.kt`, `Today.kt` (en-parameter), `MainActivity.kt`
- `mobile/app/src/main/assets/setup/setup.js`, `setup.css` (taalknop + Engels)
- `app/static/android.js`, `app/static/i18n.js`, `app/static/i18n-en.js` (meldingen van de app die in de webapp verschijnen)
- `mobile/app/src/test/.../LangTest.kt` (nieuw), `tests/e2e/applang.e2e.js` (nieuw, 14 controles), `scripts/e2e.sh`

### What changed
- Taal staat in SharedPreferences `lang`. Bron: de webapp (`i18n.setLang` → `FilamentAndroid.setLang`) of de
  knop op het verbindscherm (`FilamentSetup.setLang`). `android.js` zet bij elke pagina de taal van de app in
  localStorage (lokale pagina en server hebben elk een eigen localStorage); heeft de app nog niets (upgrade van
  0.4.0), dan gaat de keuze uit de webapp naar de app.
- Bij een taalwissel: kanaalnamen opnieuw, widget ververst, een achtergrondronde. Al getoonde voorraadmeldingen
  blijven in de oude taal (opnieuw melden zou spammen).
- Meldingen die van de server/app-logica in het Nederlands komen (back-upprobleem, verbindingsfouten), vertaalt
  `Lang.english` met vaste patronen; onbekende tekst blijft staan.
- `Today.leftText/remainingText/grams` met `en`: "in ~3 weeks", "1 h 12 min left", "1.5 kg".

### What failed + why
- Python-vervanging in setup.js liep vast: de Nederlandse zin stond na het toevoegen van de woordenlijst twee keer
  in het bestand. Volgorde omgedraaid (eerst vervangen, dan de lijst invoegen).
- Eerste testronde: lege database (seed-import te vroeg na serverstart), wiel bleef leeg. Opnieuw gevuld.

### Next step
Onderdeel 32: bestellijst.

## Onderdeel 32 — Bestellijst (server 1.24.0, app 0.5.0)

### The goal
Eén lijst met wat er bijgekocht moet worden, met de vorige winkel en prijs, die je kunt afvinken en delen.

### Where things stand
Klaar in de webapp, de server (Python) en de lokale modus van de app (Kotlin). Tests groen. Versies 1.24.0 / 0.5.0.

### Files involved
- `migrations/011_shopping.sql` (tabel `shopping`), `app/shopping.py` (nieuw), `app/main.py` (3 endpoints)
- `mobile/shared/.../model/Shopping.kt` (nieuw), `LocalApi.kt` (routes), `Backup.kt` (tabelvolgorde)
- `app/static/shopping.js` (nieuw), `app.js`, `stock.js` (winkelwagenknop, knop in overzicht), `today.js`, `mobile.js`,
  `index.html` (dialoog), `icons.svg` (shopping-cart, share-2), `style.css`, `i18n-en.js`
- `mobile/app/.../MainActivity.kt` (`FilamentAndroid.shareText`)
- `tests/test_shopping.py` (6), `tests/e2e/shopping.e2e.js` (19 controles), `scripts/e2e.sh`, `tests/test_api.py`
  (aantal migraties), `mobile/shared/src/jvmTest/resources/server-schema.json`
- README (Bestellijst, Meer, API-tabel), CHANGELOG, `app/__init__.py`, `mobile/app/build.gradle.kts`

### What changed
- Lijst = automatische regels (zelfde bron als Vandaag → *Bijna op of op*: op/bijna op/binnenkort op) + eigen
  regels uit tabel `shopping` (`manual`, `ordered_at`). Sortering: nog te bestellen eerst, dan op < bijna op <
  binnenkort op < zelf toegevoegd, dan minst restant.
- Per regel `last` (laatst toegevoegde spool met prijs) en `best` (laagste €/kg, alleen als goedkoper dan `last`).
- Afvinken zet `ordered_at`. Een regel verdwijnt (wordt bij het lezen opgeruimd) zodra er een spool van dat
  filament is aangemaakt ná het moment van bestellen (of ná het toevoegen, als hij niet besteld was).
- Tekst (`/api/shopping.txt?lang=`) gegroepeerd per winkel, winkel onbekend achteraan; Kopiëren → klembord,
  Delen → Android-deelmenu of `navigator.share`.

### What failed + why
- Een zelf toegevoegde regel verdween meteen: de opruimregel vergeleek `spool.created_at >= regel.created_at`,
  en tijden zijn per seconde. Een spool uit dezelfde seconde telde als "binnengekomen". Nu strikt `>`
  (Python en Kotlin). Gevolg: een spool die in dezelfde seconde als het afvinken wordt toegevoegd, haalt de regel
  niet weg; in de praktijk onmogelijk.
- e2e-controle op "€ 24,99" faalde op de vaste spatie (U+00A0) van `Intl.NumberFormat`; test normaliseert die nu.
- Parity-run gaf eerst een valse fout: er draaide nog een oude Kotlin-server op poort 8099.
- Volledige e2e-run: `backup.e2e.js` faalde één keer (nieuwste back-up niet bovenaan). Oorzaak: twee back-ups van
  verschillende soort in dezelfde seconde kregen allebei volgnummer 1, dus willekeurige volgorde. Volgnummer is nu uniek
  per seconde over alle soorten (Python `_new_name`, Kotlin `newName`), met tests (`test_backup.py`, `BackupTest.kt`).
  `test_auto_skips_unchanged_and_prunes` maakt de handmatige back-up nu via de module: in parity-modus maakte Kotlin
  die, met een andere vingerafdruk dan Python.

### Next step
Printerkoppeling (Bambu MQTT / Klipper / OctoPrint): wacht op welk merk en model printer de gebruiker heeft.

## Onderdeel 33 — Printadvies (server 1.25.0, app 0.6.0)

### The goal
Slimme suggesties voor een 3D-print: welk filament (materiaal en kleur) uit de voorraad geschikt is. Op basis van
toepassing en/of de kleur van een ander voorwerp, met een printerprofiel dat voor elk merk werkt, en optioneel een
vrije vraag aan AI met een eigen API-sleutel.

### Where things stand
Klaar in de webapp, de server (Python) en de lokale modus van de app (Kotlin, zonder AI). Alle tests groen:
pytest 320, e2e 610 controles, Kotlin-pariteit 312 (alleen de 6 bekende verschillen), Python↔Kotlin-vergelijking van
756 adviescombinaties zonder verschil. Versies 1.25.0 / 0.6.0.

### Files involved
- `app/advice.py` (nieuw, regels), `app/ai.py` (nieuw, Claude via de `anthropic`-SDK), `app/prefs.py` (printer),
  `app/main.py` (5 endpoints), `requirements.txt` (`anthropic`), `requirements-dev.txt` (`httpx2`)
- `mobile/shared/.../model/Advice.kt` (nieuw), `Prefs.kt` (printer), `api/LocalApi.kt` (routes; AI → 409)
- `app/static/advice.js` (nieuw), `colormatch.js` (`photoPick` gedeeld, knop naar advies), `app.js`, `settings.js`
  (Printer, AI-advies), `mobile.js`, `index.html`, `style.css`, `i18n-en.js`
- `tests/test_advice.py` (9), `tests/test_auth.py`, `tests/e2e/advice.e2e.js` (nieuw), `scripts/e2e.sh`
- `README.md` (Printadvies, AI-advies, API, omgevingsvariabelen), `CHANGELOG.md`, `app/__init__.py`, `mobile/app/build.gradle.kts`

### What changed
- 11 toepassingen met materiaalscore 0–3 per familie (PLA, PETG, ABS, ASA, PC, PA, TPU, PP), kleurvoorkeur en tips.
  Score: materiaal 60, kleur bij toepassing 15, kleurrelatie 25 (zonder toepassing 85), op voorraad 15, te weinig −25.
- Kleurrelaties in LCh: zelfde, harmonie (±30°), complementair (+180°), contrast (lichtheid), neutraal (lage chroma).
- Printer: max. nozzle/bed (te heet → *niet geschikt*), behuizing (ABS/ASA/PC/PA één punt lager + waarschuwing),
  vezels → geharde nozzle. Zonder eigen temperaturen gelden typische waarden per materiaal.
- AI: gestructureerde JSON-uitvoer, server-side fallback bij weigering, keuzes gefilterd op bestaande ID's (max. 5).
  Sleutel in `DATA_DIR/ai-key` (chmod 600), niet in database of back-up.
- Kopbalk-labels verborgen tot 1280px.

### What failed + why
- `test_forged_and_stale_cookies` faalde na installatie van `anthropic`: Starlette's TestClient gebruikt dan httpx2,
  dat dubbele cookies bewaart in plaats van vervangt. Opgelost met `cookies.clear()` en httpx2 vastgezet.
- Engelse vertaling: "· nog 100 g" en "ASA: …" binnen " · "-segmenten werden niet vertaald. Opgelost met CSS
  `::before` voor de punt en patroonsleutels per materiaalfamilie; duizendtalscheiding nu per taal.
- e2e-race: screenshot met de standaardkleur voordat de witte zoekopdracht klaar was; test wacht nu op het resultaat.
- Telefoon: de keuzechips namen het halve scherm in; nu één horizontaal scrollende rij en het resultaat scrolt in beeld.
- AI-test met `page.route` zag de verzoeken niet: de service worker onderschept ze. Opgelost met `serviceWorkers: 'block'`.
- Volledige e2e: horizontale scroll op 1200px door de extra knop "Advies". Opgelost door labels tot 1280px te verbergen.

### Next step
Printerkoppeling (Bambu/Klipper/OctoPrint/Anycubic) zodat de printer en het verbruik automatisch bekend zijn; of de
AI-vraag ook in de app zonder server via een eigen sleutel op het toestel.

## Onderdeel 34 — AI-advies verwijderd (server 1.25.1, app 0.6.1)

### The goal
Het AI-deel van Printadvies er voorlopig uit halen (keuze van de gebruiker); het printadvies met vaste regels blijft.

### Where things stand
Verwijderd en getest: pytest 317, Kotlin-pariteit advies/instellingen 13, browsertests advies (23) en instellingen (13)
groen. Terug te halen uit commit `7bb5b9a`.

### Files involved
`app/ai.py` (weg), `app/main.py`, `mobile/shared/.../api/LocalApi.kt`, `app/static/advice.js`, `settings.js`,
`style.css`, `i18n-en.js`, `requirements.txt`, `requirements-dev.txt`, `tests/test_advice.py`, `tests/test_auth.py`,
`tests/e2e/advice.e2e.js`, `README.md`, `CHANGELOG.md`, `app/__init__.py`, `mobile/app/build.gradle.kts`

### What changed
- Endpoints `/api/ai`, `/api/ai/key`, `/api/ai/advice` weg; `GET /api/advice/options` heeft geen `ai` meer.
- AI-blok in het advies en het fieldset "AI-advies" in Instellingen weg, met de vertalingen en CSS.
- Afhankelijkheid `anthropic` weg. `httpx2` blijft in de dev-afhankelijkheden: Starlette's testclient raadt die aan.

### What failed + why
- Zonder `anthropic` viel `httpx2` weg en gaf Starlette een deprecation-waarschuwing; pin teruggezet.
- Browsertests twee keer op dezelfde database gedraaid gaf valse fouten (voorraad al gewijzigd); per test een verse database.

### Next step
Synchronisatie tussen de app op de telefoon (eigen database, offline) en de eigen server, zodat pc, tablet en telefoon
dezelfde gegevens zien.

## Onderdeel 35 — Pc, tablet en telefoon: één database (server 1.26.0, app 0.7.0)

### The goal
Eén database voor pc, tablet en telefoon. Gekozen opzet: de eigen server is de database; de Android-app houdt een
kopie bij om offline te kunnen werken en stuurt offline wijzigingen later naar de server.

### Where things stand
Gebouwd en getest op alles wat hier kan draaien: pytest 322 (incl. een test waarin de Kotlin-kopie via HTTP met de
echte Python-server synchroniseert), Kotlin-tests incl. 6 synchronisatiescenario's, Kotlin-pariteit (alleen de 6
bekende verschillen), Android-typecheck en -unittests, browsertests 616 controles (nieuw: balk offline kopie, NL/EN).
Niet getest op een echte telefoon: overschakelen bij wegvallen van wifi, terugschakelen, inlogcookie bij het externe adres.

### Files involved
- Server: `app/syncops.py` (nieuw), `app/main.py` (middleware `X-Op-Id`, `GET /api/sync/snapshot`), `tests/test_sync.py`,
  `tests/test_sync_kotlin.py`
- Gedeeld (Kotlin): `mobile/shared/.../sync/Outbox.kt`, `SyncClient.kt`, `Replica.kt` (nieuw), `api/LocalApi.kt`
  (wachtrij, back-ups geblokkeerd, `/api/sync/status`, `/api/sync/problems`), `jvmTest/.../SyncTest.kt`,
  `jvmTest/.../dev/SyncCheck.kt`
- Android: `LocalEngine.kt` (kopie naast de telefoonmodus, `syncCopy`), `MainActivity.kt` (offline → kopie, elke 30 s
  opnieuw, terugschakelen, meldingenlijst), `ServerConfig.kt` (`offlineCopy`), `Sync.kt` (kopie verversen, widget
  offline uit de kopie), `AndroidSql.kt` (`openFile`)
- Webapp: `index.html` (`#copy-bar`), `app.js`, `settings.js`, `mobile.js`, `i18n-en.js`; `tests/e2e/copy.e2e.js`, `scripts/e2e.sh`
- `README.md`, `mobile/README.md`, `CHANGELOG.md`, `app/__init__.py`, `mobile/app/build.gradle.kts`

### What changed
- Server: elke wijziging met `X-Op-Id` wordt per nummer één keer uitgevoerd; het antwoord wordt 30 dagen bewaard
  in `sync-ops.db` (los van de filamentdatabase, dus niet in back-ups). Snapshot = SQLite-kopie zonder WAL.
- Telefoon: de kopie staat in `files/copy/` (database, foto's, wachtrij `outbox.db`), los van de telefoonmodus.
  In de kopie gaat elke gelukte wijziging (POST/PUT/DELETE) in de wachtrij, behalve scans, advies, back-ups en
  import-voorbeelden. Back-ups maken/terugzetten geeft 409.
- Versturen: zelfde volgorde; nummers die de server anders toekent (filament, spool, printopdracht) worden omgezet
  in paden en in `filament_id`/`spool_id`/`job_id`. Filament-ID bezet (409) → server kiest, met melding. Geweigerd
  (4xx) → overslaan en melden; wat daarvan afhangt ook. 5xx: 5 pogingen. Geen verbinding/inloggen nodig → stoppen,
  wachtrij blijft. Terugzetten van een versie die offline is ontstaan wordt niet gegokt.
- Pas als de wachtrij leeg is wordt de kopie vervangen (en ontbrekende foto's opgehaald).

### What failed + why
- Eerste Kotlin-test van "versie terugzetten" faalde: alleen kalibratiewijzigingen zijn terug te zetten (409 bij een
  kleurwijziging). Test gebruikt nu de nozzletemperatuur.
- `make` uit conftest maakt zelf het filament aan; in `test_sync.py` een eigen body-hulp.
- Balk in de kopie was op de telefoon vier regels hoog; tekst ingekort tot twee regels.

### Next step
Op de telefoon testen: wifi uit → gele balk en wijzigen; wifi aan → binnen 30 s terug naar de server met de wijzigingen.
Daarna eventueel: de kopie alleen ophalen als er iets veranderd is (nu elke keer de hele database), en meldingen
over niet-verstuurde wijzigingen ook in het Engels.
