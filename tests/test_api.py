import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import Settings, create_app

from .conftest import LAN, make


def test_healthz(client):
    assert client.get("/healthz").json()["status"] == "ok"


def test_migrations_idempotent(settings, client):
    # client heeft al gemigreerd; opnieuw draaien verandert niets
    assert db.migrate(settings.db_path) == 11
    assert db.migrate(settings.db_path) == 11


def test_data_persists_across_app_restart(settings):
    with TestClient(create_app(settings), client=LAN) as c:
        make(c, id="F012")
    with TestClient(create_app(settings), client=LAN) as c:
        assert c.get("/api/filaments/F012").status_code == 200


def test_create_and_get(client):
    f = make(client, id="F012")
    assert f["id"] == "F012"
    assert f["color_hex"] == "#1A1A1A"
    assert f["slicer_profile"] == "F012 eSun PETG Zwart"
    assert f["archived"] is False
    assert f["calibrated"] is False
    assert f["created_at"] and f["updated_at"]
    assert client.get("/api/filaments/F012").json()["id"] == "F012"


@pytest.mark.parametrize("raw", ["f12", "F12", "f012", "F012"])
def test_get_lenient_id(client, raw):
    make(client, id="F012")
    r = client.get(f"/api/filaments/{raw}")
    assert r.status_code == 200
    assert r.json()["id"] == "F012"


def test_get_unknown(client):
    r = client.get("/api/filaments/F999")
    assert r.status_code == 404
    assert r.json()["detail"] == "Geen filament met dit ID"
    assert client.get("/api/filaments/xyz").status_code == 404


def test_create_without_id_uses_next_id(client):
    assert client.get("/api/next-id").json() == {"id": "F001"}
    make(client, id="F007")
    assert client.get("/api/next-id").json() == {"id": "F008"}
    f = make(client)
    assert f["id"] == "F008"


def test_next_id_counts_archived(client):
    make(client, id="F003", archived=True)
    assert client.get("/api/next-id").json() == {"id": "F004"}


def test_duplicate_id(client):
    make(client, id="F001")
    r = client.post("/api/filaments", json={
        "id": "f1", "brand": "x", "material": "PLA", "color_name": "Rood", "color_hex": "#FF0000"})
    assert r.status_code == 409


def test_custom_profile_kept(client):
    f = make(client, id="F002", slicer_profile="Mijn profiel")
    assert f["slicer_profile"] == "Mijn profiel"


@pytest.mark.parametrize("field,value", [
    ("id", "G012"), ("id", "F1234"), ("color_hex", "zwart"), ("color_hex", "#12345"),
    ("nozzle_temp", 100), ("nozzle_temp", 400), ("nozzle_temp_first", 149),
    ("bed_temp", 130), ("flow_ratio", 0.5), ("flow_ratio", 1.3),
    ("pressure_advance", 1.5), ("retraction_length", 11), ("retraction_speed", 101),
    ("max_volumetric_speed", 51), ("finish", "glossy"), ("calibrated_at", "gisteren"),
    ("brand", ""), ("extra_colors", ["#FF0000", "nope"]), ("onbekend_veld", 1),
])
def test_validation(client, field, value):
    body = {"brand": "eSun", "material": "PETG", "color_name": "Zwart", "color_hex": "#000000", field: value}
    r = client.post("/api/filaments", json=body)
    assert r.status_code == 422, (field, value, r.text)


def test_multicolor_needs_extra_colors(client):
    r = client.post("/api/filaments", json={
        "brand": "x", "material": "PLA silk", "color_name": "Regenboog",
        "color_hex": "#FF0000", "finish": "multicolor"})
    assert r.status_code == 422
    f = make(client, finish="multicolor", extra_colors=["#ff0000", "00ff00", "#00f"])
    assert f["extra_colors"] == ["#FF0000", "#00FF00", "#0000FF"]


def test_extra_colors_from_string(client):
    f = make(client, finish="multicolor", extra_colors="#FF0000;#00FF00")
    assert f["extra_colors"] == ["#FF0000", "#00FF00"]


def test_temperatures_alone_are_not_calibrated(client):
    f = make(client, nozzle_temp_first=240, nozzle_temp=235, bed_temp=80, dry_temp=65,
             retraction_length=0.8, max_volumetric_speed=12)
    assert f["calibrated"] is False
    f = make(client, pressure_advance=0.04)
    assert f["calibrated"] is True


def test_full_record_and_calibrated_flag(client):
    f = make(client, id="F010", nozzle_temp_first=240, nozzle_temp=235, bed_temp=80,
             flow_ratio=0.95, pressure_advance=0.04, retraction_length=0.8,
             retraction_speed=40, max_volumetric_speed=12, dry_temp=65, dry_hours=4,
             calibrated_at="2026-11-30", notes="Goed op glad PEI", finish="silk")
    assert f["calibrated"] is True
    assert f["calibrated_at"] == "2026-11-30"
    assert f["flow_ratio"] == 0.95
    assert f["finish"] == "silk"


def test_empty_strings_become_null(client):
    f = make(client, notes="", finish="", nozzle_temp="", slicer_profile="")
    assert f["notes"] is None and f["finish"] is None and f["nozzle_temp"] is None
    assert f["slicer_profile"].startswith(f["id"])


def test_update(client):
    make(client, id="F012")
    r = client.put("/api/filaments/f12", json={
        "brand": "eSun", "material": "PETG", "color_name": "Zwart", "color_hex": "#111111",
        "nozzle_temp": 235, "slicer_profile": ""})
    assert r.status_code == 200
    f = r.json()
    assert f["color_hex"] == "#111111"
    assert f["nozzle_temp"] == 235
    assert f["slicer_profile"] == "F012 eSun PETG Zwart"


def test_update_keeps_created_at(client):
    created = make(client, id="F012")["created_at"]
    f = client.put("/api/filaments/F012", json={
        "brand": "eSun", "material": "PETG", "color_name": "Zwart", "color_hex": "#000000"}).json()
    assert f["created_at"] == created


def test_update_rename_id(client):
    make(client, id="F012")
    make(client, id="F013")
    body = {"id": "F013", "brand": "eSun", "material": "PETG", "color_name": "Zwart", "color_hex": "#000000"}
    assert client.put("/api/filaments/F012", json=body).status_code == 409
    body["id"] = "F020"
    r = client.put("/api/filaments/F012", json=body)
    assert r.status_code == 200 and r.json()["id"] == "F020"
    assert client.get("/api/filaments/F012").status_code == 404


def test_update_unknown(client):
    r = client.put("/api/filaments/F404", json={
        "brand": "x", "material": "PLA", "color_name": "x", "color_hex": "#000000"})
    assert r.status_code == 404


def test_archive_hides_from_default_list(client):
    make(client, id="F001")
    make(client, id="F002", archived=True)
    ids = lambda r: [f["id"] for f in r.json()]
    assert ids(client.get("/api/filaments")) == ["F001"]
    assert ids(client.get("/api/filaments?archived=true")) == ["F002"]
    assert ids(client.get("/api/filaments?archived=all")) == ["F001", "F002"]


def test_delete(client, settings):
    make(client, id="F012")
    assert client.delete("/api/filaments/F012").status_code == 204
    assert client.get("/api/filaments/F012").status_code == 404
    assert client.delete("/api/filaments/F012").status_code == 404


def test_list_filters(client):
    make(client, id="F001", brand="eSun", material="PETG", color_name="Zwart", color_hex="#1A1A1A")
    make(client, id="F002", brand="Polymaker", material="PLA", color_name="Rood", color_hex="#D32F2F")
    make(client, id="F003", brand="eSun", material="PLA", color_name="Blauw", color_hex="#1565C0")
    make(client, id="F012", brand="Sunlu", material="PLA silk", color_name="Goud", color_hex="#D4AF37")
    ids = lambda url: [f["id"] for f in client.get(url).json()]
    assert ids("/api/filaments?material=pla") == ["F002", "F003"]
    assert ids("/api/filaments?q=esun") == ["F001", "F003"]
    assert ids("/api/filaments?q=esun pla") == ["F003"]
    assert ids("/api/filaments?q=rood") == ["F002"]
    assert ids("/api/filaments?q=f12") == ["F012"]
    assert ids("/api/filaments?q=niks") == []
    assert ids("/api/filaments?sort=hue") == ["F002", "F012", "F003", "F001"]


def test_deep_link_and_index(client):
    for url in ("/", "/f/F012"):
        r = client.get(url)
        assert r.status_code == 200
        assert "text/html" in r.headers["content-type"]




def test_upgrade_from_schema_1_keeps_data(tmp_path):
    # Bestaande installatie (alleen 001) met data → 002 voegt de voorraadtabel toe, data blijft.
    import shutil
    from pathlib import Path

    old = tmp_path / "migrations-v1"
    old.mkdir()
    shutil.copy(Path(db.MIGRATIONS_DIR) / "001_init.sql", old)
    settings = Settings(data_dir=tmp_path / "data")
    settings.data_dir.mkdir()
    assert db.migrate(settings.db_path, old) == 1
    with db.connection(settings.db_path) as c:
        c.execute(
            "INSERT INTO filaments (id, brand, material, color_name, color_hex, created_at, updated_at)"
            " VALUES ('F007', 'eSun', 'PLA', 'Rood', '#FF0000', 'x', 'x')"
        )
    with TestClient(create_app(settings), client=LAN) as c:
        f = c.get("/api/filaments/F007").json()
        assert f["brand"] == "eSun" and f["stock"]["state"] == "unknown"
        assert c.post("/api/filaments/F007/spools", json={}).status_code == 201


def test_version_in_healthz_and_session(client):
    from app import __version__

    h = client.get("/healthz").json()
    assert h["status"] == "ok" and h["version"] == __version__
    s = client.get("/api/session").json()
    assert s["version"] == __version__ and "build" in s


def test_build_stamp_from_file(tmp_path, monkeypatch):
    import app.main as main

    stamp = tmp_path / "BUILD"
    stamp.write_text("2026-12-05T14:02Z\n")
    monkeypatch.setattr(main, "BUILD_FILE", stamp)
    with TestClient(create_app(Settings(data_dir=tmp_path / "d")), client=LAN) as c:
        assert c.get("/api/session").json()["build"] == "2026-12-05T14:02Z"


def test_frontend_not_cached_stale(client):
    # Browsers moeten na een update de nieuwe frontend krijgen: elke keer revalideren.
    for path in ("/", "/f/F001", "/static/app.js", "/static/style.css", "/static/icons.svg"):
        r = client.get(path)
        assert r.status_code == 200 and r.headers["cache-control"] == "no-cache", path
    etag = client.get("/static/app.js").headers["etag"]
    assert client.get("/static/app.js", headers={"if-none-match": etag}).status_code == 304
    # API en foto's houden hun eigen regels
    assert "cache-control" not in client.get("/api/filaments").headers


def test_index_has_version_and_cache_busting(client):
    from app import __version__

    page = client.get("/f/F001").text
    assert f"Filament-wiel v{__version__}" in page
    assert '/static/style.css?v=' in page and '/static/app.js?v=' in page
    # import map: modules die app.js importeert krijgen hetzelfde achtervoegsel
    import json, re
    imap = json.loads(re.search(r'<script type="importmap">(.*?)</script>', page).group(1))["imports"]
    assert set(imap) >= {"/static/wheel.js", "/static/form.js", "/static/transfer.js", "/static/stock.js"}
    assert all(v.startswith(k + "?v=") for k, v in imap.items())
    # import map staat vóór het modulescript
    assert page.index("importmap") < page.index('src="/static/app.js')


def test_theme_toggle_present(client):
    page = client.get("/").text
    assert 'id="theme-btn"' in page
    # thema wordt vóór de stylesheet gezet, anders flitst de pagina eerst licht
    assert page.index("window.setTheme") < page.index("/static/style.css")
    css = client.get("/static/style.css").text
    assert '[data-theme="dark"]' in css and "prefers-color-scheme" not in css


def test_icon_sprite_versioned_and_complete(client):
    import re
    from pathlib import Path

    page = client.get("/").text
    v = re.search(r'<meta name="asset-version" content="([^"]+)">', page).group(1)
    assert "/static/icons.svg#" not in page and f"/static/icons.svg?v={v}#i-search" in page
    # elk gebruikt icoon bestaat in de sprite
    static = Path(__file__).resolve().parents[1] / "app" / "static"
    sprite = set(re.findall(r'<symbol id="i-([a-z0-9-]+)"', (static / "icons.svg").read_text()))
    used = set()
    for f in [*static.glob("*.js"), static / "index.html"]:
        text = f.read_text()
        used |= set(re.findall(r'icon\("([a-z0-9-]+)"\)', text)) | set(re.findall(r'#i-([a-z0-9-]+)', text))
    used |= {"sun", "moon", "sun-moon"}
    assert used - sprite == set()
