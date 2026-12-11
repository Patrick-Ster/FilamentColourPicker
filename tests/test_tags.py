import asyncio
import json

import pytest
from fastapi.testclient import TestClient

from app import tags
from app.main import Settings, create_app
from tests.conftest import make

EXTERNAL = ("8.8.8.8", 40000)


def spool(client, fid="F001"):
    r = client.post(f"/api/filaments/{fid}/spools", json={"net_weight": 1000, "tare_weight": 180})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.mark.parametrize("raw,uid", [("04:a2:1b:7c", "04A21B7C"), ("04-A2-1B-7C", "04A21B7C"), (" 04a2 1b7c ", "04A21B7C")])
def test_normalize_uid(raw, uid):
    assert tags.normalize_uid(raw) == uid
    assert tags.pretty_uid(uid) == "04:A2:1B:7C"


@pytest.mark.parametrize("raw", ["", "ab", "04:A2/1B", "x" * 65])
def test_normalize_uid_rejects(raw):
    with pytest.raises(ValueError):
        tags.normalize_uid(raw)


def test_link_filament_and_resolve(client):
    make(client)
    r = client.post("/api/tags", json={"uid": "04:a2:1b:7c", "filament_id": "f1"})
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["uid"] == "04A21B7C" and t["label"] == "04:A2:1B:7C"
    assert t["filament_id"] == "F001" and t["spool_id"] is None and t["kind"] == "filament"
    assert client.get("/api/tags/04-a2-1b-7c").json()["filament_id"] == "F001"
    assert client.get("/api/tags/FFFF0000").status_code == 404


def test_link_spool_resolves_to_its_filament(client):
    make(client)
    make(client, color_name="Wit", color_hex="#ffffff")
    sp = spool(client, "F002")
    t = client.post("/api/tags", json={"uid": "AABBCCDD", "spool_id": sp["id"]}).json()
    assert t["kind"] == "spool" and t["spool_id"] == sp["id"] and t["filament_id"] == "F002"
    listed = client.get("/api/filaments/F002/tags").json()
    assert [x["uid"] for x in listed] == ["AABBCCDD"]
    assert client.get("/api/filaments/F001/tags").json() == []


def test_link_validation(client):
    make(client)
    assert client.post("/api/tags", json={"uid": "AABBCCDD"}).status_code == 422
    assert client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001", "spool_id": 1}).status_code == 422
    assert client.post("/api/tags", json={"uid": "A/B", "filament_id": "F001"}).status_code == 422
    assert client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F099"}).status_code == 404
    assert client.post("/api/tags", json={"uid": "AABBCCDD", "spool_id": 99}).status_code == 404


def test_relink_moves_tag(client):
    make(client)
    make(client, color_name="Wit", color_hex="#ffffff")
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    sp = spool(client, "F002")
    t = client.post("/api/tags", json={"uid": "AABBCCDD", "spool_id": sp["id"]}).json()
    assert t["filament_id"] == "F002" and t["spool_id"] == sp["id"]
    assert client.get("/api/filaments/F001/tags").json() == []


def test_unlink_and_cascade(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "11112222", "filament_id": "F001"})
    client.post("/api/tags", json={"uid": "33334444", "spool_id": sp["id"]})
    assert client.delete("/api/tags/11:11:22:22").status_code == 204
    assert client.delete("/api/tags/11112222").status_code == 404
    client.delete(f"/api/spools/{sp['id']}")
    assert client.get("/api/tags/33334444").status_code == 404
    client.post("/api/tags", json={"uid": "55556666", "filament_id": "F001"})
    client.delete("/api/filaments/F001")
    assert client.get("/api/tags/55556666").status_code == 404


def test_tag_follows_renamed_filament(client):
    make(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    body = client.get("/api/filaments/F001").json()
    for k in ("photo", "calibrated", "stock", "variants", "created_at", "updated_at"):
        body.pop(k)
    body["id"] = "F050"
    r = client.put("/api/filaments/F001", json=body)
    assert r.status_code == 200, r.text
    assert client.get("/api/tags/AABBCCDD").json()["filament_id"] == "F050"


def test_scan_known_and_unknown(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "spool_id": sp["id"]})
    r = client.post("/api/scan", json={"uid": "aa:bb:cc:dd", "source": "werkbank"}).json()
    assert r["known"] and r["filament_id"] == "F001" and r["spool_id"] == sp["id"] and r["source"] == "werkbank"
    assert client.get("/api/tags/AABBCCDD").json()["last_seen_at"]
    r = client.post("/api/scan", json={"uid": "01020304"}).json()
    assert r["known"] is False and r["filament_id"] is None and r["label"] == "01:02:03:04"
    assert client.post("/api/scan", json={"uid": "?"}).status_code == 422


def test_hub_delivers_to_all_listeners():
    async def run():
        hub = tags.Hub()
        a, b = hub.subscribe(), hub.subscribe()
        hub.publish({"uid": "X"})
        assert json.loads(a.get_nowait()) == {"uid": "X"} and json.loads(b.get_nowait()) == {"uid": "X"}
        hub.unsubscribe(a)
        assert hub.listeners == 1
        for i in range(60):  # een hangende browser laat de server niet vastlopen
            hub.publish({"i": i})
        assert b.qsize() == 50

    asyncio.run(run())


def test_scan_publishes_to_hub(client):
    make(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    hub = client.app.state.hub
    q = hub.subscribe()
    try:
        assert client.post("/api/scan", json={"uid": "AABBCCDD"}).json()["listeners"] == 1
        event = json.loads(q.get_nowait())
        assert event["type"] == "scan" and event["filament_id"] == "F001"
    finally:
        hub.unsubscribe(q)


def test_tag_link_redirects(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    client.post("/api/tags", json={"uid": "11223344", "spool_id": sp["id"]})
    r = client.get("/t/aa:bb:cc:dd", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/f/F001"
    r = client.get("/t/11223344", follow_redirects=False)
    assert r.headers["location"] == f"/f/F001?spool={sp['id']}"
    assert client.get("/t/99999999", follow_redirects=False).headers["location"] == "/?tag=99999999"
    assert client.get("/t/ab", follow_redirects=False).headers["location"] == "/"


def test_import_keeps_spool_tags(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "spool_id": sp["id"]})
    exported = client.get("/api/export?format=json").content
    r = client.post("/api/import?dry_run=false", files={"file": ("b.json", exported, "application/json")})
    assert r.status_code == 200, r.text
    t = client.get("/api/tags/AABBCCDD").json()
    assert t["filament_id"] == "F001" and t["spool_id"] is not None


def scanner_app(tmp_path, token):
    s = Settings(data_dir=tmp_path / "d", auth_username="a", auth_password="geheim-wachtwoord", scanner_token=token)
    return create_app(s)


def test_scan_from_outside_needs_token(tmp_path):
    with TestClient(scanner_app(tmp_path, "lezer-geheim"), client=EXTERNAL) as c:
        assert c.post("/api/scan", json={"uid": "AABBCCDD"}).status_code == 401
        assert c.post("/api/scan", json={"uid": "AABBCCDD"}, headers={"X-Scanner-Token": "fout"}).status_code == 401
        r = c.post("/api/scan", json={"uid": "AABBCCDD"}, headers={"X-Scanner-Token": "lezer-geheim"})
        assert r.status_code == 200 and r.json()["known"] is False
        # het token geeft alleen toegang tot /api/scan
        assert c.get("/api/filaments", headers={"X-Scanner-Token": "lezer-geheim"}).status_code == 401


def test_scan_without_token_configured_stays_locked(tmp_path):
    with TestClient(scanner_app(tmp_path, None), client=EXTERNAL) as c:
        assert c.post("/api/scan", json={"uid": "AABBCCDD"}, headers={"X-Scanner-Token": ""}).status_code == 401


def _backup(client):
    return client.get("/api/export?format=json").json()


def _restore(client, doc, dry_run=False):
    body = json.dumps(doc).encode()
    r = client.post(f"/api/import?dry_run={'true' if dry_run else 'false'}", files={"file": ("b.json", body, "application/json")})
    assert r.status_code == 200, r.text
    return r.json()


def test_backup_contains_tags(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    client.post("/api/tags", json={"uid": "11223344", "spool_id": sp["id"]})
    row = _backup(client)["filaments"][0]
    assert row["tags"] == ["AABBCCDD"]
    assert row["spools"][0]["tags"] == ["11223344"]
    # zelfde back-up terugzetten: niets gewijzigd
    assert _restore(client, _backup(client), dry_run=True)["counts"]["changed"] == 0


def test_restore_tags_after_loss(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    client.post("/api/tags", json={"uid": "11223344", "spool_id": sp["id"]})
    doc = _backup(client)
    client.delete("/api/tags/AABBCCDD")
    client.delete("/api/tags/11223344")
    plan = _restore(client, doc, dry_run=True)
    row = plan["rows"][0]
    assert row["action"] == "changed"
    assert {c["label"] for c in row["changes"]} == {"NFC-tags", "voorraad"}
    _restore(client, doc)
    assert client.get("/api/tags/AABBCCDD").json()["filament_id"] == "F001"
    t = client.get("/api/tags/11223344").json()
    assert t["kind"] == "spool" and t["filament_id"] == "F001"


def test_restore_into_empty_database(client, tmp_path):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    client.post("/api/tags", json={"uid": "11223344", "spool_id": sp["id"]})
    doc = _backup(client)
    with TestClient(create_app(Settings(data_dir=tmp_path / "leeg")), client=("192.168.1.5", 1)) as fresh:
        _restore(fresh, doc)
        assert fresh.get("/api/tags/AABBCCDD").json()["filament_id"] == "F001"
        assert fresh.get("/api/tags/11223344").json()["kind"] == "spool"


def test_old_backup_without_tags_keeps_them(client):
    make(client)
    sp = spool(client)
    client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001"})
    client.post("/api/tags", json={"uid": "11223344", "spool_id": sp["id"]})
    doc = _backup(client)
    row = doc["filaments"][0]
    del row["tags"]
    for s in row["spools"]:
        del s["tags"]
    assert _restore(client, doc, dry_run=True)["counts"]["changed"] == 0
    _restore(client, doc)
    assert client.get("/api/tags/AABBCCDD").status_code == 200
    assert client.get("/api/tags/11223344").json()["kind"] == "spool"


def test_invalid_tags_in_backup(client):
    make(client)
    doc = _backup(client)
    doc["filaments"][0]["tags"] = ["a/b"]
    row = _restore(client, doc, dry_run=True)["rows"][0]
    assert row["action"] == "error" and "ongeldig tag-ID" in " ".join(row["errors"])
