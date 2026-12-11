"""Overzicht Vandaag: /api/today."""
import datetime as dt

from app import db, today
from tests.conftest import make
from tests.test_usage import load, spool


def ago(days):
    return (dt.date.today() - dt.timedelta(days=days)).isoformat()


def test_today_empty(client):
    r = client.get("/api/today")
    assert r.status_code == 200
    assert r.json() == {"printers": [], "low": [], "drying": [], "recent": [], "jobs": [], "backup": None}


def test_today_combines_printer_low_drying_recent(client):
    make(client)                                             # F001 PETG Zwart
    make(client, color_name="Wit", color_hex="#ffffff")      # F002
    make(client, color_name="Rood", color_hex="#cc0000")     # F003
    make(client, color_name="Blauw", color_hex="#0000cc", archived=True)  # F004, gearchiveerd
    a = spool(client, remaining=900, opened_at=ago(2))       # F001 ruim op voorraad, in printer
    load(client, a["id"], "Kobra", 2)
    spool(client, "F002", remaining=80, opened_at=ago(60))   # bijna op én moet drogen (PETG: 30 dagen)
    spool(client, "F003", status="empty", remaining=0)       # op
    spool(client, "F004", remaining=10)                      # gearchiveerd: niet in "bijna op"
    r = client.post("/api/usage", json={"printer": "Kobra", "slot": 2, "grams": 25, "job": "houder.gcode"})
    assert r.status_code == 200, r.text

    data = client.get("/api/today").json()
    assert data["printers"][0]["printer"] == "Kobra" and data["printers"][0]["spools"][0]["filament_id"] == "F001"
    # op eerst, dan minst over; gearchiveerd niet
    assert [(f["filament_id"], f["state"]) for f in data["low"]] == [("F003", "empty"), ("F002", "low")]
    assert data["low"][1]["remaining"] == 80 and data["low"][1]["name"] == "eSun PETG Wit"
    assert [d["filament_id"] for d in data["drying"]] == ["F002"]
    assert len(data["recent"]) == 1
    u = data["recent"][0]
    assert (u["filament_id"], u["grams"], u["source"], u["job"], u["color_hex"]) == ("F001", 25, "print", "houder.gcode", "#1A1A1A")


def test_recent_only_last_48_hours_newest_first(client):
    make(client)
    s = spool(client)
    now = dt.datetime.now(dt.timezone.utc)
    with db.connection(client.app.state.settings.db_path) as c:
        for hours, grams in ((72, 1), (30, 2), (1, 3)):
            c.execute(
                "INSERT INTO usage (spool_id, filament_id, grams, source, created_at) VALUES (?, 'F001', ?, 'manual', ?)",
                (s["id"], grams, (now - dt.timedelta(hours=hours)).isoformat(timespec="seconds")),
            )
        rows = today.recent_usage(c, now)
    assert [r["grams"] for r in rows] == [3, 2]


def test_recent_keeps_rows_of_deleted_spool(client):
    make(client)
    s = spool(client)
    client.post(f"/api/spools/{s['id']}/use", json={"grams": 40})
    assert client.delete(f"/api/spools/{s['id']}").status_code in (200, 204)
    rec = client.get("/api/today").json()["recent"]
    assert rec and rec[0]["spool_id"] is None and rec[0]["filament_id"] == "F001"
