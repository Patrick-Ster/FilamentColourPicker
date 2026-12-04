import pytest
from fastapi.testclient import TestClient

from app.main import Settings, create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(data_dir=tmp_path / "data")


LAN = ("192.168.1.20", 50000)


@pytest.fixture
def client(settings):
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
