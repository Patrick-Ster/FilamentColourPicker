"""Installeerbare app: service worker en manifest."""
import json
import re

from fastapi.testclient import TestClient

from app.main import Settings, create_app

PUBLIC = ("81.204.10.7", 50000)


def test_sw_served_from_root_with_versioned_precache(client):
    r = client.get("/sw.js")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/javascript")
    assert r.headers["cache-control"] == "no-cache"   # browser moet altijd naar updates kijken
    assert r.headers["service-worker-allowed"] == "/"
    body = r.text
    assert "__VERSION__" not in body and "__PRECACHE__" not in body
    files = json.loads(re.search(r"const PRECACHE = (\[.*?\]);", body).group(1))
    page = client.get("/").text
    # precache gebruikt exact dezelfde URL's als de pagina, anders mist de cache
    css = re.search(r'href="(/static/style\.css\?v=[^"]+)"', page).group(1)
    js = re.search(r'src="(/static/app\.js\?v=[^"]+)"', page).group(1)
    assert css in files and js in files and "/" in files
    assert any(f.startswith("/static/pwa.js?v=") for f in files)
    assert any(f.startswith("/static/mobile.js?v=") for f in files)
    # elk bestand in de lijst bestaat echt
    for f in files:
        assert client.get(f).status_code == 200, f


def test_sw_version_changes_with_build():
    from app.main import render_sw

    def version(build):
        return re.search(r'const VERSION = "([^"]+)"', render_sw(build)).group(1)
    assert version("2026-12-01T10:00Z") != version("2026-12-02T10:00Z")
    # oude caches worden bij activeren opgeruimd op naam: shell-cache bevat de versie
    assert "fw-shell-${VERSION}" in render_sw(None)


def test_sw_needs_login_from_outside(tmp_path):
    s = Settings(data_dir=tmp_path / "data", auth_mode="external", auth_username="u", auth_password="p")
    with TestClient(create_app(s), client=PUBLIC) as c:
        assert c.get("/sw.js", follow_redirects=False).status_code == 303


def test_manifest_has_id_and_shortcuts(client):
    m = client.get("/static/manifest.webmanifest").json()
    assert m["id"] == "/" and m["display"] == "standalone"
    urls = {s["url"] for s in m["shortcuts"]}
    assert urls == {"/?open=today", "/?open=stock", "/?open=match", "/?open=scan", "/?open=new"}


def test_index_mobile_chrome(client):
    page = client.get("/").text
    assert "viewport-fit=cover" in page
    assert 'class="bottom-nav"' in page and 'id="more"' in page and 'id="offline-bar"' in page
    for key in ("wheel", "search", "scan", "match", "stock", "more"):
        assert f'data-nav="{key}"' in page
