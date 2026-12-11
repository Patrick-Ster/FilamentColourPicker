import json

from fastapi.testclient import TestClient

from app.main import Settings, create_app
from tests.conftest import make


def spool(client, fid="F001", **kw):
    body = {"net_weight": 1000, "tare_weight": 200, "status": "open", "remaining": 800, **kw}
    r = client.post(f"/api/filaments/{fid}/spools", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def load(client, sid, printer="Kobra", slot=None):
    r = client.post(f"/api/spools/{sid}/load", json={"printer": printer, "slot": slot})
    assert r.status_code == 200, r.text
    return r.json()


def usage_log(client):
    from app import db
    with db.connection(client.app.state.settings.db_path) as c:
        return [dict(r) for r in c.execute("SELECT spool_id, filament_id, grams, source, job FROM usage ORDER BY id")]


def test_load_unload_and_replace(client):
    make(client)
    a, b = spool(client), spool(client, status="sealed", remaining=None)
    assert load(client, a["id"])["printer"] == "Kobra"
    s = load(client, b["id"], "kobra")  # zelfde printer (hoofdletterongevoelig), geen slot → a eruit
    assert s["printer"] == "kobra" and s["status"] == "open" and s["opened_at"]
    listed = client.get(f"/api/filaments/F001/spools").json()
    assert {x["id"]: x["printer"] for x in listed}[a["id"]] is None
    assert client.post(f"/api/spools/{b['id']}/unload").json()["printer"] is None


def test_slots_are_independent(client):
    make(client)
    make(client, color_name="Wit", color_hex="#ffffff")
    a, b = spool(client), spool(client, "F002")
    load(client, a["id"], "X1C", 1)
    load(client, b["id"], "X1C", 2)
    p = client.get("/api/printers").json()
    assert p == [{"printer": "X1C", "spools": [
        {"slot": 1, "spool_id": a["id"], "filament_id": "F001", "remaining": 800, "name": "eSun PETG Zwart", "color_hex": "#1A1A1A"},
        {"slot": 2, "spool_id": b["id"], "filament_id": "F002", "remaining": 800, "name": "eSun PETG Wit", "color_hex": "#FFFFFF"},
    ]}]


def test_cannot_load_empty_spool(client):
    make(client)
    s = spool(client, status="empty")
    assert client.post(f"/api/spools/{s['id']}/load", json={"printer": "Kobra"}).status_code == 409
    assert client.post(f"/api/spools/{s['id']}/load", json={"printer": ""}).status_code == 422


def test_usage_by_printer(client):
    make(client)
    s = spool(client)
    load(client, s["id"])
    r = client.post("/api/usage", json={"printer": "Kobra", "grams": 12.6, "job": "benchy.gcode"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["grams"] == 13 and body["remaining"] == 787 and body["filament_id"] == "F001" and not body["empty"]
    assert usage_log(client) == [{"spool_id": s["id"], "filament_id": "F001", "grams": 13, "source": "print", "job": "benchy.gcode"}]


def test_usage_accepts_home_assistant_strings(client):
    make(client)
    s = spool(client)
    load(client, s["id"], "X1C", 3)
    r = client.post("/api/usage", json={"printer": "X1C", "slot": "3", "grams": "4,5"})
    assert r.status_code == 200 and r.json()["grams"] == 4  # 4,5 → 4 (afronden naar even)
    assert client.post("/api/usage", json={"printer": "X1C", "slot": "3", "grams": "unavailable"}).status_code == 422


def test_usage_errors(client):
    make(client)
    a, b = spool(client), spool(client)
    assert client.post("/api/usage", json={"grams": 5}).status_code == 422
    r = client.post("/api/usage", json={"printer": "Kobra", "grams": 5})
    assert r.status_code == 409 and "Geen spool in Kobra" in r.json()["detail"]
    load(client, a["id"], "Kobra", 1)
    load(client, b["id"], "Kobra", 2)
    r = client.post("/api/usage", json={"printer": "Kobra", "grams": 5})
    assert r.status_code == 409 and "geef het slot op" in r.json()["detail"]
    assert client.post("/api/usage", json={"printer": "Kobra", "slot": 2, "grams": 0}).status_code == 422


def test_usage_empties_and_unloads(client):
    make(client)
    s = spool(client, remaining=30)
    load(client, s["id"])
    body = client.post("/api/usage", json={"printer": "Kobra", "grams": 50}).json()
    assert body["empty"] and body["remaining"] == 0 and body["spool"]["printer"] is None
    assert usage_log(client)[0]["grams"] == 30  # alleen wat er nog op zat
    assert client.post("/api/usage", json={"printer": "Kobra", "grams": 5}).status_code == 409


def test_usage_by_tag(client):
    make(client)
    a = spool(client)
    b = spool(client, status="sealed", remaining=None)
    client.post("/api/tags", json={"uid": "AABBCCDD", "spool_id": b["id"]})
    client.post("/api/tags", json={"uid": "11223344", "filament_id": "F001"})
    assert client.post("/api/usage", json={"uid": "aa:bb:cc:dd", "grams": 10}).json()["spool"]["id"] == b["id"]
    # filamenttag: de spool in een printer gaat voor, anders de open spool
    assert client.post("/api/usage", json={"uid": "11223344", "grams": 10}).json()["spool"]["id"] == a["id"]
    load(client, b["id"])
    assert client.post("/api/usage", json={"uid": "11223344", "grams": 10}).json()["spool"]["id"] == b["id"]
    assert client.post("/api/usage", json={"uid": "FFFFFFFF", "grams": 10}).status_code == 404


def test_manual_and_weigh_are_logged(client):
    make(client)
    s = spool(client)
    client.post(f"/api/spools/{s['id']}/use", json={"grams": 50})
    client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 900})  # 750 → 700: 50 verbruikt
    client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 1000})  # meer dan ervoor: geen verbruik
    assert [(u["grams"], u["source"]) for u in usage_log(client)] == [(50, "manual"), (50, "weigh")]


def test_usage_publishes_event(client):
    make(client)
    s = spool(client)
    load(client, s["id"])
    q = client.app.state.hub.subscribe()
    client.post("/api/usage", json={"printer": "Kobra", "grams": 7})
    ev = json.loads(q.get_nowait())
    assert ev["type"] == "usage" and ev["filament_id"] == "F001" and ev["grams"] == 7


def test_usage_from_outside_needs_token(tmp_path):
    s = Settings(data_dir=tmp_path / "d", auth_username="a", auth_password="geheim-wachtwoord", scanner_token="ha-token")
    with TestClient(create_app(s), client=("8.8.8.8", 1)) as c:
        assert c.post("/api/usage", json={"printer": "Kobra", "grams": 5}).status_code == 401
        r = c.post("/api/usage", json={"printer": "Kobra", "grams": 5}, headers={"X-Scanner-Token": "ha-token"})
        assert r.status_code == 409  # doorgelaten; er zit alleen nog geen spool in
