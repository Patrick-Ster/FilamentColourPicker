# Verbruik automatisch aftrekken met Home Assistant

Na elke print stuurt Home Assistant het verbruikte gewicht naar Filament-wiel. De app trekt het af
van de spool die **in de printer** staat (op de kaart: spool → **In printer**, eventueel met slot).

## 1. Spool in de printer zetten

Open het filament, en bij de spool: **In printer**. Vul de printernaam in, precies zoals je hem
hieronder in Home Assistant gebruikt (hoofdletters maken niet uit), en bij een AMS/ACE het slot (1–4,
of 5–8 voor een tweede unit). Wissel je van spool, zet dan de nieuwe spool in de printer; de vorige
gaat er vanzelf uit. Een spool die op raakt, gaat ook vanzelf uit de printer.

## 2. `rest_command` in `configuration.yaml`

```yaml
rest_command:
  filament_verbruik:
    url: "http://192.168.1.10:8090/api/usage"   # adres van Filament-wiel in je thuisnetwerk
    method: POST
    content_type: "application/json"
    payload: >-
      {"printer": "{{ printer }}", "slot": "{{ slot | default('') }}",
       "grams": "{{ grams }}", "job": "{{ job | default('') }}"}
```

Home Assistant in hetzelfde thuisnetwerk heeft geen login of token nodig. Gaat het via internet
(cloudflared), zet dan `SCANNER_TOKEN` in de stack en voeg toe:

```yaml
    headers:
      X-Scanner-Token: !secret filament_wiel_token
```

Herstart Home Assistant (of *Ontwikkelhulpmiddelen → YAML → REST-commando's herladen*).

## 3. Automatisering

Het voorbeeld gebruikt de Bambu Lab-integratie (`ha-bambulab`). De entity-namen beginnen met de naam
van jouw printer; zoek ze op onder *Instellingen → Apparaten → je printer*. Voor andere printers
(Anycubic, Klipper/Moonraker, OctoPrint) werkt het hetzelfde: een trigger "print klaar" en een sensor
met het gewicht van de print.

```yaml
alias: Filament-wiel – verbruik na print
mode: queued
triggers:
  - trigger: state
    entity_id: sensor.x1c_print_status
    to: finish
actions:
  - action: rest_command.filament_verbruik
    data:
      printer: X1C
      slot: ""            # leeg = de enige spool in die printer
      grams: "{{ states('sensor.x1c_print_weight') }}"
      job: "{{ states('sensor.x1c_task_name') }}"
```

### Meerdere slots (AMS / ACE)

Stuur per slot een eigen aanroep met het gewicht van dat slot, als je integratie dat per slot
doorgeeft. Geeft de integratie alleen het totaal en het actieve slot, gebruik dan het slot dat
actief was:

```yaml
      slot: "{{ state_attr('sensor.x1c_active_tray', 'tray_index') | int(0) + 1 }}"
```

(Het attribuut verschilt per integratie en versie; controleer het onder *Ontwikkelhulpmiddelen → Statussen*.)

## Testen zonder te printen

*Ontwikkelhulpmiddelen → Acties*:

```yaml
action: rest_command.filament_verbruik
data:
  printer: X1C
  grams: 5
  job: test
```

De open app toont een melding "Print test: −5 g van F0xx …" en het restant zakt met 5 g.

## Antwoorden van de app

| Status | Betekenis |
|---|---|
| 200 | afgetrokken; antwoord bevat `remaining` en `empty` |
| 409 | geen spool op die plek, meerdere spools zonder slot, of spool al op |
| 422 | gewicht ontbreekt of is geen getal (bv. sensor `unavailable`) |
| 401 | van buitenaf zonder geldig `X-Scanner-Token` |

Elk verbruik komt in het verbruikslog (ook handmatig verbruik en het verschil bij een weging).

## Geplande prints uit de slicer

Werk je met de [slicer-koppeling](../README.md#prints-uit-de-slicer), dan weet de app al per filament
hoeveel gram de print kost. Home Assistant hoeft dan alleen het begin en einde door te geven; geen
gewichtsensor nodig, ook niet bij meerdere kleuren. **Gebruik dan niet ook `filament_verbruik`
hierboven voor dezelfde print**, anders wordt dubbel afgeboekt.

```yaml
rest_command:
  filament_print_start:
    url: "http://192.168.1.10:8090/api/jobs/start"
    method: post
    content_type: "application/json"
    payload: '{"printer": "Printer 1"}'
  filament_print_finish:
    url: "http://192.168.1.10:8090/api/jobs/finish"
    method: post
    content_type: "application/json"
    payload: '{"printer": "Printer 1", "fraction": {{ fraction | default(1) }}}'
```

Van buitenaf (via cloudflared) ook `headers: {X-Scanner-Token: "…"}` toevoegen, net als hierboven.

Automatisering, bijvoorbeeld met de Anycubic Cloud-integratie (HACS) of Moonraker. De entity-namen en
statuswaarden verschillen per integratie; zoek ze op onder *Ontwikkelhulpmiddelen → Statussen*:

```yaml
alias: Filament-wiel – geplande print
mode: queued
triggers:
  - trigger: state
    entity_id: sensor.mijn_printer_print_state
    to: printing
    id: start
  - trigger: state
    entity_id: sensor.mijn_printer_print_state
    to: finished
    id: klaar
  - trigger: state
    entity_id: sensor.mijn_printer_print_state
    to: cancelled
    id: afgebroken
actions:
  - choose:
      - conditions:
          - condition: trigger
            id: start
        sequence:
          - action: rest_command.filament_print_start
      - conditions:
          - condition: trigger
            id: klaar
        sequence:
          - action: rest_command.filament_print_finish
      - conditions:
          - condition: trigger
            id: afgebroken
        sequence:
          - action: rest_command.filament_print_finish
            data:
              fraction: "{{ (states('sensor.mijn_printer_print_progress') | float(0) / 100) | round(2) }}"
```

Afgebroken op 40 % boekt 40 % van het geplande gewicht af. `fraction: 0` annuleert de print zonder
afboeken. De start is optioneel: zonder start pakt `finish` de nieuwste geplande print van die printer.

Antwoorden: 200 met `used` (per filament gram, spool, restant) en `missing` (slots die niet afgeboekt
konden worden, met reden); 404 als er geen geplande print voor die printer is.
