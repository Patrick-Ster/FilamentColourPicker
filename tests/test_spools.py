import json

from fastapi.testclient import TestClient

from app.main import Settings, create_app

from .conftest import LAN, make
from .test_transfer import imp


def add_spool(client, fid="F001", **body):
    r = client.post(f"/api/filaments/{fid}/spools", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def stock(client, fid="F001"):
    return client.get(f"/api/filaments/{fid}").json()["stock"]


def test_no_spools_is_unknown(client):
    make(client)
    assert stock(client) == {"state": "unknown", "spools": 0, "remaining": 0, "dry": 0, "value": None, "days_left": None, "per_week": None}
    assert client.get("/api/filaments").json()[0]["stock"]["state"] == "unknown"


def test_new_sealed_spool_has_full_weight(client):
    make(client)
    s = add_spool(client)
    assert s["status"] == "sealed" and s["net_weight"] == 1000 and s["remaining"] == 1000 and s["percent"] == 100
    assert s["opened_at"] is None and s["weighed_at"] is None
    assert stock(client) == {"state": "ok", "spools": 1, "remaining": 1000, "dry": 0, "value": None, "days_left": None, "per_week": None}


def test_open_spool_gets_opened_date(client):
    make(client)
    s = add_spool(client, status="open", net_weight=750, remaining=500)
    assert s["opened_at"] is not None and s["percent"] == 67


def test_weigh_subtracts_tare_and_opens(client):
    make(client)
    s = add_spool(client, tare_weight=180)
    r = client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 640})
    assert r.status_code == 200, r.text
    w = r.json()
    assert w["remaining"] == 460 and w["status"] == "open" and w["opened_at"] and w["weighed_at"]
    assert stock(client)["remaining"] == 460


def test_weigh_without_tare_needs_tare(client):
    make(client)
    s = add_spool(client)
    r = client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 640})
    assert r.status_code == 422 and "lege spool" in r.json()["detail"]
    r = client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 640, "tare_weight": 200})
    assert r.json()["remaining"] == 440 and r.json()["tare_weight"] == 200


def test_weigh_below_tare_means_empty(client):
    make(client)
    s = add_spool(client, tare_weight=180)
    w = client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 170}).json()
    assert w["remaining"] == 0 and w["status"] == "empty"
    assert stock(client) == {"state": "empty", "spools": 0, "remaining": 0, "dry": 0, "value": None, "days_left": None, "per_week": None}


def test_use_deducts_and_clamps(client):
    make(client)
    s = add_spool(client)
    u = client.post(f"/api/spools/{s['id']}/use", json={"grams": 42}).json()
    assert u["remaining"] == 958 and u["status"] == "open"
    u = client.post(f"/api/spools/{s['id']}/use", json={"grams": 5000}).json()
    assert u["remaining"] == 0 and u["status"] == "empty"
    assert client.post(f"/api/spools/{s['id']}/use", json={"grams": 0}).status_code == 422


def test_low_stock_threshold(client):
    make(client)
    add_spool(client, status="open", remaining=150)
    assert stock(client)["state"] == "low"
    add_spool(client)  # tweede, nieuwe spool → genoeg
    assert stock(client) == {"state": "ok", "spools": 2, "remaining": 1150, "dry": 0, "value": None, "days_left": None, "per_week": None}


def test_low_stock_from_env_setting(tmp_path):
    with TestClient(create_app(Settings(data_dir=tmp_path / "d", low_stock=500)), client=LAN) as c:
        make(c)
        add_spool(c, status="open", remaining=400)
        assert stock(c)["state"] == "low"
        assert c.get("/api/tare").json()["low_stock"] == 500


def test_edit_and_mark_empty(client):
    make(client)
    s = add_spool(client)
    r = client.put(f"/api/spools/{s['id']}", json={"net_weight": 1000, "status": "empty"})
    assert r.json()["remaining"] == 0
    r = client.put(f"/api/spools/{s['id']}", json={"net_weight": 1000, "status": "open", "remaining": 300, "dried_at": "2026-12-01"})
    assert r.json()["remaining"] == 300 and r.json()["dried_at"] == "2026-12-01"
    # Restant weglaten = huidige waarde houden
    r = client.put(f"/api/spools/{s['id']}", json={"net_weight": 1000, "status": "open", "notes": "x"})
    assert r.json()["remaining"] == 300


def test_validation(client):
    make(client)
    assert client.post("/api/filaments/F001/spools", json={"net_weight": 0}).status_code == 422
    assert client.post("/api/filaments/F001/spools", json={"status": "half"}).status_code == 422
    assert client.post("/api/filaments/F001/spools", json={"kleur": "x"}).status_code == 422
    assert client.post("/api/filaments/F009/spools", json={}).status_code == 404
    assert client.post("/api/spools/999/weigh", json={"gross": 1}).status_code == 404


def test_list_order_and_delete(client):
    make(client)
    a = add_spool(client, status="empty")
    b = add_spool(client)
    c = add_spool(client, status="open", remaining=200)
    assert [s["id"] for s in client.get("/api/filaments/f1/spools").json()] == [c["id"], b["id"], a["id"]]
    assert client.delete(f"/api/spools/{b['id']}").status_code == 204
    assert len(client.get("/api/filaments/F001/spools").json()) == 2


def test_spools_follow_id_change_and_delete(client):
    f = make(client)
    add_spool(client)
    body = {k: f[k] for k in ("brand", "material", "color_name", "color_hex")}
    assert client.put("/api/filaments/F001", json={**body, "id": "F050"}).status_code == 200
    assert len(client.get("/api/filaments/F050/spools").json()) == 1
    client.delete("/api/filaments/F050")
    make(client, id="F050")
    assert client.get("/api/filaments/F050/spools").json() == []


def test_default_tare_per_brand(client):
    make(client, brand="eSun")
    make(client, brand="Sunlu")
    assert client.get("/api/tare?brand=esun").json()["tare_weight"] is None
    add_spool(client, "F001", tare_weight=180)
    add_spool(client, "F002", tare_weight=120)
    assert client.get("/api/tare?brand=ESUN").json()["tare_weight"] == 180
    assert client.get("/api/tare?brand=Sunlu").json()["tare_weight"] == 120


def test_stock_csv(client):
    make(client, color_name="Zwart")
    make(client, color_name="Wit")
    make(client, color_name="Rood")  # geen voorraad bijgehouden → niet in de lijst
    add_spool(client, "F001")
    add_spool(client, "F002", status="open", remaining=90)
    r = client.get("/api/stock.csv")
    assert r.status_code == 200 and "voorraad-" in r.headers["content-disposition"]
    lines = r.content.decode("utf-8-sig").splitlines()
    assert lines[0] == "id,merk,materiaal,kleur,status,spools,restant_g,waarde_eur,laatste_prijs_eur,prijs_per_kg_eur,winkel"
    assert lines[1].startswith("F002,") and "bijna op" in lines[1]
    assert lines[2].startswith("F001,") and len(lines) == 3


def test_export_json_includes_spools_and_roundtrip(client):
    make(client)
    s = add_spool(client, tare_weight=180)
    client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 640})
    doc = json.loads(client.get("/api/export?format=json").content)
    sp = doc["filaments"][0]["spools"]
    assert sp[0]["remaining"] == 460 and sp[0]["status"] == "open" and "id" not in sp[0]
    assert "stock" not in doc["filaments"][0]
    # CSV heeft geen voorraad
    assert "spools" not in client.get("/api/export?format=csv").text.splitlines()[0]
    # Eigen export terugzetten: ongewijzigd, geen meldingen
    res = imp(client, json.dumps(doc), "backup.json")
    assert res["counts"]["unchanged"] == 1 and res["warnings"] == []
    # Andere stand in het bestand → gewijzigd, met samenvatting
    doc["filaments"][0]["spools"][0]["remaining"] = 300
    res = imp(client, json.dumps(doc), "backup.json")
    change = res["rows"][0]["changes"]
    assert res["counts"]["changed"] == 1 and change == [{"field": "spools", "label": "voorraad", "old": "1 spool · 460 g", "new": "1 spool · 300 g"}]
    imp(client, json.dumps(doc), "backup.json", dry_run=False)
    assert stock(client)["remaining"] == 300
    # Op een lege database: filament én voorraad terug
    client.delete("/api/filaments/F001")
    res = imp(client, json.dumps(doc), "backup.json", dry_run=False)
    assert res["counts"]["new"] == 1 and stock(client) == {"state": "ok", "spools": 1, "remaining": 300, "dry": 0, "value": None, "days_left": None, "per_week": None}


def test_import_without_spools_key_keeps_stock(client):
    make(client)
    add_spool(client)
    res = imp(client, json.dumps([{"id": "F001", "notes": "bijgewerkt"}]), "x.json", dry_run=False)
    assert res["counts"]["changed"] == 1
    assert stock(client)["spools"] == 1


def test_import_invalid_spool_is_row_error(client):
    make(client)
    data = [{"id": "F001", "spools": [{"net_weight": -5}, {"status": "half"}]}]
    res = imp(client, json.dumps(data), "x.json")
    row = res["rows"][0]
    assert row["action"] == "error"
    assert "spool 1: netto gewicht: moet minimaal 1 zijn" in row["errors"]
    assert any(e.startswith("spool 2: status") for e in row["errors"])
    res = imp(client, json.dumps([{"id": "F001", "spools": "veel"}]), "x.json")
    assert res["rows"][0]["errors"] == ["voorraad: moet een lijst met spools zijn"]
