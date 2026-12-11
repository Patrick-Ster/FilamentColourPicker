import json

from app import spools
from tests.conftest import make
from tests.test_spools import add_spool, imp, stock


def usage_rows(client):
    from app import db
    with db.connection(client.app.state.settings.db_path) as c:
        return [dict(r) for r in c.execute("SELECT grams, source, cost FROM usage ORDER BY id")]


def test_parse_price():
    assert spools.parse_price("€ 22,99") == 22.99
    assert spools.parse_price("1.234,50") == 1234.5
    assert spools.parse_price("22.99") == 22.99
    assert spools.parse_price("  ") is None
    assert spools.parse_price("gratis") == "gratis"


def test_cost_of():
    assert spools.cost_of({"price": 20.0, "net_weight": 1000}, 50) == 1.0
    assert spools.cost_of({"price": None, "net_weight": 1000}, 50) is None
    assert spools.cost_of({"price": 25.0, "net_weight": 750}, 30) == 1.0
    assert spools.cost_of({"price": 25.0, "net_weight": 750}, 0) is None


def test_spool_price_fields_and_value(client):
    make(client)
    s = add_spool(client, net_weight=1000, status="open", remaining=600, price="19,99", shop="bol")
    assert s["price"] == 19.99 and s["shop"] == "bol" and s["price_per_kg"] == 19.99 and s["value"] == 11.99
    t = add_spool(client, net_weight=750, price=24)
    assert t["price_per_kg"] == 32.0 and t["value"] == 24.0
    add_spool(client)  # zonder prijs telt niet mee
    assert stock(client)["value"] == 35.99
    bad = client.post("/api/filaments/F001/spools", json={"price": "gratis"})
    assert bad.status_code == 422
    assert client.post("/api/filaments/F001/spools", json={"price": -1}).status_code == 422


def test_usage_cost_logged(client):
    make(client)
    s = add_spool(client, net_weight=1000, tare_weight=200, status="open", remaining=800, price=20)
    client.post(f"/api/spools/{s['id']}/use", json={"grams": 50})
    client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 950})  # 750 → 750, geen verschil
    client.post(f"/api/spools/{s['id']}/weigh", json={"gross": 900})  # 50 g minder
    client.post(f"/api/spools/{s['id']}/load", json={"printer": "Kobra"})
    r = client.post("/api/usage", json={"printer": "Kobra", "grams": 25}).json()
    assert r["cost"] == 0.5
    assert usage_rows(client) == [
        {"grams": 50, "source": "manual", "cost": 1.0},
        {"grams": 50, "source": "weigh", "cost": 1.0},
        {"grams": 25, "source": "print", "cost": 0.5},
    ]
    # zonder prijs: cost leeg
    u = add_spool(client, status="open", remaining=500)
    client.post(f"/api/spools/{u['id']}/use", json={"grams": 10})
    assert usage_rows(client)[-1]["cost"] is None


def test_stock_csv_prices(client):
    make(client)
    add_spool(client, net_weight=1000, status="open", remaining=500, price=20, shop="Amazon")
    add_spool(client, net_weight=1000, price=22.5, shop="bol")
    lines = client.get("/api/stock.csv").content.decode("utf-8-sig").splitlines()
    assert lines[1].endswith(",32.50,22.50,22.50,bol"), lines[1]


def test_export_import_prices(client):
    make(client)
    add_spool(client, price=21.5, shop="bol")
    doc = json.loads(client.get("/api/export?format=json").content)
    sp = doc["filaments"][0]["spools"][0]
    assert sp["price"] == 21.5 and sp["shop"] == "bol"
    assert imp(client, json.dumps(doc), "b.json")["counts"]["unchanged"] == 1
    # Oudere back-up zonder prijsvelden: geen wijziging, prijs blijft staan
    for k in ("price", "shop"):
        del doc["filaments"][0]["spools"][0][k]
    res = imp(client, json.dumps(doc), "b.json", dry_run=False)
    assert res["counts"]["unchanged"] == 1
    assert client.get("/api/filaments/F001/spools").json()[0]["price"] == 21.5
    # Prijs gewijzigd in het bestand → gewijzigd
    doc["filaments"][0]["spools"][0]["price"] = 18
    assert imp(client, json.dumps(doc), "b.json")["counts"]["changed"] == 1


def test_money_rounds_half_up():
    assert spools.cost_of({"price": 24.75, "net_weight": 750}, 15) == 0.5
    assert spools.money(0.125) == 0.13 and spools.money(2.675) == 2.68
