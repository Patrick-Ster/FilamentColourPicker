import pytest

from app.colors import color_distance, delta_e, match_label
from tests.conftest import make


# Referentieparen uit Sharma, Wu & Dalal (2005), tabel 1.
@pytest.mark.parametrize("lab1,lab2,expected", [
    ((50.0, 2.6772, -79.7751), (50.0, 0.0, -82.7485), 2.0425),
    ((50.0, 3.1571, -77.2803), (50.0, 0.0, -82.7485), 2.8615),
    ((50.0, 2.5, 0.0), (73.0, 25.0, -18.0), 27.1492),
    ((60.2574, -34.0099, 36.2677), (60.4626, -34.1751, 39.4387), 1.2644),
    ((22.7233, 20.0904, -46.6940), (23.0331, 14.9730, -42.5619), 2.0373),
    ((90.8027, -2.0831, 1.4410), (91.1528, -1.6435, 0.0447), 1.4441),
])
def test_ciede2000_reference(lab1, lab2, expected):
    assert delta_e(lab1, lab2) == pytest.approx(expected, abs=1e-4)


def test_distance_basics():
    assert color_distance("#ff0000", "#FF0000") == 0
    assert color_distance("#000000", "#ffffff") == pytest.approx(100, abs=0.01)
    assert color_distance("#ff0000", "#fe0101") < 1
    assert match_label(0.5) == "vrijwel gelijk" and match_label(12) == "andere kleur"


def test_match_endpoint(client):
    make(client, color_name="Rood", color_hex="#c62828")
    make(client, color_name="Oranje", color_hex="#ef6c00")
    make(client, color_name="Zwart", color_hex="#111111")
    make(client, color_name="Regenboog", color_hex="#000000", finish="multicolor", extra_colors=["#d03030"])
    r = client.get("/api/match?hex=cc2a2a&limit=3").json()
    assert r["hex"] == "#CC2A2A"
    ids = [m["id"] for m in r["matches"]]
    assert ids[0] == "F001" and "F004" in ids[:2]  # multicolor telt via de extra kleur
    multi = next(m for m in r["matches"] if m["id"] == "F004")
    assert multi["matched_hex"] == "#D03030"
    assert r["matches"][0]["delta_e"] < 2 and r["matches"][0]["label"] == "vrijwel gelijk"
    assert len(r["matches"]) == 3


def test_match_filters(client):
    make(client, color_name="Rood", color_hex="#c62828")
    f2 = make(client, color_name="Rood 2", color_hex="#c62929")
    body = {k: v for k, v in f2.items() if k not in ("photo", "calibrated", "stock", "variants", "created_at", "updated_at")}
    body["archived"] = True
    client.put("/api/filaments/F002", json=body)
    assert [m["id"] for m in client.get("/api/match?hex=%23c62828").json()["matches"]] == ["F001"]
    assert len(client.get("/api/match?hex=%23c62828&archived=true").json()["matches"]) == 2
    assert client.get("/api/match?hex=%23c62828&in_stock=true").json()["matches"] == []
    client.post("/api/filaments/F001/spools", json={"net_weight": 1000})
    assert len(client.get("/api/match?hex=%23c62828&in_stock=true").json()["matches"]) == 1
    assert client.get("/api/match?hex=nope").status_code == 422
