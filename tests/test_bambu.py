import struct

from app import bambu
from tests.conftest import make


def block(data: bytes) -> str:
    return data.ljust(16, b"\0").hex()


def sample_blocks(color=b"\xff\x5a\x1f\xff", weight=1000, detail=b"PLA Silk"):
    return {
        "1": block(b"A01-R1\0\0GFA01"),
        "2": block(b"PLA"),
        "4": block(detail),
        "5": block(color + struct.pack("<H", weight) + b"\0\0" + struct.pack("<f", 1.75)),
        "6": block(struct.pack("<6H", 55, 8, 1, 55, 230, 190)),
        "9": block(bytes.fromhex("0123456789ABCDEF0123456789ABCDEF")),
        "12": block(b"2024_03_15_10_21"),
        "16": block(struct.pack("<HH", 2, 2) + bytes([0xFF, 0x33, 0x22, 0x11])),
    }


def test_hkdf_rfc5869_case1():
    ikm = bytes.fromhex("0b" * 22)
    salt = bytes.fromhex("000102030405060708090a0b0c")
    info = bytes.fromhex("f0f1f2f3f4f5f6f7f8f9")
    okm = bambu.hkdf_sha256(ikm, salt, info, 42)
    assert okm.hex() == ("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
                         "34007208d5b887185865")


def test_hkdf_rfc5869_case3_empty_salt_info():
    okm = bambu.hkdf_sha256(bytes.fromhex("0b" * 22), b"", b"", 42)
    assert okm.hex() == ("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d"
                         "9d201395faa4b61a96c8")


def test_keys_shape():
    k = bambu.keys("75886B1D")
    assert len(k) == 16 and all(len(x) == 12 for x in k) and len(set(k)) == 16
    assert k == bambu.keys(bytes.fromhex("75886b1d"))
    assert k != bambu.keys("75886B1E")


def test_parse():
    info = bambu.parse(bambu.parse_blocks(sample_blocks()))
    assert info.material_id == "GFA01" and info.variant_id == "A01-R1"
    assert info.filament_type == "PLA" and info.detail == "PLA Silk"
    assert info.color_hex == "#FF5A1F" and info.weight == 1000 and info.diameter == 1.75
    assert (info.dry_temp, info.dry_hours, info.bed_temp, info.nozzle_min, info.nozzle_max) == (55, 8.0, 55, 190, 230)
    assert info.tray_uid == "0123456789ABCDEF0123456789ABCDEF"
    assert info.produced == "2024-03-15 10:21"
    assert info.extra_colors == ["#112233"]
    p = info.prefill()
    assert p["brand"] == "Bambu Lab" and p["material"] == "PLA Silk" and p["finish"] == "multicolor"
    assert p["nozzle_temp"] == 210 and p["extra_colors"] == ["#112233"] and "190–230" in p["notes"]


def test_parse_rejects_non_bambu_and_bad_blocks():
    assert bambu.parse({}) is None
    assert bambu.parse(bambu.parse_blocks({"1": block(b"hello"), "2": "zz"})) is None
    assert bambu.parse_blocks({"5": "abc", "99": "00" * 16, "x": "00" * 16, "6": ["no"]}) == {}
    assert bambu.parse_blocks({"5": "00:" * 15 + "00"}) == {5: b"\0" * 16}


def test_material_and_finish():
    f = bambu.material_and_finish
    assert f("PLA Basic", "PLA") == ("PLA", None)
    assert f("PLA Matte", "PLA") == ("PLA", "matte")
    assert f("PLA Silk", "PLA") == ("PLA Silk", "silk")
    assert f("PETG Translucent", "PETG") == ("PETG", "transparent")
    assert f("PLA Sparkle", "PLA") == ("PLA", "glitter")
    assert f("PETG HF", "PETG") == ("PETG", None)
    assert f("PLA-CF", "PLA") == ("PLA-CF", None)
    assert f("Support for PLA", "PLA") == ("PLA Support", None)
    assert f(None, None) == ("PLA", None)


def test_scan_unknown_bambu_tag_gives_prefill_and_suggestions(client):
    make(client, brand="Bambu Lab", material="PLA Silk", color_name="Oranje", color_hex="#FF5B20")
    make(client, brand="eSun", material="PETG", color_name="Oranje", color_hex="#FF5A1F")  # ander type
    r = client.post("/api/scan", json={"uid": "75:88:6B:1D", "blocks": sample_blocks()}).json()
    assert r["known"] is False
    assert r["bambu"]["detail"] == "PLA Silk" and r["bambu"]["prefill"]["brand"] == "Bambu Lab"
    assert [s["id"] for s in r["suggestions"]] == ["F001"] and r["suggestions"][0]["label"] == "vrijwel gelijk"


def test_second_tag_of_same_spool_is_recognised(client):
    make(client)
    s = client.post("/api/filaments/F001/spools", json={"net_weight": 1000}).json()
    blocks = sample_blocks()
    first = client.post("/api/scan", json={"uid": "11223344", "blocks": blocks}).json()
    tray = first["bambu"]["tray_uid"]
    r = client.post("/api/tags", json={"uid": "11223344", "spool_id": s["id"], "tray_uid": tray})
    assert r.status_code == 200, r.text
    other = client.post("/api/scan", json={"uid": "55667788", "blocks": blocks}).json()
    assert other["known"] and other["auto_linked"] and other["spool_id"] == s["id"] and "bambu" not in other
    # Opnieuw koppelen van de ene tag neemt de andere mee
    t = client.post("/api/filaments/F001/spools", json={"net_weight": 1000}).json()
    client.post("/api/tags", json={"uid": "11223344", "spool_id": t["id"], "tray_uid": tray})
    assert client.get("/api/tags/55667788").json()["spool_id"] == t["id"]


def test_scan_with_non_bambu_blocks_is_plain_scan(client):
    r = client.post("/api/scan", json={"uid": "AABBCCDD", "blocks": {"1": "00" * 16}}).json()
    assert r["known"] is False and "bambu" not in r
    bad = client.post("/api/tags", json={"uid": "AABBCCDD", "filament_id": "F001", "tray_uid": "xyz"})
    assert bad.status_code == 422
