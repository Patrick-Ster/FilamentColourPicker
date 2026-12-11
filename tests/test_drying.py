import datetime as dt

from fastapi.testclient import TestClient

from app import drying
from app.main import Settings, create_app
from tests.conftest import make

TODAY = dt.date.today()


def ago(days):
    return (TODAY - dt.timedelta(days=days)).isoformat()


def spool(client, fid="F001", **kw):
    body = {"net_weight": 1000, "status": "open", "remaining": 800, **kw}
    r = client.post(f"/api/filaments/{fid}/spools", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_parse_days():
    t = drying.parse_days("petg=21, PLA=0,  bogus, PA=x, TPU=-3")
    assert t["PETG"] == 21 and t["PLA"] == 0 and t["PA"] == drying.DEFAULT_DAYS["PA"] and t["TPU"] == 14
    assert drying.parse_days(None) == drying.DEFAULT_DAYS


def test_limit_per_material():
    t = drying.DEFAULT_DAYS
    assert drying.limit_for("PA12-CF", t) == 7
    assert drying.limit_for("Nylon", t) == 7
    assert drying.limit_for("PETG", t) == 30
    assert drying.limit_for("PLA Silk", t) == 90
    assert drying.limit_for("PLA", {**t, "PLA": 0}) is None


def test_state_counts_from_latest_date():
    t = drying.DEFAULT_DAYS
    s = {"status": "open", "opened_at": ago(40), "dried_at": ago(10)}
    st = drying.state(s, "PETG", t, TODAY)
    assert st.since == ago(10) and st.days == 10 and st.limit == 30 and not st.due
    st = drying.state({**s, "dried_at": None}, "PETG", t, TODAY)
    assert st.days == 40 and st.due
    assert not drying.state({**s, "status": "sealed"}, "PA", t, TODAY).due
    assert not drying.state({**s, "status": "empty"}, "PA", t, TODAY).due
    # dried_at in de toekomst of onzin: geen negatieve dagen / geen crash
    assert drying.state({"status": "open", "opened_at": "nonsense"}, "PA", t).since is None


def test_spool_and_stock_report_drying(client):
    make(client)  # eSun PETG Zwart
    a = spool(client, opened_at=ago(45))
    spool(client, opened_at=ago(3))
    spool(client, status="sealed", remaining=None)
    assert a["dry"] == {"since": ago(45), "days": 45, "limit": 30, "due": True}
    listed = {s["id"]: s["dry"]["due"] for s in client.get("/api/filaments/F001/spools").json()}
    assert sum(listed.values()) == 1
    f = client.get("/api/filaments/F001").json()
    assert f["stock"]["dry"] == 1
    assert [x["stock"]["dry"] for x in client.get("/api/filaments").json()] == [1]


def test_dried_resets_and_overview(client):
    make(client)
    make(client, material="PA-CF", color_name="Grijs", color_hex="#808080")
    a = spool(client, opened_at=ago(45))
    b = spool(client, "F002", opened_at=ago(10))
    over = client.get("/api/drying").json()
    # PA-CF is 3 dagen over een termijn van 7 (43%), PETG 15 over 30 (50%): PETG eerst
    assert [x["filament_id"] for x in over] == ["F001", "F002"]
    assert over[1]["over"] == 3 and over[1]["name"] == "eSun PA-CF Grijs"
    r = client.post(f"/api/spools/{a['id']}/dried")
    assert r.status_code == 200 and r.json()["dried_at"] == TODAY.isoformat() and not r.json()["dry"]["due"]
    r = client.post(f"/api/spools/{b['id']}/dried", json={"date": ago(1)})
    assert r.json()["dry"]["days"] == 1
    assert client.get("/api/drying").json() == []
    assert client.get("/api/filaments/F001").json()["stock"]["dry"] == 0


def test_dried_rules(client):
    make(client)
    sealed = spool(client, status="sealed", remaining=None)
    r = client.post(f"/api/spools/{sealed['id']}/dried").json()
    assert r["status"] == "open" and r["opened_at"] == TODAY.isoformat()
    empty = spool(client, status="empty")
    assert client.post(f"/api/spools/{empty['id']}/dried").status_code == 409
    assert client.post("/api/spools/999/dried").status_code == 404
    assert client.post(f"/api/spools/{sealed['id']}/dried", json={"date": "gisteren"}).status_code == 422


def test_dry_days_setting(tmp_path):
    settings = Settings(data_dir=tmp_path, auth_mode="off", dry_days=drying.parse_days("PETG=0"))
    with TestClient(create_app(settings)) as c:
        make(c)
        s = spool(c, opened_at=ago(400))
        assert s["dry"]["limit"] is None and not s["dry"]["due"]
        assert c.get("/api/session").json()["dry_days"]["PETG"] == 0
