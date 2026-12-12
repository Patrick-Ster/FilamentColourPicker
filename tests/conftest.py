import os

import pytest
from fastapi.testclient import TestClient

from app.main import Settings, create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(data_dir=tmp_path / "data")


LAN = ("192.168.1.20", 50000)


# Met FW_KOTLIN_URL (bv. http://127.0.0.1:8099, zie scripts/kotlin-server.sh) gaan de tests die de
# fixture `client` gebruiken naar de Kotlin-versie van de API (de app zonder server).
KOTLIN_URL = os.environ.get("FW_KOTLIN_URL")


@pytest.fixture
def client(settings):
    if KOTLIN_URL:
        import httpx

        cfg = {
            "data_dir": str(settings.data_dir), "low_stock": settings.low_stock,
            "default_nozzle": settings.default_nozzle, "dry_days": settings.dry_days,
            "backup_keep": settings.backup_keep, "backup_dir": str(settings.backup_dir) if settings.backup_dir else None,
        }
        with httpx.Client(base_url=KOTLIN_URL, follow_redirects=True, timeout=60) as c:
            c.post("/__reset", json=cfg).raise_for_status()
            # Tests die de database direct openen gebruiken client.app.state.settings.
            from types import SimpleNamespace

            c.app = SimpleNamespace(state=SimpleNamespace(settings=settings))
            yield c
        return
    # Standaard een client in het thuisnetwerk: geen login nodig.
    with TestClient(create_app(settings), client=LAN) as c:
        yield c


def make(client, **overrides):
    body = {
        "brand": "eSun",
        "material": "PETG",
        "color_name": "Zwart",
        "color_hex": "#1a1a1a",
    }
    body.update(overrides)
    r = client.post("/api/filaments", json=body)
    assert r.status_code == 201, r.text
    return r.json()
