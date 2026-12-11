import re

from fastapi.testclient import TestClient

from app import labels
from app.main import Settings, create_app

from .conftest import make


def ids(page: str) -> list[str]:
    return re.findall(r'<div class="label" data-id="(F\d{3})"', page)


def test_default_all_active_with_qr_to_own_address(client):
    make(client)
    make(client, color_name="Wit", color_hex="#ffffff")
    make(client, color_name="Oud", color_hex="#777777", archived=True)
    r = client.get("/labels")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    assert r.headers["cache-control"] == "no-store"
    page = r.text
    assert ids(page) == ["F001", "F002"]
    assert labels.qr_svg("http://testserver/f/F001") in page
    assert 'class="sw" style="background:#1A1A1A"' in page.replace("#1a1a1a", "#1A1A1A")  # kleurbolletje standaard aan
    assert "@page { size: A4; margin: 0; }" in page and "repeat(3, 70mm)" in page
    assert "2 labels op 1 vel" in page
    # gearchiveerde ook
    assert ids(client.get("/labels?format=a4-24&archived=1").text) == ["F001", "F002", "F003"]


def test_address_sources(client, settings):
    make(client)
    page = client.get("/labels?base=https://filament.voorbeeld.nl/").text
    assert labels.qr_svg("https://filament.voorbeeld.nl/f/F001") in page
    page = client.get("/labels?base=javascript:alert(1)").text  # ongeldig → eigen adres
    assert labels.qr_svg("http://testserver/f/F001") in page
    page = client.get("/labels", headers={"x-forwarded-proto": "https", "host": "filament.thuis.nl"}).text
    assert labels.qr_svg("https://filament.thuis.nl/f/F001") in page
    assert "thuisnetwerkadres" not in page
    page = client.get("/labels?base=http://192.168.1.10:8090").text
    assert "thuisnetwerkadres" in page


def test_public_url_setting(tmp_path):
    s = Settings(data_dir=tmp_path / "d", public_url="https://filament.example.org")
    with TestClient(create_app(s), client=("192.168.1.20", 5)) as c:
        make(c)
        assert labels.qr_svg("https://filament.example.org/f/F001") in c.get("/labels").text


def test_selection_stock_material(client):
    make(client)                                                      # F001 PETG
    make(client, material="PLA", color_name="Wit", color_hex="#ffffff")  # F002 PLA
    make(client, material="PLA", color_name="Rood", color_hex="#cc0000")  # F003 PLA
    client.post("/api/filaments/F002/spools", json={"net_weight": 1000, "status": "open", "remaining": 600})
    client.post("/api/filaments/F003/spools", json={"net_weight": 1000, "status": "empty", "remaining": 0})
    assert ids(client.get("/labels?which=stock").text) == ["F002"]
    assert ids(client.get("/labels?material=pla").text) == ["F002", "F003"]
    page = client.get("/labels?which=selected&id=f3&id=F001&id=onzin").text
    assert ids(page) == ["F001", "F003"] and "2 gekozen" in page
    assert 'value="F003" checked' in page and 'value="F002">' in page
    assert ids(client.get("/labels?which=selected").text) == []
    assert "Geen filamenten bij deze keuze" in client.get("/labels?which=selected").text


def test_sheets_start_and_roll(client):
    for i in range(30):
        make(client, color_name=f"Kleur {i}", color_hex="#%06x" % (i * 4000))
    page = client.get("/labels?format=a4-24&start=20&color=1").text
    # 19 overgeslagen + 30 labels = 49 plekken → 3 vellen van 24
    assert page.count('<section class="sheet">') == 3
    assert page.count('class="label skip"') == 19
    assert "30 labels op 3 vellen, beginnend bij label 20" in page
    assert client.get("/labels?format=a4-14").text.count('<section class="sheet">') == 3
    roll = client.get("/labels?format=roll&w=62&h=29&temps=1").text
    assert "@page { size: 62.0mm 29.0mm; margin: 0; }" in roll and roll.count('<section class="sheet">') == 30
    assert "elk op een eigen pagina van 62 × 29 mm" in roll
    tiny = client.get("/labels?format=roll&w=1&h=999").text  # begrensd
    assert "size: 20.0mm 150.0mm" in tiny
    # zonder kleurbolletje als het formulier is verstuurd zonder vinkje
    assert 'class="sw"' not in client.get("/labels?format=a4-24").text


def test_temps_and_escaping(client):
    make(client, brand="<b>Merk</b>", color_name='Rood "x"', nozzle_temp_first=245, nozzle_temp=240, bed_temp=75)
    page = client.get("/labels?format=a4-24&temps=1").text
    assert "245/240 °C · bed 75" in page
    assert "<b>Merk</b>" not in page and "&lt;b&gt;Merk&lt;/b&gt;" in page
    assert "245/240" not in client.get("/labels?format=a4-24").text


def test_login_required_from_outside(settings):
    s = Settings(data_dir=settings.data_dir, auth_username="a", auth_password="b")
    with TestClient(create_app(s), client=("8.8.8.8", 5)) as c:
        r = c.get("/labels", follow_redirects=False)
        assert r.status_code == 303 and r.headers["location"].startswith("/login")
