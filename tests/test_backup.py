import datetime as dt
import io
import json
import sqlite3
import zipfile

from app import backup

from .conftest import make
from .test_photos import image_bytes, upload


def zip_names(data: bytes) -> set:
    return set(zipfile.ZipFile(io.BytesIO(data)).namelist())


def test_manual_backup_contains_db_photos_manifest(client, settings):
    make(client)
    photo = upload(client, "F001", image_bytes((50, 50))).json()["photo"]
    r = client.post("/api/backups")
    assert r.status_code == 201, r.text
    made = r.json()
    assert made["kind"] == "handmatig" and made["counts"]["filaments"] == 1 and made["counts"]["photos"] == 1
    assert "fingerprint" not in made
    data = client.get(f"/api/backups/{made['name']}")
    assert data.status_code == 200 and data.headers["content-type"] == "application/zip"
    assert zip_names(data.content) == {"manifest.json", "filaments.db", f"photos/{photo}"}
    manifest = json.loads(zipfile.ZipFile(io.BytesIO(data.content)).read("manifest.json"))
    assert manifest["counts"]["schema"] == backup.max_schema() and manifest["app"] == "filament-wiel"
    listing = client.get("/api/backups").json()
    assert [b["name"] for b in listing["backups"]] == [made["name"]]
    assert listing["auto"] is True and listing["keep"] == 14 and listing["same_disk"] is True
    assert (settings.data_dir / "backups" / made["name"]).is_file()


def test_auto_skips_unchanged_and_prunes(settings, client):
    paths = (settings.db_path, settings.photos_dir, settings.backups)
    make(client)
    first = backup.run_auto(*paths, keep=2)
    assert first["result"] == "created"
    assert backup.run_auto(*paths, keep=2)["result"] == "unchanged"
    make(client, color_name="Wit", color_hex="#ffffff")
    assert backup.run_auto(*paths, keep=2)["result"] == "created"
    make(client, color_name="Rood", color_hex="#cc0000")
    assert backup.run_auto(*paths, keep=2)["result"] == "created"
    autos = [b for b in backup.list_backups(settings.backups) if b["kind"] == "auto"]
    assert len(autos) == 2 and first["name"] not in {b["name"] for b in autos}
    assert backup.read_status(settings.backups)["result"] == "created"
    # handmatige back-ups vallen niet onder het opruimen
    backup.create(*paths, kind="handmatig")   # niet via de API: met FW_KOTLIN_URL maakt Kotlin die, met een eigen vingerafdruk
    assert backup.run_auto(*paths, keep=1)["result"] == "unchanged"
    kinds = [b["kind"] for b in backup.list_backups(settings.backups)]
    assert kinds.count("handmatig") == 1


def test_restore_from_list_with_safety_copy(client, settings):
    make(client)
    photo = upload(client, "F001", image_bytes((40, 40))).json()["photo"]
    saved = client.post("/api/backups").json()["name"]
    # daarna verandert alles: filament weg, ander filament + foto erbij
    assert client.delete("/api/filaments/F001").status_code == 204
    make(client, id="F005", color_name="Wit", color_hex="#ffffff")
    extra = upload(client, "F005", image_bytes((30, 30))).json()["photo"]
    r = client.post(f"/api/backups/{saved}/restore")
    assert r.status_code == 200, r.text
    res = r.json()
    assert res["counts"]["filaments"] == 1 and res["safety"].endswith("-voor-terugzetten.zip")
    assert client.get("/api/filaments/F001").status_code == 200
    assert client.get("/api/filaments/F005").status_code == 404
    assert (settings.photos_dir / photo).is_file() and not (settings.photos_dir / extra).exists()
    # de app blijft gewoon schrijven na het terugzetten
    assert make(client, color_name="Groen", color_hex="#00aa00")["id"] == "F002"
    # en de veiligheidskopie bevat de toestand van vlak ervoor
    safety = zipfile.ZipFile(settings.backups / res["safety"])
    assert f"photos/{extra}" in safety.namelist()


def test_restore_upload_and_rejections(client, settings):
    make(client)
    name = client.post("/api/backups").json()["name"]
    data = (settings.backups / name).read_bytes()
    client.delete("/api/filaments/F001")
    r = client.post("/api/backups/restore", files={"file": ("b.zip", data, "application/zip")})
    assert r.status_code == 200, r.text
    assert client.get("/api/filaments/F001").status_code == 200
    assert not list(settings.backups.glob(".upload-*"))

    def bad(content):
        r = client.post("/api/backups/restore", files={"file": ("b.zip", content, "application/zip")})
        assert r.status_code == 422, r.text
        return r.json()["detail"]

    assert "zip" in bad(b"geen zip")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("iets.txt", "x")
    assert "filaments.db" in bad(buf.getvalue())
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("filaments.db", b"onzin" * 100)
    assert "niet te openen" in bad(buf.getvalue()) or "beschadigd" in bad(buf.getvalue())
    # back-up uit een nieuwere app-versie
    newer = settings.data_dir / "newer.db"
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        newer.write_bytes(z.read("filaments.db"))
    c = sqlite3.connect(newer)
    c.execute("INSERT INTO schema_version (version) VALUES (999)")
    c.commit()
    c.close()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.write(newer, "filaments.db")
    assert "nieuwere versie" in bad(buf.getvalue())
    # mislukte pogingen laten de gegevens ongemoeid
    assert client.get("/api/filaments/F001").status_code == 200


def test_restore_ignores_unsafe_paths(client, settings, tmp_path):
    make(client)
    name = client.post("/api/backups").json()["name"]
    src = zipfile.ZipFile(settings.backups / name)
    evil = tmp_path / "evil.zip"
    with zipfile.ZipFile(evil, "w") as z:
        for item in src.namelist():
            z.writestr(item, src.read(item))
        z.writestr("../buiten.txt", "x")
        z.writestr("photos/../../buiten.jpg", "x")
        z.writestr("photos/niet-geldig.jpg", "x")
    r = client.post("/api/backups/restore", files={"file": ("e.zip", evil.read_bytes(), "application/zip")})
    assert r.status_code == 200, r.text
    assert not (settings.data_dir / "buiten.txt").exists() and not (settings.data_dir / "buiten.jpg").exists()
    assert not (settings.photos_dir / "niet-geldig.jpg").exists()


def test_download_delete_and_bad_names(client, settings):
    name = client.post("/api/backups").json()["name"]
    assert client.get("/api/backups/..%2Ffilaments.db").status_code == 404
    assert client.get("/api/backups/filaments.db").status_code == 404
    assert client.post("/api/backups/bestaat-niet.zip/restore").status_code == 404
    assert client.delete(f"/api/backups/{name}").status_code == 204
    assert client.get(f"/api/backups/{name}").status_code == 404
    assert client.get("/api/backups").json()["backups"] == []


def test_import_makes_safety_copy(client):
    csv = "id,merk,materiaal,kleurnaam,hex\nF001,eSun,PETG,Zwart,#111111\n"
    r = client.post("/api/import?dry_run=true", files={"file": ("a.csv", csv, "text/csv")})
    assert r.status_code == 200
    assert client.get("/api/backups").json()["backups"] == []
    r = client.post("/api/import?dry_run=false", files={"file": ("a.csv", csv, "text/csv")})
    assert r.status_code == 200, r.text
    assert [b["kind"] for b in client.get("/api/backups").json()["backups"]] == ["voor-import"]


def test_problem_and_schedule(client, settings):
    folder = settings.backups
    assert client.get("/api/today").json()["backup"] is None
    backup.write_status(folder, at=dt.datetime.now().astimezone().isoformat(), result="error", error="OSError: schijf vol")
    assert "schijf vol" in client.get("/api/today").json()["backup"]
    old = (dt.datetime.now().astimezone() - dt.timedelta(days=4)).isoformat()
    backup.write_status(folder, at=old, result="unchanged")
    assert "4 dagen" in backup.problem(folder, True)
    assert backup.problem(folder, False) is None
    assert backup.due(folder) is True
    backup.write_status(folder, at=dt.datetime.now().astimezone().isoformat(), result="created")
    assert backup.due(folder) is False and backup.problem(folder, True) is None
    now = dt.datetime(2026, 12, 11, 2, 30).astimezone()
    assert backup.next_run(now, 3).hour == 3 and backup.next_run(now, 3).day == 11
    assert backup.next_run(now.replace(hour=4), 3).day == 12


def test_backup_dir_and_keep_from_env(monkeypatch, tmp_path):
    from app.main import Settings
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "elders"))
    monkeypatch.setenv("BACKUP_KEEP", "0")
    monkeypatch.setenv("BACKUP_HOUR", "30")
    s = Settings.from_env()
    assert s.backups == tmp_path / "elders" and s.backup_keep == 0 and s.backup_hour == 23


def test_catch_up_backup_after_start(tmp_path):
    """Na opstarten (hier na 0,1 s) een inhaalronde als er nog nooit een back-up is gemaakt."""
    import time

    from fastapi.testclient import TestClient

    from app.main import Settings, create_app

    s = Settings(data_dir=tmp_path / "d", backup_delay=0.1)
    with TestClient(create_app(s), client=("192.168.1.20", 5)) as c:
        for _ in range(50):
            if c.get("/api/backups").json()["last"]:
                break
            time.sleep(0.1)
        body = c.get("/api/backups").json()
    assert body["last"]["result"] == "created" and body["backups"][0]["kind"] == "auto"
    off = Settings(data_dir=tmp_path / "e", backup_delay=0.0, backup_keep=0)
    with TestClient(create_app(off), client=("192.168.1.20", 5)) as c:
        time.sleep(0.3)
        assert c.get("/api/backups").json()["last"] is None


def test_unwritable_backup_dir_is_reported(tmp_path):
    """Back-upmap onbruikbaar (hier: een bestand): fout zichtbaar, app blijft werken."""
    from fastapi.testclient import TestClient

    from app.main import Settings, create_app

    blocker = tmp_path / "geen-map"
    blocker.write_text("x")
    s = Settings(data_dir=tmp_path / "d", backup_dir=blocker / "sub")
    with TestClient(create_app(s), client=("192.168.1.20", 5)) as c:
        res = backup.run_auto(s.db_path, s.photos_dir, s.backups)
        assert res["result"] == "error"
        assert "mislukt" in c.get("/api/today").json()["backup"]
        body = c.get("/api/backups").json()
        assert body["backups"] == [] and body["last"]["result"] == "error"
        assert c.post("/api/backups").status_code == 500
        r = c.post("/api/backups/restore", files={"file": ("b.zip", b"x", "application/zip")})
        assert r.status_code == 500
        assert c.get("/api/filaments").status_code == 200


def test_same_second_gets_increasing_number_across_kinds(tmp_path):
    now = dt.datetime(2026, 12, 13, 4, 19, 31)
    names = []
    for kind in ("voor-import", "handmatig", "voor-import", "auto"):
        name = backup._new_name(tmp_path, kind, now)
        (tmp_path / name).write_bytes(b"")
        names.append(name)
    assert names == ["filament-wiel-20261213-041931-voor-import.zip", "filament-wiel-20261213-041931-2-handmatig.zip",
                     "filament-wiel-20261213-041931-3-voor-import.zip", "filament-wiel-20261213-041931-4-auto.zip"]
    assert [b["name"] for b in backup.list_backups(tmp_path)] == list(reversed(names))
