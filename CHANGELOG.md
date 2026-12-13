# Changelog

De versie staat rechtsonder in de app (met het bouwtijdstip van de image) en in `/healthz`.

## 1.26.0 — 2026-12-13
- **Pc, tablet en telefoon: één database.** De Android-app met een eigen server houdt een kopie op de
  telefoon bij en werkt zonder verbinding verder op die kopie (gele balk *Offline: kopie van …*).
  Wijzigingen gaan in een wachtrij en daarna in dezelfde volgorde naar de server; dan wordt de kopie
  ververst en schakelt de app terug (app 0.7.0). Nieuwe nummers die op de server al bezet zijn
  (filament, spool, printopdracht) krijgen het volgende vrije nummer, met een melding. Wat de server
  weigert, wordt overgeslagen en na afloop gemeld. Widget en meldingen vallen offline terug op de kopie.
- Server: `GET /api/sync/snapshot` (databasekopie) en kopregel `X-Op-Id`: een wijziging met hetzelfde
  nummer wordt maar één keer uitgevoerd (`DATA_DIR/sync-ops.db`, 30 dagen).

## 1.25.1 — 2026-12-13
- **AI-advies verwijderd** (vrije vraag aan Claude, sleutel in Instellingen, `/api/ai*`, afhankelijkheid
  `anthropic`). Het printadvies met vaste regels blijft. Een eerder opgeslagen `DATA_DIR/ai-key` wordt niet
  meer gebruikt en mag weg. App 0.6.1.

## 1.25.0 — 2026-12-13
- **Printadvies** (knop *Advies* in de kopbalk, Meer → Printadvies, of vanuit Kleur zoeken): welk
  filament uit je voorraad past bij je print. Kies een toepassing (buiten, warm, water, voedsel,
  flexibel, sterk, lamp, decoratie, speelgoed, miniatuur, prototype) en/of laat de kleur passen bij een
  ander voorwerp (zelfde, harmonie, complementair, contrast, neutraal). Score 0–100 met redenen en
  waarschuwingen (te weinig restant, niet op voorraad, geen behuizing, geharde nozzle), ongeschikte
  filamenten apart met de reden, en tips per toepassing. Werkt ook in de Android-app zonder server (app 0.6.0).
- **Printer in Instellingen**: naam, maximale nozzle- en bedtemperatuur, behuizing. Voor elk merk;
  filamenten die heter moeten dan de printer kan vallen af. Opgeslagen in `settings` (geen migratie).
- **AI-advies (optioneel, alleen server)**: met een eigen Anthropic API-sleutel (Instellingen → AI-advies,
  bewaard in `DATA_DIR/ai-key`, of `ANTHROPIC_API_KEY`) een vraag in eigen woorden; Claude kiest uit je
  voorraad. Model via `AI_MODEL`. Nieuwe afhankelijkheid `anthropic`.
- API: `GET /api/advice/options`, `POST /api/advice`, `GET /api/ai`, `PUT /api/ai/key`, `POST /api/ai/advice`.
- Kopbalk: de knoplabels verdwijnen nu onder 1280px breed (was 1100px), zodat de extra knop past.

## 1.24.0 — 2026-12-13
- **Android-app in het Engels** (app 0.5.0): meldingen, widget, meldingskanalen, toasts en het verbindscherm
  volgen de taalkeuze van de webapp. Het verbindscherm heeft onderaan een taalknop (English/Nederlands).
  De keuze wordt in de app bewaard en geldt voor de lokale pagina en de server.
- **Bestellijst**: wat op, bijna op of binnenkort op is, plus filamenten die je zelf toevoegt
  (kaart → Voorraad → winkelwagentje). Per regel de vorige aankoop (prijs, winkel, datum) en de
  goedkoopste €/kg. Afvinken = besteld; komt de nieuwe spool binnen, dan verdwijnt de regel. Kopiëren
  of delen als tekst per winkel. Te openen via Vandaag, het voorraadoverzicht en Meer. Nieuwe tabel
  `shopping` (migratie 011). API: `GET /api/shopping`, `GET /api/shopping.txt`, `PUT /api/shopping/{id}`.

## 1.23.0 — 2026-12-12
- **Instellingen** (schuifjes rechtsboven, op de telefoon Meer → Instellingen): grens "bijna op",
  standaardnozzle, droogtermijn per materiaal (ook eigen materialen), automatische back-up (aantal en
  uur) en het adres in de QR-labels. Eerst alleen via omgevingsvariabelen; die zijn nu de standaard.
  Opgeslagen in de nieuwe tabel `settings` (migratie 010), dus ook in back-ups. API: `GET/PUT /api/settings`.
  Standaardnozzle wijzigen kan niet zolang er filamenten met eigen waarden voor die nozzle zijn (409).
  Automatische back-up uit/aan werkt nu zonder herstart.
- **Ongedaan maken** bij filament verwijderen, spool verwijderen en archiveren: de melding onderin heeft
  een knop *Ongedaan maken* (7 seconden). Daardoor geen bevestigingsvraag meer bij verwijderen. Het
  echte verwijderen gebeurt na die 7 seconden, of direct als je de pagina sluit of de app naar de
  achtergrond gaat; lukt dat laatste niet, dan bij de volgende start.
- **Voorspelling "op over ~N weken"** op basis van het verbruik van de laatste 90 dagen (minstens twee
  keer verbruik en 20 g; gerekend over minimaal 14 dagen). Op de filamentkaart (met gram per week), in
  het voorraadoverzicht en bij Vandaag: filamenten die bij dit tempo binnen twee weken op zijn staan bij
  *Bijna op of op* als *binnenkort op*. In de Android-app ook in de melding. API: `stock.days_left` en
  `stock.per_week`; `/api/today` → `low[].days_left` en state `soon`.
- **Filamentdatabase** bij Nieuw filament: zoek in ruim 6.600 kleuren van 87 merken (SpoolmanDB, MIT)
  op merk, materiaal en kleur, ook met Nederlandse kleurnamen (`esun pla+ rood`). Kiezen vult merk,
  materiaal, kleurnaam, kleurcode, temperaturen en afwerking (ook multicolor) in. Bij de eerste spool van
  een merk vult **+ Spool** en **Gewogen** het gewicht van de lege spool uit de database in. Werkt
  offline en in de app: het bestand zit in de app en de zoekfunctie draait in de browser.
- **Android-app: back-up naar een map naar keuze** (Instellingen → Back-up, alleen zonder server): back-ups
  gaan elk kwartier ook naar een zelfgekozen map (Google Drive/Nextcloud/Syncthing-map, SD-kaart);
  opgeruimde automatische back-ups verdwijnen daar ook. App-versie 0.4.0.
- **Engels**: de hele webapp (en de labelpagina) in het Engels, te kiezen bij Instellingen → Weergave of in de
  rondleiding; per apparaat onthouden. Vertaling in de browser (`i18n.js` + `i18n-en.js`), Nederlands blijft
  de brontaal.
- **Rondleiding bij de eerste start** (wiel, zoeken, Nieuw, menu), met taalkeuze; opnieuw via Instellingen.
- **Print uit bestand** (Vandaag of Meer): G-code of gesliced 3MF (Bambu Studio/OrcaSlicer, ook met
  meerdere platen) kiezen → geplande print, zonder nabewerkingsscript. Bambu Studio-kop
  `; total filament weight [g]` wordt nu ook herkend. **Android-app:** G-code/3MF delen met de app of
  ermee openen doet hetzelfde.
- **QR-labels in de app zonder server** bevatten `filamentwiel://f/F012` in plaats van een adres dat
  buiten de app niet bestaat. **Meer → QR-code scannen** (Android-app) scant labels met de scanner van
  Google Play-services en opent het filament; ook labels van de server (`https://…/f/F012`).

## 1.22.2 — 2026-12-12
- **Ontwerp-audit telefoon** (alle schermen, 360 en 412 px breed, normale en grote systeemletters):
  - Formulieren (filament, spool, nozzle, import/export): label, vak, hint en foutmelding staan per rij
    gelijk (CSS subgrid), zodat vakken naast elkaar altijd op één lijn staan. Twee kolommen alleen als ze
    passen, anders één. Datumvelden krijgen op de telefoon een eigen rij. Lange woorden breken af in
    plaats van over het vak ernaast te lopen. Kleurcode en profielnaam krijgen meer ruimte.
  - Filamentkaart: tabbladen passen altijd (iconen weg als het krap is); de kaart schoof bij het
    tabblad Notities opzij, dat is opgelost. Naam over twee regels, statistiektegels breken af in plaats
    van af te kappen, slicerprofiel boven de knoppen op een smalle kaart, lange tag-UID's binnen beeld.
  - Voetbalk van dialogen: knoppen gaan naar een tweede regel in plaats van buiten beeld.
  - Grotere tikdoelen: nozzlechips, Ringen/Filter, uitklappers, links in het logboek, tag ontkoppelen.
  - Bovenbalk: bij krappe ruimte toont Nieuw alleen het plusteken, zodat het zoekveld breed blijft.
  - QR-labelpagina: geen horizontaal scrollen meer op de telefoon.
- Nieuwe browsertest `audit.e2e.js`: opent elk scherm in vier combinaties en meldt afgekapte waarden,
  te smalle datumvakken, scheve rijen, overlap, te kleine knoppen en alles wat buiten beeld valt.
- Android-app 0.3.2.

## 1.22.1 — 2026-12-12
- **Telefoon:** knop **Nieuw** staat weer op de hoofdpagina (rechts naast het zoekveld), niet alleen in Meer.
- **Formulier:** invoervakken naast elkaar staan op één lijn, ook als een label over twee regels loopt
  (grote systeemletters op Android). "Gekalibreerd op" krijgt op de telefoon de volle breedte, zodat de
  datum niet meer wordt afgekapt.
- Android-app 0.3.1 (zelfde wijzigingen; de webapp zit in de app).

## 1.22.0 — 2026-12-12
- **Android-app 0.3.0: gegevens op de telefoon.** De app heeft geen server meer nodig: de API van de
  server is overgezet naar Kotlin (`mobile/shared`, `LocalApi`) en draait in de app, met de database,
  foto's en back-ups in de app-opslag. Nieuwe installaties beginnen direct op de telefoon; wie al een
  server had ingesteld, blijft daarop. Wisselen via Meer → Opslag van de app. Overstappen gaat met een
  back-up-zip (op de server downloaden, in de app terugzetten). Dagelijkse automatische back-up in de app
  en Android-back-up naar het Google-account (database en foto's).
- Webapp: `static/android.js` stuurt in de telefoon-modus `fetch("/api/…")` en `EventSource` via de app
  (`window.FilamentLocal`); geen service worker in de app.
- Tests: dezelfde pytest- en browsertests draaien ook tegen de Kotlin-API (`FW_KOTLIN_URL`, `E2E_KOTLIN=1`,
  `scripts/kotlin-server.sh`); nieuwe browsertest `local.e2e.js` voor de brug. Twee browsertests wachten
  nu op een asynchrone fetch in plaats van er vanuit te gaan dat die al klaar is.
- De Android-build start nu ook bij wijzigingen in `app/static`, de slicer-scripts en de voorbeeld-CSV
  (die zitten in de APK).

## 1.21.0 — 2026-12-12
- **Android-app 0.2.0:** widget 4×2 (print die nu loopt met voortgang en resterende tijd, filamenten die
  bijna op zijn, knop Spoel scannen), snelkoppelingen bij het app-icoon (Spoel scannen, Zoek F-nummer,
  Vandaag) en meldingen in drie kanalen: print loopt nu / zou klaar moeten zijn, voorraad (net bijna op
  of op) en server (back-up mislukt, met knop Nu back-uppen). Ophalen op de achtergrond elke 15 minuten.
- Webapp: `/?open=search` zet de cursor in het zoekveld (voor de snelkoppeling).

## 1.20.0 — 2026-12-12
- **Android-app (eerste versie, map `android/`):** native schil om de webapp met een eigen verbindscherm
  (thuisadres + extern adres, zoeken in het wifi-netwerk), NFC via de telefoon (ook Bambu-spooltags,
  als de telefoon MIFARE Classic kan lezen), afdrukken via het Android-printmenu, foto's maken of kiezen
  voor uploads en downloads naar de map Downloads. De APK bouwt in GitHub Actions (release `android-latest`).
- Webapp: `static/android.js` vult in de app Web NFC (`NDEFReader`) en `window.print()` aan met de native
  app; in een gewone browser doet het niets. Menu Meer toont in de app "Serveradres van de app".

## 1.19.0 — 2026-12-11
- **QR-labels:** printbare pagina (`/labels`) met per sample een QR-code naar `/f/F012`, ID, merk, type,
  kleur en optioneel kleurbolletje en temperaturen. A4-stickervellen met 24, 14 of 40 per vel (met "begin
  bij label" voor een deels gebruikt vel) of een labelprinter met eigen maat. Selectie: alle, met
  voorraad, of zelf gekozen, per materiaal. De pagina onthoudt de keuzes.
- Bereikbaar via Import/export, Meer (telefoon) en de QR-knop op de filamentkaart (één label).
- `PUBLIC_URL` voor het adres in de QR-code (bv. het cloudflared-adres); waarschuwing als het een
  thuisnetwerkadres is.
- Nieuwe afhankelijkheid: `segno` (QR-codes, pure Python).

## 1.18.0 — 2026-12-11
- **Automatische back-up:** elke dag om 03:00 (`BACKUP_HOUR`) een zip met de complete database en alle
  foto's, alleen als er iets veranderd is; de laatste 14 (`BACKUP_KEEP`) blijven bewaard. Na een periode
  uit volgt bij het opstarten een inhaalronde.
- **Import/export → Back-up:** nu een back-up maken, downloaden, verwijderen en **terugzetten** (uit de
  lijst of uit een bestand). Vóór terugzetten en vóór een import wordt eerst een veiligheidskopie gemaakt.
  Andere open vensters laden na terugzetten vanzelf opnieuw.
- Waarschuwing bij **Vandaag** als de automatische back-up mislukt of meer dan twee dagen niet liep, en
  bij Import/export als de back-ups op dezelfde schijf als de data staan.
- `BACKUP_DIR` voor een back-upmap op een andere schijf (extra volume); de container zet de eigenaar
  van die map goed, net als bij `/data`.
- JSON-export heet niet meer "back-up": die bevat geen foto's, verbruik of logboek.

## 1.17.0 — 2026-12-11
- **Slicer-koppeling:** nabewerkingsscript voor OrcaSlicer / Anycubic Slicer Next (Python of
  PowerShell, te downloaden via Import/export) meldt na het slicen een **geplande print** met
  printer, geschatte tijd en gewicht per filament. Koppeling via het sample-ID in de profielnaam of het
  veld Slicerprofiel; anders kies je het filament op de printkaart.
- **Vandaag → Prints:** geplande en lopende prints met Gestart, Klaar, Afgebroken (percentage) en
  verwijderen. Klaar boekt per filament af van de spool in de printer (of een andere spool met voorraad).
- **Home Assistant:** `POST /api/jobs/start` en `POST /api/jobs/finish` (met `fraction`); voorbeeld-YAML
  in de app en in `docs/home-assistant.md`. Niet combineren met `/api/usage`.
- "Prints vandaag" telt een print met meerdere filamenten nu als één print.
- Database: migratie 009 (`jobs`, `job_filaments`).

## 1.16.0 — 2026-12-11
- **Spoolkaart opgeruimd:** zichtbaar alleen Gewogen en Verbruik (plus Gedroogd als de droogtermijn
  voorbij is); In/uit printer, Gedroogd (vandaag) en Spool wijzigen zitten in een **⋯**-menu
  (toetsenbord: pijltjes, Home/End, Escape).
- **Wiel:** oranje rand = bijna op, blauwe stip = moet drogen; uitleg in de legenda; ook in de
  tooltip van elk segment.
- **Vandaag:** nieuw overzicht (topbalk, Meer, app-snelkoppeling `/?open=today`) met kerncijfers van
  vandaag, spools in de printer, drogen, bijna op en het verbruik van de laatste 48 uur. Ververst live.
  API `GET /api/today`.
- Kopbalk op computer/tablet blijft één rij: labels vallen weg onder 1100 px, logotekst onder 860 px.

## 1.15.0 — 2026-12-11
- **Telefoon: filamentkaart als onderblad** boven de onderbalk. Dicht toont het blad alleen de kop
  (kleurbol, naam, tabbladen); open (tikken, omhoog slepen) de inhoud. Sluiten met omlaag slepen,
  tikken naast het blad, Escape of de terugknop van Android.
- **Tabbladen op de kaart** (telefoon): Instellingen · Voorraad (met aantal spools en waarschuwingsstip)
  · Notities. Op grotere schermen blijft alles onder elkaar staan.
- Zoeken met Enter, een zoekresultaat, scannen, voorraadoverzicht, kleur zoeken en statistieken openen
  de kaart direct; een gescande spool opent op Voorraad.

## 1.14.0 — 2026-12-11
- **Telefoonbediening:** onderbalk (Wiel · Zoeken · Scan/Kleur · Voorraad · Meer), menu **Meer** als
  bladmenu (met thema, installeren, uitloggen, versie), kopbalk van één rij die bij scrollen wegschuift.
- **Installeerbare app (PWA):** service worker (`/sw.js`), knop **Installeren** / **Bijwerken**,
  snelkoppelingen in het manifest (`/?open=stock|match|scan|new`), offline de laatst bekende gegevens
  met offline-balk; wijzigingen zonder verbinding geven een duidelijke melding.
- Uitloggen wist de offline-cache op dat toestel.
- Werkt alleen via https (cloudflared) of localhost; via http in het LAN blijft alles verder hetzelfde.

## 1.13.0 — 2026-12-11
- **Bambu Lab-spooltags uitlezen** met de ESP32-lezer: materiaal, kleur(en), gewicht, temperaturen,
  drogen, productiedatum. Koppelvenster met gegevens, suggesties van bestaande filamenten, nieuwe
  spool, of **Nieuw filament** (voorgevuld). Tweede tag van dezelfde spool wordt automatisch herkend.
- ESP32-sketch: sleutelafleiding (HKDF-SHA256) en lezen van sectoren 0–4 (`READ_BAMBU`).
- Database: migratie 008 (`tags.tray_uid`).

## 1.12.0 — 2026-12-11
- **Statistieken** (Voorraad → Statistieken): verbruik en kosten per maand, per materiaal en per
  filament, met verbruikstempo en een schatting wanneer de voorraad op is. Periode 3/6/12 maanden of
  alles. API `/api/stats`.

## 1.11.0 — 2026-12-11
- **Prijs en winkel per spool**, €/kg, waarde van het restant; voorgevuld vanaf de vorige spool.
- **Kosten bij verbruik** (handmatig, weging, print via Home Assistant), opgeslagen per verbruiksregel.
- Voorraad-overzicht: **voorraadwaarde**. CSV-boodschappenlijst: waarde, laatste prijs, €/kg, winkel.
- JSON-back-up: `price`, `shop` per spool.
- Database: migratie 007.

## 1.10.0 — 2026-12-11
- **Drogen**: waarschuwing als een open spool langer dan de termijn voor het materiaal ligt (PA 7 dagen
  … PLA 90 dagen, aan te passen met `DRY_DAYS`); knop **Gedroogd**; badge op de kaart; wielfilter
  **Moet drogen**; lijst in het Voorraad-overzicht. API `/api/drying`, `/api/spools/{id}/dried`.
- Compose: `DEFAULT_NOZZLE` en `DRY_DAYS` doorgeven.

## 1.9.0 — 2026-12-11
- **Geschiedenis** per filament (knop op de kaart) met oud → nieuw per veld, wie en wanneer;
  kalibratiewaarden **terugzetten** (basis of per nozzle).
- **Logboek** van alle wijzigingen (Import/export → Logboek): aanmaken, wijzigen, verwijderen,
  hernoemen, imports, nozzle-varianten, terugzetten.
- Database: migratie 006.

## 1.8.0 — 2026-12-11
- **Kleur zoeken**: dichtstbijzijnde filamenten bij een kleur (kleurkiezer, hex, pipet, of uit een
  foto), gemeten met CIEDE2000; filter op voorraad; kiezen draait het wiel. API `/api/match`.

## 1.7.0 — 2026-12-11
- Kalibratie per nozzle: varianten (0.6, 0.2, 0.4 HF, …) met alleen de afwijkende waarden; rij
  **Nozzle** op de kaart, keuze per browser onthouden. Slicerprofielen per nozzle (`?nozzle=0.6`,
  naam met nozzle erachter). In de JSON-back-up als `variants`. Instelling `DEFAULT_NOZZLE`.
- Database: migratie 005.

## 1.6.0 — 2026-12-11
- Spool **in de printer** zetten (met slot voor AMS/ACE); badge op de spool, **Uit printer**.
- `POST /api/usage`: verbruik na een print aftrekken van de spool in printer/slot of via een tag;
  open browsers tonen een melding en het nieuwe restant. Handleiding Home Assistant in
  `docs/home-assistant.md`.
- Verbruikslog (tabel `usage`): print, handmatig verbruik en het verschil bij een weging.
- `SCANNER_TOKEN` geldt nu ook voor `/api/usage` (van buitenaf).
- Database: migratie 004.

## 1.5.0 — 2026-12-11
- Slicerprofielen exporteren voor OrcaSlicer, Bambu Studio en Anycubic Slicer Next: per filament
  (downloadknop op de kaart) of alles als zip (Import/export). Bevat temperaturen, flow, pressure
  advance, retractie, max volumetric speed; erft de rest van het algemene profiel van het materiaal.

## 1.4.1 — 2026-12-11
- NFC-tags in de JSON-back-up: `tags` per filament en per spool. Import zet ze terug (ook in een lege
  database) en toont wijzigingen als "NFC-tags" in de voorvertoning. Oudere back-ups zonder tags laten
  bestaande tags ongemoeid.

## 1.4.0 — 2026-12-11
- RFID/NFC-tags. Een tag hoort bij een filament (sample) of bij een spool. Scannen toont direct het
  filament en draait het wiel ernaartoe; bij een spooltag licht de spool op.
  - Telefoon: knop **Scan** in de kopbalk (Android + Chrome, Web NFC).
  - Losse lezer: `POST /api/scan` (bv. ESP32 + PN532, voorbeeldsketch in `docs/esp32/`); open
    browsers krijgen de scan live via `/api/events` (Server-Sent Events).
  - Link op de tag: `/t/<id>` stuurt door naar het filament. Op Android kan de app die link zelf op
    de tag schrijven, zodat ook een iPhone de tag opent.
  - Op de kaart: regel **NFC-tags** met koppelen en ontkoppelen; een onbekende tag opent direct het
    koppelvenster.
- Nieuwe instelling `SCANNER_TOKEN` voor een lezer die van buitenaf stuurt.
- Database: migratie 003 (tabel `tags`).

## 1.3.1 — 2026-12-05
- Iconen: de sprite `icons.svg` krijgt ook `?v=<versie>` (HTML via de server, JavaScript via de nieuwe
  module `icons.js`). Na de update naar 1.3.0 toonde de browser nog een oude, gecachte sprite zonder
  zon/maan-iconen, waardoor de themaknop leeg was.

## 1.3.0 — 2026-12-05
- Themaknop in de kopbalk: automatisch (volgt het systeem) → licht → donker. De keuze wordt per
  browser bewaard (localStorage) en geldt ook voor de inlogpagina. Het thema wordt gezet vóór de
  pagina verschijnt, zodat hij niet eerst licht flitst.
- Kopbalk op smalle telefoons (≤ 380 px) iets compacter, zodat de extra knop past.

## 1.2.4 — 2026-12-05
- Kaart: lege instellingen worden niet meer als rij tegels met "—" getoond. Zonder instellingen staat
  er één melding met een knop "Invullen"; zijn ze deels ingevuld, dan verschijnen alleen de gevulde
  tegels en een regel "Nog niet ingevuld: …".
- Wiel: een ring met één filament is een volle ring zonder naad naar het midden; de selectierand is
  dunner.

## 1.2.3 — 2026-12-05
- De server zet de versie zelf in de pagina; de versieregel staat er dus ook als het JavaScript uit
  een oude cache komt of nog laadt.
- Cache-busting: `style.css`, `app.js` en via een import map ook `wheel.js`, `form.js`, `transfer.js`
  en `stock.js` krijgen `?v=<versie>-<build>` in hun adres. Na elke update haalt de browser
  gegarandeerd de nieuwe bestanden op.

## 1.2.2 — 2026-12-05
- Browsers controleren de frontend (`index.html`, `/static/…`) bij elk bezoek op wijzigingen
  (`Cache-Control: no-cache`). Voorheen hergebruikten ze na een update nog de oude JavaScript/CSS uit
  hun cache, waardoor o.a. de versieregel ontbrak.

## 1.2.1 — 2026-12-05
- Versienummer en bouwtijdstip rechtsonder in de app, ook in `/healthz` en `/api/session`.
- Compose: `pull_policy: build`, zodat bijwerken in Portainer niet meer faalt met
  "pull access denied for filament-wiel".
- Donker thema: zwarte kleurbolletjes zichtbaar; vinkjes in de stijl van de app.

## 1.2.0 — 2026-12-04
- Visuele restyle: eigen lettertypes en iconen, kaart met waarden als tegels, gekozen filamentkleur als
  accent (gloed achter het wiel, kop van de kaart), vernieuwde loginpagina.

## 1.1.0 — 2026-12-04
- Voorraad per spool: wegen (restant = weegschaal − lege spool), verbruik aftrekken, status
  dicht/open/op, "bijna op"-grens (`LOW_STOCK_GRAMS`), gedimde segmenten, voorraadfilter en -overzicht
  met CSV-lijst. Voorraad zit in de JSON-export.

## 1.0.0 — 2026-12-04
- Bouwvolgorde uit de specificatie compleet: kleurenwiel (ringen/filter), zoeken op ID en deep links,
  detailkaart, beheer met foto en kleur pikken, import/export met voorbeeldweergave, speciale
  afwerkingen, mobiel en PWA, login voor toegang van buitenaf.
