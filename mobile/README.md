# Filament-wiel voor Android

Een native app (Kotlin) met de webapp van Filament-wiel erin. Standaard staan de gegevens **op de
telefoon zelf**: de API van de server is naar Kotlin overgezet (`shared/`) en draait in de app. Een eigen
server is een keuze, niet nodig.

| | Wat de app doet |
|---|---|
| **Op de telefoon** | Database (`files/filaments.db`), foto's en back-ups staan in de app. Zelfde webapp, dezelfde API, dezelfde foutmeldingen als de server. Dagelijks een automatische back-up (bewaart er 14), plus Android-back-up naar je Google-account (database en foto's). |
| **Eigen server** | Eigen verbindscherm: thuisadres (bv. `192.168.1.20:8090`) en extern adres (`PUBLIC_URL` / cloudflared). Zoekt in je wifi-netwerk naar servers op poort 8090. Bij het openen probeert de app eerst kort het thuisadres en anders het externe. |
| **Offline met server** | De app houdt een kopie van de serverdatabase en de foto's bij (`files/copy/`). Is de server niet bereikbaar, dan werkt de app verder op die kopie, met een gele balk bovenin. Wijzigingen komen in een wachtrij en gaan naar de server zodra die weer bereikbaar is (elke 30 seconden geprobeerd, of met **Opnieuw verbinden**); daarna schakelt de app terug naar de server. Zie [Synchroniseren](../README.md#pc-tablet-en-telefoon-één-database). |
| **NFC** | Leest elke tag zolang de app open is, ook zonder op Scan te tikken. Bambu-spooltags (MIFARE Classic) worden uitgelezen en gaan met de blokken naar `POST /api/scan`, net als bij de ESP32-lezer. Een link op een tag schrijven kan ook. |
| **Afdrukken** | `window.print()` (QR-labels) opent het Android-printmenu, inclusief "Opslaan als pdf". |
| **Foto's** | Uploadknoppen bieden de camera en de galerij aan. |
| **Downloads** | Server: export en back-ups gaan naar de map Downloads (met je inlogcookie). Telefoon: Android vraagt waar het bestand moet komen. |
| **Links** | Links naar andere sites openen in je browser; links naar een slicer-app in die app. |
| **Terug** | De terugknop sluit eerst een open dialoog of menu van de webapp, dan een pagina terug. |
| **Widget** | 4×2 op het startscherm: de print die nu loopt (printer, voortgang, resterende tijd, kleur van het filament), hoeveel filamenten bijna op zijn met hun kleuren, en een knop **Spoel scannen**. Tik op de widget voor Vandaag, op de voorraadregel voor Voorraad. |
| **Snelkoppelingen** | Lang drukken op het app-icoon: **Spoel scannen**, **Zoek F-nummer**, **Vandaag**. |
| **Meldingen** | Drie kanalen, elk apart uit te zetten in Android-instellingen: *Print loopt nu* (blijvend, met aftellende tijd, en een seintje als de geschatte printtijd om is), *Voorraad* (een filament is net bijna op of op, met knoppen Voorraad en Openen) en *Back-up* (automatische back-up mislukt of loopt niet, met knop **Nu back-uppen**). |

Kiezen tussen telefoon en server: **Meer → Opslag van de app** (of **Serveradres van de app** als je een
server gebruikt). Wie met app 0.2 al een server had ingesteld, blijft op die server.

**Van server naar telefoon:** maak op de server een back-up (Import/export → Back-ups → Nu back-uppen),
download de zip, en kies in de app (telefoon-modus) Import/export → Back-ups → **Terugzetten uit bestand…** met die zip.
Andersom werkt hetzelfde. Een CSV- of JSON-export importeren kan ook, maar zonder foto's en voorraad-historie.

## Installeren

1. Open op je telefoon de release
   [android-latest](https://github.com/Patrick-Ster/FilamentColourPicker/releases/tag/android-latest)
   en tik op `filament-wiel.apk`.
2. Sta "installeren uit onbekende bron" toe voor je browser als Android daarom vraagt.
3. Open de app. Hij begint meteen met een lege verzameling op de telefoon; een eigen server kies je via
   **Meer → Opslag van de app**.

Updates: installeer de nieuwe APK over de oude heen. Dat lukt alleen als beide met dezelfde sleutel
zijn ondertekend (zie hieronder).

## Opbouw en plannen

Een zelfstandige app: alle gegevens op de telefoon, de eigen server als optie. Het ontwerp
staat in [ONTWERP.md](ONTWERP.md).

- `app/`: de Android-app.
- `shared/`: gedeelde logica en database (Kotlin Multiplatform), straks ook voor iOS.
  - Gebruikt dezelfde `migrations/` als de server. `MigratorTest` controleert dat het schema gelijk is
    aan dat van de server; de momentopname `server-schema.json` wordt bewaakt door
    `tests/test_mobile_schema.py`.
  - `LocalApi` is de API van `app/main.py` in Kotlin: dezelfde routes, JSON en foutteksten (ook de
    422-lijsten van FastAPI). De Python-tests draaien er ook tegen, zie hieronder.
  - Zelf testen: `./gradlew :shared:jvmTest` (geen Android SDK nodig voor deze module).

### Dezelfde tests tegen de Kotlin-API

`scripts/kotlin-server.sh` start `LocalApi` als HTTP-server (`DevServer`, alleen in de tests). Daarmee:

```bash
cd mobile && ./gradlew :shared:devClasspath
```

```bash
bash scripts/kotlin-server.sh 8099
```

```bash
FW_KOTLIN_URL=http://127.0.0.1:8099 pytest
```

```bash
E2E_KOTLIN=1 sh scripts/e2e.sh
```

Bekende verschillen in pytest (6 tests): geen ETag op de testserver, een ander QR-masker (segno tegen
nayuki, zelfde inhoud), geen EXIF-draaiing in de JVM-testserver (in de app wel) en twee tests die de
Python-hub direct aanroepen.

## Hoe het werkt

- `MainActivity.kt`: één WebView. In de telefoon-modus laadt die `https://appassets.androidplatform.net/`;
  `shouldInterceptRequest` levert de webapp (`assets/web/static`, bij het bouwen gekopieerd uit
  `app/static`), de startpagina en GET-verzoeken (foto's, labels, downloads) uit `LocalEngine`.
  `fetch("/api/…")` gaat via `window.FilamentLocal` (een WebView geeft de body van een POST niet door);
  `app/static/android.js` vervangt daarvoor `fetch` en `EventSource`. Pagina's van je eigen server
  (thuis- of extern adres) blijven in de app; al het andere gaat naar de browser of de bijbehorende app.
- `LocalEngine.kt`: opent de database en `LocalApi`, één achtergrondthread. `AndroidPhotos.kt`: foto's
  draaien (EXIF), verkleinen tot 1200 px en als JPEG opslaan, zoals `app/photos.py`.
- `assets/setup/`: het verbindscherm (HTML), met `window.FilamentSetup` als brug.
- `window.FilamentAndroid`: brug voor de webapp, alleen beschikbaar op pagina's van je eigen server.
  `app/static/android.js` in de webapp gebruikt die om `NDEFReader` en `window.print()` na te bootsen,
  zodat de bestaande code van de webapp ongewijzigd werkt.
- `NfcReader.kt`: reader mode; NDEF-records en (bij Bambu-tags) blokken 1–17 met de afgeleide sleutels.
- `BambuKeys.kt`: sleutelafleiding (HKDF-SHA256), gelijk aan `app/bambu.py` op de server; zie de unittest.
- `Sync.kt`: haalt `GET /api/today` op de achtergrond op (telefoon-modus: rechtstreeks uit `LocalApi`,
  en dan ook de dagelijkse automatische back-up) (JobScheduler, elke 15 minuten, bij het sluiten
  van de app, als de widget wordt toegevoegd en rond de geschatte eindtijd van een print), met dezelfde
  inlogcookie als de WebView. `Today.kt` bepaalt wat er veranderd is sinds de vorige keer (unittest
  `TodayTest`): de eerste ronde na installeren meldt geen voorraad, alleen wat daarna bijkomt.
- `FilamentWidget.kt` + `res/layout/widget.xml`: de widget; `Notifier.kt`: de meldingen;
  `ActionReceiver.kt`: de knop "Nu back-uppen" (`POST /api/backups`).
- `res/xml/shortcuts.xml`: de snelkoppelingen; ze openen `<server>/?open=scan|search|today`.

Voortgang en resterende tijd zijn een schatting: verstreken tijd sinds de print op "printing" ging, gedeeld
door de geschatte printtijd uit de slicer. De server weet niet wat de printer echt doet.
Android 13 en nieuwer vraagt na de eerste verbinding één keer om toestemming voor meldingen.

Bambu-tags lezen vraagt MIFARE Classic-ondersteuning van de NFC-chip. Veel telefoons met een chip van NXP
kunnen dat, andere niet. Kan het niet, dan stuurt de app alleen het UID mee en koppel je de tag zoals
elke andere tag.

## Bouwen

De APK wordt gebouwd door GitHub Actions (`.github/workflows/android.yml`) bij elke push naar `main` die
`mobile/` of `migrations/` raakt. Zelf bouwen kan met Android Studio (map `mobile/` openen) of:

```bash
cd mobile && ./gradlew :app:assembleRelease
```

Nodig: JDK 17 en de Android SDK (platform 35).

### Vaste sleutel (aanbevolen)

Zonder eigen sleutel ondertekent de workflow met een debug-sleutel uit de Actions-cache. Die cache
verloopt na 7 dagen zonder build; daarna moet je de app één keer verwijderen en opnieuw installeren.
Een eigen sleutel voorkomt dat:

```bash
keytool -genkeypair -v -keystore filament-wiel.jks -alias filament-wiel -keyalg RSA -keysize 4096 -validity 10000
```

```bash
base64 -w0 filament-wiel.jks
```

Zet daarna in GitHub (Settings → Secrets and variables → Actions) de secrets `ANDROID_KEYSTORE_BASE64`
(de base64-tekst), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`filament-wiel`) en
`ANDROID_KEY_PASSWORD`. Bewaar het `.jks`-bestand goed: zonder die sleutel kun je geen update meer
uitbrengen die over de bestaande app heen installeert.

## Nog niet in deze versie

- QR-labels in de telefoon-modus wijzen naar een adres dat alleen in de app bestaat; scannen met een
  andere telefoon of de camera-app werkt dan niet. Met een server (`PUBLIC_URL`) wel.
- Printopdrachten uit de slicer (`POST /api/jobs`) en de ESP32-lezer hebben een server nodig: de app is
  geen server voor andere apparaten.
- Synchroniseren tussen telefoon en server (nu: back-up overzetten).
- Echte printervoortgang (van de printer zelf): de widget en de melding rekenen met de slicerschatting.
- Inloggen via Cloudflare Access of een andere proxy met een eigen inlogdomein: dat opent nu in de
  browser. De eigen login van Filament-wiel (`AUTH_USERNAME`) werkt wel. Achter zo'n proxy kunnen de
  widget en de meldingen onderweg ook niets ophalen; thuis (lokaal adres) wel.
