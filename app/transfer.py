"""Import en export (spec §3.5).

Export: JSON (`{"version": 1, "exported_at": ..., "filaments": [...]}`) of CSV met dezelfde kolommen
als `seed/example.csv`. Foto's zitten er niet in (die staan in /data/photos).

Import (CSV of JSON) levert per regel een actie op:
- `new`        nieuw ID → wordt toegevoegd
- `changed`    bestaand ID met andere waarden → wordt bijgewerkt (met lijst van wijzigingen)
- `unchanged`  bestaand ID, alles gelijk → overgeslagen
- `error`      ongeldige regel → overgeslagen (met reden)

Regels:
- Kolommen die niet in het bestand staan, blijven bij bestaande filamenten ongemoeid.
  Een lege cel in een kolom die er wél is, maakt het veld leeg.
- Regels zonder ID krijgen het volgende vrije nummer.
- CSV: komma, puntkomma of tab als scheidingsteken; decimale komma's worden begrepen; UTF-8 (met of
  zonder BOM), anders Windows-1252.
- Onbekende kolommen worden genegeerd, met een melding; alleen-lezen velden uit een eigen export
  (`created_at`, `photo`, `calibrated`, `stock`) stil.
- Voorraad (`spools`) zit alleen in JSON. Staat de sleutel bij een filament, dan vervangt die lijst de
  huidige spools; ontbreekt hij, dan blijft de voorraad ongemoeid.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
from typing import Any, Optional

from pydantic import ValidationError

from .models import FilamentIn, default_profile, normalize_id
from .tags import normalize_uid
from .variants import MAX_VARIANTS, VARIANT_FIELDS, VariantImport, to_row as variant_row
from .spools import PRICE_FIELDS, SPOOL_FIELDS, SpoolImport, normalize as normalize_spool, summary as spool_summary

FIELDS = [
    "id", "brand", "material", "color_name", "color_hex", "extra_colors", "finish", "slicer_profile",
    "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
    "retraction_length", "retraction_speed", "max_volumetric_speed", "dry_temp", "dry_hours",
    "calibrated_at", "notes", "archived",
]
NUMBER_FIELDS = {
    "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
    "retraction_length", "retraction_speed", "max_volumetric_speed", "dry_temp", "dry_hours",
}
# Alleen-lezen velden uit een eigen export: stil negeren.
KNOWN_READONLY = {"photo", "calibrated", "stock", "created_at", "updated_at"}
SPOOLS_KEY = "spools"
TAGS_KEY = "tags"   # NFC-tag-ID's: op het filament (sample) en per spool
VARIANTS_KEY = "variants"  # kalibratie per nozzle
MAX_TAGS = 20
MAX_SPOOLS = 50
MAX_IMPORT_BYTES = 5 * 1024 * 1024
MAX_ROWS = 2000

FIELD_LABELS = {
    "id": "ID", "brand": "merk", "material": "materiaal", "color_name": "kleurnaam", "color_hex": "kleur",
    "extra_colors": "extra kleuren", "finish": "afwerking", "slicer_profile": "slicerprofiel",
    "nozzle_temp_first": "nozzle 1e laag", "nozzle_temp": "nozzle", "bed_temp": "bed",
    "flow_ratio": "flow ratio", "pressure_advance": "pressure advance",
    "retraction_length": "retractielengte", "retraction_speed": "retractiesnelheid",
    "max_volumetric_speed": "max volumetric speed", "dry_temp": "droogtemperatuur",
    "dry_hours": "droogduur", "calibrated_at": "kalibratiedatum", "notes": "notities",
    "archived": "gearchiveerd", "spools": "voorraad", "tags": "NFC-tags", "variants": "nozzles",
}


class ImportError_(ValueError):
    """Het bestand als geheel is onleesbaar."""


# ---------- export ----------
def _export_value(key: str, value: Any, for_csv: bool) -> Any:
    if not for_csv:
        return value
    if value is None:
        return ""
    if key == "extra_colors":
        return ";".join(value)
    if key == "archived":
        return "1" if value else "0"
    return value


def export_json(filaments: list[dict]) -> str:
    keys = FIELDS + ["photo", "created_at", "updated_at"]
    rows = []
    for f in filaments:
        row = {k: f.get(k) for k in keys}
        if SPOOLS_KEY in f:
            row[SPOOLS_KEY] = f[SPOOLS_KEY]
        if TAGS_KEY in f:
            row[TAGS_KEY] = f[TAGS_KEY]
        if f.get(VARIANTS_KEY):
            # lijst i.p.v. dict: leesbaarder en makkelijker met de hand te bewerken
            row[VARIANTS_KEY] = [{"nozzle": n, **v} for n, v in f[VARIANTS_KEY].items()]
        rows.append(row)
    doc = {
        "version": 1,
        "exported_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "filaments": rows,
    }
    return json.dumps(doc, ensure_ascii=False, indent=2)


def export_csv(filaments: list[dict]) -> str:
    buf = io.StringIO()
    # BOM zodat Excel het als UTF-8 herkent (ë, é, ³ in mm³/s).
    buf.write("﻿")
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(FIELDS)
    for f in filaments:
        w.writerow([_export_value(k, f.get(k), True) for k in FIELDS])
    return buf.getvalue()


STOCK_STATE_NL = {"empty": "op", "low": "bijna op", "ok": "op voorraad", "unknown": ""}


def _euro(v) -> str:
    return "" if v is None else f"{v:.2f}"


def stock_csv(filaments: list, prices: Optional[dict] = None) -> str:
    """Voorraadlijst (boodschappenlijst) voor Excel, met de laatste prijs en winkel per filament."""
    prices = prices or {}
    buf = io.StringIO()
    buf.write("\ufeff")
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(["id", "merk", "materiaal", "kleur", "status", "spools", "restant_g",
                "waarde_eur", "laatste_prijs_eur", "prijs_per_kg_eur", "winkel"])
    for f in filaments:
        p = prices.get(f.id, {})
        w.writerow([f.id, f.brand, f.material, f.color_name, STOCK_STATE_NL[f.stock.state], f.stock.spools, f.stock.remaining,
                    _euro(f.stock.value), _euro(p.get("price")), _euro(p.get("price_per_kg")), p.get("shop") or ""])
    return buf.getvalue()


# ---------- import: bestand lezen ----------
def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    raise ImportError_("Kan het bestand niet lezen (geen UTF-8 of Windows-tekst)")


def parse(data: bytes, filename: str = "") -> tuple[list[dict], list[str], str]:
    """Geeft (regels, kolommen, formaat). Regels zijn dicts met alleen de kolommen uit het bestand."""
    if len(data) > MAX_IMPORT_BYTES:
        raise ImportError_("Bestand is groter dan 5 MB")
    text = _decode(data).strip()
    if not text:
        raise ImportError_("Het bestand is leeg")
    is_json = filename.lower().endswith(".json") or text[0] in "[{"
    if is_json:
        try:
            doc = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ImportError_(f"Ongeldige JSON (regel {exc.lineno}): {exc.msg}") from None
        rows = doc.get("filaments") if isinstance(doc, dict) else doc
        if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
            raise ImportError_('JSON moet een lijst met filamenten zijn, of {"filaments": [...]}')
        columns = list(dict.fromkeys(k for r in rows for k in r))
        fmt = "json"
    else:
        first_line = text.splitlines()[0]
        try:
            delimiter = csv.Sniffer().sniff(first_line, delimiters=",;\t").delimiter
        except csv.Error:
            delimiter = ","
        reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
        if not reader.fieldnames:
            raise ImportError_("Geen kolomnamen gevonden in de eerste regel")
        reader.fieldnames = [(c or "").strip().lower() for c in reader.fieldnames]
        rows = []
        for r in reader:
            if None in r:  # meer cellen dan kolommen
                r.pop(None)
            if any((v or "").strip() for v in r.values()):
                rows.append(r)
        columns = reader.fieldnames
        fmt = "csv"
    if len(rows) > MAX_ROWS:
        raise ImportError_(f"Maximaal {MAX_ROWS} regels per import")
    return rows, columns, fmt


def _clean(key: str, value: Any) -> Any:
    """Waarde uit CSV/JSON omzetten naar wat FilamentIn verwacht."""
    if isinstance(value, str):
        value = value.strip()
        if value == "":
            return None
        if key in NUMBER_FIELDS and "," in value and "." not in value:
            value = value.replace(",", ".")
        if key == "archived":
            low = value.lower()
            if low in ("1", "true", "ja", "yes", "j", "y", "x"):
                return True
            if low in ("0", "false", "nee", "no", "n", ""):
                return False
        if key == "finish" and value.lower() in ("normaal", "normal", "none", "-"):
            return None
    return value


# ---------- import: plannen ----------
def _comparable(values: dict) -> dict:
    """Waarden zoals ze in de database staan, om oud en nieuw te vergelijken."""
    v = dict(values)
    if v.get("extra_colors") is not None and not isinstance(v["extra_colors"], str):
        v["extra_colors"] = json.dumps(v["extra_colors"])
    if isinstance(v.get("calibrated_at"), dt.date):
        v["calibrated_at"] = v["calibrated_at"].isoformat()
    v["archived"] = 1 if v.get("archived") else 0
    return v


def _display(key: str, value: Any) -> Any:
    if value is None:
        return None
    if key == "extra_colors" and isinstance(value, str):
        return ", ".join(json.loads(value))
    if key == "archived":
        return "ja" if value else "nee"
    return value


def _plan_tags(value: Any, where: str) -> tuple[Optional[list[str]], list[str]]:
    """Lijst met tag-ID's controleren en normaliseren (gesorteerd, zonder dubbele)."""
    if value is None:
        return [], []
    if not isinstance(value, list) or len(value) > MAX_TAGS:
        return None, [f"{where}: tags moet een lijst met maximaal {MAX_TAGS} ID's zijn"]
    out = set()
    for v in value:
        try:
            out.add(normalize_uid(v))
        except ValueError:
            return None, [f"{where}: ongeldig tag-ID {v!r}"]
    return sorted(out), []


def _plan_variants(value: Any) -> tuple[Optional[dict[str, dict]], list[str]]:
    """[{nozzle, flow_ratio, …}] → {nozzle → ingevulde waarden}."""
    if value is None:
        return {}, []
    if isinstance(value, dict):  # ook {"0.6": {...}} accepteren
        value = [{"nozzle": k, **(v or {})} for k, v in value.items()]
    if not isinstance(value, list) or not all(isinstance(v, dict) for v in value) or len(value) > MAX_VARIANTS:
        return None, [f"nozzles: lijst met maximaal {MAX_VARIANTS} nozzles"]
    out, errors = {}, []
    for n, item in enumerate(value, start=1):
        try:
            model = VariantImport(**item)
        except ValidationError as exc:
            errors.extend(f"nozzle {item.get('nozzle', n)}: {_error_text(e)}" for e in exc.errors())
            continue
        if model.nozzle in out:
            errors.append(f"nozzle {model.nozzle} staat dubbel")
            continue
        out[model.nozzle] = {k: v for k, v in variant_row(model).items() if v is not None}
    return (None, errors) if errors else (out, [])


def _variants_text(v: dict[str, dict]) -> str:
    return ", ".join(f"{n} ({len(vals)} waarden)" for n, vals in v.items()) or "—"


def _plan_spools(value: Any) -> tuple[Optional[list[dict]], list[str]]:
    """Valideer de spools-lijst van één filament. Geeft (genormaliseerde lijst, fouten)."""
    if value is None:
        return [], []
    if not isinstance(value, list) or not all(isinstance(v, dict) for v in value):
        return None, ["voorraad: moet een lijst met spools zijn"]
    if len(value) > MAX_SPOOLS:
        return None, [f"voorraad: maximaal {MAX_SPOOLS} spools"]
    out, errors = [], []
    for n, item in enumerate(value, start=1):
        item = dict(item)
        tag_list = None
        if TAGS_KEY in item:
            tag_list, tag_errors = _plan_tags(item.pop(TAGS_KEY), f"spool {n}")
            if tag_errors:
                errors.extend(tag_errors)
                continue
        try:
            model = SpoolImport(**item)
        except ValidationError as exc:
            errors.extend(f"spool {n}: {_error_text(e, SPOOL_LABELS)}" for e in exc.errors())
            continue
        values = normalize_spool(model)
        values["weighed_at"] = model.weighed_at
        row = {k: values.get(k) for k in SPOOL_FIELDS}
        if tag_list is not None:
            row[TAGS_KEY] = tag_list
        out.append(row)
    return (None, errors) if errors else (out, [])


SPOOL_LABELS = {
    "net_weight": "netto gewicht", "tare_weight": "gewicht lege spool", "remaining": "restant",
    "status": "status", "weighed_at": "gewogen op", "opened_at": "geopend op", "dried_at": "gedroogd op",
    "notes": "notities",
}


def plan(
    rows: list[dict], columns: list[str], existing: dict[str, dict], first_free: int, first_line: int = 2,
    existing_spools: Optional[dict[str, list[dict]]] = None,
    existing_tags: Optional[dict[str, list[str]]] = None,
    existing_variants: Optional[dict[str, dict[str, dict]]] = None,
) -> dict:
    """Bepaal per regel wat er zou gebeuren. `existing`: id → databaserij (dict)."""
    existing_spools = existing_spools or {}
    existing_tags = existing_tags or {}
    existing_variants = existing_variants or {}
    known = [c for c in columns if c in FIELDS]
    ignored = [c for c in columns if c not in FIELDS and c not in KNOWN_READONLY and c not in (SPOOLS_KEY, TAGS_KEY, VARIANTS_KEY)]
    warnings = []
    if ignored:
        warnings.append("Onbekende kolommen genegeerd: " + ", ".join(ignored))
    missing_required = [c for c in ("brand", "material", "color_name", "color_hex") if c not in columns]
    if missing_required:
        warnings.append(
            "Kolommen ontbreken: " + ", ".join(missing_required)
            + ". Nieuwe filamenten hebben die nodig; bestaande houden hun huidige waarde."
        )

    results = []
    seen: dict[str, int] = {}
    next_number = first_free
    for line, raw in enumerate(rows, start=first_line):
        data = {k: _clean(k, raw.get(k)) for k in known if k in raw}
        result: dict[str, Any] = {"line": line, "id": None, "action": None, "changes": [], "errors": []}

        raw_id = data.get("id")
        if raw_id in (None, ""):
            while f"F{next_number:03d}" in existing or f"F{next_number:03d}" in seen:
                next_number += 1
            if next_number > 999:
                result.update(action="error", errors=["Geen vrij ID meer (max F999)"])
                results.append(result)
                continue
            fid = f"F{next_number:03d}"
            result["id_assigned"] = True
        else:
            fid = normalize_id(str(raw_id))
            if fid is None:
                result.update(id=str(raw_id), action="error", errors=[f"Ongeldig ID {raw_id!r}, gebruik F###"])
                results.append(result)
                continue
        result["id"] = fid
        if fid in seen:
            result.update(action="error", errors=[f"ID {fid} staat dubbel in het bestand (ook op regel {seen[fid]})"])
            results.append(result)
            continue
        seen[fid] = line

        current = existing.get(fid)
        if current:
            merged = {k: current[k] for k in FIELDS if k != "id"}
            if merged.get("extra_colors"):
                merged["extra_colors"] = json.loads(merged["extra_colors"])
            merged["archived"] = bool(merged["archived"])
            # Was het profiel de standaardnaam, en staat die kolom niet in het bestand, dan laten we hem
            # meeveranderen met merk/type/kleur.
            if "slicer_profile" not in data and current["slicer_profile"] == default_profile(
                fid, current["brand"], current["material"], current["color_name"]
            ):
                merged["slicer_profile"] = None
            merged.update({k: v for k, v in data.items() if k != "id"})
        else:
            merged = {k: v for k, v in data.items() if k != "id"}
        merged["id"] = fid

        new_spools, spool_errors = (None, [])
        if SPOOLS_KEY in raw:
            new_spools, spool_errors = _plan_spools(raw[SPOOLS_KEY])
            raw_spools = [sp for sp in raw[SPOOLS_KEY] or [] if isinstance(sp, dict)] if isinstance(raw[SPOOLS_KEY], list) else []
        new_tags = None
        if TAGS_KEY in raw:
            new_tags, tag_errors = _plan_tags(raw[TAGS_KEY], "filament")
            spool_errors = spool_errors + tag_errors
        new_variants = None
        if VARIANTS_KEY in raw:
            new_variants, variant_errors = _plan_variants(raw[VARIANTS_KEY])
            spool_errors = spool_errors + variant_errors
        try:
            model = FilamentIn(**merged)
            if spool_errors:
                raise ValueError
        except (ValidationError, ValueError) as exc:
            errs = [_error_text(e) for e in exc.errors()] if isinstance(exc, ValidationError) else []
            result.update(action="error", errors=errs + spool_errors)
            if result.pop("id_assigned", False):
                result["id"] = None
                seen.pop(fid, None)
            results.append(result)
            continue

        if result.get("id_assigned"):
            next_number += 1  # pas een nummer verbruiken als de regel geldig is
        values = model.model_dump()
        values["id"] = fid
        if not values["slicer_profile"]:
            values["slicer_profile"] = default_profile(fid, values["brand"], values["material"], values["color_name"])
        new_cmp = _comparable(values)
        result["values"] = values

        if not current:
            result["action"] = "new"
        else:
            old_cmp = _comparable({k: current[k] for k in FIELDS})
            changes = [
                {"field": k, "label": FIELD_LABELS[k], "old": _display(k, old_cmp[k]), "new": _display(k, new_cmp[k])}
                for k in FIELDS
                if k != "id" and old_cmp[k] != new_cmp[k]
            ]
            result["action"] = "changed" if changes else "unchanged"
            result["changes"] = changes
        if new_spools is not None:
            old_spools = existing_spools.get(fid, [])
            # Een oudere back-up zonder tags per spool laat de tags ongemoeid: dan niet vergelijken.
            if not any(TAGS_KEY in sp for sp in new_spools):
                old_spools = [{k: v for k, v in sp.items() if k != TAGS_KEY} for sp in old_spools]
            # Idem voor prijs en winkel (back-up van vóór v1.11): niet vergelijken; bij ongewijzigde
            # spools blijven de huidige prijzen dus staan.
            new_cmp_sp, old_cmp_sp = new_spools, old_spools
            if not any(k in sp for sp in raw_spools for k in PRICE_FIELDS):
                strip = lambda lst: [{k: v for k, v in sp.items() if k not in PRICE_FIELDS} for sp in lst]
                new_cmp_sp, old_cmp_sp = strip(new_spools), strip(old_spools)
            if new_cmp_sp != old_cmp_sp:
                result["spools"] = new_spools
                if current:
                    result["action"] = "changed"
                    result["changes"].append({
                        "field": SPOOLS_KEY, "label": FIELD_LABELS[SPOOLS_KEY],
                        "old": spool_summary(old_spools), "new": spool_summary(new_spools),
                    })
            elif not current:
                result["spools"] = new_spools
        if new_tags is not None:
            old_tags = existing_tags.get(fid, [])
            if new_tags != old_tags or not current:
                result["tags"] = new_tags
                if current:
                    result["action"] = "changed"
                    result["changes"].append({
                        "field": TAGS_KEY, "label": FIELD_LABELS[TAGS_KEY],
                        "old": ", ".join(old_tags) or "—", "new": ", ".join(new_tags) or "—",
                    })
        if new_variants is not None:
            old_variants = existing_variants.get(fid, {})
            if new_variants != old_variants or not current:
                result["variants"] = new_variants
                if current and new_variants != old_variants:
                    result["action"] = "changed"
                    result["changes"].append({
                        "field": VARIANTS_KEY, "label": FIELD_LABELS[VARIANTS_KEY],
                        "old": _variants_text(old_variants), "new": _variants_text(new_variants),
                    })
        result["name"] = f"{values['brand']} {values['material']} {values['color_name']}"
        results.append(result)

    counts = {a: sum(1 for r in results if r["action"] == a) for a in ("new", "changed", "unchanged", "error")}
    return {"counts": counts, "warnings": warnings, "rows": results}


def _error_text(e: dict, labels: Optional[dict] = None) -> str:
    field = e["loc"][0] if e.get("loc") else ""
    label = (labels or FIELD_LABELS).get(field, field)
    ctx = e.get("ctx") or {}
    t = e.get("type")
    if t in ("missing", "string_too_short") or (t == "string_type" and e.get("input") is None):
        msg = "ontbreekt"
    elif t == "greater_than_equal":
        msg = f"moet minimaal {_nl(ctx.get('ge'))} zijn"
    elif t == "less_than_equal":
        msg = f"mag maximaal {_nl(ctx.get('le'))} zijn"
    elif t in ("int_parsing", "int_from_float"):
        msg = "moet een geheel getal zijn"
    elif t == "float_parsing":
        msg = "moet een getal zijn"
    elif t in ("date_parsing", "date_from_datetime_parsing"):
        msg = "is geen geldige datum (JJJJ-MM-DD)"
    elif t == "literal_error" and field == "status":
        msg = "onbekende waarde (sealed, open of empty)"
    elif t == "literal_error":
        msg = "onbekende waarde (matte, silk, transparent, glitter, multicolor of leeg)"
    elif t == "bool_parsing":
        msg = "moet 0/1, ja/nee of true/false zijn"
    else:
        msg = (e.get("msg") or "ongeldig").replace("Value error, ", "")
    return f"{label}: {msg}" if label else msg


def _nl(number: Any) -> str:
    return str(number).replace(".", ",")
