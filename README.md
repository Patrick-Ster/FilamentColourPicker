# Filament-wiel

Self-hosted webapp met per filament de gekalibreerde printinstellingen. Hoort bij een bak met geprinte
samples: pak een sample, typ het ID (`F012`) en je ziet meteen het slicerprofiel en de kalibratiewaarden.
Bladeren gaat via een draaibaar kleurenwiel.

<p>
  <img src="docs/screenshots/desktop-rings.png" alt="Kleurenwiel met ringen per materiaal en de detailkaart" width="560">
  <img src="docs/screenshots/mobile-360.png" alt="Weergave op een telefoon" width="180">
</p>

- **Zoeken op ID** (`F012`, `f12`) of op merk/kleur/type. `/f/F012` opent direct dat filament (voor een QR-code).
- **Kleurenwiel**, op tint gesorteerd, met zwart/wit/grijs in een eigen sector. Twee weergaven:
  - **Ringen**: één ring per materiaal (standaard);
  - **Filter**: één ring, met knoppen per materiaal.
- **Afwerkingen** zichtbaar in het wiel: silk, transparant, glitter, multicolor.
- **Detailkaart** met slicerprofiel (kopieerknop), temperaturen, flow ratio, pressure advance, retractie,
  max volumetric speed, droogadvies, notities en foto.
- **Beheer** in de app: toevoegen, bewerken, dupliceren, archiveren, verwijderen; foto uploaden en
  kleur pikken uit de foto.
- **Import/export** in JSON en CSV (ook Excel), met voorbeeldweergave vóór het opslaan.
- **Login** alleen voor toegang van buitenaf (bv. via cloudflared); thuis via het IP-adres geen login.
- **Telefoonvriendelijk**, licht en donker thema, toe te voegen aan het beginscherm.

## Installatie

### Portainer (Web editor)
**Stacks → Add stack → Web editor**, plak [`docker-compose.portainer.yml`](docker-compose.portainer.yml):

```yaml
services:
  filament-wiel:
    build:
      context: https://github.com/Patrick-Ster/FilamentColourPicker.git#main
    image: filament-wiel:latest
    container_name: filament-wiel
    ports:
      - "8090:8090"
    volumes:
      - /mnt/internemedia/filament-wiel:/data
    environment:
      - TZ=Europe/Amsterdam
      - PUID=1000
      - PGID=1000
      - AUTH_USERNAME=${AUTH_USERNAME:-admin}
      - AUTH_PASSWORD=${AUTH_PASSWORD:-}
    restart: unless-stopped
```

Zet `AUTH_PASSWORD` onder **Environment variables** van de stack, niet in de compose zelf. Deploy, en
open `http://<server>:8090`. Voorbeelddata: **⇅ Import/export → Voorbeelddata**.

### Portainer (Repository) of de commandline
Gebruik [`docker-compose.yml`](docker-compose.yml) (bouwt uit de checkout, data in een Docker-volume):

```bash
git clone https://github.com/Patrick-Ster/FilamentColourPicker.git
```
```bash
cd FilamentColourPicker && docker compose up -d --build
```

### Bijwerken
Portainer: stack openen → **Update the stack** met "Re-pull image and redeploy". Commandline:

```bash
docker compose build --no-cache && docker compose up -d
```

De database wordt bij het opstarten automatisch gemigreerd; je data blijft staan.

## Configuratie

| Variabele | Standaard | Betekenis |
|---|---|---|
| `PORT` | `8090` | poort in de container |
| `DATA_DIR` | `/data` | database (`filaments.db`), foto's (`photos/`), sessiesleutel |
| `PUID` / `PGID` | `1000` | eigenaar van de bestanden in `/data`; de app draait als deze gebruiker |
| `AUTH_USERNAME` | — | gebruikersnaam voor de loginpagina |
| `AUTH_PASSWORD` | — | wachtwoord; **leeg = toegang van buitenaf geweigerd** |
| `AUTH_MODE` | `external` | `external`: login alleen van buitenaf · `always`: altijd · `off`: nooit |
| `SESSION_DAYS` | `30` | hoe lang "Ingelogd blijven" geldig is |
| `SESSION_SECRET` | willekeurig | sleutel voor sessiecookies (anders bewaard in `/data/session_secret`) |
| `TZ` | — | tijdzone, bv. `Europe/Amsterdam` |

### Toegang van buitenaf (cloudflared)
Laat een hostname in de cloudflared-add-on (Home Assistant) naar `http://<server>:8090` wijzen.

- **Herkenning:** de app ziet aan de Cloudflare-headers (`Cf-Connecting-Ip` e.d.) dat een bezoek van
  buitenaf komt en toont dan de loginpagina.
- **Thuisnetwerk:** direct via het IP-adres geen login.
- **Bescherming:** 10 mislukte pogingen per IP → 15 minuten geblokkeerd.
- **Uitloggen** kan rechtsboven, wanneer je ingelogd bent.

## Gebruik

| Actie | Hoe |
|---|---|
| Filament opzoeken | ID typen (`f12` mag) of `/` en zoeken op merk/kleur/type |
| Wiel draaien | muis: slepen of scrollen · telefoon: links/rechts vegen · toetsenbord: ← → |
| Selecteren | klik/tik op een kleur; het wiel draait die naar de pijl |
| Weergave | Ringen / Filter (wordt onthouden) |
| Profielnaam kopiëren | knop **Kopieer** op de kaart |
| Nieuw filament | **+ Nieuw** (stelt het volgende vrije ID voor) |
| Nieuwe kleur van hetzelfde merk/type | **Dupliceren** (neemt temperaturen, retractie, MVS en drogen over) |
| Spoel op, sample bewaren | **Archiveren** (uit het wiel, wel vindbaar met zoeken) |

- **"Niet gekalibreerd"** staat op de kaart zolang flow ratio en pressure advance allebei leeg zijn.
- **Profielnaam**: standaard `{ID} {merk} {type} {kleurnaam}`, bv. `F012 eSun PETG Zwart`. Gebruik
  dezelfde naam in Anycubic Slicer Next.
- **Op het beginscherm** (telefoon): Chrome → menu → *Toevoegen aan startscherm*; Safari → Delen →
  *Zet op beginscherm*.

## Import en export

**⇅ Import/export** in de app, of via de API.

- **Export JSON**: volledige back-up van alle filamenten.
- **Export CSV**: voor Excel (UTF-8 met BOM).
- **Foto's** zitten niet in de export; neem `/data/photos` mee in je back-up.
- **Import CSV/JSON**: eerst een overzicht per regel (nieuw / gewijzigd met oud → nieuw / ongewijzigd /
  fout), daarna pas opslaan. Foute regels worden overgeslagen.
- **Ontbrekende kolommen blijven ongemoeid.** Een CSV met alleen `id;flow_ratio;pressure_advance` werkt
  alleen die waarden bij.
- **CSV-formaat**: `,` `;` of tab, decimale komma mag, UTF-8 of Windows-1252.

Kolommen (zoals [`seed/example.csv`](seed/example.csv)):

| Kolom | Inhoud |
|---|---|
| `id` | `F###`, leeg = volgende vrije nummer |
| `brand`, `material`, `color_name` | verplicht voor nieuwe filamenten |
| `color_hex` | `#RRGGBB`, verplicht voor nieuwe filamenten |
| `extra_colors` | `#FF0000;#00FF00`, alleen voor multicolor |
| `finish` | leeg, `matte`, `silk`, `transparent`, `glitter`, `multicolor` |
| `slicer_profile` | leeg = standaardnaam |
| `nozzle_temp_first`, `nozzle_temp` | 150–350 °C |
| `bed_temp` | 0–120 °C |
| `flow_ratio` | 0,80–1,20 |
| `pressure_advance` | 0–1,0 |
| `retraction_length`, `retraction_speed` | 0–10 mm, 0–100 mm/s |
| `max_volumetric_speed` | 0–50 mm³/s |
| `dry_temp`, `dry_hours` | 20–120 °C, 0–96 uur |
| `calibrated_at` | `JJJJ-MM-DD` |
| `notes` | vrije tekst |
| `archived` | `0`/`1` (ook ja/nee) |

## Back-up
Kopieer de datamap (bv. `/mnt/internemedia/filament-wiel`): `filaments.db` + `photos/`. Of gebruik de
JSON-export (zonder foto's).

## Problemen

| Probleem | Oorzaak / oplossing |
|---|---|
| Container start niet: "`/data` is niet schrijfbaar" | `sudo chown -R 1000:1000 <datamap>` of zet `PUID`/`PGID` op de eigenaar |
| Lege app na herstart van de server | de datamap stond op een schijf die nog niet gemount was; zet die in `/etc/fstab` |
| Van buitenaf "Toegang van buitenaf staat uit" | `AUTH_PASSWORD` is niet gezet |
| Foto-upload faalt | gebruik JPEG, PNG of WebP (HEIC niet), max. 20 MB |
| Database op NFS/SMB | niet doen: SQLite is daar onbetrouwbaar; gebruik een lokale schijf |

## Ontwikkeling

```bash
python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
```
```bash
pytest
```
```bash
DATA_DIR=./data uvicorn app.main:app --reload --port 8090
```
Browsertests (Node.js + Playwright; start zelf een tijdelijke server):
```bash
sh scripts/e2e.sh
```

| Map/bestand | Inhoud |
|---|---|
| `app/main.py` | FastAPI: routes, login-middleware |
| `app/db.py` | SQLite + genummerde migraties (`migrations/`) |
| `app/models.py` | validatie (pydantic) |
| `app/auth.py` | login, sessies, intern/extern |
| `app/photos.py` | foto's verkleinen en opslaan |
| `app/transfer.py` | import/export |
| `app/colors.py` | hex → HSL, wielvolgorde |
| `app/static/` | frontend zonder build-stap: `wheel.js`, `app.js`, `form.js`, `transfer.js`, `style.css` |
| `tests/` | pytest (API) en `tests/e2e/` (Playwright) |
| `handsoff.md` | voortgang en keuzes per onderdeel |

API-overzicht: `http://<server>:8090/docs`.

| Methode | Pad | Doel |
|---|---|---|
| GET | `/api/filaments?material=&q=&archived=false\|true\|all&sort=id\|hue` | lijst |
| GET/PUT/DELETE | `/api/filaments/{id}` | één filament |
| POST | `/api/filaments` | toevoegen (zonder `id` → volgende vrije) |
| GET | `/api/next-id` | volgend vrij ID |
| POST/DELETE | `/api/filaments/{id}/photo` | foto uploaden/verwijderen |
| GET | `/photos/{bestand}` | foto |
| GET | `/api/export?format=json\|csv` | export |
| POST | `/api/import?dry_run=true\|false` | import (multipart `file`) |
| GET | `/f/{id}` | app met filament geselecteerd |
| GET | `/healthz` | healthcheck |
