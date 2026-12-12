"""Voorspelling 'op over ~N dagen' (app/forecast.py) in de voorraad en bij Vandaag."""
import datetime as dt

from app import db, forecast
from tests.conftest import make
from tests.test_usage import spool


def add_usage(client, fid, rows):
    """rows: (dagen geleden, gram)."""
    now = dt.datetime.now(dt.timezone.utc)
    with db.connection(client.app.state.settings.db_path) as c:
        for days, grams in rows:
            c.execute(
                "INSERT INTO usage (filament_id, grams, source, created_at) VALUES (?, ?, 'print', ?)",
                (fid, grams, (now - dt.timedelta(days=days)).isoformat(timespec="seconds")),
            )


def stock(client, fid="F001"):
    return client.get(f"/api/filaments/{fid}").json()["stock"]


def test_no_forecast_without_enough_usage(client):
    make(client)
    spool(client, remaining=800)
    assert stock(client)["days_left"] is None
    add_usage(client, "F001", [(3, 50)])            # één regel: te weinig
    assert stock(client)["days_left"] is None
    add_usage(client, "F001", [(2, 5)])             # twee regels maar 55 g... wel genoeg
    assert stock(client)["days_left"] is not None
    make(client, color_name="Wit", color_hex="#ffffff")
    spool(client, "F002", remaining=800)
    add_usage(client, "F002", [(3, 8), (2, 8)])     # 16 g: onder MIN_GRAMS
    assert stock(client, "F002")["days_left"] is None


def test_rate_over_span_since_first_usage(client):
    make(client)
    spool(client, remaining=700)
    # 30 dagen geleden begonnen, 300 g → 10 g/dag → 70 dagen, 70 g/week
    add_usage(client, "F001", [(30, 100), (20, 100), (5, 100)])
    st = stock(client)
    assert (st["days_left"], st["per_week"]) == (70, 70)
    # verbruik ouder dan 90 dagen telt niet mee
    add_usage(client, "F001", [(120, 5000)])
    assert stock(client)["days_left"] == 70


def test_minimum_span_two_weeks(client):
    make(client)
    spool(client, remaining=1400)
    add_usage(client, "F001", [(1, 70), (0, 70)])   # 140 g in 1 dag → gerekend over 14 dagen = 10 g/dag
    st = stock(client)
    assert (st["days_left"], st["per_week"]) == (140, 70)


def test_empty_and_unknown_have_no_forecast(client):
    make(client)
    spool(client, status="empty", remaining=0)
    add_usage(client, "F001", [(10, 100), (5, 100)])
    assert stock(client)["state"] == "empty" and stock(client)["days_left"] is None
    make(client, color_name="Wit", color_hex="#ffffff")
    add_usage(client, "F002", [(10, 100), (5, 100)])
    assert stock(client, "F002")["state"] == "unknown" and stock(client, "F002")["days_left"] is None


def test_today_lists_soon_empty(client):
    make(client)                                          # F001: 300 g, 30 g/dag → 10 dagen: binnenkort op
    make(client, color_name="Wit", color_hex="#ffffff")   # F002: bijna op (100 g), geen verbruik
    make(client, color_name="Rood", color_hex="#cc0000")  # F003: 900 g, 10 g/dag → 90 dagen: niet in de lijst
    spool(client, "F001", remaining=300)
    spool(client, "F002", remaining=100)
    spool(client, "F003", remaining=900)
    add_usage(client, "F001", [(14, 140), (7, 140), (1, 140)])
    add_usage(client, "F003", [(14, 70), (7, 70)])
    low = client.get("/api/today").json()["low"]
    assert [(x["filament_id"], x["state"], x["days_left"]) for x in low] == [("F002", "low", None), ("F001", "soon", 10)]


def test_estimate_limits():
    assert forecast.estimate(0, 5.0) == (None, None)
    assert forecast.estimate(100, None) == (None, None)
    assert forecast.estimate(10**6, 0.01) == (forecast.MAX_DAYS, 0)
    assert forecast.estimate(100, 3.0) == (33, 21)
