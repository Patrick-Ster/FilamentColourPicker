"""Schema's en validatie voor filamenten (spec §4)."""

from __future__ import annotations

import datetime as dt
import json
import re
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .colors import normalize_hex
from .spools import Stock

ID_RE = re.compile(r"^F\d{3}$")
_LOOSE_ID_RE = re.compile(r"^[Ff]\s*0*(\d{1,3})$")

FINISHES = ("matte", "silk", "transparent", "glitter", "multicolor")
Finish = Literal["matte", "silk", "transparent", "glitter", "multicolor"]

MATERIAL_SUGGESTIONS = ["PLA", "PLA+", "PLA silk", "PETG", "ASA", "ABS", "TPU", "PA", "PC"]

# "Gekalibreerd" = flow ratio of pressure advance is ingevuld: die twee verschillen per spoel/kleur
# en komen uit de kalibratietests. Temperaturen, retractie en max volumetric speed zijn meestal per
# merk/type gelijk en worden bij dupliceren meegenomen; die tellen dus niet mee, anders zou een
# gedupliceerd filament ten onrechte als gekalibreerd gelden.
CALIBRATION_FIELDS = (
    "flow_ratio",
    "pressure_advance",
)


def normalize_id(value: str) -> Optional[str]:
    """'f12', 'F12', 'F012', ' f 012 ' → 'F012'. None als het geen ID is."""
    m = _LOOSE_ID_RE.match(value.strip())
    if not m:
        return None
    number = int(m.group(1))
    if number < 0 or number > 999:
        return None
    return f"F{number:03d}"


def default_profile(fid: str, brand: str, material: str, color_name: str) -> str:
    """Profielnaamconventie §2: '{id} {merk} {type} {kleurnaam}'."""
    return " ".join(p for p in (fid, brand, material, color_name) if p)


class FilamentIn(BaseModel):
    """Invoer voor toevoegen/bewerken. `id` mag leeg zijn bij toevoegen."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: Optional[str] = None
    brand: str = Field(min_length=1, max_length=100)
    material: str = Field(min_length=1, max_length=50)
    color_name: str = Field(min_length=1, max_length=100)
    color_hex: str
    extra_colors: Optional[list[str]] = None
    finish: Optional[Finish] = None
    slicer_profile: Optional[str] = Field(default=None, max_length=200)
    nozzle_temp_first: Optional[int] = Field(default=None, ge=150, le=350)
    nozzle_temp: Optional[int] = Field(default=None, ge=150, le=350)
    bed_temp: Optional[int] = Field(default=None, ge=0, le=120)
    flow_ratio: Optional[float] = Field(default=None, ge=0.80, le=1.20)
    pressure_advance: Optional[float] = Field(default=None, ge=0, le=1.0)
    retraction_length: Optional[float] = Field(default=None, ge=0, le=10)
    retraction_speed: Optional[float] = Field(default=None, ge=0, le=100)
    max_volumetric_speed: Optional[float] = Field(default=None, ge=0, le=50)
    dry_temp: Optional[int] = Field(default=None, ge=20, le=120)
    dry_hours: Optional[float] = Field(default=None, ge=0, le=96)
    calibrated_at: Optional[dt.date] = None
    notes: Optional[str] = Field(default=None, max_length=5000)
    archived: bool = False

    @model_validator(mode="before")
    @classmethod
    def _empty_to_none(cls, data: Any) -> Any:
        # Lege strings uit formulieren/CSV betekenen "niet ingevuld".
        if isinstance(data, dict):
            return {k: (None if isinstance(v, str) and v.strip() == "" else v) for k, v in data.items()}
        return data

    @field_validator("id")
    @classmethod
    def _check_id(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        fid = normalize_id(v)
        if fid is None:
            raise ValueError("ID moet de vorm F### hebben, bv. F012")
        return fid

    @field_validator("color_hex")
    @classmethod
    def _check_hex(cls, v: str) -> str:
        try:
            return normalize_hex(v)
        except ValueError:
            raise ValueError("Ongeldige hexkleur, gebruik #RRGGBB") from None

    @field_validator("extra_colors", mode="before")
    @classmethod
    def _parse_extra(cls, v: Any) -> Any:
        if isinstance(v, str):
            s = v.strip()
            if not s:
                return None
            if s.startswith("["):
                return json.loads(s)
            # CSV-vriendelijk: "#FF0000;#00FF00" of met komma's
            return [p for p in re.split(r"[;,\s]+", s) if p]
        return v

    @field_validator("extra_colors")
    @classmethod
    def _check_extra(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if not v:
            return None
        if len(v) > 8:
            raise ValueError("Maximaal 8 extra kleuren")
        try:
            return [normalize_hex(c) for c in v]
        except ValueError:
            raise ValueError("Ongeldige hexkleur in extra_colors") from None

    @model_validator(mode="after")
    def _check_multicolor(self) -> "FilamentIn":
        if self.finish == "multicolor" and not self.extra_colors:
            raise ValueError("Multicolor heeft minstens één extra kleur nodig")
        return self


class Filament(BaseModel):
    """Uitvoer zoals de API hem teruggeeft."""

    id: str
    brand: str
    material: str
    color_name: str
    color_hex: str
    extra_colors: Optional[list[str]] = None
    finish: Optional[str] = None
    slicer_profile: Optional[str] = None
    nozzle_temp_first: Optional[int] = None
    nozzle_temp: Optional[int] = None
    bed_temp: Optional[int] = None
    flow_ratio: Optional[float] = None
    pressure_advance: Optional[float] = None
    retraction_length: Optional[float] = None
    retraction_speed: Optional[float] = None
    max_volumetric_speed: Optional[float] = None
    dry_temp: Optional[int] = None
    dry_hours: Optional[float] = None
    calibrated_at: Optional[str] = None
    notes: Optional[str] = None
    photo: Optional[str] = None
    archived: bool
    calibrated: bool
    stock: Stock = Field(default_factory=Stock)
    # Afwijkende kalibratie per nozzle: {"0.6": {"flow_ratio": 0.97, ...}}
    variants: dict[str, dict[str, Any]] = Field(default_factory=dict)
    created_at: str
    updated_at: str

    @classmethod
    def from_row(cls, row: Any, stock: Optional[Stock] = None, variants: Optional[dict] = None) -> "Filament":
        d = dict(row)
        d["stock"] = stock or Stock()
        d["variants"] = variants or {}
        d["extra_colors"] = json.loads(d["extra_colors"]) if d.get("extra_colors") else None
        d["archived"] = bool(d["archived"])
        d["calibrated"] = any(d.get(f) is not None for f in CALIBRATION_FIELDS)
        return cls(**d)
