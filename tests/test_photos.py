import io

from PIL import Image

from .conftest import make


def image_bytes(size=(3000, 2000), fmt="JPEG", mode="RGB", color=(200, 30, 30), exif_orientation=None):
    img = Image.new(mode, size, color)
    buf = io.BytesIO()
    kwargs = {}
    if exif_orientation:
        exif = Image.Exif()
        exif[0x0112] = exif_orientation
        kwargs["exif"] = exif
    img.save(buf, fmt, **kwargs)
    return buf.getvalue()


def upload(client, fid, data, name="foto.jpg"):
    return client.post(f"/api/filaments/{fid}/photo", files={"file": (name, data, "application/octet-stream")})


def test_upload_resizes_and_serves(client, settings):
    make(client, id="F012")
    r = upload(client, "f12", image_bytes())
    assert r.status_code == 200, r.text
    name = r.json()["photo"]
    assert name.startswith("F012-") and name.endswith(".jpg")
    served = client.get(f"/photos/{name}")
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/jpeg"
    img = Image.open(io.BytesIO(served.content))
    assert img.size == (1200, 800)
    assert "immutable" in served.headers["cache-control"]


def test_small_image_not_enlarged(client):
    make(client, id="F001")
    name = upload(client, "F001", image_bytes(size=(400, 300), fmt="PNG")).json()["photo"]
    assert Image.open(io.BytesIO(client.get(f"/photos/{name}").content)).size == (400, 300)


def test_exif_rotation_applied_and_stripped(client):
    make(client, id="F001")
    # Orientation 6 = 90° gedraaid: een liggende foto wordt staand.
    name = upload(client, "F001", image_bytes(size=(1600, 1200), exif_orientation=6)).json()["photo"]
    img = Image.open(io.BytesIO(client.get(f"/photos/{name}").content))
    assert img.size == (900, 1200)
    assert 0x0112 not in img.getexif()


def test_png_with_transparency(client):
    make(client, id="F001")
    r = upload(client, "F001", image_bytes(size=(100, 100), fmt="PNG", mode="RGBA", color=(0, 0, 0, 0)))
    name = r.json()["photo"]
    img = Image.open(io.BytesIO(client.get(f"/photos/{name}").content))
    assert img.getpixel((50, 50))[0] > 240  # wit, niet zwart


def test_replace_removes_old_file(client, settings):
    make(client, id="F001")
    first = upload(client, "F001", image_bytes(size=(50, 50))).json()["photo"]
    second = upload(client, "F001", image_bytes(size=(60, 60))).json()["photo"]
    assert first != second
    assert not (settings.photos_dir / first).exists()
    assert (settings.photos_dir / second).exists()
    assert client.get(f"/photos/{first}").status_code == 404


def test_delete_photo_and_filament_cleanup(client, settings):
    make(client, id="F001")
    make(client, id="F002")
    p1 = upload(client, "F001", image_bytes(size=(50, 50))).json()["photo"]
    p2 = upload(client, "F002", image_bytes(size=(50, 50))).json()["photo"]
    r = client.delete("/api/filaments/F001/photo")
    assert r.status_code == 200 and r.json()["photo"] is None
    assert not (settings.photos_dir / p1).exists()
    assert client.delete("/api/filaments/F002").status_code == 204
    assert not (settings.photos_dir / p2).exists()


def test_update_keeps_photo(client):
    make(client, id="F001")
    name = upload(client, "F001", image_bytes(size=(50, 50))).json()["photo"]
    f = client.put("/api/filaments/F001", json={
        "brand": "eSun", "material": "PETG", "color_name": "Zwart", "color_hex": "#000000"}).json()
    assert f["photo"] == name


def test_bad_uploads(client):
    make(client, id="F001")
    r = upload(client, "F001", b"dit is geen afbeelding", name="x.jpg")
    assert r.status_code == 400 and "afbeeldingsbestand" in r.json()["detail"]
    assert upload(client, "F404", image_bytes(size=(10, 10))).status_code == 404


def test_photo_path_traversal(client):
    for name in ("../filaments.db", "..%2Ffilaments.db", "F001.jpg", "session_secret"):
        assert client.get(f"/photos/{name}").status_code == 404
