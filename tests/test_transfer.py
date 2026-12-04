import csv
import io
import json
from pathlib import Path

from .conftest import make

SEED = Path(__file__).resolve().parent.parent / "seed" / "example.csv"


def imp(client, content, name="import.csv", dry_run=True):
    if isinstance(content, str):
        content = content.encode("utf-8")
    r = client.post(f"/api/import?dry_run={'true' if dry_run else 'false'}", files={"file": (name, content, "text/plain")})
    assert r.status_code == 200, r.text
    return r.json()


def by_id(result):
    return {r["id"]: r for r in result["rows"]}


def test_seed_import_preview_then_apply(client):
    res = imp(client, SEED.read_bytes())
    assert res["counts"] == {"new": 15, "changed": 0, "unchanged": 0, "error": 0}
    assert res["dry_run"] is True and res["format"] == "csv"
    assert client.get("/api/filaments?archived=all").json() == []  # dry run schrijft niets
    res = imp(client, SEED.read_bytes(), dry_run=False)
    assert res["counts"]["new"] == 15
    all_ = client.get("/api/filaments?archived=all").json()
    assert len(all_) == 15
    f9 = client.get("/api/filaments/F009").json()
    assert f9["finish"] == "multicolor" and len(f9["extra_colors"]) == 4
    assert client.get("/api/filaments/F015").json()["archived"] is True
    # Nogmaals importeren: alles ongewijzigd
    assert imp(client, SEED.read_bytes())["counts"] == {"new": 0, "changed": 0, "unchanged": 15, "error": 0}


def test_export_csv_roundtrip(client):
    imp(client, SEED.read_bytes(), dry_run=False)
    r = client.get("/api/export?format=csv")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert 'filename="filament-wiel-' in r.headers["content-disposition"]
    assert r.content.startswith(b"\xef\xbb\xbf")  # BOM voor Excel
    rows = list(csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"))))
    assert len(rows) == 15
    f9 = next(x for x in rows if x["id"] == "F009")
    assert f9["extra_colors"] == "#FDD835;#43A047;#1E88E5;#8E24AA"
    assert imp(client, r.content)["counts"]["unchanged"] == 15


def test_export_json_roundtrip(client):
    imp(client, SEED.read_bytes(), dry_run=False)
    r = client.get("/api/export?format=json")
    doc = r.json()
    assert doc["version"] == 1 and len(doc["filaments"]) == 15
    assert "photo" in doc["filaments"][0] and "calibrated" not in doc["filaments"][0]
    res = imp(client, r.content, name="backup.json")
    assert res["format"] == "json"
    assert res["counts"]["unchanged"] == 15
    assert res["warnings"] == []  # photo/created_at/updated_at stil genegeerd


def test_changed_shows_diff_and_applies(client):
    make(client, id="F001", flow_ratio=0.95, notes="oud")
    res = imp(client, "id,flow_ratio,notes\nF001,0.97,\n")
    row = by_id(res)["F001"]
    assert row["action"] == "changed"
    changes = {c["field"]: (c["old"], c["new"]) for c in row["changes"]}
    assert changes == {"flow_ratio": (0.95, 0.97), "notes": ("oud", None)}
    imp(client, "id,flow_ratio,notes\nF001,0.97,\n", dry_run=False)
    f = client.get("/api/filaments/F001").json()
    assert f["flow_ratio"] == 0.97 and f["notes"] is None
    assert f["brand"] == "eSun"  # kolom niet in bestand → ongemoeid


def test_excel_semicolon_decimal_comma_and_cp1252(client):
    content = "id;brand;material;color_name;color_hex;flow_ratio;archived\nF020;Geëxtrudeerd;PLA;Crème;#F3E5AB;0,96;nee\n"
    res = imp(client, content.encode("cp1252"))
    row = by_id(res)["F020"]
    assert row["action"] == "new", row
    imp(client, content.encode("cp1252"), dry_run=False)
    f = client.get("/api/filaments/F020").json()
    assert f["brand"] == "Geëxtrudeerd" and f["color_name"] == "Crème" and f["flow_ratio"] == 0.96


def test_rows_without_id_get_next_free(client):
    make(client, id="F007")
    res = imp(client, "brand,material,color_name,color_hex\neSun,PLA,Rood,#FF0000\neSun,PLA,Blauw,#0000FF\n", dry_run=False)
    assert [r["id"] for r in res["rows"]] == ["F008", "F009"]
    assert client.get("/api/filaments/F009").json()["slicer_profile"] == "F009 eSun PLA Blauw"


def test_errors_are_skipped_rest_applied(client):
    content = (
        "id,brand,material,color_name,color_hex,nozzle_temp\n"
        "F001,eSun,PLA,Rood,#FF0000,210\n"
        "F002,eSun,PLA,Blauw,blauw,210\n"
        "F003,eSun,PLA,,#00FF00,400\n"
        "X12,eSun,PLA,Geel,#FFFF00,\n"
        "f1,eSun,PLA,Dubbel,#000000,\n"
    )
    res = imp(client, content, dry_run=False)
    rows = res["rows"]
    assert res["counts"] == {"new": 1, "changed": 0, "unchanged": 0, "error": 4}
    assert rows[1]["errors"] == ["kleur: Ongeldige hexkleur, gebruik #RRGGBB"]
    assert set(rows[2]["errors"]) == {"kleurnaam: ontbreekt", "nozzle: mag maximaal 350 zijn"}
    assert "Ongeldig ID" in rows[3]["errors"][0]
    assert "dubbel" in rows[4]["errors"][0] and rows[4]["line"] == 6
    assert [f["id"] for f in client.get("/api/filaments").json()] == ["F001"]


def test_unknown_columns_warned(client):
    res = imp(client, "id,brand,material,color_name,color_hex,gewicht\nF001,a,PLA,b,#000000,1kg\n")
    assert res["warnings"] == ["Onbekende kolommen genegeerd: gewicht"]
    assert res["counts"]["new"] == 1


def test_missing_required_columns_warning(client):
    make(client, id="F001")
    res = imp(client, "id,notes\nF001,hoi\nF002,nieuw\n")
    assert any("Kolommen ontbreken" in w for w in res["warnings"])
    assert by_id(res)["F001"]["action"] == "changed"
    assert by_id(res)["F002"]["action"] == "error"


def test_default_profile_follows_renamed_color(client):
    make(client, id="F001")  # profiel = standaardnaam
    make(client, id="F002", slicer_profile="Eigen")
    imp(client, "id,color_name\nF001,Antraciet\nF002,Antraciet\n", dry_run=False)
    assert client.get("/api/filaments/F001").json()["slicer_profile"] == "F001 eSun PETG Antraciet"
    assert client.get("/api/filaments/F002").json()["slicer_profile"] == "Eigen"


def test_import_keeps_photo_and_created_at(client):
    f = make(client, id="F001")
    from PIL import Image
    buf = io.BytesIO(); Image.new("RGB", (20, 20)).save(buf, "PNG")
    photo = client.post("/api/filaments/F001/photo", files={"file": ("a.png", buf.getvalue())}).json()["photo"]
    imp(client, "id,notes\nF001,na import\n", dry_run=False)
    g = client.get("/api/filaments/F001").json()
    assert g["photo"] == photo and g["created_at"] == f["created_at"] and g["notes"] == "na import"


def test_bad_files(client):
    for content, name, msg in [
        (b"", "x.csv", "leeg"),
        (b"{niet json", "x.json", "Ongeldige JSON"),
        (b'{"filaments": 5}', "x.json", "lijst"),
        (b"\x00" * (5 * 1024 * 1024 + 10), "x.csv", "5 MB"),
    ]:
        r = client.post("/api/import", files={"file": (name, content)})
        assert r.status_code == 400 and msg in r.json()["detail"], (name, r.text)


def test_json_list_and_bool_variants(client):
    payload = json.dumps([{"id": "F001", "brand": "a", "material": "PLA", "color_name": "b",
                           "color_hex": "#000", "archived": "ja", "finish": "normaal"}])
    imp(client, payload, name="x.json", dry_run=False)
    f = client.get("/api/filaments/F001").json()
    assert f["archived"] is True and f["finish"] is None and f["color_hex"] == "#000000"


def test_example_csv_served_and_importable(client):
    r = client.get("/api/example.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert imp(client, r.content)["counts"]["new"] == 15


def test_invalid_row_without_id_does_not_use_a_number(client):
    content = "brand,material,color_name,color_hex\n,PLA,Rood,#FF0000\neSun,PLA,Blauw,#0000FF\n"
    res = imp(client, content)
    assert res["rows"][0]["action"] == "error" and res["rows"][0]["id"] is None
    assert res["rows"][1]["id"] == "F001" and res["rows"][1]["action"] == "new"


def test_decimal_comma_in_messages(client):
    res = imp(client, "id,brand,material,color_name,color_hex,flow_ratio\nF001,a,PLA,b,#000000,1.5\n")
    assert res["rows"][0]["errors"] == ["flow ratio: mag maximaal 1,2 zijn"]
