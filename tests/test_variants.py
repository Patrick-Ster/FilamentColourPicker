import json

import pytest

from app import variants
from tests.conftest import make

BASE = dict(nozzle_temp=230, bed_temp=70, flow_ratio=0.98, pressure_advance=0.04, max_volumetric_speed=12)


@pytest.mark.parametrize("raw,out", [("0.4", "0.4"), ("0,6", "0.6"), ("0.60", "0.6"), ("1", "1.0"), (" 0.4 hf ", "0.4 HF"), ("0.6mm", "0.6")])
def test_normalize_nozzle(raw, out):
    assert variants.normalize_nozzle(raw) == out


@pytest.mark.parametrize("raw", ["", "a/b", "x" * 21])
def test_normalize_nozzle_rejects(raw):
    with pytest.raises(ValueError):
        variants.normalize_nozzle(raw)


def test_put_get_delete_variant(client):
    make(client, **BASE)
    r = client.put("/api/filaments/F001/variants/0,6", json={"flow_ratio": 0.965, "pressure_advance": "0.025", "nozzle_temp": ""})
    assert r.status_code == 200, r.text
    f = r.json()
    assert f["variants"] == {"0.6": {"flow_ratio": 0.965, "pressure_advance": 0.025}}
    assert client.get("/api/filaments").json()[0]["variants"]["0.6"]["flow_ratio"] == 0.965
    # bijwerken vervangt de variant
    f = client.put("/api/filaments/F001/variants/0.6", json={"max_volumetric_speed": 20}).json()
    assert f["variants"] == {"0.6": {"max_volumetric_speed": 20.0}}
    assert client.delete("/api/filaments/F001/variants/0.6").json()["variants"] == {}
    assert client.delete("/api/filaments/F001/variants/0.6").status_code == 404


def test_variant_validation(client):
    make(client)
    assert client.put("/api/filaments/F001/variants/0.4", json={"flow_ratio": 1}).status_code == 422  # standaard
    assert client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 2}).status_code == 422
    assert client.put("/api/filaments/F001/variants/0.6", json={"onbekend": 1}).status_code == 422
    assert client.put("/api/filaments/F099/variants/0.6", json={}).status_code == 404


def test_variant_follows_rename_and_delete(client):
    make(client)
    client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 0.97})
    body = client.get("/api/filaments/F001").json()
    for k in ("photo", "calibrated", "stock", "variants", "created_at", "updated_at"):
        body.pop(k)
    body["id"] = "F010"
    assert client.put("/api/filaments/F001", json=body).json()["variants"]["0.6"]["flow_ratio"] == 0.97
    client.delete("/api/filaments/F010")
    make(client, id="F010")
    assert client.get("/api/filaments/F010").json()["variants"] == {}


def test_session_reports_default_nozzle(client):
    assert client.get("/api/session").json()["default_nozzle"] == "0.4"


def test_slicer_profile_for_nozzle(client):
    make(client, **BASE)
    client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 0.965, "max_volumetric_speed": 22})
    p = client.get("/api/filaments/F001/profile.json?nozzle=0.6").json()
    assert p["name"] == "F001 eSun PETG Zwart 0.6"
    assert p["filament_flow_ratio"] == ["0.965"] and p["filament_max_volumetric_speed"] == ["22"]
    assert p["nozzle_temperature"] == ["230"] and p["pressure_advance"] == ["0.04"]  # van de standaard
    assert "nozzle 0.6" in p["filament_notes"][0]
    base = client.get("/api/filaments/F001/profile.json?nozzle=0.4").json()
    assert base["name"] == "F001 eSun PETG Zwart" and base["filament_flow_ratio"] == ["0.98"]
    other = client.get("/api/filaments/F001/profile.json?nozzle=0.2").json()
    assert other["name"].endswith(" 0.2") and "waarden van de standaardnozzle" in other["filament_notes"][0]
    assert client.get("/api/filaments/F001/profile.json?nozzle=a/b").status_code == 422


def _backup(client):
    return client.get("/api/export?format=json").json()


def _restore(client, doc, dry_run=False):
    r = client.post(f"/api/import?dry_run={str(dry_run).lower()}",
                    files={"file": ("b.json", json.dumps(doc).encode(), "application/json")})
    assert r.status_code == 200, r.text
    return r.json()


def test_variants_in_backup(client):
    make(client, **BASE)
    client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 0.965, "calibrated_at": "2026-11-02"})
    doc = _backup(client)
    assert doc["filaments"][0]["variants"] == [{"nozzle": "0.6", "flow_ratio": 0.965, "calibrated_at": "2026-11-02"}]
    assert _restore(client, doc, dry_run=True)["counts"]["changed"] == 0
    client.delete("/api/filaments/F001/variants/0.6")
    row = _restore(client, doc, dry_run=True)["rows"][0]
    assert row["action"] == "changed" and row["changes"][0]["label"] == "nozzles"
    _restore(client, doc)
    assert client.get("/api/filaments/F001").json()["variants"]["0.6"]["calibrated_at"] == "2026-11-02"


def test_invalid_variant_in_backup(client):
    make(client)
    doc = _backup(client)
    doc["filaments"][0]["variants"] = [{"nozzle": "0.6", "flow_ratio": 5}, {"nozzle": "0,6"}]
    row = _restore(client, doc, dry_run=True)["rows"][0]
    assert row["action"] == "error" and any("nozzle 0.6" in e for e in row["errors"])
