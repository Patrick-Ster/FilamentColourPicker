"""Instellingen via de app (GET/PUT /api/settings): standaard uit de omgeving, aan te passen en terug te zetten."""

import datetime as dt

from app import drying, spools
from tests.conftest import make

TODAY = dt.date.today()


def ago(days):
    return (TODAY - dt.timedelta(days=days)).isoformat()


def test_defaults(client):
    r = client.get("/api/settings")
    assert r.status_code == 200
    d = r.json()
    assert d["low_stock"] == spools.DEFAULT_LOW_STOCK
    assert d["default_nozzle"] == "0.4"
    assert d["dry_days"] == drying.DEFAULT_DAYS
    assert d["backup_keep"] == 14 and d["backup_hour"] == 3 and d["public_url"] is None
    assert d["changed"] == []
    assert d["defaults"]["low_stock"] == spools.DEFAULT_LOW_STOCK


def test_low_stock_changes_stock_state(client):
    make(client)
    client.post("/api/filaments/F001/spools", json={"net_weight": 1000, "status": "open", "remaining": 300})
    assert client.get("/api/filaments/F001").json()["stock"]["state"] == "ok"
    r = client.put("/api/settings", json={"low_stock": 400})
    assert r.status_code == 200, r.text
    assert r.json()["low_stock"] == 400 and r.json()["changed"] == ["low_stock"]
    assert client.get("/api/filaments/F001").json()["stock"]["state"] == "low"
    assert client.get("/api/tare", params={"brand": "eSun"}).json()["low_stock"] == 400
    # null = terug naar de standaard
    r = client.put("/api/settings", json={"low_stock": None})
    assert r.json()["low_stock"] == spools.DEFAULT_LOW_STOCK and r.json()["changed"] == []


def test_dry_days_override_per_material(client):
    make(client, material="PETG")
    client.post("/api/filaments/F001/spools", json={"net_weight": 1000, "status": "open", "remaining": 800, "opened_at": ago(10)})
    assert client.get("/api/filaments/F001").json()["stock"]["dry"] == 0
    r = client.put("/api/settings", json={"dry_days": {"petg": 7, "PLA": drying.DEFAULT_DAYS["PLA"]}})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["dry_days"]["PETG"] == 7 and d["dry_days"]["PA"] == drying.DEFAULT_DAYS["PA"]
    assert d["changed"] == ["dry_days"]
    assert client.get("/api/filaments/F001").json()["stock"]["dry"] == 1
    assert client.get("/api/session").json()["dry_days"]["PETG"] == 7
    # Alleen standaardwaarden → niets bewaard
    r = client.put("/api/settings", json={"dry_days": dict(drying.DEFAULT_DAYS)})
    assert r.json()["changed"] == []


def test_partial_update_keeps_other_values(client):
    client.put("/api/settings", json={"backup_keep": 5, "backup_hour": 22})
    r = client.put("/api/settings", json={"low_stock": 100})
    d = r.json()
    assert d["backup_keep"] == 5 and d["backup_hour"] == 22 and d["low_stock"] == 100
    assert d["changed"] == ["backup_hour", "backup_keep", "low_stock"]
    b = client.get("/api/backups").json()
    assert b["keep"] == 5 and b["hour"] == 22 and b["auto"] is True
    client.put("/api/settings", json={"backup_keep": 0})
    assert client.get("/api/backups").json()["auto"] is False


def test_validation(client):
    r = client.put("/api/settings", json={"low_stock": -1})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"] == ["body", "low_stock"]
    r = client.put("/api/settings", json={"backup_hour": 24})
    assert r.status_code == 422
    r = client.put("/api/settings", json={"bogus": 1})
    assert r.status_code == 422 and r.json()["detail"][0]["type"] == "extra_forbidden"
    r = client.put("/api/settings", json={"dry_days": {"PETG": -2}})
    assert r.status_code == 422 and "0 tot 3650" in r.json()["detail"][0]["msg"]
    r = client.put("/api/settings", json={"dry_days": {"PETG": "x"}})
    assert r.status_code == 422
    r = client.put("/api/settings", json={"public_url": "ftp://x"})
    assert r.status_code == 422 and "http" in r.json()["detail"][0]["msg"]
    r = client.put("/api/settings", json={"default_nozzle": "groot!"})
    assert r.status_code == 422 and "Nozzle" in r.json()["detail"][0]["msg"]
    assert client.get("/api/settings").json()["changed"] == []


def test_public_url_and_nozzle(client):
    r = client.put("/api/settings", json={"public_url": "https://filament.voorbeeld.nl/", "default_nozzle": "0,6"})
    assert r.status_code == 200, r.text
    assert r.json()["public_url"] == "https://filament.voorbeeld.nl"
    assert r.json()["default_nozzle"] == "0.6"
    assert client.get("/api/session").json()["default_nozzle"] == "0.6"
    make(client)
    page = client.get("/labels", params={"which": "all"}).text
    assert "https://filament.voorbeeld.nl" in page
    # Leeg = terug naar standaard
    assert client.put("/api/settings", json={"public_url": ""}).json()["public_url"] is None


def test_default_nozzle_blocked_by_variants(client):
    make(client)
    r = client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 0.95})
    assert r.status_code == 200, r.text
    r = client.put("/api/settings", json={"default_nozzle": "0.6"})
    assert r.status_code == 409 and "0.6" in r.json()["detail"]
    assert client.put("/api/settings", json={"default_nozzle": "0.8"}).status_code == 200
