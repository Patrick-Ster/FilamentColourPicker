from fastapi.testclient import TestClient

from app.main import Settings, create_app
from tests.conftest import make

READONLY = ("photo", "calibrated", "stock", "variants", "created_at", "updated_at")


def edit(client, fid, **changes):
    body = {k: v for k, v in client.get(f"/api/filaments/{fid}").json().items() if k not in READONLY}
    body.update(changes)
    r = client.put(f"/api/filaments/{fid}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_create_update_delete_logged(client):
    make(client, flow_ratio=0.98)
    edit(client, "F001", flow_ratio=0.965, notes="na drogen")
    edit(client, "F001", notes="na drogen")  # niets gewijzigd → geen regel
    h = client.get("/api/filaments/F001/history").json()
    assert [e["kind"] for e in h] == ["update", "create"]
    upd = h[0]
    assert upd["before"] == {"flow_ratio": 0.98, "notes": None} and upd["after"] == {"flow_ratio": 0.965, "notes": "na drogen"}
    assert upd["user"] == "thuisnetwerk" and upd["calibration"] and upd["label"] == "F001 eSun PETG Zwart"
    client.delete("/api/filaments/F001")
    log = client.get("/api/history").json()
    assert log[0]["kind"] == "delete" and log[0]["filament_id"] is None and log[0]["label"].startswith("F001")
    assert all(e["filament_id"] is None for e in log)  # geschiedenis blijft, zonder koppeling


def test_rename_logged_and_followed(client):
    make(client)
    edit(client, "F001", id="F020")
    h = client.get("/api/filaments/F020/history").json()
    assert h[0]["before"]["id"] == "F001" and h[0]["after"]["id"] == "F020"
    assert len(h) == 2  # aanmaken volgt de nieuwe ID


def test_restore_base_calibration(client):
    make(client, flow_ratio=0.98, pressure_advance=0.04)
    edit(client, "F001", flow_ratio=0.95, pressure_advance=0.03, notes="slechte batch")
    hid = client.get("/api/filaments/F001/history").json()[0]["id"]
    f = client.post(f"/api/history/{hid}/restore").json()
    assert f["flow_ratio"] == 0.98 and f["pressure_advance"] == 0.04
    assert f["notes"] == "slechte batch"  # alleen kalibratie wordt teruggezet
    h = client.get("/api/filaments/F001/history").json()
    assert h[0]["kind"] == "restore" and h[0]["after"]["_van"] == hid and h[0]["calibration"]
    # terugzetten is zelf ook terug te draaien
    f = client.post(f"/api/history/{h[0]['id']}/restore").json()
    assert f["flow_ratio"] == 0.95


def test_restore_variant(client):
    make(client)
    client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 0.97})
    client.put("/api/filaments/F001/variants/0.6", json={"flow_ratio": 0.95, "max_volumetric_speed": 25})
    h = client.get("/api/filaments/F001/history").json()
    assert h[0]["kind"] == "variant" and h[0]["nozzle"] == "0.6"
    assert h[0]["before"] == {"flow_ratio": 0.97, "max_volumetric_speed": None}
    f = client.post(f"/api/history/{h[0]['id']}/restore").json()
    assert f["variants"]["0.6"] == {"flow_ratio": 0.97}
    client.delete("/api/filaments/F001/variants/0.6")
    h = client.get("/api/filaments/F001/history").json()
    assert h[0]["kind"] == "variant-delete" and h[0]["before"] == {"flow_ratio": 0.97}


def test_restore_errors(client):
    make(client)
    edit(client, "F001", notes="alleen notitie")
    hid = client.get("/api/filaments/F001/history").json()[0]["id"]
    assert client.post(f"/api/history/{hid}/restore").status_code == 409
    assert client.post("/api/history/999/restore").status_code == 404


def test_import_logged(client):
    make(client, flow_ratio=0.98)
    doc = client.get("/api/export?format=json").json()
    doc["filaments"][0]["flow_ratio"] = 0.96
    import json
    client.post("/api/import?dry_run=false", files={"file": ("b.json", json.dumps(doc).encode(), "application/json")})
    e = client.get("/api/filaments/F001/history").json()[0]
    assert e["kind"] == "import" and e["after"] == {"flow_ratio": 0.96}


def test_history_paging(client):
    make(client)
    for i in range(5):
        edit(client, "F001", notes=f"n{i}")
    page1 = client.get("/api/history?limit=3").json()
    page2 = client.get(f"/api/history?limit=3&before_id={page1[-1]['id']}").json()
    assert len(page1) == 3 and len(page2) == 3 and page2[0]["id"] < page1[-1]["id"]


def test_user_is_logged_from_outside(tmp_path):
    s = Settings(data_dir=tmp_path / "d", auth_username="anna", auth_password="geheim-wachtwoord")
    with TestClient(create_app(s), client=("8.8.8.8", 1)) as c:
        c.post("/login", data={"username": "anna", "password": "geheim-wachtwoord"})
        assert make(c)["id"] == "F001"
        assert c.get("/api/history").json()[0]["user"] == "anna"
