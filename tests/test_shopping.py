"""Bestellijst (app/shopping.py): wat staat erop, laatste/goedkoopste aankoop, afvinken, met de hand, tekst."""
from app import db
from tests.conftest import make
from tests.test_usage import spool


def backdate(client, days=10):
    """Bestaande spools (en lijstregels) ouder maken, zodat 'nieuwe spool na afvinken' te testen is."""
    with db.connection(client.app.state.settings.db_path) as c:
        c.execute("UPDATE spools SET created_at = datetime(created_at, ?) || '+00:00'", (f"-{days} days",))
        c.execute("UPDATE spools SET created_at = replace(created_at, ' ', 'T')")


def items(client):
    r = client.get("/api/shopping")
    assert r.status_code == 200, r.text
    return r.json()["items"]


def test_empty_without_stock(client):
    make(client)
    assert items(client) == []
    assert "Niets te bestellen" in client.get("/api/shopping.txt").text


def test_low_stock_with_last_and_best_purchase(client):
    make(client)                                             # F001
    make(client, color_name="Wit", color_hex="#ffffff")       # F002, ruim voorraad
    spool(client, status="empty", remaining=0, price=19.99, shop="Amazon")
    spool(client, remaining=100, price=24.99, shop="bol")
    spool(client, "F002", remaining=900, price=20, shop="bol")
    got = items(client)
    assert [x["filament_id"] for x in got] == ["F001"]
    x = got[0]
    assert x["state"] == "low" and x["remaining"] == 100 and not x["manual"] and x["ordered_at"] is None
    assert x["last"]["shop"] == "bol" and x["last"]["price"] == 24.99 and x["last"]["price_per_kg"] == 24.99
    assert x["best"]["shop"] == "Amazon" and x["best"]["price_per_kg"] == 19.99
    text = client.get("/api/shopping.txt").text
    assert "bol:\n- F001 eSun PETG Zwart — laatst € 24,99" in text
    en = client.get("/api/shopping.txt?lang=en").text
    assert en.startswith("Shopping list Filament wheel") and "- F001 eSun PETG Zwart — last € 24.99" in en


def test_best_only_when_cheaper(client):
    make(client)
    spool(client, status="empty", remaining=0, price=30, shop="A")
    spool(client, remaining=50, price=25, shop="B", net_weight=1000)
    assert items(client)[0]["best"] is None


def test_manual_and_order_flow(client):
    make(client)
    make(client, color_name="Wit", color_hex="#ffffff")
    spool(client, remaining=900)
    spool(client, "F002", remaining=50)
    backdate(client)
    r = client.put("/api/shopping/f1", json={"manual": True})
    assert r.status_code == 200, r.text
    ids = [(x["filament_id"], x["state"]) for x in r.json()["items"]]
    assert ids == [("F002", "low"), ("F001", "manual")]
    # Afvinken: blijft staan, maar onderaan en met datum.
    got = client.put("/api/shopping/F002", json={"ordered": True}).json()["items"]
    assert [x["filament_id"] for x in got] == ["F001", "F002"] and got[1]["ordered_at"]
    first = got[1]["ordered_at"]
    assert client.put("/api/shopping/F002", json={"ordered": True}).json()["items"][1]["ordered_at"] == first
    assert "F002" not in client.get("/api/shopping.txt").text   # besteld: niet meer in de te-bestellen-tekst
    # Bestelling binnen: nieuwe spool → rij vervalt; F002 heeft nu genoeg en staat er niet meer op.
    spool(client, "F002", status="sealed", remaining=1000)
    assert [x["filament_id"] for x in items(client)] == ["F001"]
    # Handmatig eraf.
    client.put("/api/shopping/F001", json={"manual": False})
    assert items(client) == []


def test_unorder_and_errors(client):
    make(client)
    spool(client, remaining=10)
    backdate(client)
    client.put("/api/shopping/F001", json={"ordered": True})
    assert items(client)[0]["ordered_at"]
    client.put("/api/shopping/F001", json={"ordered": False})
    assert items(client)[0]["ordered_at"] is None
    assert client.put("/api/shopping/F099", json={"manual": True}).status_code == 404
    assert client.put("/api/shopping/F001", json={"x": 1}).status_code == 422


def test_deleting_filament_removes_row(client):
    make(client)
    client.put("/api/shopping/F001", json={"manual": True})
    assert client.delete("/api/filaments/F001").status_code == 204
    with db.connection(client.app.state.settings.db_path) as c:
        assert c.execute("SELECT COUNT(*) FROM shopping").fetchone()[0] == 0
