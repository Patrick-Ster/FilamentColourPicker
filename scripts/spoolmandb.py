#!/usr/bin/env python3
"""Compacte kopie van SpoolmanDB (https://github.com/Donkie/SpoolmanDB, MIT) voor de webapp.

Gebruik:
    git clone --depth 1 https://github.com/Donkie/SpoolmanDB /tmp/spoolmandb
    python scripts/spoolmandb.py /tmp/spoolmandb app/static/spoolmandb.json

Formaat (zo klein mogelijk, de app zoekt er zelf in):
    {"source": ..., "license": ..., "commit": ..., "brands": [...], "materials": [...],
     "items": [[brand, material, naam, hex, nozzle, bed, netto, leeg, finish, extra], ...]}
brand/material zijn indexen in de lijsten; finish is matte/silk/transparent/glitter/multicolor of "";
extra is een lijst extra kleuren (hex) bij multicolor. Ontbrekende getallen zijn 0.
"""
import json
import pathlib
import re
import subprocess
import sys

GLITTER = re.compile(r"\b(glitter|sparkle|galaxy|starry|metallic flake)\b", re.I)
SILK = re.compile(r"\bsilk\b", re.I)


def mid(value, rng):
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(rng, list) and len(rng) == 2:
        return int(round((rng[0] + rng[1]) / 2 / 5) * 5)
    return 0


def pick_weight(weights):
    if not weights:
        return 0, 0
    best = next((w for w in weights if w.get("weight") == 1000), weights[0])
    return int(best.get("weight") or 0), int(best.get("spool_weight") or 0)


def finish_of(f, c, name):
    if c.get("hexes"):
        return "multicolor"
    if SILK.search(name):
        return "silk"
    if GLITTER.search(name):
        return "glitter"
    if c.get("translucent") or f.get("translucent"):
        return "transparent"
    if (c.get("finish") or f.get("finish")) == "matte":
        return "matte"
    return ""


def main(src: str, out: str) -> None:
    root = pathlib.Path(src)
    brands, materials, items = [], [], []
    for path in sorted((root / "filaments").glob("*.json"), key=lambda p: p.name.lower()):
        data = json.loads(path.read_text(encoding="utf-8"))
        brand = data["manufacturer"].strip()
        if brand not in brands:
            brands.append(brand)
        b = brands.index(brand)
        for f in data["filaments"]:
            if 1.75 not in (f.get("diameters") or [1.75]):
                continue
            mat = f["material"].strip().upper()
            if mat not in materials:
                materials.append(mat)
            m = materials.index(mat)
            nozzle = mid(f.get("extruder_temp"), f.get("extruder_temp_range"))
            bed = mid(f.get("bed_temp"), f.get("bed_temp_range"))
            net, empty = pick_weight(f.get("weights"))
            for c in f["colors"]:
                name = f["name"].replace("{color_name}", c["name"]).strip()
                name = re.sub(r"\s+", " ", name)
                hexes = c.get("hexes") or []
                hx = (c.get("hex") or (hexes[0] if hexes else "")).upper()
                if not re.fullmatch(r"[0-9A-F]{6}", hx):
                    continue
                fin = finish_of(f, c, name)
                extra = [h.upper() for h in hexes[1:4] if re.fullmatch(r"[0-9A-Fa-f]{6}", h)] if fin == "multicolor" else []
                items.append([b, m, name, hx, nozzle, bed, net, empty, fin, extra])
    try:
        commit = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    except OSError:
        commit = ""
    doc = {
        "source": "https://github.com/Donkie/SpoolmanDB",
        "license": "MIT, Copyright (c) 2024 Donkie",
        "commit": commit,
        "brands": brands,
        "materials": materials,
        "items": items,
    }
    pathlib.Path(out).write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(items)} kleuren, {len(brands)} merken, {len(materials)} materialen → {out}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
