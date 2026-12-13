import json

import pytest

from .conftest import KOTLIN_URL, make

python_only = pytest.mark.skipif(bool(KOTLIN_URL), reason="AI-sleutel en -vraag bestaan alleen op de server")


def stock(client, fid, grams=800, **kw):
    r = client.post(f"/api/filaments/{fid}/spools", json={"remaining": grams, "net_weight": 1000, **kw})
    assert r.status_code == 201, r.text


@pytest.fixture
def shelf(client):
    ids = {}
    for key, material, name, hex_, extra in [
        ("pla", "PLA+", "Zwart", "#1a1a1a", {}),
        ("petg", "PETG", "Wit", "#f5f5f5", {}),
        ("asa", "ASA", "Grijs", "#9e9e9e", {}),
        ("tpu", "TPU 95A", "Rood", "#c62828", {}),
        ("silk", "PLA Silk", "Goud", "#d4af37", {"finish": "silk"}),
        ("clear", "PETG", "Transparant", "#e0f0ff", {"finish": "transparent"}),
    ]:
        f = make(client, material=material, color_name=name, color_hex=hex_, **extra)
        ids[key] = f["id"]
        stock(client, f["id"], price=20 if key != "pla" else 15)
    return ids


def advise(client, **body):
    r = client.post("/api/advice", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_options(client):
    r = client.get("/api/advice/options").json()
    assert [p["id"] for p in r["purposes"]][:3] == ["buiten", "warm", "water"]
    assert {x["id"] for x in r["relations"]} == {"zelfde", "harmonie", "complementair", "contrast", "neutraal"}
    assert r["printer"] == {"name": None, "enclosed": False, "max_nozzle": 260, "max_bed": 100}
    assert r["ai"]["available"] is False


def test_outdoor_excludes_pla_and_warns_without_enclosure(client, shelf):
    r = advise(client, purpose="buiten")
    ids = [x["id"] for x in r["items"]]
    assert shelf["pla"] not in ids and shelf["silk"] not in ids
    assert r["excluded"][0]["reason"].startswith("PLA: wordt zacht in de zon")
    assert sorted(r["excluded"][0]["ids"]) == sorted([shelf["pla"], shelf["silk"]])
    asa = next(x for x in r["items"] if x["id"] == shelf["asa"])
    assert "zonder behuizing kans op kromtrekken en scheuren" in asa["warnings"]
    white = next(x for x in r["items"] if x["id"] == shelf["petg"])
    assert "lichte kleur: blijft koeler in de zon" in white["reasons"] and white["fit"] == "goed"
    assert r["tips"] and r["purpose_label"] == "Buiten / in de zon"
    # met behuizing wint ASA
    r2 = client.put("/api/settings", json={"printer": {"name": "Anycubic Kobra S1", "enclosed": True, "max_nozzle": 300, "max_bed": 110}})
    assert r2.status_code == 200, r2.text
    r = advise(client, purpose="buiten")
    assert r["items"][0]["id"] == shelf["asa"] and r["items"][0]["warnings"] == []
    assert r["printer"]["name"] == "Anycubic Kobra S1"


def test_printer_limits(client, shelf):
    client.put("/api/settings", json={"printer": {"enclosed": False, "max_nozzle": 230, "max_bed": 100}})
    r = advise(client, purpose="sterk")
    ids = [x["id"] for x in r["items"]]
    assert shelf["petg"] not in ids and shelf["asa"] not in ids
    assert any(e["reason"] == "je printer haalt geen 240 °C (max. 230 °C)" for e in r["excluded"])
    # eigen temperatuur van het filament telt boven de typische
    cool = make(client, material="PETG", color_name="Blauw", color_hex="#1e88e5", nozzle_temp=228, bed_temp=70)
    stock(client, cool["id"])
    assert cool["id"] in [x["id"] for x in advise(client, purpose="sterk")["items"]]
    assert client.put("/api/settings", json={"printer": {"max_nozzle": 900}}).status_code == 422
    assert client.put("/api/settings", json={"printer": {"max_nozzle": 260, "foo": 1}}).status_code == 422
    r = client.put("/api/settings", json={"printer": None}).json()
    assert r["printer"]["max_nozzle"] == 260 and "printer" not in r["changed"]


def test_purpose_colour_preferences(client, shelf):
    lamp = advise(client, purpose="licht")
    assert lamp["items"][0]["id"] == shelf["clear"] and "doorschijnend" in lamp["items"][0]["reasons"]
    deco = advise(client, purpose="decoratie")
    assert deco["items"][0]["id"] == shelf["silk"]
    flex = advise(client, purpose="flexibel")
    assert [x["id"] for x in flex["items"]] == [shelf["tpu"]]
    cheap = advise(client, purpose="prototype")
    assert cheap["items"][0]["id"] == shelf["pla"] and "goedkoopste per kg" in cheap["items"][0]["reasons"]


def test_colour_relations(client, shelf):
    same = advise(client, color_hex="#c0392b", relation="zelfde")
    assert same["items"][0]["id"] == shelf["tpu"] and "kleur komt overeen" in same["items"][0]["reasons"]
    assert same["color"] == {"hex": "#C0392B", "relation": "zelfde", "targets": ["#C0392B"]}
    neutral = advise(client, color_hex="#c0392b", relation="neutraal")
    assert {x["id"] for x in neutral["items"]} == {shelf["pla"], shelf["petg"], shelf["asa"], shelf["clear"]}
    contrast = advise(client, color_hex="#202020", relation="contrast")
    assert contrast["items"][0]["id"] == shelf["petg"]
    comp = advise(client, color_hex="#1565c0", relation="complementair")
    assert comp["items"][0]["id"] == shelf["silk"] and len(comp["color"]["targets"]) == 1
    harm = advise(client, color_hex="#1565c0", relation="harmonie")
    assert len(harm["color"]["targets"]) == 2
    # toepassing + kleur samen
    both = advise(client, purpose="buiten", color_hex="#ffffff", relation="zelfde")
    assert both["items"][0]["id"] == shelf["petg"]


def test_grams_stock_and_validation(client, shelf):
    r = advise(client, purpose="decoratie", grams=900)
    silk = next(x for x in r["items"] if x["id"] == shelf["silk"])
    assert "te weinig: nog 800 g, nodig 900 g" in silk["warnings"]
    empty = make(client, material="PLA", color_name="Blauw", color_hex="#1e88e5")
    assert empty["id"] not in [x["id"] for x in advise(client, purpose="decoratie", limit=50)["items"]]
    r = advise(client, purpose="decoratie", in_stock=False, limit=50)
    x = next(x for x in r["items"] if x["id"] == empty["id"])
    assert "niet op voorraad" in x["warnings"]
    for bad in ({"purpose": "maan"}, {"color_hex": "blauw"}, {"relation": "x", "color_hex": "#ffffff"}, {"limit": 0}, {"foo": 1}):
        assert client.post("/api/advice", json=bad).status_code == 422, bad


def test_ai_without_key(client, shelf):
    r = client.post("/api/ai/advice", json={"question": "Wat past bij mijn blauwe bureau?"})
    assert r.status_code == 409


@python_only
def test_ai_key_storage(client, settings, shelf):
    assert client.put("/api/ai/key", json={"key": "geheim"}).status_code == 422
    r = client.put("/api/ai/key", json={"key": "sk-ant-test-123"})
    assert r.json() == {"available": True, "source": "app", "model": r.json()["model"]}
    path = settings.data_dir / "ai-key"
    assert path.read_text() == "sk-ant-test-123" and oct(path.stat().st_mode & 0o777) == "0o600"
    assert "sk-ant" not in json.dumps(client.get("/api/settings").json())
    assert "sk-ant" not in client.get("/api/export?format=json").text
    assert client.put("/api/ai/key", json={"key": ""}).json()["available"] is False
    assert not path.exists()


@python_only
def test_ai_advice_filters_unknown_ids(client, settings, shelf, monkeypatch):
    import anthropic

    from app import ai

    sent = {}

    class Block:
        type = "text"
        text = json.dumps({"answer": "Neem ASA.", "picks": [
            {"filament_id": shelf["asa"], "reason": "UV-bestendig"},
            {"filament_id": "F999", "reason": "bestaat niet"},
            {"filament_id": shelf["asa"], "reason": "dubbel"},
        ]})

    class Resp:
        stop_reason = "end_turn"
        content = [Block()]
        model = "claude-opus-5-5"

    class Fake:
        def __init__(self, **kw):
            sent["client"] = kw
            self.beta = self
            self.messages = self

        def create(self, **kw):
            sent["req"] = kw
            return Resp()

    monkeypatch.setattr(anthropic, "Anthropic", Fake)
    ai.save_key(settings.data_dir, "sk-ant-test-123")
    r = client.post("/api/ai/advice", json={"question": "Een plantenbak voor op het balkon", "purpose": "buiten", "lang": "en"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["answer"] == "Neem ASA."
    assert [p["filament_id"] for p in out["picks"]] == [shelf["asa"]]
    assert out["picks"][0]["name"] == "eSun ASA Grijs" and out["picks"][0]["stock"] == "ok"
    req = sent["req"]
    assert sent["client"]["api_key"] == "sk-ant-test-123"
    assert req["model"] == ai.MODEL and req["fallbacks"] == "default"
    assert req["output_config"]["format"]["type"] == "json_schema"
    body = req["messages"][0]["content"]
    assert "English" in body and "plantenbak" in body and shelf["asa"] in body
    # weigering
    Resp.stop_reason = "refusal"
    assert client.post("/api/ai/advice", json={"question": "Een plantenbak"}).status_code == 502
