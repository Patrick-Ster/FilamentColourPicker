"""Logboek van wijzigingen (wie, wanneer, oud → nieuw) en kalibratiegeschiedenis.

Elke wijziging aan een filament of nozzle-variant wordt vastgelegd met alleen de gewijzigde velden.
Een wijziging die kalibratiewaarden raakt kan worden teruggezet: dan krijgen die velden weer hun
waarde van vóór de wijziging (en dat terugzetten wordt zelf ook gelogd).
"""

from __future__ import annotations

import datetime as dt
import json
from typing import Any, Optional

from pydantic import BaseModel

# Velden die een kalibratie vormen (dezelfde als bij nozzle-varianten).
CALIBRATION = (
    "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
    "retraction_length", "retraction_speed", "max_volumetric_speed", "calibrated_at",
)
# Velden die niet in het logboek horen (afgeleid of administratief).
SKIP = {"created_at", "updated_at", "photo", "calibrated", "stock", "variants", "id"}

KINDS = {
    "create": "aangemaakt", "update": "gewijzigd", "delete": "verwijderd", "import": "geïmporteerd",
    "variant": "nozzle gewijzigd", "variant-delete": "nozzle verwijderd", "restore": "teruggezet",
}


class Entry(BaseModel):
    id: int
    filament_id: Optional[str]
    label: str
    kind: str
    kind_label: str
    nozzle: Optional[str]
    before: dict[str, Any]
    after: dict[str, Any]
    user: Optional[str]
    created_at: str
    calibration: bool   # raakt kalibratievelden → terugzetten mogelijk


def _norm(v: Any) -> Any:
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, list):
        return json.dumps(v)
    return v


def diff(old: dict, new: dict, fields=None) -> tuple[dict, dict]:
    keys = fields or sorted((set(old) | set(new)) - SKIP)
    before, after = {}, {}
    for k in keys:
        a, b = _norm(old.get(k)), _norm(new.get(k))
        if a != b:
            before[k], after[k] = a, b
    return before, after


def label_of(f: dict) -> str:
    return " ".join(str(x) for x in (f.get("id"), f.get("brand"), f.get("material"), f.get("color_name")) if x)


def record(conn, *, fid: Optional[str], label: str, kind: str, before: dict, after: dict,
           user: Optional[str], nozzle: Optional[str] = None) -> None:
    if kind in ("update", "variant", "import") and not before and not after:
        return
    conn.execute(
        "INSERT INTO history (filament_id, label, kind, nozzle, before, after, user, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (fid, label, kind, nozzle, json.dumps(before, ensure_ascii=False), json.dumps(after, ensure_ascii=False),
         user, dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")),
    )


def from_row(r) -> Entry:
    before, after = json.loads(r["before"]), json.loads(r["after"])
    return Entry(
        id=r["id"], filament_id=r["filament_id"], label=r["label"], kind=r["kind"],
        kind_label=KINDS.get(r["kind"], r["kind"]), nozzle=r["nozzle"], before=before, after=after,
        user=r["user"], created_at=r["created_at"],
        calibration=r["kind"] in ("update", "variant", "import", "restore") and any(k in CALIBRATION for k in before),
    )
