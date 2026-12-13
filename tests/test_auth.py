import pytest
from fastapi.testclient import TestClient

from app import auth
from app.main import Settings, create_app

LAN = ("192.168.1.20", 50000)
PUBLIC = ("81.204.10.7", 50000)
CF = {"Cf-Connecting-Ip": "81.204.10.7", "Cf-Ray": "abc-AMS", "X-Forwarded-For": "81.204.10.7",
      "X-Forwarded-Proto": "https"}


def app_with(tmp_path, **kw):
    kw.setdefault("auth_username", "patrick")
    kw.setdefault("auth_password", "geheim")
    return create_app(Settings(data_dir=tmp_path / "data", **kw))


@pytest.fixture
def app(tmp_path):
    return app_with(tmp_path)


def login(c, password="geheim", remember=True, next="/", headers=CF):
    data = {"username": "patrick", "password": password, "next": next}
    if remember:
        data["remember"] = "1"
    return c.post("/login", data=data, headers=headers, follow_redirects=False)


@pytest.mark.parametrize("client_addr", [LAN, ("127.0.0.1", 1), ("172.17.0.1", 1), ("10.0.0.5", 1), ("fd00::5", 1)])
def test_lan_needs_no_login(app, client_addr):
    with TestClient(app, client=client_addr) as c:
        assert c.get("/api/filaments").status_code == 200
        assert c.get("/", follow_redirects=False).status_code == 200
        assert c.get("/api/session").json()["user"] is None


def test_tunnel_from_lan_address_needs_login(app):
    # cloudflared draait zelf in het LAN; de Cloudflare-headers verraden het externe verkeer.
    with TestClient(app, client=("192.168.1.2", 1)) as c:
        r = c.get("/f/F012", headers=CF, follow_redirects=False)
        assert r.status_code == 303
        assert r.headers["location"] == "/login?next=/f/F012"
        assert c.get("/api/filaments", headers=CF).status_code == 401
        assert c.get("/static/app.js", headers=CF, follow_redirects=False).status_code == 303


def test_public_ip_needs_login(app):
    with TestClient(app, client=PUBLIC) as c:
        assert c.get("/api/filaments").status_code == 401


@pytest.mark.parametrize("header", ["X-Forwarded-For", "Forwarded", "Cf-Ray"])
def test_any_proxy_header_means_external(app, header):
    with TestClient(app, client=LAN) as c:
        assert c.get("/api/filaments", headers={header: "x"}).status_code == 401


def test_healthz_and_login_page_always_open(app):
    with TestClient(app, client=PUBLIC) as c:
        assert c.get("/healthz").status_code == 200
        r = c.get("/login?next=/f/F001")
        assert r.status_code == 200
        assert 'name="next" value="/f/F001"' in r.text
        assert "Inloggen" in r.text


def test_login_flow(app):
    # https: de Secure-cookie wordt anders door de testclient niet teruggestuurd.
    with TestClient(app, client=("192.168.1.2", 1), base_url="https://testserver") as c:
        r = login(c, next="/f/F012")
        assert r.status_code == 303 and r.headers["location"] == "/f/F012"
        cookie = r.headers["set-cookie"]
        assert "HttpOnly" in cookie and "SameSite=lax" in cookie and "Secure" in cookie
        assert "Max-Age=2592000" in cookie
        assert c.get("/api/filaments", headers=CF).status_code == 200
        assert c.get("/api/session", headers=CF).json()["user"] == "patrick"
        # login-pagina stuurt een ingelogde gebruiker door
        assert c.get("/login", headers=CF, follow_redirects=False).status_code == 303
        r = c.post("/logout", headers=CF, follow_redirects=False)
        assert r.status_code == 303
        assert c.get("/api/filaments", headers=CF).status_code == 401


def test_session_cookie_without_remember(app):
    with TestClient(app, client=PUBLIC) as c:
        r = login(c, remember=False, headers={})
        assert "Max-Age" not in r.headers["set-cookie"]
        assert "Secure" not in r.headers["set-cookie"]  # http zonder proxy
        assert c.get("/api/filaments").status_code == 200


def test_wrong_password(app):
    with TestClient(app, client=PUBLIC) as c:
        r = login(c, password="fout", headers={})
        assert r.status_code == 401
        assert "Onjuiste gebruikersnaam of wachtwoord" in r.text
        assert "set-cookie" not in r.headers


def test_brute_force_limit(app):
    with TestClient(app, client=PUBLIC) as c:
        for _ in range(auth.MAX_FAILURES):
            assert login(c, password="fout", headers={}).status_code == 401
        r = login(c, headers={})  # zelfs het juiste wachtwoord wordt nu geweigerd
        assert r.status_code == 429


def test_forged_and_stale_cookies(tmp_path):
    a = app_with(tmp_path)
    with TestClient(a, client=PUBLIC) as c:
        login(c, headers={})
        token = c.cookies.get(auth.COOKIE_NAME)
        payload, sig = token.rsplit(".", 1)
        c.cookies.clear()   # httpx2 (via anthropic) zet anders een tweede cookie naast de oude
        c.cookies.set(auth.COOKIE_NAME, payload + "." + "0" * len(sig))
        assert c.get("/api/filaments").status_code == 401
    # nieuw wachtwoord → oude sessie ongeldig (zelfde secret in /data)
    b = app_with(tmp_path, auth_password="nieuw")
    with TestClient(b, client=PUBLIC) as c:
        c.cookies.set(auth.COOKIE_NAME, token)
        assert c.get("/api/filaments").status_code == 401


def test_session_survives_restart(tmp_path):
    with TestClient(app_with(tmp_path), client=PUBLIC) as c:
        login(c, headers={})
        token = c.cookies.get(auth.COOKIE_NAME)
    with TestClient(app_with(tmp_path), client=PUBLIC) as c:
        c.cookies.set(auth.COOKIE_NAME, token)
        assert c.get("/api/filaments").status_code == 200


@pytest.mark.parametrize("bad", ["https://evil.example/", "//evil.example", "/\\evil", "javascript:alert(1)"])
def test_no_open_redirect(app, bad):
    with TestClient(app, client=PUBLIC) as c:
        r = login(c, next=bad, headers={})
        assert r.headers["location"] == "/"


def test_external_without_credentials_is_refused(tmp_path):
    a = create_app(Settings(data_dir=tmp_path))
    with TestClient(a, client=LAN) as c:
        assert c.get("/api/filaments").status_code == 200
        r = c.get("/api/filaments", headers=CF)
        assert r.status_code == 403
        assert "AUTH_PASSWORD" in r.json()["detail"]


def test_mode_always_and_off(tmp_path):
    with TestClient(app_with(tmp_path, auth_mode="always"), client=LAN) as c:
        assert c.get("/api/filaments").status_code == 401
    with TestClient(app_with(tmp_path, auth_mode="off"), client=PUBLIC) as c:
        assert c.get("/api/filaments", headers=CF).status_code == 200
    with pytest.raises(ValueError):
        app_with(tmp_path, auth_mode="soms")


def test_secret_file_permissions(tmp_path):
    with TestClient(app_with(tmp_path), client=LAN):
        pass
    f = tmp_path / "data" / "session_secret"
    assert f.exists() and oct(f.stat().st_mode & 0o777) == "0o600"


def test_icons_and_manifest_public_rest_not(app):
    with TestClient(app, client=PUBLIC) as c:
        assert c.get("/static/icons/icon-192.png").status_code == 200
        assert c.get("/static/fonts/inter-latin-wght-normal.woff2").status_code == 200  # voor de loginpagina
        assert c.get("/favicon.ico").status_code == 200
        r = c.get("/static/manifest.webmanifest")
        assert r.status_code == 200 and r.json()["short_name"] == "Filament"
        # alles daarbuiten blijft dicht
        assert c.get("/static/app.js", follow_redirects=False).status_code == 303
        assert c.get("/static/icons/../app.js", follow_redirects=False).status_code in (303, 404)
        assert c.get("/static/fonts/%2E%2E/app.js", follow_redirects=False).status_code in (303, 404)
        assert c.get("/static/icons.svg", follow_redirects=False).status_code == 303
