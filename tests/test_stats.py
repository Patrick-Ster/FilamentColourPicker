import datetime as dt

from app import db, stats
from tests.conftest import make
from tests.test_spools import add_spool


def put_usage(client, rows):
    with db.connection(client.app.state.settings.db_path) as c:
        for fid, sid, grams, cost, source, when in rows:
            c.execute("INSERT INTO usage (spool_id, filament_id, grams, source, cost, created_at) VALUES (?,?,?,?,?,?)",
                      (sid, fid, grams, source, cost, when))


def test_months_back():
    assert stats.months_back(dt.date(2026, 2, 15), 4) == ["2025-11", "2025-12", "2026-01", "2026-02"]


def test_build(client):
    make(client)  # F001 eSun PETG Zwart
    make(client, material="PLA", color_name="Wit", color_hex="#ffffff")
    s = add_spool(client, net_weight=1000, status="open", remaining=500, price=20)
    today = dt.date.today()
    this = today.isoformat() + "T10:00:00+00:00"
    old = (today - dt.timedelta(days=800)).isoformat() + "T10:00:00+00:00"
    put_usage(client, [
        ("F001", s["id"], 100, 2.0, "print", this),
        ("F001", s["id"], 50, 1.0, "manual", this),
        ("F002", None, 30, None, "print", this),
        ("F001", s["id"], 999, None, "print", old),   # buiten 12 maanden
    ])
    r = client.get("/api/stats").json()
    assert len(r["months"]) == 12 and r["months"][-1]["month"] == today.isoformat()[:7]
    assert r["months"][-1] == {"month": today.isoformat()[:7], "grams": 180, "cost": 3.0, "prints": 2}
    assert r["totals"] == {"grams": 180, "cost": 3.0, "cost_grams": 150, "prints": 2, "entries": 3, "per_month": 15.0}
    assert [m["material"] for m in r["materials"]] == ["PETG", "PLA"]
    f1 = r["filaments"][0]
    assert f1["id"] == "F001" and f1["grams"] == 150 and f1["per_week"] == 150 and f1["remaining"] == 500
    assert f1["weeks_left"] == 3.3 and f1["rough"] is True
    assert r["filaments"][1]["remaining"] is None and r["filaments"][1]["weeks_left"] is None
    alles = client.get("/api/stats?months=all").json()
    assert alles["totals"]["grams"] == 1179 and alles["period_months"] >= 26
    assert client.get("/api/stats?months=0").status_code == 422
    assert client.get("/api/stats?months=x").status_code == 422


def test_empty(client):
    r = client.get("/api/stats?months=all").json()
    assert r["period_months"] == 1 and r["totals"]["grams"] == 0 and r["filaments"] == []


def test_deleted_filament_drops_its_usage(client):
    # usage.filament_id is ON DELETE CASCADE: verwijderen haalt ook het verbruik weg (archiveren niet).
    make(client)
    put_usage(client, [("F001", None, 40, None, "print", dt.date.today().isoformat() + "T08:00:00+00:00")])
    assert client.get("/api/stats").json()["totals"]["grams"] == 40
    client.delete("/api/filaments/F001")
    assert client.get("/api/stats").json()["totals"]["grams"] == 0
