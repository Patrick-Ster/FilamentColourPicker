# Filament-wiel

Self-hosted webapp met per filament de gekalibreerde printinstellingen. Hoort bij een bak met geprinte
samples: pak een sample, typ het ID (`F012`) en je ziet meteen het slicerprofiel en de kalibratiewaarden.
Bladeren gaat via een draaibaar kleurenwiel.

<p>
  <img src="docs/screenshots/desktop-rings.png" alt="Kleurenwiel met ringen per materiaal en de detailkaart" width="560">
  <img src="docs/screenshots/mobile-360.png" alt="Weergave op een telefoon" width="180">
  <img src="docs/screenshots/desktop-dark.png" alt="Donker thema" width="560">
</p>

- **Zoeken op ID** (`F012`, `f12`) of op merk/kleur/type. `/f/F012` opent direct dat filament; [QR-labels](#qr-labels) wijzen daarnaartoe.
- **Kleurenwiel**, op tint gesorteerd, met zwart/wit/grijs in een eigen sector. Twee weergaven:
  - **Ringen**: één ring per materiaal (standaard);
  - **Filter**: één ring, met knoppen per materiaal.
- **Afwerkingen** zichtbaar in het wiel: silk, transparant, glitter, multicolor.
- **Detailkaart** met slicerprofiel (kopieerknop), temperaturen, flow ratio, pressure advance, retractie,
  max volumetric speed, droogadvies, notities en foto.
- **Beheer** in de app: toevoegen, bewerken, dupliceren, archiveren, verwijderen; foto uploaden en
  kleur pikken uit de foto.
- **Voorraad** per spool: wegen geeft het restant, met "bijna op"-melding, gedimde segmenten voor
  filament dat op is en een voorraadlijst.
- **Import/export** in JSON en CSV (ook Excel), met voorbeeldweergave vóór het opslaan.
- **Login** alleen voor toegang van buitenaf (bv. via cloudflared); thuis via het IP-adres geen login.
- **Nederlands of Engels**: kies de taal bij **Instellingen → Weergave** of in de rondleiding. De keuze
  geldt per apparaat. Eigen namen en notities worden niet vertaald. In de Android-app volgen ook de
  meldingen, de widget en het verbindscherm (met een eigen taalknop onderaan) die keuze.
- **Rondleiding** bij de eerste start: zes korte stappen die het wiel, zoeken, Nieuw en het menu aanwijzen.
  Opnieuw te bekijken via **Instellingen → Rondleiding opnieuw**.
- **Telefoonvriendelijk**, toe te voegen aan het beginscherm. Licht of donker thema: de knop met de zon/maan rechtsboven wisselt tussen automatisch (volgt het systeem), licht en donker; de keuze wordt per browser onthouden.

## Installatie

### Portainer (Web editor)
**Stacks → Add stack → Web editor**, plak [`docker-compose.portainer.yml`](docker-compose.portainer.yml):

```yaml
services:
  filament-wiel:
    build:
      context: https://github.com/Patrick-Ster/FilamentColourPicker.git#main
    image: filament-wiel:latest
    pull_policy: build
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
Portainer: stack openen → **Update the stack**. Door `pull_policy: build` bouwt Docker de image opnieuw
vanaf GitHub. De schakelaar "Re-pull image" maakt dan niet uit.

Zonder `pull_policy: build` (stacks van vóór 4 december 2026) gaat "Re-pull image" mis met
*pull access denied for filament-wiel*: de image staat niet op Docker Hub, hij wordt lokaal gebouwd.
Plak dan eerst de compose hierboven opnieuw in de editor.

Commandline:

```bash
docker compose up -d --build
```

De database wordt bij het opstarten automatisch gemigreerd; je data blijft staan.

**Welke versie draait er?** Rechtsonder in de app staat bijvoorbeeld `Filament-wiel v1.19.0 · build 5 dec 2026, 14:02`.
Het bouwtijdstip verandert bij elke geslaagde update; wat er per versie veranderd is, staat in
[`CHANGELOG.md`](CHANGELOG.md). Ook via `http://<server>:8090/healthz`.

## Configuratie

De zes instellingen voor voorraad, drogen, back-up en QR-labels (`LOW_STOCK_GRAMS`, `DEFAULT_NOZZLE`,
`DRY_DAYS`, `BACKUP_KEEP`, `BACKUP_HOUR`, `PUBLIC_URL`) kun je ook in de app wijzigen: **Instellingen**
(schuifjes-icoon rechtsboven, op de telefoon **Meer → Instellingen**). Wat je daar invult gaat vóór; de
omgevingsvariabele is dan alleen de standaard, en **Alles naar standaard** zet hem terug.

| Variabele | Standaard | Betekenis |
|---|---|---|
| `PORT` | `8090` | poort in de container |
| `DATA_DIR` | `/data` | database (`filaments.db`), foto's (`photos/`), sessiesleutel |
| `PUID` / `PGID` | `1000` | eigenaar van de bestanden in `/data`; de app draait als deze gebruiker |
| `AUTH_USERNAME` | — | gebruikersnaam voor de loginpagina |
| `AUTH_PASSWORD` | — | wachtwoord; **leeg = toegang van buitenaf geweigerd** |
| `AUTH_MODE` | `external` | `external`: login alleen van buitenaf · `always`: altijd · `off`: nooit |
| `SCANNER_TOKEN` | — | geheim voor apparaten die **van buitenaf** `/api/scan` (RFID-lezer), `/api/usage` of `/api/jobs…` (slicerscript, Home Assistant) aanroepen (header `X-Scanner-Token`); in het thuisnetwerk niet nodig |
| `DEFAULT_NOZZLE` | `0.4` | nozzle waarvoor de waarden op het filament zelf gelden; andere nozzles zijn varianten |
| `DRY_DAYS` | zie [Drogen](#drogen) | droogtermijn per materiaal aanpassen, bv. `PETG=21,PLA=0` (0 = nooit waarschuwen) |
| `LOW_STOCK_GRAMS` | `150` | onder dit restant (in gram, alle spools samen) telt een filament als "bijna op" |
| `SESSION_DAYS` | `30` | hoe lang "Ingelogd blijven" geldig is |
| `SESSION_SECRET` | willekeurig | sleutel voor sessiecookies (anders bewaard in `/data/session_secret`) |
| `TZ` | — | tijdzone, bv. `Europe/Amsterdam` (ook voor het tijdstip van de automatische back-up) |
| `PUBLIC_URL` | — | adres waarop je de app van buitenaf opent (bv. `https://filament.jouwdomein.nl`); komt in de [QR-labels](#qr-labels) |
| `BACKUP_DIR` | `/data/backups` | map voor back-ups; bij voorkeur een **andere schijf** (extra volume, zie [Back-up](#back-up)) |
| `BACKUP_KEEP` | `14` | aantal automatische back-ups dat bewaard blijft; `0` = automatische back-up uit |
| `BACKUP_HOUR` | `3` | uur (0–23) waarop de dagelijkse back-up draait |

### Toegang van buitenaf (cloudflared)
Laat een hostname in de cloudflared-add-on (Home Assistant) naar `http://<server>:8090` wijzen.

- **Herkenning:** de app ziet aan de Cloudflare-headers (`Cf-Connecting-Ip` e.d.) dat een bezoek van
  buitenaf komt en toont dan de loginpagina.
- **Thuisnetwerk:** direct via het IP-adres geen login.
- **Bescherming:** 10 mislukte pogingen per IP → 15 minuten geblokkeerd.
- **Uitloggen** kan rechtsboven (telefoon: **Meer → Uitloggen**), wanneer je ingelogd bent.

## Gebruik

| Actie | Hoe |
|---|---|
| Filament opzoeken | ID typen (`f12` mag) of `/` en zoeken op merk/kleur/type |
| Wiel draaien | muis: slepen of scrollen · telefoon: links/rechts vegen · toetsenbord: ← → |
| Selecteren | klik/tik op een kleur; het wiel draait die naar de pijl |
| Weergave | Ringen / Filter (wordt onthouden) |
| Profielnaam kopiëren | knop **Kopieer** op de kaart |
| Nieuw filament | **+ Nieuw** (stelt het volgende vrije ID voor). Bovenin zoek je in de **filamentdatabase**: typ merk, materiaal en kleur (`esun pla+ rood`) en kies; merk, materiaal, kleur, temperaturen en afwerking worden ingevuld, en bij **+ Spool** het gewicht van de lege spool |
| Nieuwe kleur van hetzelfde merk/type | **Dupliceren** (neemt temperaturen, retractie, MVS en drogen over) |
| Spoel op, sample bewaren | **Archiveren** (uit het wiel, wel vindbaar met zoeken) |

- **"Niet gekalibreerd"** staat op de kaart zolang flow ratio en pressure advance allebei leeg zijn.
- **Profielnaam**: standaard `{ID} {merk} {type} {kleurnaam}`, bv. `F012 eSun PETG Zwart`. Gebruik
  dezelfde naam in Anycubic Slicer Next.

### Op de telefoon en als app
- **Onderbalk** (scherm tot 700 px breed): **Wiel** (terug naar boven) · **Zoeken** · **Scan** (als de
  telefoon Web NFC heeft, anders **Kleur**) · **Voorraad** · **Meer**. Bovenin staan alleen logo en
  zoekveld; die balk schuift weg bij omlaag scrollen en komt terug bij omhoog scrollen.
- **Filamentkaart als onderblad:** onderin staat altijd de kop van het gekozen filament (kleurbol,
  naam, ID) met de tabbladen **Instellingen** · **Voorraad** · **Notities** (Notities alleen als er
  notities of een foto zijn). Het wiel blijft zo volledig in beeld.
  - **Openen:** tik op de kop of een tabblad, of sleep omhoog. Kiezen via zoeken (Enter of een resultaat),
    scannen, het voorraadoverzicht, kleur zoeken of statistieken opent het blad vanzelf (een gescande
    spool op het tabblad Voorraad).
  - **Sluiten:** sleep omlaag, tik op de kop of naast het blad, druk op Escape of de terugknop van Android.
  - Draaien aan het wiel laat het blad dicht; de kop volgt het wiel.
  - Het laatst gekozen tabblad blijft onthouden zolang de app open is. Een oranje stip bij Voorraad
    betekent: bijna op, op of drogen nodig.
- **Meer:** Vandaag, Printadvies, Bestellijst, Nieuw filament, Kleur zoeken (als Scan in de balk staat), Statistieken, Logboek,
  Import/export, thema (Auto/Licht/Donker), App installeren of Bijwerken, Uitloggen en de versie.
- **Installeren als app:**
  - Android/Chrome/Edge: **Meer → App installeren** (op de computer: knop **Installeren** bovenin).
  - iPhone/iPad: Safari → **Deel** → **Zet op beginscherm**.
  - De app opent dan zonder adresbalk, met een eigen icoon.
  - Lang drukken op het icoon geeft snelkoppelingen: Vandaag, Voorraad, Kleur zoeken, Tag scannen, Nieuw filament.
- **Offline:** de app bewaart de laatst geladen pagina en gegevens. Zonder verbinding zie je die, met
  een gele balk "Offline". Wijzigen kan dan niet; je krijgt de melding "Geen verbinding: wijziging
  niet opgeslagen".
- **Updates:** na een nieuwe image laadt de app de nieuwe versie zelf. Staat de app al open, dan krijg
  je een melding en kun je via **Meer → Bijwerken** (of de knop bovenin) direct verversen.
- **Voorwaarde: https.** Installeren en offline werken (service worker) kan alleen via een veilige
  verbinding: je cloudflared-adres, of `localhost`. Via `http://192.168.x.x` werkt alles behalve
  installeren en offline. Hetzelfde geldt voor scannen met de telefoon (Web NFC).
- **Uitloggen** wist de offline-kopie op dat toestel.

## Voorraad

Per filament houd je één of meer spools bij. Het restant bepaal je met een keukenweegschaal.

1. **+ Spool** op de kaart: netto gewicht (van het etiket, meestal 1000 g) en het **gewicht van de lege
   spool**. Dat laatste vult de app voortaan in bij hetzelfde merk.
2. **Gewogen**: zet de spool op de weegschaal en vul het getal in. Restant = weegschaal − lege spool.
3. **− Verbruik** (optioneel): trek tussendoor het gewicht van een print af (uit de slicer). De volgende
   keer wegen corrigeert afwijkingen.

| Status | Betekenis |
|---|---|
| dicht | nog in de verpakking; restant = netto gewicht |
| open | aangebroken; wordt automatisch gezet bij wegen of verbruik |
| op | restant 0; telt niet meer mee, blijft als historie onder "lege spools" |

- **Kaart**: per spool restant, percentage, balkje (oranje = bijna op), datum gewogen/geopend/gedroogd.
  Knoppen: **Gewogen** en **Verbruik**, plus **Gedroogd** zodra de droogtermijn voorbij is. De rest
  zit in **⋯**: *In printer zetten* / *Uit printer halen*, *Gedroogd (vandaag)* en *Spool wijzigen*
  (ook met het toetsenbord: pijltjes, Enter, Escape).
- **Wiel**: filament waarvan alle spools op zijn, wordt gedimd. Een **oranje rand** langs de buitenkant
  van een kleur = bijna op; een **blauwe stip** = een open spool moet drogen. De legenda onder het wiel
  legt ze uit zodra ze voorkomen. Het keuzemenu naast Ringen/Filter toont
  *Alle filamenten*, *Op voorraad* of *Bijna op of op* (wordt onthouden; alleen zichtbaar zodra je
  voorraad bijhoudt).
- **▤ Voorraad** (topbalk): lijst van alle bijgehouden filamenten, op en bijna op bovenaan. Klik om te
  openen; **Lijst als CSV** geeft een boodschappenlijst voor Excel.
- Filamenten zonder spools tellen als "niet bijgehouden": niet gedimd, niet in de lijst.
- **Voorspelling**: na minstens twee keer verbruik (samen 20 g of meer) staat op de kaart *Op over ~5
  weken · ~70 g per week*. Gerekend met het verbruik van de laatste 90 dagen, verdeeld over de dagen
  sinds het eerste verbruik in die periode (minstens 14). Is een filament bij dat tempo binnen twee weken
  op, dan staat het bij **Vandaag** al als *binnenkort op*, ook als het nog niet onder de grens "bijna op" zit.
- Verwijderen van een spool of filament kun je 7 seconden lang **ongedaan maken** via de melding onderin.

### Vandaag
Knop **Vandaag** in de topbalk (telefoon: **Meer → Vandaag**, of lang drukken op het app-icoon). Eén
scherm met:
- **kerncijfers van vandaag**: aantal prints, verbruikte grammen en kosten (in de tijd van je toestel);
- **In de printer**: welke spool in welke printer en slot zit, met restant;
- **Moet drogen**: spools over hun droogtermijn, met knop **Gedroogd**;
- **Bijna op of op**: lege eerst, dan minst over (gearchiveerde filamenten niet);
- **Laatste verbruik**: prints, handmatig verbruik en weegverschillen van de laatste 48 uur.

Bovenaan staan de **Prints** uit de slicer (gepland en bezig), zie [Prints uit de slicer](#prints-uit-de-slicer).
Tik op een regel om dat filament te openen. Komt er een print binnen terwijl het scherm openstaat,
dan ververst het meteen. API: `GET /api/today`.

### Prijs en kosten

Bij een spool kun je de **prijs** (wat je voor de hele spool betaalde, bv. `19,99` of `€ 1.234,50`) en de
**winkel** invullen. Een nieuwe spool van hetzelfde filament krijgt prijs, winkel en netto gewicht van
de vorige voorgevuld; winkels worden als keuzelijst aangeboden.

- Per spool: prijs, €/kg (als de spool geen 1000 g is) en winkel; in de kop de waarde van het restant.
- **Verbruik**: het dialoogvenster en de melding tonen de kosten (prijs × gram / netto gewicht). Ook een
  print die Home Assistant doorgeeft meldt de kosten. Elke verbruiksregel bewaart zijn kosten
  (`usage.cost`), voor de statistieken.
- **Voorraad**-overzicht: tegel *voorraadwaarde* (restant × prijs per gram, alleen spools met prijs).
- **Lijst als CSV**: extra kolommen `waarde_eur`, `laatste_prijs_eur`, `prijs_per_kg_eur`, `winkel`
  (laatst toegevoegde spool met prijs). Bedragen met een punt als decimaalteken.
- JSON-back-up: `price` en `shop` per spool. Een oudere back-up zonder die velden laat bestaande prijzen
  staan.

### Bestellijst
Wat je moet bijkopen, op één plek. Openen via **Vandaag** (knop onder *Bijna op of op*), het
**Voorraad**-overzicht (knop **Bestellijst**) of op de telefoon **Meer → Bestellijst**.
- **Automatisch** op de lijst: filamenten die op zijn, onder de grens "bijna op" zitten of bij dit
  verbruikstempo binnen twee weken op zijn (dezelfde regels als *Bijna op of op* bij Vandaag).
- **Zelf toevoegen**: filamentkaart → Voorraad → winkelwagentje. Zo'n regel heeft een kruisje om hem weer
  weg te halen.
- Per regel: status en restant, **Vorige keer** (prijs, winkel en datum van de laatst toegevoegde spool
  met prijs) en **Goedkoopst** (laagste €/kg ooit betaald, alleen als dat goedkoper was dan de vorige keer).
- **Afvinken** = besteld: de regel schuift naar *Besteld*. Voeg je daarna een nieuwe spool van dat
  filament toe, dan verdwijnt hij vanzelf van de lijst. Dat geldt ook voor regels die je zelf toevoegde.
- **Kopiëren** zet de nog te bestellen regels als tekst op het klembord, gegroepeerd per winkel;
  **Delen** (telefoon/Android-app) opent het deelmenu (WhatsApp, mail, notities). De tekst volgt de taalkeuze.
- Tik op een regel om het filament te openen.
API: `GET /api/shopping`, `GET /api/shopping.txt?lang=nl|en`, `PUT /api/shopping/{id}`
met `{"manual": true|false}` en/of `{"ordered": true|false}`. Tabel `shopping` (migratie 011), ook in back-ups.

### Statistieken

**Voorraad → Statistieken**. Periode: 3, 6 of 12 maanden, of alles (wordt onthouden).

- Tegels: verbruikt, kosten (met het deel van het verbruik waarvan de prijs bekend is), aantal door
  Home Assistant gemelde prints, gemiddeld per maand.
- **Verbruik per maand**: kolommen; aanwijzen/focus toont gram, kosten en prints. **Als tabel** geeft
  dezelfde cijfers als tabel.
- **Per materiaal**: balken in gram.
- **Per filament** (top 15): verbruik, kosten, tempo per week, restant en **op over** (restant ÷
  tempo). Met minder dan 2 weken gegevens is dat een ruwe schatting (*). Klik om het filament te openen.

Bron is alle verbruik: prints via Home Assistant, **− Verbruik** en het verschil bij **Gewogen**. Een
filament verwijderen haalt ook zijn verbruik weg; archiveren niet.

API: `GET /api/stats?months=12` (1–120 of `all`).

## Drogen

Een open spool neemt vocht op. De app telt per open spool de dagen sinds **openen** of de laatste
keer **drogen** (de laatste van de twee) en waarschuwt als de termijn voor het materiaal voorbij is:

| Materiaal | Termijn |
|---|---|
| PA/nylon, PA-CF, PVA | 7 dagen |
| TPU, PC | 14 dagen |
| PETG, PETG-CF, PET | 30 dagen |
| ASA, ABS, HIPS | 45 dagen |
| PLA-CF | 60 dagen |
| PLA (ook silk, PLA+) | 90 dagen |

Het materiaal wordt herkend zoals bij de slicerprofielen ("PA12-CF" → PA-CF). Dichte en lege spools
tellen niet mee. Aanpassen met `DRY_DAYS`, bv. `DRY_DAYS=PETG=21,PLA=0`.

- Op de spool: een blauwe melding met het aantal dagen en de droogtemperatuur/-duur van het filament,
  en de knop **Gedroogd** (zet *gedroogd* op vandaag; de teller begint opnieuw). Bij spools die nog
  binnen de termijn zitten staat *Gedroogd (vandaag)* in het **⋯**-menu van de spool.
- In het wiel: blauwe stip op de kleur.
- Op de kaart: badge **moet drogen** bij Voorraad.
- Wielfilter **Moet drogen**: alleen filamenten met zo'n spool.
- **Voorraad**-overzicht: teller en lijst *Moet drogen* (langst over de termijn eerst), met
  **Gedroogd** per spool.

API: `GET /api/drying`, `POST /api/spools/{id}/dried` (optioneel `{"date": "2026-12-01"}`). Elke spool
heeft `dry: {since, days, limit, due}`, elk filament `stock.dry` (aantal spools dat moet drogen).

## Kleur zoeken

**Kleur** in de kopbalk: kies een kleur met de kleurkiezer, typ een hexcode, gebruik de **Pipet**
(Chrome/Edge op de computer: overal op het scherm) of **Uit foto** (camera of afbeelding; tik op de
plek). Je ziet de 6 filamenten die er het dichtst bij liggen, met het kleurverschil zoals het oog het
ziet (CIEDE2000): *vrijwel gelijk* (ΔE < 2), *dichtbij* (< 5), *verwant* (< 10). Multicolor-filamenten
tellen met hun dichtstbijzijnde kleur. Optioneel alleen filamenten op voorraad. Klik op een resultaat
en het wiel draait ernaartoe.

API: `GET /api/match?hex=%23C62828&limit=5&in_stock=true`.

## Printadvies

**Advies** in de kopbalk (op de telefoon **Meer → Printadvies**, of vanuit **Kleur zoeken** met
*Printadvies met deze kleur*): welk filament uit je voorraad past bij wat je gaat printen.

- **Waarvoor is de print?** Buiten / in de zon, warm (auto, motor, lamp), water / vaatwasser, contact
  met voedsel, flexibel, sterk / functioneel, lamp / lichtkap, decoratie, speelgoed, miniatuur,
  prototype, of *maakt niet uit*. Per toepassing krijgt elk materiaal een score (bv. buiten: ASA het
  best, PETG/ABS/PC redelijk, PLA ongeschikt) en een voorkeur voor de kleur (licht voor buiten en
  warmte, doorschijnend voor lampen, grijs voor miniaturen, fel voor speelgoed). Ongeschikte filamenten
  staan apart onder *Niet geschikt*, met de reden.
- **Bij een kleur laten passen** (de kleur van een ander voorwerp: kleurkiezer, hex, Pipet of foto):
  *zelfde kleur*, *harmonie* (verwante tinten, ±30°), *complementair* (tegenovergesteld), *contrast*
  (licht tegen donker) of *neutrale kleur erbij*. De doelkleuren staan als stippen boven de lijst.
- **Gewicht** (optioneel): filamenten met te weinig restant krijgen een waarschuwing en zakken. Standaard
  alleen filamenten op voorraad; vink *ook lege filamenten* aan om alles te zien.
- Elk resultaat heeft een score (0–100) en *past goed* / *redelijk* / *matig*, met de redenen en
  waarschuwingen. Klik op een resultaat en het wiel draait ernaartoe.

**Printer** (Instellingen → Printer): naam, maximale nozzle- en bedtemperatuur en of hij een behuizing
heeft. Werkt voor elk merk; vul de waarden van jouw printer in (handleiding of specificaties). Een
filament dat heter moet dan je printer kan, valt af. Zonder behuizing krijgen ABS, ASA, PC en PA een
lagere score en een waarschuwing over kromtrekken; filament met koolstof- of glasvezel een waarschuwing
voor een geharde nozzle. Heeft een filament geen eigen temperaturen, dan gelden de gangbare waarden
voor het materiaal.

Voedselcontact is een richtlijn: geprinte voorwerpen hebben groeven waarin bacteriën blijven zitten,
en niet elk filament of elke nozzle is voedselveilig. Controleer het bij de fabrikant.

API: `GET /api/advice/options`, `POST /api/advice` (`{"purpose": "buiten", "color_hex": "#607D8B",
"relation": "contrast", "grams": 250, "in_stock": true, "limit": 8}`, alles optioneel).

## Kalibratie per nozzle

Flow en pressure advance verschillen per nozzle. De waarden op het filament gelden voor de
standaardnozzle (`DEFAULT_NOZZLE`, standaard 0.4). Op de kaart staat de rij **Nozzle**: **+** voegt
een andere nozzle toe (0.6, 0.2, "0.4 HF", …) met alleen de waarden die daarvoor anders zijn; lege
velden nemen de standaard over (je ziet die als grijs voorbeeld).

De gekozen nozzle geldt voor alle filamenten en wordt per browser onthouden. Tegels tonen de waarden
voor die nozzle, met eronder welke eigen waarden het zijn. Heeft een filament nog geen waarden voor de
gekozen nozzle, dan zie je de standaardwaarden met een melding. Slicerprofielen volgen de keuze: het
profiel heet dan `F012 … 0.6`. Varianten gaan mee in de JSON-back-up (`variants`).

## Geschiedenis en logboek

Elke wijziging aan een filament wordt vastgelegd: wie (gebruikersnaam, of *thuisnetwerk* zonder
login), wanneer, en per veld de oude en nieuwe waarde. Ook aanmaken, verwijderen, imports, nozzle-
varianten en hernoemen (ander F-nummer) komen erin.

- **Geschiedenis** (knop op de kaart): wijzigingen aan dat filament, nieuwste eerst. Bij wijzigingen
  aan kalibratiewaarden (temperaturen, flow, pressure advance, retractie, max volumetric speed,
  drogen, kalibratiedatum) staat **Terugzetten**: dat zet alleen die waarden terug naar vóór de
  wijziging, voor het basisfilament of voor de betreffende nozzle. Het terugzetten zelf komt ook in de
  geschiedenis, dus het is weer ongedaan te maken.
- **Import/export → Logboek**: alle wijzigingen over alle filamenten, per 100 te laden; klik een
  filament om het wiel ernaartoe te draaien.

Na het verwijderen van een filament blijft de regel in het logboek staan (zonder koppeling).

API: `GET /api/history?limit=100&before_id=…`, `GET /api/filaments/F012/history`,
`POST /api/history/{id}/restore`.

## Printer en automatisch verbruik

Zet een spool **in de printer** (spool → **⋯** → **In printer zetten**, met slotnummer bij een AMS/ACE). Na een
print kan Home Assistant het gewicht naar `POST /api/usage` sturen; de app trekt het af van die
spool, een open app toont direct een melding en het nieuwe restant. Een lege spool gaat vanzelf uit de
printer. Uitleg en voorbeeld-automatisering: [`docs/home-assistant.md`](docs/home-assistant.md).

```bash
curl -X POST http://<server>:8090/api/usage -H 'Content-Type: application/json' \
  -d '{"printer": "X1C", "slot": 2, "grams": 23.4, "job": "houder.gcode"}'
```

In plaats van printer/slot kan ook `"uid"` (een spool- of filamenttag). Alle verbruik (print,
handmatig, verschil bij wegen) komt in een verbruikslog.

## Prints uit de slicer

Na het slicen stuurt een klein **nabewerkingsscript** naar de app wat je gaat printen: bestandsnaam,
printer, geschatte tijd en per filamentslot het profiel en het gewicht. Dat wordt een **geplande print**
bij **Vandaag**. Is de print klaar, dan boekt de app per filament het gewicht af. Dat gebeurt automatisch
via Home Assistant of met de knop **Klaar**. Werkt met **OrcaSlicer** en **Anycubic Slicer Next** (en andere
Orca-varianten). De G-code wordt alleen gelezen, nooit veranderd.

**Zonder script:** **Vandaag → Print uit bestand…** (telefoon: **Meer → Print uit bestand**) leest een
G-codebestand of een **gesliced 3MF** (Bambu Studio / OrcaSlicer, `.gcode.3mf`; bij meerdere platen kies je
de plaat) en maakt dezelfde geplande print. In de Android-app kun je het bestand ook vanuit een andere app
**delen** met Filament-wiel (of ermee openen). Een niet-gesliced 3MF of STL geeft een duidelijke melding.

**Koppeling filament ↔ profiel:** het filamentprofiel in de slicer begint met het sample-ID (`F012 eSun
PETG Zwart`, zoals de [profielen uit de app](#slicerprofielen)) of heet precies zoals het veld
*Slicerprofiel* van een filament (hoofdletterongevoelig; een nozzle-achtervoegsel als ` 0.6` mag).
Lukt de koppeling niet, dan vraagt de printkaart je het filament te kiezen.

### Script installeren
1. **Import/export → Slicer-koppeling**: vul de printernaam in zoals in de app (bv. `Printer 1`), download
   het script en zet het in een vaste map, bv. `Documenten\Filament-wiel`.
   - `filament_wiel_job.py` heeft Python 3 nodig (alleen standaardbibliotheek).
   - `filament_wiel_job.ps1` werkt met de PowerShell van Windows zelf.
   - Het adres van de app, de printer en eventueel `SCANNER_TOKEN` staan al in het script.
2. In de slicer: **Proces → Overig → Nabewerkingsscripts** (Expert-modus aanzetten als je het niet ziet).
   Vul in:
   ```
   "C:\Program Files\Python312\python.exe" "C:\Users\jij\Documents\Filament-wiel\filament_wiel_job.py"
   ```
   of
   ```
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\jij\Documents\Filament-wiel\filament_wiel_job.ps1"
   ```
   De slicer zet het pad naar de G-code er zelf achter. Sla het procesprofiel op.
3. Slice en **exporteer** of **stuur** de G-code. In het slicerlog staat bijvoorbeeld
   `Filament-wiel: print 'houder' gepland: F001 24.6 g, F002 3.2 g`. Is de app niet bereikbaar, dan meldt
   het script dat en gaat de slicer gewoon door.

Opnieuw slicen van hetzelfde bestand vervangt de geplande print. Of Anycubic Slicer Next de scripts ook
draait bij **rechtstreeks printen via de Anycubic-cloud** is niet getest; bij exporteren en bij versturen
via het netwerk draaien ze wel (standaard Orca-gedrag).

### Afboeken
- **Vandaag → Prints**: **Gestart**, **Klaar** (volledig gewicht), **Afgebroken…** (percentage: 40 %
  boekt 40 % van het geplande gewicht af; 0 % = geannuleerd zonder afboeken) of verwijderen.
- **Home Assistant**: `POST /api/jobs/start` bij het begin en `POST /api/jobs/finish` bij het einde,
  met `{"printer": "Printer 1"}` en eventueel `"fraction"` (0–1). De app kiest eerst de lopende print van die
  printer, anders de nieuwste geplande. Voorbeeld-YAML staat in de app (Import/export → Slicer-koppeling →
  Home Assistant) en in [`docs/home-assistant.md`](docs/home-assistant.md#geplande-prints-uit-de-slicer).

Per filament gaat het gewicht van een spool in die printer af, anders van een spool van dat filament in een
andere printer, anders van een open spool. Geen spool met voorraad of geen filament gekozen: de app meldt
het en boekt niets af voor dat slot.

> **Niet combineren met `/api/usage`** voor dezelfde print, anders wordt dubbel afgeboekt. Gebruik
> `/api/jobs/finish` als je met de slicer-koppeling werkt.

API: `POST /api/jobs` (`lines` uit de G-code of handmatig `filaments: [{filament_id, grams}]`),
`GET /api/jobs?status=planned|printing|done|cancelled`, `GET /api/jobs/{id}`,
`PUT /api/jobs/{id}/filaments/{slot}` (`{"filament_id": "F012"}`), `DELETE /api/jobs/{id}`,
`POST /api/jobs/start`, `POST /api/jobs/finish`, `POST /api/jobs/{id}/start`, `POST /api/jobs/{id}/finish`,
`GET /api/slicer/script.py|ps1?url=…&printer=…`. Van buitenaf met header `X-Scanner-Token`.

```bash
curl -X POST http://<server>:8090/api/jobs/finish -H 'Content-Type: application/json' \
  -d '{"printer": "Printer 1", "fraction": 1}'
```

## Slicerprofielen

De app maakt filamentprofielen voor **OrcaSlicer**, **Bambu Studio** en **Anycubic Slicer Next** met je
gekalibreerde waarden: nozzle (eerste laag / overige), bed (alle plaattypen), flow ratio, pressure
advance, retractielengte en -snelheid, max volumetric speed, merk, type en kleur. Velden die je niet
hebt ingevuld komen uit het algemene profiel van de slicer (`Generic PETG @System` in Orca,
`Generic PETG` in Bambu/Anycubic); het type wordt afgeleid uit het materiaal (PLA silk, PETG-CF, …).
De profielnaam is de naam uit het veld "Slicerprofiel", zodat hij overeenkomt met wat je kopieert.

- **Eén filament:** downloadknop naast **Kopieer** op de kaart.
- **Alles:** **Import/export → Slicerprofielen**, kies de slicer, **Alle profielen (zip)**
  (gearchiveerde filamenten tellen niet mee). Pak de zip uit.
- **In de slicer:** *Bestand → Importeren → Configuraties importeren* en kies de JSON-bestanden.
  De profielen zijn voor alle printers zichtbaar.

API: `GET /api/filaments/F012/profile.json?slicer=orca|bambu|anycubic`, `GET /api/profiles.zip?slicer=…`.

## QR-labels

Stickers met per sample een QR-code, het ID, merk, type en kleur (optioneel een kleurbolletje en de
temperaturen). Scannen met de gewone camera-app van je telefoon opent dat filament in de app.

In de Android-app zonder server (gegevens op de telefoon) bevat de QR-code `filamentwiel://f/F012`.
Scan die in de app met **Meer → QR-code scannen** (scanner van Google Play-services, geen camerarechten
nodig); camera-apps die zo'n link herkennen openen de app direct. Heb je een openbaar adres, vul dat dan in
bij **Instellingen → Adres in de QR-code**: dan werkt scannen ook met elke camera. QR-codes van de server
(`https://…/f/F012`) scant de app ook.

- **Alle labels:** **Import/export → QR-labels → Labels printen** (telefoon: **Meer → QR-labels printen**).
- **Eén label:** de QR-knop op de filamentkaart.

Op de labelpagina kies je:

| Instelling | Mogelijkheden |
|---|---|
| Formaat | A4-stickervel met 24 (70 × 37 mm, bv. Avery 3474), 14 (99,1 × 38,1 mm, bv. Avery L7163) of 40 (48,5 × 25,4 mm, bv. Avery 3657) per vel, of een **labelprinter** met eigen breedte en hoogte (één label per pagina) |
| Begin bij label | voor een deels gebruikt vel: de eerste labels worden overgeslagen |
| Welke | alle filamenten, alleen met voorraad, of zelf aangevinkt; per materiaal te filteren; gearchiveerde optioneel |
| Adres in de QR-code | standaard `PUBLIC_URL`, anders het adres waarmee je de app nu opent |

De pagina onthoudt je keuzes. **Afdrukken** opent het printvenster van de browser: kies **100 % /
werkelijke grootte**, marges **geen** en zet kop- en voetteksten uit. Druk eerst één vel op gewoon papier
af en leg het tegen het stickervel om te controleren of het past.

**Welk adres?** Een thuisnetwerkadres (`http://192.168.…`) werkt alleen thuis; de pagina waarschuwt
daarvoor. Gebruik je cloudflared-adres om ook onderweg te scannen (van buitenaf eerst inloggen). Zet het
vast met `PUBLIC_URL=https://filament.jouwdomein.nl` in de stack, of vul het één keer in op de labelpagina.

Pagina: `GET /labels?format=a4-24|a4-14|a4-40|roll&which=all|stock|selected&id=F012&material=PLA&start=1&w=62&h=29&temps=1&color=1&base=https://…`.

## RFID/NFC-tags

Scan een tag en de app toont direct het juiste filament: het wiel draait ernaartoe. Een tag hoort
bij een **filament** (sticker op het sample) of bij een **spool**; een spooltag opent het filament
van die spool en laat de spool in de voorraad oplichten.

**Koppelen:** op de kaart staat **NFC-tags → Tag koppelen**. Scan de tag (telefoon of lezer) of typ
het ID, kies sample of spool, **Koppelen**. Een onbekende tag scannen opent hetzelfde venster. Een
tag die al gekoppeld is verhuist naar de nieuwe plek. Ontkoppelen met het kruisje bij de tag.

Drie manieren om te scannen:

| | Werkt op | Hoe |
|---|---|---|
| **Telefoon** | Android + Chrome | knop **Scan** in de kopbalk (verschijnt alleen waar Web NFC bestaat); tag tegen de achterkant |
| **Android-app** | Android | elke tag die je tegen de telefoon houdt, ook zonder op Scan te tikken; leest ook Bambu-spooltags als de telefoon MIFARE Classic ondersteunt (zie [mobile/README.md](mobile/README.md)) |
| **Link op de tag** | elke telefoon, ook iPhone | vink bij koppelen **Link op de tag schrijven** aan (Android); de tag bevat dan `https://<jouw-adres>/t/<id>` en opent het filament |
| **Losse lezer** | elke open browser | ESP32 + PN532 die `POST /api/scan` doet; open browsers springen live mee (Server-Sent Events, `/api/events`) |

**Welke tags?** NTAG213/215-stickers (13,56 MHz) werken overal en zijn beschrijfbaar. De tags in
Bambu-spools (MIFARE Classic, versleuteld) leest de losse lezer volledig (zie hieronder); een telefoon
ziet hooguit het ID, en er kan geen link op.

### Bambu Lab-spools

De losse lezer leest van een Bambu-spooltag ook de inhoud: materiaal (bv. *PLA Matte*), kleur (ook de
tweede kleur van tweekleurige spools), netto gewicht, diameter, nozzlebereik, bedtemperatuur,
droogtemperatuur/-duur en productiedatum. De sectorsleutels leidt de lezer zelf af uit het tag-ID
(HKDF-SHA256 met de sleutel die de [Bambu Research Group](https://github.com/Bambu-Research-Group/RFID-Tag-Guide)
publiceerde). Alleen lezen: de tags zijn door Bambu ondertekend en worden niet beschreven.

Een onbekende Bambu-tag opent het koppelvenster met:
- een kaart met de gegevens van de tag;
- **Lijkt op**: tot 3 bestaande filamenten van hetzelfde type met de dichtstbijzijnde kleur (Bambu
  Lab eerst); klik om te kiezen;
- **Nieuwe spool toevoegen** (standaard aan): maakt een dichte spool met het gewicht van de tag en
  koppelt de tag aan die spool;
- **Nieuw filament**: opent het formulier voorgevuld (merk Bambu Lab, materiaal, afwerking, kleur,
  nozzle = midden van het bereik, bed, drogen; het bereik en de Bambu-code in de notities). Na opslaan
  komen er een spool en de tag bij.

Elke Bambu-spool heeft twee tags (één per zijkant) met hetzelfde *tray-ID*. Na het koppelen van de ene
wordt de andere bij de eerste scan automatisch herkend en gekoppeld.

Beperkingen: alleen via de ESP32-lezer (Web NFC op Android kan geen beveiligde MIFARE-sectoren lezen).
Niet getest met echte Bambu-spools of de echte lezer; de indeling komt uit de openbare documentatie.
Het tray-ID gaat niet mee in de JSON-back-up (de tags zelf wel).

**Losse lezer bouwen:** zie [`docs/esp32/filament-scanner.ino`](docs/esp32/filament-scanner.ino)
(ESP32 + PN532 via I2C, met bedrading). Vul wifi en het adres van de app in en upload met de Arduino
IDE. Vanuit het thuisnetwerk is geen login of token nodig. Stuurt de lezer via internet, stel dan
`SCANNER_TOKEN` in en zet dezelfde waarde in de sketch.

Zelf testen zonder lezer (vanuit het thuisnetwerk):

```bash
curl -X POST http://<server>:8090/api/scan -H 'Content-Type: application/json' -d '{"uid":"04:A2:1B:7C"}'
```

Met Bambu-gegevens: voeg `"blocks": {"2": "<32 hex>", "4": "…", "5": "…", …}` toe (blokken 1, 2, 4, 5,
6, 8, 9, 10, 12, 13, 14, 16, 17 als hex, 16 bytes per blok).

**Back-up:** tags gaan mee in de JSON-export (`tags` per filament en per spool) en worden bij een
import teruggezet; een tag die in het bestand ergens anders hoort, verhuist. Een oudere back-up zonder
tags laat de bestaande tags staan. De CSV-export bevat geen tags.

## Import en export

**⇅ Import/export** in de app, of via de API.

- **Export JSON**: volledige back-up van alle filamenten, inclusief voorraad (`spools` per filament).
- **Export CSV**: voor Excel (UTF-8 met BOM), zonder voorraad.
- **Foto's** zitten niet in de export; neem `/data/photos` mee in je back-up.
- **Import CSV/JSON**: eerst een overzicht per regel (nieuw / gewijzigd met oud → nieuw / ongewijzigd /
  fout), daarna pas opslaan. Foute regels worden overgeslagen.
- **Ontbrekende kolommen blijven ongemoeid.** Een CSV met alleen `id;flow_ratio;pressure_advance` werkt
  alleen die waarden bij.
- **Voorraad importeren** kan alleen met JSON. Staat `spools` bij een filament, dan vervangt die lijst de
  huidige spools; ontbreekt de sleutel, dan blijft de voorraad ongemoeid.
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

De app maakt zelf back-ups: een zip met de complete database (filamenten, kalibratie per nozzle, spools,
tags, verbruik, prijzen, logboek, prints) en alle foto's, plus een `manifest.json` met versie en aantallen.

- **Automatisch** elke dag om `BACKUP_HOUR` (standaard 03:00, tijdzone uit `TZ`), alleen als er sinds de
  vorige back-up iets veranderd is. Stond de server uit, dan volgt een minuut na het opstarten een
  inhaalronde. De laatste `BACKUP_KEEP` (14) automatische back-ups blijven bewaard.
- **Handmatig:** **Import/export → Back-up → Nu back-up maken**. Blijft staan tot je hem verwijdert.
- **Veiligheidskopie** vóór elke import en vóór elk terugzetten (de laatste 5 van elk blijven).
- **Downloaden** kan per back-up in dezelfde lijst, bv. om er af en toe een op je pc of in de cloud te zetten.
- **Mislukt** de automatische back-up (schijf vol, map niet schrijfbaar) of liep hij meer dan twee dagen
  niet, dan staat er een waarschuwing bovenaan **Vandaag** en bij Import/export.

**Op een andere schijf.** Standaard staan de back-ups in `/data/backups`, op dezelfde schijf als de data;
de app waarschuwt daarvoor. Gaat die schijf kapot, dan ben je beide kwijt. Koppel daarom een map op een
andere schijf of NAS en zet `BACKUP_DIR`:

```yaml
    volumes:
      - /mnt/internemedia/filament-wiel:/data
      - /mnt/andere-schijf/filament-wiel-backups:/backups
    environment:
      - BACKUP_DIR=/backups
```

**Terugzetten:** **Import/export → Back-up**, bij een back-up **Terugzetten**, of **Terugzetten uit bestand…**
voor een gedownloade zip. Alles wordt vervangen door de inhoud van de back-up; de huidige toestand wordt
eerst als veiligheidskopie bewaard, dus terugzetten is zelf ook terug te draaien. Open vensters op
andere apparaten laden vanzelf opnieuw. Een back-up uit een oudere versie wordt na het terugzetten
bijgewerkt naar het huidige schema; een back-up uit een nieuwere versie wordt geweigerd (werk de app eerst bij).

**Android-app zonder server:** de back-ups staan in de app. Kies bij **Instellingen → Back-up → Ook naar
een map kopiëren** een map (bv. een map die Google Drive, Nextcloud of Syncthing synchroniseert, of een
SD-kaart). Nieuwe back-ups worden er elk kwartier heen gekopieerd (en meteen na het kiezen, of met
**Nu kopiëren**); automatische back-ups die in de app zijn opgeruimd, verdwijnen ook uit de map.
Handmatige back-ups en andere bestanden in die map blijven staan. Terugzetten: **Terugzetten uit
bestand…** en de zip uit die map kiezen.

Een zip is ook zonder de app bruikbaar: `filaments.db` is een gewone SQLite-database en `photos/` de foto's.
Met de hand terugzetten: container stoppen, beide in de datamap zetten, container starten.

De **JSON/CSV-export** is bedoeld om te bewerken of uit te wisselen en bevat geen foto's, verbruik of
logboek; gebruik voor een back-up de zip.

API: `GET /api/backups`, `POST /api/backups`, `GET /api/backups/{naam}`, `DELETE /api/backups/{naam}`,
`POST /api/backups/{naam}/restore`, `POST /api/backups/restore` (multipart `file`).

## Android-app

Een eigen app voor Android staat in [`mobile/`](mobile/README.md): de webapp in een app-venster, met
NFC (ook Bambu-spooltags), afdrukken en een verbindscherm dat thuis het lokale adres en onderweg het
externe adres gebruikt, plus een widget (print die loopt, bijna-op, scanknop), snelkoppelingen bij het
app-icoon en meldingen (print, voorraad, back-up). De APK staat na elke wijziging bij de release **android-latest** op GitHub.

### Pc, tablet en telefoon: één database

De server is de ene database. Pc en tablet openen de webapp in de browser en werken dus altijd op
dezelfde gegevens; wat je op het ene apparaat wijzigt, zie je op het andere meteen (live bijgewerkt).

De Android-app met een eigen server houdt daarnaast een **kopie op de telefoon** bij, zodat de app ook
werkt zonder verbinding (in de garage, onderweg zonder het externe adres):

- **Met verbinding** werkt de app rechtstreeks op de server. Op de achtergrond ververst hij de kopie
  (bij het openen, hoogstens elke 5 minuten, en elk kwartier samen met widget en meldingen).
- **Zonder verbinding** schakelt de app over op de kopie. Een gele balk meldt *Offline: kopie van …* en
  hoeveel wijzigingen er wachten. Elke wijziging komt in een wachtrij op de telefoon.
- **Weer verbonden** (elke 30 seconden geprobeerd, of **Opnieuw verbinden** in de balk): eerst gaan de
  wachtende wijzigingen in dezelfde volgorde naar de server, daarna haalt de app een verse kopie op en
  schakelt hij terug naar de server.

Wat je moet weten:

- **Nummers:** maak je offline een nieuw filament (bv. F016) terwijl op de pc ook een F016 is gemaakt, dan
  krijgt dat van de telefoon het volgende vrije nummer (F017). De app meldt dat, zodat je het sample kunt
  aanpassen. Spools en printopdrachten worden net zo omgezet; latere wijzigingen gaan naar het juiste nummer.
- **Conflicten:** de laatste wijziging wint. Pas je hetzelfde filament offline en op de pc aan, dan geldt
  de versie die het laatst bij de server aankomt.
- **Niet gelukt:** een wijziging die de server weigert (bv. het filament is intussen op de pc verwijderd)
  wordt overgeslagen; de app toont na het synchroniseren een lijst van wat niet is doorgekomen.
- **Nooit dubbel:** elke wijziging heeft een vast nummer. Valt de verbinding weg net nadat de server hem
  heeft verwerkt, dan voert de server hem bij het opnieuw sturen niet nog eens uit.
- In de kopie kun je geen back-ups maken of terugzetten (die staan op de server). Scans van NFC-tags
  gaan niet mee naar de server (alleen de koppelingen die je maakt).
- De kopie staat los van de modus *Op deze telefoon* (zonder server): wisselen tussen die twee wist niets.
- Synchroniseren met een server vraagt server 1.26.0 of nieuwer.

API: `GET /api/sync/snapshot` (de database als SQLite-bestand, kopregel `X-Schema-Version`); wijzigingen
met kopregel `X-Op-Id` worden per nummer maar één keer uitgevoerd (antwoorden 30 dagen bewaard in
`DATA_DIR/sync-ops.db`).

## Problemen

| Probleem | Oorzaak / oplossing |
|---|---|
| Container start niet: "`/data` is niet schrijfbaar" | `sudo chown -R 1000:1000 <datamap>` of zet `PUID`/`PGID` op de eigenaar |
| Update: "pull access denied for filament-wiel" | `pull_policy: build` ontbreekt in de stack; zie *Bijwerken* |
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
| `app/spools.py` | voorraad: spools, restant, status |
| `app/colors.py` | hex → HSL, wielvolgorde |
| `app/static/` | frontend zonder build-stap: `wheel.js`, `app.js`, `form.js`, `transfer.js`, `stock.js`, `style.css` |
| `tests/` | pytest (API) en `tests/e2e/` (Playwright) |
| `app/static/fonts/`, `icons.svg` | lettertypes (Inter, Space Grotesk, JetBrains Mono; OFL) en iconen (Lucide; ISC) |
| `handsoff.md` | voortgang en keuzes per onderdeel |

API-overzicht: `http://<server>:8090/docs`.

| Methode | Pad | Doel |
|---|---|---|
| GET | `/api/filaments?material=&q=&archived=false\|true\|all&sort=id\|hue` | lijst |
| GET/PUT/DELETE | `/api/filaments/{id}` | één filament |
| POST | `/api/filaments` | toevoegen (zonder `id` → volgende vrije) |
| GET | `/api/next-id` | volgend vrij ID |
| GET/POST | `/api/filaments/{id}/spools` | spools van een filament / spool toevoegen |
| PUT/DELETE | `/api/spools/{nr}` | spool wijzigen/verwijderen |
| POST | `/api/spools/{nr}/weigh` | `{"gross": 640, "tare_weight": 180}` → restant 460 g |
| POST | `/api/spools/{nr}/use` | `{"grams": 42}` → verbruik aftrekken |
| GET | `/api/tare?brand=eSun` | laatst gebruikte gewicht lege spool voor dit merk |
| GET | `/api/stock.csv` | voorraadlijst |
| GET | `/api/shopping` | bestellijst (`.txt?lang=` als tekst per winkel) |
| GET | `/api/sync/snapshot` | databasekopie voor de offline kopie van de app |
| GET | `/api/advice/options` | toepassingen, kleurrelaties, printer |
| POST | `/api/advice` | printadvies (zie [Printadvies](#printadvies)) |
| PUT | `/api/shopping/{id}` | `{"manual": true}` / `{"ordered": true}` |
| POST/DELETE | `/api/filaments/{id}/photo` | foto uploaden/verwijderen |
| GET | `/photos/{bestand}` | foto |
| GET | `/api/export?format=json\|csv` | export |
| POST | `/api/import?dry_run=true\|false` | import (multipart `file`) |
| GET | `/f/{id}` | app met filament geselecteerd |
| GET | `/healthz` | healthcheck |
| GET/PUT | `/api/settings` | instellingen (zie Configuratie) |

### Filamentdatabase
`app/static/spoolmandb.json` is een compacte kopie van [SpoolmanDB](https://github.com/Donkie/SpoolmanDB)
(MIT-licentie, © 2024 Donkie): ruim 6.600 kleuren van 87 merken, alleen 1,75 mm. Bijwerken:

```bash
git clone --depth 1 https://github.com/Donkie/SpoolmanDB /tmp/spoolmandb
python scripts/spoolmandb.py /tmp/spoolmandb app/static/spoolmandb.json
```

De app laadt het bestand pas als je in het formulier zoekt (~70 kB gezipt) en zoekt er zelf in; er gaat
niets naar een externe dienst.
