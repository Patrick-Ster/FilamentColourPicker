# Ontwerp: Filament-wiel als zelfstandige app (lokaal, zonder server)

Status: besluit genomen (route B: native, Kotlin Multiplatform). Dit document beschrijft de opbouw;
`handsoff.md` houdt de voortgang per onderdeel bij.

## Doel

- De app werkt helemaal zelfstandig. Alle gegevens staan op de telefoon. Er is geen server, account of
  login nodig.
- De eigen server blijft een optie voor wie de ESP32-lezer, de slicer-koppeling of Home Assistant wil.
  Dat is de huidige modus, die blijft werken.
- De logica wordt één keer geschreven, in Kotlin. Android gebruikt die nu, iOS later.
- Bestaande gebruikers verliezen niets. Een back-up van de server is in de app te importeren, en een
  back-up uit de app is weer terug te zetten op een server.

## Opbouw

```
mobile/
├── shared/        Kotlin Multiplatform: alle logica en de database (common), zonder Android- of iOS-code
│   ├── commonMain   datamodel, voorraad, kleuren, tags, Vandaag, import/export, LocalApi (router)
│   ├── jvmMain      SQLite via JDBC (alleen voor tests op de computer en in CI)
│   └── (iosMain)    later: SQLite via SQLiter, plus de iOS-kant van de brug
├── app/           Android: WebView, NFC, widget, meldingen, plus SQLite via android.database
└── (ios/)         later: Xcode-project (SwiftUI-schil, WKWebView, WidgetKit, Core NFC)
```

- `shared` heeft voorlopig één Kotlin-target, `jvm()`.
  - Android gebruikt die JVM-jar direct (een Android-app mag van een JVM-bibliotheek afhangen).
  - Zo bouwt en test de module ook zonder Android SDK, ook in deze ontwikkelomgeving.
  - iOS-targets (`iosArm64`, `iosSimulatorArm64`) komen erbij zodra er een macOS-runner in CI draait.
- Geen SQLDelight-codegeneratie en geen ORM. Een klein eigen interface `Sql` (query, exec,
  transactie), met per platform een implementatie:
  - Android: `android.database.sqlite`, ingebouwd, dus geen extra bibliotheek;
  - JVM: `sqlite-jdbc`;
  - iOS: SQLiter.
  - Reden: de server gebruikt gewone SQL met `sqlite3.Row` op kolomnaam. Zo is de port bijna één-op-één
    en blijft het databasebestand gelijk aan dat van de server.
  - De `SqlCursor` van SQLDelight geeft geen kolomnamen, en dat maakt hem hier onhandig.

## Database: hetzelfde bestand als de server

- **Migraties:** `migrations/*.sql` in de repo blijven de enige bron.
  - Een Gradle-taak zet ze bij het bouwen om naar Kotlin (`Migrations.kt`). Server en app kunnen dus
    niet uit elkaar lopen.
  - Ze worden op dezelfde manier toegepast als op de server: tabel `schema_version`, één transactie per
    migratie.
- **Controle:** een test vergelijkt het schema na de migraties met een momentopname van het
  serverschema (`mobile/shared/src/jvmTest/resources/server-schema.txt`). Een pytest maakt en bewaakt
  die momentopname.
  - Verandert een migratie zonder dat de momentopname wordt bijgewerkt, dan faalt pytest.
  - Wijkt de app af van de momentopname, dan faalt de Kotlin-test.
- **Instellingen** (drempel bijna op, standaard-nozzle, droogdagen) staan niet in de database. Op Android
  staan ze in SharedPreferences, op iOS in UserDefaults. Zo blijft het schema gelijk aan dat van de server.
- **Back-upformaat:** hetzelfde als de server, een zip met `manifest.json`, `filaments.db` en `photos/`.
  Dat geeft:
  - van server naar app: Import → back-up kiezen;
  - van app naar server: Back-up → bestand → "Terugzetten" op de server.

## Gebruikersinterface: de bestaande webapp, lokaal geladen

De webapp (HTML/CSS/JS, ~4.400 regels) blijft de interface. Hij zit dan in de app zelf, niet op de
server. Dat heeft drie voordelen:

- het ontwerp blijft precies zoals het is;
- er hoeft niets opnieuw gebouwd te worden;
- iOS kan dezelfde interface gebruiken in een WKWebView.

**Hoe de webapp lokaal met de logica praat**

| Wat de webapp doet | Lokaal opgelost door |
|---|---|
| `fetch('/api/…')` (alle methodes, JSON) | `android.js` vervangt in de lokale modus `window.fetch` voor `/api/…`. De aanvraag gaat naar `FilamentLocal.call(id, method, url, body)`. Het antwoord komt terug via `__localReply(id, status, headers, body)` als een echte `Response`. |
| Uploads (`FormData`: foto, import, back-up terugzetten) | Dezelfde shim zet de bestanden om naar base64 met de veldnamen. |
| `EventSource('/api/events')` (scans live) | Een nagebootste `EventSource` die gebeurtenissen van de native kant krijgt. |
| `<img src="/photos/…">`, `/static/…`, `/`, `/labels`, `/f/F012` | GET-verzoeken zonder body: `shouldInterceptRequest` op `https://appassets.androidplatform.net` (`LocalEngine.intercept`, zonder androidx-webkit), plus foto's uit de app-opslag. Omleidingen (303) worden een pagina met `location.replace`, want een onderschept antwoord kan niet omleiden. |
| Downloadlinks (`/api/export`, `/api/stock.csv`, back-up) | De `DownloadListener` van de WebView. Android vraagt waar het bestand moet komen (Storage Access Framework, "Opslaan als"); daarna haalt de app het bestand opnieuw uit `LocalApi` en schrijft het weg. |

- Waarom niet alles via `shouldInterceptRequest`: Android geeft daar de body van een POST of PUT niet
  mee. Op iOS kan dat wel (`WKURLSchemeHandler`), maar dezelfde shim werkt daar ook en houdt de twee
  platforms gelijk.
- **`LocalApi`** (in `shared`) is een router: `handle(method, path, query, body) → (status, headers, body)`.
  - Hij gebruikt dezelfde paden, dezelfde JSON-vorm en dezelfde Nederlandse foutteksten (`detail`) als
    FastAPI.
  - De webapp merkt dus niet of hij met de server of met de telefoon praat.
- **Pagina's die de server zelf maakt** (`/labels`, `index.html` met versie) worden als templates in
  Kotlin overgezet.

## Modi in de app

Het verbindscherm wordt een startkeuze:

1. **Op deze telefoon** (standaard): `LocalApi` en de lokale database.
2. **Eigen server**: het huidige gedrag (thuisadres plus extern adres).

Overstappen kan altijd. "Gegevens van server overnemen" maakt op de server een back-up en importeert die
op de telefoon. Dat kan ook handmatig via een zip-bestand.

## Wat er per serverfunctie verandert in de lokale modus

| Functie | Lokaal |
|---|---|
| Filamenten, wiel, zoeken, kleur matchen, varianten, historie, statistieken | Hetzelfde, in Kotlin. |
| Spools, wegen, tarra, laden en lossen, drogen, Vandaag | Hetzelfde. Widget en meldingen lezen direct uit de database: ophalen via het netwerk is niet meer nodig. |
| NFC en tags, inclusief Bambu | Hetzelfde. De scan gaat rechtstreeks naar `LocalApi`, zonder `POST /api/scan` over het netwerk. |
| Printopdrachten uit de slicer (`/api/jobs`, post-processing-script) | Het script kan de telefoon niet bereiken. In de plaats daarvan: een G-code- of .3mf-bestand **delen met de app** (Android-deelmenu). De app leest de kop uit, met dezelfde parser als `slicer.py`, en maakt de opdracht. |
| ESP32-lezer, Home Assistant | Alleen in de servermodus. |
| Inloggen (`/login`, sessie) | Niet nodig. `/api/session` geeft `user: null`. |
| Automatische back-ups | Dagelijks een zip in de app-opslag (de laatste 14), plus Android Auto Backup naar Google Drive (`allowBackup` aan, met `dataExtractionRules`). Handmatig: "Opslaan als…". |
| Import en export (CSV, Excel, slicerprofielen, labels) | Hetzelfde. Bestanden gaan via "Opslaan als" of het deelmenu. |

## Volgorde (elk onderdeel met een eigen handsoff-sectie)

Stand (app 0.3.0): 1 t/m 5 klaar, 6 grotendeels (nog niet: G-code delen met de app en een knop
"gegevens van server overnemen"; overstappen gaat nu met een back-up-zip). Zie handsoff.md §20–21.

1. **Ontwerp en basis** (dit onderdeel): `mobile/`-structuur, `shared`-module, `Sql`-interface,
   migraties uit `migrations/`, schemacontrole tegen de server, `LocalApi`-router met de eerste
   endpoints.
2. **Kern:** filamenten (CRUD, zoeken, next-id, archiveren), varianten, historie, foto's, match en
   kleuren. Port van `models.py`, `colors.py`, `variants.py`, `history.py`, `photos.py`, met de
   pytest-gevallen als Kotlin-tests.
3. **Voorraad:** spools, wegen, tarra, laden en lossen, drogen, printers, Vandaag, stats, verbruik en jobs.
4. **Tags en NFC:** tags, scan en events, Bambu.
5. **Bestanden:** import en export, back-ups (hetzelfde zip-formaat), labels, slicerprofielen.
6. **Android-integratie:** lokale modus in de WebView (asset-loader, fetch-shim, EventSource,
   downloads), modekeuze in het verbindscherm, server-import, widget en meldingen op de lokale database,
   delen van G-code naar de app.
7. **Release-klaar:** vaste uploadsleutel, Play App Signing, privacyverklaring, Data safety,
   Auto Backup-regels.
8. **Later:** iOS (KMP iOS-targets, WKWebView-schil, WidgetKit, Core NFC zonder Bambu), cloudsync als
   betaalde optie.

## Bewuste keuzes en risico's

- **Bambu-tags:** de sleutelafleiding is uit reverse engineering. In een commerciële Play Store-app is
  dat een juridisch risico. Het zit achter een eigen schakelaar, zodat het per release uit kan.
- **iOS kan MIFARE Classic niet lezen:** Bambu-spools zijn daar niet te scannen. Gewone NFC-tags wel.
- **Twee implementaties van dezelfde API** (Python op de server, Kotlin in de app) kunnen uit elkaar
  lopen. Tegenmaatregelen:
  - dezelfde migraties en de schemacontrole;
  - de pytest-gevallen worden overgezet als Kotlin-tests;
  - de e2e-browsertests draaien later ook tegen `LocalApi`, via een kleine JVM-HTTP-server rond de
    router.
