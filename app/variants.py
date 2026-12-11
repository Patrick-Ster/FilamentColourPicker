"""Kalibratie per nozzle.

Het filament zelf heeft de waarden voor de standaardnozzle. Een variant (bv. "0.6") bevat alleen wat
daarvoor anders is; `merged()` geeft de waarden die voor die nozzle gelden.
"""

from __future__ import annotations

import datetime as dt
import re
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

VARIANT_FIELDS = (
    "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
    "retraction_length", "retraction_speed", "max_volumetric_speed", "calibrated_at", "notes",
)
DEFAULT_NOZZLE = "0.4"
MAX_VARIANTS = 12


def normalize_nozzle(raw: Any) -> str:
    """'0,6' → '0.6', ' 0.4 hf ' → '0.4 HF'. ValueError bij onzin."""
    s = re.sub(r"\s+", " ", str(raw or "").strip()).replace(",", ".")
    s = re.sub(r"\s*mm$", "", s, flags=re.I)
    if not s or len(s) > 20 or not re.fullmatch(r"[0-9A-Za-z .+\-]+", s):
        raise ValueError("Nozzle: bv. 0.4, 0.6 of 0.4 HF (max 20 tekens)")
    m = re.match(r"^(\d+(?:\.\d+)?)(.*)$", s)
    if m:
        num = f"{float(m.group(1)):g}"
        num = num if "." in num else f"{num}.0"
        s = num + m.group(2).upper()
    return s


class VariantIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    nozzle_temp_first: Optional[int] = Field(default=None, ge=150, le=350)
    nozzle_temp: Optional[int] = Field(default=None, ge=150, le=350)
    bed_temp: Optional[int] = Field(default=None, ge=0, le=120)
    flow_ratio: Optional[float] = Field(default=None, ge=0.80, le=1.20)
    pressure_advance: Optional[float] = Field(default=None, ge=0, le=1.0)
    retraction_length: Optional[float] = Field(default=None, ge=0, le=10)
    retraction_speed: Optional[float] = Field(default=None, ge=0, le=100)
    max_volumetric_speed: Optional[float] = Field(default=None, ge=0, le=50)
    calibrated_at: Optional[dt.date] = None
    notes: Optional[str] = Field(default=None, max_length=2000)

    @model_validator(mode="before")
    @classmethod
    def _blank(cls, data: Any) -> Any:
        if isinstance(data, dict):
            return {k: (None if isinstance(v, str) and v.strip() == "" else v) for k, v in data.items()}
        return data


class VariantImport(VariantIn):
    nozzle: str

    @field_validator("nozzle")
    @classmethod
    def _nozzle(cls, v: str) -> str:
        return normalize_nozzle(v)


def to_row(data: VariantIn) -> dict:
    d = {k: getattr(data, k) for k in VARIANT_FIELDS}
    d["calibrated_at"] = d["calibrated_at"].isoformat() if d["calibrated_at"] else None
    return d


def variant_map(conn, fid: Optional[str] = None) -> dict[str, dict[str, dict]]:
    """filament_id → {nozzle → waarden (alleen ingevulde)}."""
    sql = "SELECT * FROM variants" + (" WHERE filament_id = ?" if fid else "") + " ORDER BY filament_id, nozzle"
    out: dict[str, dict[str, dict]] = {}
    for r in conn.execute(sql, (fid,) if fid else ()):
        out.setdefault(r["filament_id"], {})[r["nozzle"]] = {k: r[k] for k in VARIANT_FIELDS if r[k] is not None}
    return out


def merged(filament: dict, nozzle: Optional[str]) -> dict:
    """Filament met de waarden van de variant voor deze nozzle (als die bestaat)."""
    variant = (filament.get("variants") or {}).get(nozzle or "")
    if not variant:
        return filament
    return {**filament, **variant}
