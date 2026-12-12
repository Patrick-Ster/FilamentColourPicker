# Filament-wiel voor Android

Een kleine native app (Kotlin, geen extra frameworks) die de webapp van je eigen server opent in een
app-venster, en aanvult wat een browser-tab op Android niet of slecht kan.

| | Wat de app doet |
|---|---|
| **Verbinden** | Eigen verbindscherm: thuisadres (bv. `192.168.1.20:8090`) en extern adres (`PUBLIC_URL` / cloudflared). Zoekt in je wifi-netwerk naar servers op poort 8090. Bij het openen probeert de app eerst kort het thuisadres en anders het externe. |
| **NFC** | Leest elke tag zolang de app open is, ook zonder op Scan te tikken. Bambu-spooltags (MIFARE Classic) worden uitgelezen en gaan met de blokken naar `POST /api/scan`, net als bij de ESP32-lezer. Een link op een tag schrijven kan ook. |
| **Afdrukken** | `window.print()` (QR-labels) opent het Android-printmenu, inclusief "Opslaan als pdf". |
| **Foto's** | Uploadknoppen bieden de camera en de galerij aan. |
| **Downloads** | Export en back-ups gaan naar de map Downloads (met je inlogcookie). |
| **Links** | Links naar andere sites openen in je browser; links naar een slicer-app in die app. |
| **Terug** | De terugknop sluit eerst een open dialoog of menu van de webapp, dan een pagina terug. |
| **Widget** | 4×2 op het startscherm: de print die nu loopt (printer, voortgang, resterende tijd, kleur van het filament), hoeveel filamenten bijna op zijn met hun kleuren, en een knop **Spoel scannen**. Tik op de widget voor Vandaag, op de voorraadregel voor Voorraad. |
| **Snelkoppelingen** | Lang drukken op het app-icoon: **Spoel scannen**, **Zoek F-nummer**, **Vandaag**. |
| **Meldingen** | Drie kanalen, elk apart uit te zetten in Android-instellingen: *Print loopt nu* (blijvend, met aftellende tijd, en een seintje als de geschatte printtijd om is), *Voorraad* (een filament is net bijna op of op, met knoppen Voorraad en Openen) en *Server en back-up* (automatische back-up mislukt of loopt niet, met knop **Nu back-uppen**). |

Het serveradres wijzig je later via **Meer → Serveradres van de app**.

## Installeren

1. Open op je telefoon de release
   [android-latest](https://github.com/Patrick-Ster/FilamentColourPicker/releases/tag/android-latest)
   en tik op `filament-wiel.apk`.
2. Sta "installeren uit onbekende bron" toe voor je browser als Android daarom vraagt.
3. Open de app, kies je server of vul de adressen in, en tik op **Verbinden**.

Updates: installeer de nieuwe APK over de oude heen. Dat lukt alleen als beide met dezelfde sleutel
zijn ondertekend (zie hieronder).

## Opbouw en plannen

De app wordt een zelfstandige app: alle gegevens op de telefoon, de eigen server als optie. Het ontwerp
staat in [ONTWERP.md](ONTWERP.md).

- `app/`: de Android-app.
- `shared/`: gedeelde logica en database (Kotlin Multiplatform), straks ook voor iOS.
  - Gebruikt dezelfde `migrations/` als de server. `MigratorTest` controleert dat het schema gelijk is
    aan dat van de server; de momentopname `server-schema.json` wordt bewaakt door
    `tests/test_mobile_schema.py`.
  - Zelf testen: `./gradlew :shared:jvmTest` (geen Android SDK nodig voor deze module).

## Hoe het werkt

- `MainActivity.kt`: één WebView. Pagina's van je eigen server (thuis- of extern adres) blijven in de
  app; al het andere gaat naar de browser of de bijbehorende app.
- `assets/setup/`: het verbindscherm (HTML), met `window.FilamentSetup` als brug.
- `window.FilamentAndroid`: brug voor de webapp, alleen beschikbaar op pagina's van je eigen server.
  `app/static/android.js` in de webapp gebruikt die om `NDEFReader` en `window.print()` na te bootsen,
  zodat de bestaande code van de webapp ongewijzigd werkt.
- `NfcReader.kt`: reader mode; NDEF-records en (bij Bambu-tags) blokken 1–17 met de afgeleide sleutels.
- `BambuKeys.kt`: sleutelafleiding (HKDF-SHA256), gelijk aan `app/bambu.py` op de server; zie de unittest.
- `Sync.kt`: haalt `GET /api/today` op de achtergrond op (JobScheduler, elke 15 minuten, bij het sluiten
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
cd android && ./gradlew :app:assembleRelease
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

- Echte printervoortgang (van de printer zelf): de widget en de melding rekenen met de slicerschatting.
- Inloggen via Cloudflare Access of een andere proxy met een eigen inlogdomein: dat opent nu in de
  browser. De eigen login van Filament-wiel (`AUTH_USERNAME`) werkt wel. Achter zo'n proxy kunnen de
  widget en de meldingen onderweg ook niets ophalen; thuis (lokaal adres) wel.
