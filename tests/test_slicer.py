import io
import json
import zipfile

import pytest

from app import slicer
from tests.conftest import make

FULL = dict(
    brand="eSun", material="PETG", color_name="Zwart", color_hex="#1a1a1a",
    nozzle_temp_first=240, nozzle_temp=235, bed_temp=80, flow_ratio=0.975, pressure_advance=0.035,
    retraction_length=0.8, retraction_speed=40, max_volumetric_speed=14.5, calibrated_at="2026-10-12", notes="na drogen",
)


@pytest.mark.parametrize("material,ftype,base", [
    ("PLA", "PLA", "PLA"), ("PLA+", "PLA", "PLA"), ("PLA silk", "PLA", "PLA Silk"), ("Silk PLA", "PLA", "PLA Silk"),
    ("PETG", "PETG", "PETG"), ("PETG-CF", "PETG-CF", "PETG-CF"), ("PLA-CF", "PLA-CF", "PLA-CF"),
    ("ABS", "ABS", "ABS"), ("ASA", "ASA", "ASA"), ("TPU 95A", "TPU", "TPU"), ("PA12-CF", "PA-CF", "PA-CF"),
    ("Nylon", "PA", "PA"), ("PC", "PC", "PC"), ("Filament +", "PLA", "PLA"),
])
def test_material_type(material, ftype, base):
    assert slicer.material_type(material) == (ftype, base)


def test_profile_orca_full(client):
    make(client, **FULL)
    r = client.get("/api/filaments/F001/profile.json")
    assert r.status_code == 200
    assert "attachment" in r.headers["content-disposition"] and "F001%20eSun%20PETG%20Zwart.json" in r.headers["content-disposition"]
    p = r.json()
    assert p["type"] == "filament" and p["from"] == "User" and p["name"] == "F001 eSun PETG Zwart"
    assert p["inherits"] == "Generic PETG @System"
    assert p["filament_settings_id"] == ["F001 eSun PETG Zwart"]
    assert p["filament_type"] == ["PETG"] and p["filament_vendor"] == ["eSun"] and p["filament_colour"] == ["#1A1A1A"]
    assert p["nozzle_temperature"] == ["235"] and p["nozzle_temperature_initial_layer"] == ["240"]
    assert p["hot_plate_temp"] == ["80"] and p["textured_plate_temp_initial_layer"] == ["80"]
    assert "cool_plate_temp" not in p  # PETG niet op de koele plaat
    assert p["filament_flow_ratio"] == ["0.975"]
    assert p["enable_pressure_advance"] == ["1"] and p["pressure_advance"] == ["0.035"]
    assert p["filament_retraction_length"] == ["0.8"] and p["filament_retraction_speed"] == ["40"]
    assert p["filament_max_volumetric_speed"] == ["14.5"]
    assert "gekalibreerd 2026-10-12" in p["filament_notes"][0] and "na drogen" in p["filament_notes"][0]
    # alle waarden zijn lijsten met strings, zoals de slicers verwachten
    for k, v in p.items():
        if k not in ("type", "name", "from", "instantiation", "inherits"):
            assert isinstance(v, list) and all(isinstance(x, str) for x in v), k


def test_profile_only_filled_values(client):
    make(client, material="PLA")
    p = client.get("/api/filaments/F001/profile.json?slicer=bambu").json()
    assert p["inherits"] == "Generic PLA"
    for key in ("nozzle_temperature", "hot_plate_temp", "filament_flow_ratio", "pressure_advance", "filament_retraction_length"):
        assert key not in p


def test_profile_first_layer_falls_back_to_nozzle(client):
    make(client, material="PLA", nozzle_temp=210, bed_temp=55)
    p = client.get("/api/filaments/F001/profile.json?slicer=anycubic").json()
    assert p["nozzle_temperature_initial_layer"] == ["210"] and p["cool_plate_temp"] == ["55"]


def test_profile_errors(client):
    assert client.get("/api/filaments/F001/profile.json").status_code == 404
    make(client)
    assert client.get("/api/filaments/F001/profile.json?slicer=cura").status_code == 422


def test_profiles_zip(client):
    make(client, **FULL)
    make(client, material="PLA", color_name="Wit", color_hex="#ffffff")
    f3 = make(client, material="PLA", color_name="Rood", color_hex="#ff0000", slicer_profile="Mijn/raar:profiel")
    body = {k: v for k, v in f3.items() if k not in ("photo", "calibrated", "stock", "variants", "created_at", "updated_at")}
    body["archived"] = True
    client.put("/api/filaments/F003", json=body)
    r = client.get("/api/profiles.zip?slicer=orca")
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    names = zipfile.ZipFile(io.BytesIO(r.content)).namelist()
    assert sorted(names) == ["F001 eSun PETG Zwart.json", "F002 eSun PLA Wit.json"]
    with_archived = zipfile.ZipFile(io.BytesIO(client.get("/api/profiles.zip?archived=true").content))
    assert "Mijn_raar_profiel.json" in with_archived.namelist()
    p = json.loads(with_archived.read("F001 eSun PETG Zwart.json"))
    assert p["name"] == "F001 eSun PETG Zwart"


def test_bundle_duplicate_names():
    f = {"id": "F001", "brand": "a", "material": "PLA", "color_name": "x", "color_hex": "#000000", "slicer_profile": "Zelfde"}
    names = zipfile.ZipFile(io.BytesIO(slicer.bundle([f, {**f, "id": "F002"}]))).namelist()
    assert names == ["Zelfde.json", "F002 Zelfde.json"]
