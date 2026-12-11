"""Filamentprofielen voor slicers: OrcaSlicer, Bambu Studio en Anycubic Slicer Next.

Alle drie gebruiken hetzelfde formaat voor gebruikersprofielen: JSON met lijsten van strings,
gebaseerd op een algemeen basisprofiel ("inherits"). Alleen ingevulde waarden worden overschreven;
de rest (koeling, krimp, …) komt uit het basisprofiel.

Veldnamen volgens de OrcaSlicer-wiki (material_settings/filament): nozzle_temperature(_initial_layer),
*_plate_temp(_initial_layer), filament_flow_ratio, enable_pressure_advance, pressure_advance,
filament_retraction_length/speed, filament_max_volumetric_speed, filament_vendor, filament_type.
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from typing import Literal, Optional

Slicer = Literal["orca", "bambu", "anycubic"]
SLICERS: dict[str, str] = {"orca": "OrcaSlicer", "bambu": "Bambu Studio", "anycubic": "Anycubic Slicer Next"}

# Materiaal (vrije tekst) → filament_type van de slicer + naam van het algemene basisprofiel.
# Volgorde telt: specifiek vóór algemeen ("PLA-CF" vóór "PLA").
_TYPES = [
    (r"petg.?cf|petg.*carbon", "PETG-CF", "PETG-CF"),
    (r"pla.?cf|pla.*carbon", "PLA-CF", "PLA-CF"),
    (r"pa.?cf|pa.?\d+.?cf|nylon.*carbon", "PA-CF", "PA-CF"),
    (r"silk", "PLA", "PLA Silk"),
    (r"petg|pet-g", "PETG", "PETG"),
    (r"\bpet\b", "PET", "PETG"),
    (r"\basa\b", "ASA", "ASA"),
    (r"\babs\b", "ABS", "ABS"),
    (r"tpu|tpe|flex", "TPU", "TPU"),
    (r"\bpa\b|pa\d|nylon", "PA", "PA"),
    (r"\bpc\b|polycarbon", "PC", "PC"),
    (r"pva", "PVA", "PVA"),
    (r"hips", "HIPS", "HIPS"),
    (r"pla", "PLA", "PLA"),
]
# Basisprofielen die bestaan in de slicer (niet elk type heeft er overal een).
_BASES = {
    "orca": {"PLA", "PLA Silk", "PLA-CF", "PETG", "PETG-CF", "ABS", "ASA", "TPU", "PA", "PA-CF", "PC", "PVA", "HIPS"},
    "bambu": {"PLA", "PLA Silk", "PLA-CF", "PETG", "PETG-CF", "ABS", "ASA", "TPU", "PA", "PA-CF", "PC", "PVA", "HIPS"},
}


def material_type(material: str) -> tuple[str, str]:
    m = (material or "").lower()
    for pattern, ftype, base in _TYPES:
        if re.search(pattern, m):
            return ftype, base
    return "PLA", "PLA"


def base_profile(slicer: str, base: str) -> str:
    family = "orca" if slicer == "orca" else "bambu"
    if base not in _BASES[family]:
        base = "PLA"
    return f"Generic {base} @System" if family == "orca" else f"Generic {base}"


def _s(v) -> list[str]:
    if isinstance(v, float):
        v = f"{v:.4f}".rstrip("0").rstrip(".")
    return [str(v)]


def profile(f: dict, slicer: str = "orca") -> dict:
    """Gebruikersprofiel voor één filament (dict zoals de API het teruggeeft)."""
    ftype, base = material_type(f.get("material", ""))
    name = f.get("slicer_profile") or f"{f['id']} {f['brand']} {f['material']} {f['color_name']}"
    p: dict = {
        "type": "filament",
        "name": name,
        "from": "User",
        "instantiation": "true",
        "inherits": base_profile(slicer, base),
        "filament_settings_id": [name],
        "filament_vendor": [f.get("brand") or "Generic"],
        "filament_type": [ftype],
        "filament_colour": [(f.get("color_hex") or "#FFFFFF").upper()],
        "compatible_printers": [],
    }
    nozzle, first = f.get("nozzle_temp"), f.get("nozzle_temp_first")
    if nozzle is not None:
        p["nozzle_temperature"] = _s(int(nozzle))
    if first is not None or nozzle is not None:
        p["nozzle_temperature_initial_layer"] = _s(int(first if first is not None else nozzle))
    bed = f.get("bed_temp")
    if bed is not None:
        for plate in ("hot_plate_temp", "textured_plate_temp", "eng_plate_temp", "cool_plate_temp"):
            if plate == "cool_plate_temp" and ftype not in ("PLA", "PLA-CF", "TPU", "PVA"):
                continue  # koele plaat is alleen voor PLA-achtigen bedoeld
            p[plate] = _s(int(bed))
            p[f"{plate}_initial_layer"] = _s(int(bed))
    if f.get("flow_ratio") is not None:
        p["filament_flow_ratio"] = _s(float(f["flow_ratio"]))
    if f.get("pressure_advance") is not None:
        p["enable_pressure_advance"] = ["1"]
        p["pressure_advance"] = _s(float(f["pressure_advance"]))
    if f.get("retraction_length") is not None:
        p["filament_retraction_length"] = _s(float(f["retraction_length"]))
    if f.get("retraction_speed") is not None:
        p["filament_retraction_speed"] = _s(float(f["retraction_speed"]))
    if f.get("max_volumetric_speed") is not None:
        p["filament_max_volumetric_speed"] = _s(float(f["max_volumetric_speed"]))
    notes = [f"Filament-wiel {f['id']}"]
    if f.get("_nozzle"):
        notes.append(f"nozzle {f['_nozzle']}" + ("" if f.get("_nozzle_own") else " (waarden van de standaardnozzle)"))
    if f.get("calibrated_at"):
        notes.append(f"gekalibreerd {f['calibrated_at']}")
    if f.get("notes"):
        notes.append(str(f["notes"]))
    p["filament_notes"] = [" · ".join(notes)]
    return p


def for_nozzle(f: dict, nozzle: Optional[str], default_nozzle: str) -> dict:
    """Waarden voor een andere nozzle: variant over de standaardwaarden, naam met de nozzle erachter."""
    if not nozzle or nozzle == default_nozzle:
        return f
    variant = (f.get("variants") or {}).get(nozzle) or {}
    base = f.get("slicer_profile") or f"{f['id']} {f['brand']} {f['material']} {f['color_name']}"
    return {**f, **variant, "slicer_profile": f"{base} {nozzle}", "_nozzle": nozzle,
            "_nozzle_own": bool(variant)}


def file_name(f: dict) -> str:
    name = f.get("slicer_profile") or f["id"]
    safe = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name).strip(" .") or f["id"]
    return f"{safe}.json"


def dumps(p: dict) -> str:
    return json.dumps(p, ensure_ascii=False, indent=4)


def bundle(filaments: list[dict], slicer: str = "orca") -> bytes:
    """Zip met één JSON per filament."""
    buf = io.BytesIO()
    used: set[str] = set()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in filaments:
            name = file_name(f)
            if name.lower() in used:  # zelfde profielnaam twee keer: ID ervoor
                name = f"{f['id']} {name}"
            used.add(name.lower())
            z.writestr(name, dumps(profile(f, slicer)))
    return buf.getvalue()
