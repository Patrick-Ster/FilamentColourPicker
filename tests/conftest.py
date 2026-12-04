import pytest
from fastapi.testclient import TestClient

from app.main import Settings, create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(data_dir=tmp_path / "data")


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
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
