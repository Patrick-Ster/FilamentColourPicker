"""Offline kopie van de app (Kotlin, mobile/shared) tegen de echte server via HTTP.

Nodig: Java en de Kotlin-classpath (`gradle :shared:devClasspath`, zie mobile/README.md); anders overgeslagen.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from .conftest import KOTLIN_URL

ROOT = Path(__file__).resolve().parent.parent
CP = ROOT / "mobile/shared/build/dev-classpath.txt"

pytestmark = [
    pytest.mark.skipif(bool(KOTLIN_URL), reason="draait zelf een server"),
    pytest.mark.skipif(not CP.exists() or not shutil.which("java"), reason="Kotlin-classpath of Java ontbreekt"),
]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def server(tmp_path):
    port = free_port()
    env = {**os.environ, "DATA_DIR": str(tmp_path / "data")}
    proc = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(port)], cwd=ROOT, env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(100):
            try:
                if httpx.get(base + "/healthz").status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.1)
        with httpx.Client(base_url=base) as c:
            c.base = base
            yield c
    finally:
        proc.terminate()
        proc.wait(10)


def phone(server, folder, *args):
    out = subprocess.run(["java", "-cp", CP.read_text().strip(), "nl.filamentwiel.dev.SyncCheckKt", server.base, str(folder), *args],
                         capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout.strip().splitlines()[-1])


def fil(fid, color="Zwart"):
    return {"id": fid, "brand": "eSun", "material": "PETG", "color_name": color, "color_hex": "#1a1a1a"}


def test_offline_copy_round_trip(server, tmp_path):
    copy = tmp_path / "phone"
    server.post("/api/filaments", json=fil("F001")).raise_for_status()
    server.post("/api/filaments/F001/spools", json={"remaining": 700, "net_weight": 1000}).raise_for_status()
    jpg = ROOT / "tests/e2e/sample.jpg"
    server.post("/api/filaments/F001/photo", files={"file": ("a.jpg", jpg.read_bytes(), "image/jpeg")}).raise_for_status()
    photo = server.get("/api/filaments/F001").json()["photo"]

    first = phone(server, copy, "sync")
    assert first["pulled"] and first["stop"] is None, first
    assert first["photos"] == 1 and (copy / "photos" / photo).exists()

    # Offline op de telefoon.
    assert phone(server, copy, "call", "POST", "/api/filaments", json.dumps(fil("F002", "Rood")))["status"] == 201
    r = phone(server, copy, "call", "POST", "/api/filaments/F002/spools", json.dumps({"remaining": 900, "net_weight": 1000}))
    assert r["status"] == 201 and json.loads(r["body"])["id"] == 2
    assert phone(server, copy, "call", "POST", "/api/spools/2/use", json.dumps({"grams": 100}))["status"] == 200
    assert phone(server, copy, "call", "PUT", "/api/filaments/F001", json.dumps(fil("F001", "Diepzwart")))["status"] == 200
    status = json.loads(phone(server, copy, "call", "GET", "/api/sync/status")["body"])
    assert status["pending"] == 4

    # Intussen op de pc.
    server.post("/api/filaments", json=fil("F002", "Blauw")).raise_for_status()
    server.post("/api/filaments/F001/spools", json={"remaining": 1000, "net_weight": 1000}).raise_for_status()

    rep = phone(server, copy, "sync")
    assert rep["sent"] == 4 and rep["failed"] == 0 and rep["pulled"], rep
    assert any("F002 heet op de server F003" in p for p in rep["problems"]), rep
    fils = {f["id"]: f["color_name"] for f in server.get("/api/filaments").json()}
    assert fils == {"F001": "Diepzwart", "F002": "Blauw", "F003": "Rood"}
    spools = sorted((s["id"], s["remaining"]) for s in server.get("/api/filaments/F003/spools").json())
    assert spools == [(3, 800)]
    # Het logboek op de server vermeldt de wijzigingen gewoon.
    assert server.get("/api/filaments/F003/history").status_code == 200

    # Nog een keer synchroniseren: niets dubbel.
    again = phone(server, copy, "sync")
    assert again["sent"] == 0 and again["pulled"]
    assert len(server.get("/api/filaments").json()) == 3
