"""Serverkant van de synchronisatie met de telefoon: databasekopie en wijzigingen die maar één keer tellen."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.main import Settings, create_app

from .conftest import KOTLIN_URL

pytestmark = pytest.mark.skipif(bool(KOTLIN_URL), reason="synchronisatie bestaat alleen op de server")


def body(fid, **kw):
    return {"id": fid, "brand": "eSun", "material": "PETG", "color_name": "Zwart", "color_hex": "#1a1a1a", **kw}


CF = {"Cf-Connecting-Ip": "81.204.10.7", "Cf-Ray": "abc-AMS", "X-Forwarded-For": "81.204.10.7", "X-Forwarded-Proto": "https"}


def test_snapshot_is_a_complete_database(client, tmp_path):
    client.post("/api/filaments", json=body("F001", color_hex="#C62828")).raise_for_status()
    client.post("/api/filaments/F001/spools", json={"remaining": 700, "net_weight": 1000}).raise_for_status()
    r = client.get("/api/sync/snapshot")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/vnd.sqlite3"
    assert r.headers["x-schema-version"] == "11" and r.headers["cache-control"] == "no-store"
    f = tmp_path / "copy.db"
    f.write_bytes(r.content)
    c = sqlite3.connect(f)
    assert c.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
    assert c.execute("SELECT id FROM filaments").fetchall() == [("F001",)]
    assert c.execute("SELECT remaining FROM spools").fetchall() == [(700,)]
    c.close()
    # Geen tijdelijke bestanden achtergelaten.
    assert not list(client.app.state.settings.data_dir.glob("snapshot-*"))


def test_same_op_id_is_applied_once(client):
    client.post("/api/filaments", json=body("F001")).raise_for_status()
    h = {"X-Op-Id": "telefoon:0001-abcd"}
    first = client.post("/api/filaments/F001/spools", json={"remaining": 700, "net_weight": 1000}, headers=h)
    again = client.post("/api/filaments/F001/spools", json={"remaining": 700, "net_weight": 1000}, headers=h)
    assert first.status_code == again.status_code == 201
    assert again.json() == first.json() and again.headers["x-op-replayed"] == "1"
    assert "x-op-replayed" not in first.headers
    assert len(client.get("/api/filaments/F001/spools").json()) == 1
    # Een ander nummer is een nieuwe wijziging.
    client.post("/api/filaments/F001/spools", json={"remaining": 500, "net_weight": 1000}, headers={"X-Op-Id": "telefoon:0002-abcd"})
    assert len(client.get("/api/filaments/F001/spools").json()) == 2


def test_errors_are_remembered_and_get_is_untouched(client):
    h = {"X-Op-Id": "telefoon:0003-abcd"}
    assert client.post("/api/filaments", json={"brand": ""}, headers=h).status_code == 422
    client.post("/api/filaments", json=body("F001")).raise_for_status()
    # Zelfde nummer, nu geldige inhoud: het eerdere antwoord telt (de telefoon stuurt nooit iets anders mee).
    assert client.post("/api/filaments", json=body("F002"), headers=h).status_code == 422
    assert client.get("/api/filaments/F002").status_code == 404
    assert client.get("/api/filaments", headers=h).status_code == 200
    assert client.post("/api/filaments", json=body("F003"), headers={"X-Op-Id": "kort"}).status_code == 400
    assert client.delete("/api/filaments/F001", headers={"X-Op-Id": "telefoon:0004-abcd"}).status_code == 204
    assert client.delete("/api/filaments/F001", headers={"X-Op-Id": "telefoon:0004-abcd"}).status_code == 204


def test_op_id_does_not_bypass_login(tmp_path):
    app = create_app(Settings(data_dir=tmp_path / "data", auth_username="patrick", auth_password="geheim"))
    with TestClient(app, client=("81.204.10.7", 50000)) as c:
        assert c.post("/api/filaments", json=body("F001"), headers={**CF, "X-Op-Id": "telefoon:0005-abcd"}).status_code == 401
        assert c.get("/api/sync/snapshot", headers=CF).status_code == 401
