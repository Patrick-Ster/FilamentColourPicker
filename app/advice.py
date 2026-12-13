"""Printadvies: welk filament uit je voorraad past bij een print.

Twee ingangen, apart of samen:
- **toepassing** (buiten, warm, flexibel, lamp …): welk materiaal is geschikt, plus een kleurvoorkeur
  (licht in de zon, doorschijnend voor een lamp, fel voor speelgoed);
- **kleur van iets anders** (kiezer of foto) met een relatie: zelfde kleur, harmonie, complementair,
  contrast of een neutrale kleur erbij.

De printer (behuizing, maximale nozzle- en bedtemperatuur) staat in de instellingen; materialen die
de printer niet haalt, vallen af. Alles is vaste regels: werkt zonder internet en is uitlegbaar.
Score 0–100: materiaal 60, kleurvoorkeur van de toepassing 15, kleurrelatie 25 (zonder toepassing
telt de kleurrelatie voor 85). Afgerond op hele getallen zodat de Kotlin-versie hetzelfde rekent.
"""

from __future__ import annotations

import math
import re
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .colors import delta_e, hex_to_lab, normalize_hex

# ---------- materialen ----------
FAMILIES = ("PLA", "PETG", "ABS", "ASA", "PC", "PA", "TPU", "PP")
# typische temperaturen als het filament er zelf geen heeft: (nozzle, bed)
TYPICAL = {"PLA": (210, 60), "PETG": (240, 80), "ABS": (250, 100), "ASA": (255, 100), "PC": (280, 110),
           "PA": (270, 80), "TPU": (225, 50), "PP": (240, 90)}
NEEDS_ENCLOSURE = ("ABS", "ASA", "PC", "PA")


def family(material: str) -> Optional[str]:
    """'PLA+', 'PLA Silk', 'PETG-CF', 'PA12-CF', 'Nylon' → PLA, PLA, PETG, PA, PA. Onbekend → None."""
    m = (material or "").upper()
    words = re.findall(r"[A-Z]+", m)
    first = words[0] if words else ""
    if first.startswith(("TPU", "TPE")) or "FLEX" in m:
        return "TPU"
    if first.startswith("PET"):
        return "PETG"
    if first in ("ASA", "ABS", "PC", "PP", "PLA"):
        return first
    if first == "PA" or "NYLON" in m:
        return "PA"
    return None


def fibre(material: str) -> bool:
    return bool(re.search(r"(^|[^A-Z])(CF|GF)([^A-Z]|$)", (material or "").upper()))


# ---------- toepassingen ----------
# per familie: (score 0–3, toelichting of None). 0 = ongeschikt, valt af.
PURPOSES: dict[str, dict] = {
    "buiten": {
        "label": "Buiten / in de zon",
        "materials": {"ASA": (3, "UV-bestendig, blijft stevig in de zon"), "PETG": (2, "redelijk UV-bestendig, wordt zacht rond 70 °C"),
                      "ABS": (2, "hittebestendig, verkleurt en wordt bros in uv-licht"), "PC": (2, "sterk en hittebestendig"),
                      "PP": (2, "waterbestendig, matig uv-bestendig"), "TPU": (2, "flexibel en weerbestendig"),
                      "PA": (1, "neemt vocht op en vervormt buiten"),
                      "PLA": (0, "wordt zacht in de zon (vanaf ongeveer 55 °C) en verweert")},
        "color": "light",
        "tips": ["Lichte kleuren blijven in de zon koeler en verkleuren minder zichtbaar dan donkere.",
                 "ASA is de beste keuze voor buiten; PETG is een redelijk alternatief zonder behuizing."],
    },
    "warm": {
        "label": "Warm (auto, bij een motor of lamp)",
        "materials": {"PC": (3, "blijft stevig tot ruim 110 °C"), "ASA": (3, "blijft stevig tot ongeveer 95 °C"),
                      "ABS": (3, "blijft stevig tot ongeveer 95 °C"), "PA": (2, "hittebestendig, neemt vocht op"),
                      "PP": (2, "blijft stevig tot ongeveer 90 °C"), "PETG": (1, "wordt zacht rond 70 °C: niet achter een autoruit"),
                      "TPU": (1, "wordt zacht bij hitte"), "PLA": (0, "wordt zacht vanaf ongeveer 55 °C")},
        "color": "light",
        "tips": ["In een auto in de zon wordt het binnen al snel 70 °C of meer; donker filament wordt nog warmer.",
                 "Laat ABS, ASA en PC liefst in een behuizing printen: ze krimpen en trekken krom."],
    },
    "water": {
        "label": "Water / vaatwasser",
        "materials": {"PP": (3, "waterdicht en bestand tegen heet water"), "PC": (2, "bestand tegen heet water"),
                      "ASA": (2, "waterbestendig en hittebestendig"), "ABS": (2, "waterbestendig en hittebestendig"),
                      "PETG": (2, "waterdicht; in de vaatwasser alleen op een lage stand"), "TPU": (1, "waterbestendig, wordt zacht in heet water"),
                      "PA": (0, "neemt water op en verliest stevigheid"), "PLA": (0, "vervormt in heet water")},
        "color": None,
        "tips": ["Waterdicht printen: meer wanden (4 of meer), iets hogere temperatuur en een kleinere laaghoogte."],
    },
    "voedsel": {
        "label": "Contact met voedsel",
        "materials": {"PETG": (2, "geschikt voor kort contact als het filament gecertificeerd is"),
                      "PP": (2, "geschikt voor kort contact als het filament gecertificeerd is"),
                      "PLA": (1, "alleen kort contact met droog voedsel; niet afwassen met heet water"),
                      "ABS": (0, "niet voor voedsel"), "ASA": (0, "niet voor voedsel"), "PC": (0, "niet voor voedsel"),
                      "PA": (0, "niet voor voedsel"), "TPU": (0, "niet voor voedsel")},
        "color": "natural",
        "tips": ["Een FDM-print is nooit helemaal voedselveilig: in de groeven tussen de lagen blijven bacteriën zitten.",
                 "Gebruik ongekleurd filament met een voedselcertificaat, een roestvrijstalen nozzle en alleen kort contact."],
    },
    "flexibel": {
        "label": "Flexibel / demping",
        "materials": {"TPU": (3, "rubberachtig, buigt en veert terug"), "PP": (1, "buigzaam (scharnieren), niet elastisch"),
                      "PA": (1, "taai en iets buigzaam"), "PETG": (0, "te stijf"), "PLA": (0, "te stijf en bros"),
                      "ABS": (0, "te stijf"), "ASA": (0, "te stijf"), "PC": (0, "te stijf")},
        "color": None,
        "tips": ["TPU print het best langzaam (20–30 mm/s) en met een direct-drive extruder; met een bowden-buis lukt zachte TPU vaak niet."],
    },
    "sterk": {
        "label": "Sterk / functioneel onderdeel",
        "materials": {"PA": (3, "taai en slijtvast"), "PC": (3, "zeer sterk en slagvast"), "PETG": (3, "taai, breekt niet snel"),
                      "ABS": (2, "taai en hittebestendig"), "ASA": (2, "taai en hittebestendig"), "PP": (1, "taai maar slap"),
                      "TPU": (1, "breekt niet, maar buigt"), "PLA": (1, "stijf maar bros, vervormt onder blijvende belasting")},
        "color": "plain",
        "tips": ["Kleur maakt voor de sterkte weinig uit, maar silk, glitter en sterk gepigmenteerd filament zijn iets zwakker.",
                 "Sterkte zit vooral in de printrichting, het aantal wanden en de temperatuur."],
    },
    "licht": {
        "label": "Lamp / lichtkap",
        "materials": {"PETG": (3, "doorschijnend en bestand tegen de warmte van een lamp"), "PC": (2, "doorschijnend en hittebestendig"),
                      "PLA": (2, "alleen met een led-lamp: wordt zacht bij warmte"), "PP": (1, None), "ABS": (1, None),
                      "ASA": (1, None), "PA": (1, None), "TPU": (1, None)},
        "color": "translucent",
        "tips": ["Wit of naturel geeft het meeste en het gelijkmatigste licht; transparant toont de lagen en de led.",
                 "Gebruik een led-lamp: een gloeilamp of halogeen wordt te warm voor PLA."],
    },
    "decoratie": {
        "label": "Decoratie / cadeau",
        "materials": {"PLA": (3, "makkelijk te printen, veel kleuren en afwerkingen"), "PETG": (2, "glanzend, iets lastiger te printen"),
                      "ABS": (1, None), "ASA": (1, None), "PC": (1, None), "PA": (1, None), "PP": (1, None), "TPU": (1, None)},
        "color": "fancy",
        "tips": ["Silk, glitter en meerkleurenfilament vallen meer op dan een effen kleur.",
                 "Kies een kleur bij de ruimte of het voorwerp met ‘Bij een kleur laten passen’."],
    },
    "speelgoed": {
        "label": "Speelgoed",
        "materials": {"PLA": (3, "stijf en veilig om te printen"), "PETG": (3, "taai, breekt niet snel"), "TPU": (2, "zacht en onbreekbaar"),
                      "ABS": (2, "taai"), "ASA": (2, "taai"), "PP": (2, "taai"), "PC": (1, None), "PA": (1, None)},
        "color": "bright",
        "tips": ["Felle, verzadigde kleuren zijn voor kinderen het aantrekkelijkst.",
                 "Kleine losse onderdelen zijn verstikkingsgevaar voor kinderen onder de 3 jaar."],
    },
    "miniatuur": {
        "label": "Miniatuur / detail om te schilderen",
        "materials": {"PLA": (3, "fijne details, makkelijk te schilderen"), "PETG": (1, "minder scherpe details"),
                      "ABS": (1, "goed te schuren en te verlijmen"), "ASA": (1, None), "PC": (1, None), "PA": (1, None),
                      "PP": (0, "verf hecht er slecht op"), "TPU": (0, "te zacht voor fijne details")},
        "color": "grey",
        "tips": ["Lichtgrijs laat de details het best zien en is een goede ondergrond voor verf.",
                 "Gebruik een kleine nozzle (0,2–0,25 mm) en lage laaghoogte voor de fijnste details."],
    },
    "prototype": {
        "label": "Prototype / testprint",
        "materials": {"PLA": (3, "goedkoop en snel"), "PETG": (2, "taaier, iets trager"), "ABS": (1, None), "ASA": (1, None),
                      "PC": (1, None), "PA": (1, None), "PP": (1, None), "TPU": (1, None)},
        "color": "cheap",
        "tips": ["Gebruik voor een testprint de goedkoopste spool of een restje dat toch op moet."],
    },
}

RELATIONS = {
    "zelfde": "zelfde kleur",
    "harmonie": "harmonie (verwante tinten)",
    "complementair": "complementair (tegenovergesteld)",
    "contrast": "contrast (licht tegen donker)",
    "neutraal": "neutrale kleur erbij",
}



# ---------- kleur ----------
def lch(hex_: str) -> tuple[float, float, float]:
    L, a, b = hex_to_lab(hex_)
    return L, math.hypot(a, b), math.degrees(math.atan2(b, a)) % 360


def _linear_to_srgb(c: float) -> float:
    c = max(0.0, min(1.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def lch_to_hex(L: float, C: float, h: float) -> str:
    """Terug naar sRGB; buiten het bereik wordt de verzadiging verlaagd tot het past."""
    for _ in range(40):
        a, b = C * math.cos(math.radians(h)), C * math.sin(math.radians(h))
        fy = (L + 16) / 116
        fx, fz = fy + a / 500, fy - b / 200

        def inv(t: float) -> float:
            return t ** 3 if t ** 3 > 216 / 24389 else (116 * t - 16) / (24389 / 27)

        x, y, z = inv(fx) * 0.95047, inv(fy), inv(fz) * 1.08883
        r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z
        g = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z
        bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z
        if all(-0.001 <= v <= 1.001 for v in (r, g, bl)) or C < 1:
            return "#" + "".join(f"{math.floor(_linear_to_srgb(v) * 255 + 0.5):02X}" for v in (r, g, bl))
        C *= 0.9
    return "#808080"


def targets(hex_: str, relation: str) -> list[str]:
    """Voorbeeldkleuren voor de relatie (om te tonen; voor zelfde/contrast/neutraal de kleur zelf)."""
    L, C, h = lch(hex_)
    if relation == "complementair":
        # zelfde lichtheid geeft bij donkere kleuren een modderige tegenkleur: minstens middelhoog
        return [lch_to_hex(max(L, 60), max(C, 30), (h + 180) % 360)]
    if relation == "harmonie":
        return [lch_to_hex(L, max(C, 20), (h - 30) % 360), lch_to_hex(L, max(C, 20), (h + 30) % 360)]
    return [normalize_hex(hex_)]


def relation_score(target: str, cand: str, relation: str) -> float:
    """0–1: hoe goed de kandidaatkleur bij de doelkleur past volgens de relatie."""
    if relation == "zelfde":
        return max(0.0, 1 - delta_e(hex_to_lab(target), hex_to_lab(cand)) / 30)
    L, C, h = lch(target)
    Lc, Cc, hc = lch(cand)
    if relation in ("complementair", "harmonie"):
        lab = hex_to_lab(cand)
        best = min(delta_e(hex_to_lab(t), lab) for t in targets(target, relation))
        return max(0.0, 1 - best / 40)
    if relation == "contrast":
        return min(1.0, abs(Lc - L) / 50)
    if relation == "neutraal":
        if Cc >= 12:
            return 0.0
        return min(1.0, 0.4 + abs(Lc - L) / 80)
    raise ValueError(relation)


def _named(f: dict, words: tuple[str, ...]) -> bool:
    name = f"{f.get('color_name') or ''} {f.get('name') or ''}".lower()
    return any(w in name for w in words)


NATURAL_WORDS = ("naturel", "natural", "transparant", "transparent", "clear", "helder", "ongekleurd")


def purpose_color(kind: Optional[str], f: dict, price_rank: Optional[float]) -> tuple[float, Optional[str]]:
    """0–1 voor de kleurvoorkeur van de toepassing, met een korte reden als het meetelt."""
    if kind is None:
        return 0.5, None
    L, C, _ = lch(f["color_hex"])
    finish = f.get("finish")
    if kind == "light":
        if L >= 70:
            return 1.0, "lichte kleur: blijft koeler in de zon"
        if L < 35:
            return 0.0, "donkere kleur: wordt in de zon veel warmer"
        return 0.5, None
    if kind == "natural":
        if finish == "transparent" or _named(f, NATURAL_WORDS):
            return 1.0, "ongekleurd/naturel: geen pigment"
        return 0.2, None
    if kind == "translucent":
        if finish == "transparent":
            return 1.0, "doorschijnend"
        if _named(f, NATURAL_WORDS) or (L >= 85 and C < 10):
            return 0.8, "wit/naturel: verspreidt het licht"
        if L < 35:
            return 0.0, "donker: laat bijna geen licht door"
        return 0.3, None
    if kind == "fancy":
        if finish in ("silk", "glitter", "multicolor"):
            return 1.0, {"silk": "silk: glanzend", "glitter": "glitter", "multicolor": "meerkleurig"}[finish]
        return 0.5, None
    if kind == "bright":
        if C >= 45:
            return 1.0, "felle kleur"
        if C < 15:
            return 0.2, None
        return 0.6, None
    if kind == "grey":
        if finish in ("silk", "glitter", "transparent", "multicolor"):
            return 0.0, "afwerking verbergt details"
        if C < 12 and 45 <= L <= 85:
            return 1.0, "lichtgrijs: details goed zichtbaar"
        if C < 12:
            return 0.6, None
        return 0.4, None
    if kind == "plain":
        if finish in ("silk", "glitter"):
            return 0.2, "silk/glitter is iets zwakker"
        return 0.7, None
    if kind == "cheap":
        if price_rank is None:
            return 0.5, None
        return 1 - price_rank, ("goedkoopste per kg" if price_rank == 0 else None)
    raise ValueError(kind)


# ---------- invoer ----------
class AdviceIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    purpose: Optional[Literal[tuple(PURPOSES)]] = None  # type: ignore[valid-type]
    color_hex: Optional[str] = None
    relation: Literal["zelfde", "harmonie", "complementair", "contrast", "neutraal"] = "zelfde"
    grams: Optional[int] = Field(None, ge=1, le=20000)
    in_stock: bool = True
    limit: int = Field(8, ge=1, le=50)

    @field_validator("color_hex")
    @classmethod
    def _hex(cls, v: Optional[str]) -> Optional[str]:
        return None if v in (None, "") else normalize_hex(v)


class PrinterIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: Optional[str] = Field(None, max_length=60)
    enclosed: bool = False
    max_nozzle: int = Field(260, ge=180, le=500)
    max_bed: int = Field(100, ge=0, le=150)

    @field_validator("name")
    @classmethod
    def _name(cls, v: Optional[str]) -> Optional[str]:
        return v or None


# ---------- advies ----------
def _temps(f: dict, fam: Optional[str]) -> tuple[Optional[int], Optional[int]]:
    typical = TYPICAL.get(fam or "", (None, None))
    nozzle = max([t for t in (f.get("nozzle_temp"), f.get("nozzle_temp_first")) if t], default=None) or typical[0]
    bed = f.get("bed_temp") or typical[1]
    return nozzle, bed


def printer_check(f: dict, fam: Optional[str], printer: dict) -> tuple[bool, list[str]]:
    """(kan de printer het, waarschuwingen)."""
    warnings: list[str] = []
    nozzle, bed = _temps(f, fam)
    if nozzle and nozzle > printer["max_nozzle"]:
        return False, [f"je printer haalt geen {nozzle} °C (max. {printer['max_nozzle']} °C)"]
    if bed and bed > printer["max_bed"]:
        return False, [f"je printbed haalt geen {bed} °C (max. {printer['max_bed']} °C)"]
    if fam in NEEDS_ENCLOSURE and not printer["enclosed"]:
        warnings.append("zonder behuizing kans op kromtrekken en scheuren")
    if fibre(f.get("material") or ""):
        warnings.append("met vezels: gebruik een geharde nozzle")
    return True, warnings


def advise(filaments: list[dict], data: AdviceIn, printer: dict, price_per_kg: dict[str, float]) -> dict:
    """`filaments`: dicts met id, brand, material, color_name, color_hex, finish, temperaturen,
    archived en stock (state, remaining)."""
    purpose = PURPOSES.get(data.purpose) if data.purpose else None
    prices = sorted({p for p in price_per_kg.values()})
    out, excluded = [], {}
    for f in filaments:
        if f.get("archived"):
            continue
        st = f.get("stock") or {}
        state, remaining = st.get("state", "unknown"), st.get("remaining") or 0
        if data.in_stock and state not in ("ok", "low"):
            continue
        fam = family(f.get("material") or "")
        reasons: list[str] = []
        warnings: list[str] = []
        ok, pw = printer_check(f, fam, printer)
        if not ok:
            excluded.setdefault(pw[0], []).append(f["id"])
            continue
        warnings += pw
        score = 0.0
        if purpose:
            m, note = purpose["materials"].get(fam, (1, None)) if fam else (1, None)
            if fam is None:
                note = "onbekend materiaal"
            if m == 0:
                excluded.setdefault(f"{fam}: {note}", []).append(f["id"])
                continue
            if fam in NEEDS_ENCLOSURE and not printer["enclosed"]:
                m = max(1, m - 1)
            score += m / 3 * 60
            if note:
                reasons.append(f"{fam}: {note}" if fam else note)
            rank = None
            if purpose["color"] == "cheap" and f["id"] in price_per_kg and len(prices) > 1:
                rank = prices.index(price_per_kg[f["id"]]) / (len(prices) - 1)
            pc, why = purpose_color(purpose["color"], f, rank)
            score += pc * 15
            if why:
                reasons.append(why)
        if data.color_hex:
            hexes = [f["color_hex"], *(f.get("extra_colors") or [])]
            rs = max(relation_score(data.color_hex, h, data.relation) for h in hexes)
            if not purpose and rs < 0.15:
                continue
            score += rs * (25 if purpose else 85)
            if rs >= 0.75:
                reasons.append({"zelfde": "kleur komt overeen", "harmonie": "kleur past erbij", "complementair": "complementaire kleur",
                                "contrast": "duidelijk contrast", "neutraal": "neutrale kleur die erbij past"}[data.relation])
        elif not purpose:
            score += 40
        if data.grams and remaining < data.grams and state in ("ok", "low"):
            score -= 25
            warnings.append(f"te weinig: nog {remaining} g, nodig {data.grams} g")
        elif state in ("ok", "low"):
            score += 15 if purpose or data.color_hex else 0
        else:
            warnings.append("niet op voorraad")
        score = max(0, min(100, math.floor(score + 0.5)))   # half naar boven, zoals Kotlin
        out.append({
            "id": f["id"], "name": f"{f['brand']} {f['material']} {f['color_name']}", "brand": f["brand"],
            "material": f["material"], "family": fam, "color_name": f["color_name"], "color_hex": f["color_hex"],
            "finish": f.get("finish"), "stock": state, "remaining": remaining,
            "score": score, "fit": "goed" if score >= 70 else "redelijk" if score >= 45 else "matig",
            "reasons": reasons, "warnings": warnings,
        })
    out.sort(key=lambda x: (-x["score"], x["id"]))
    return {
        "purpose": data.purpose, "purpose_label": purpose["label"] if purpose else None,
        "tips": list(purpose["tips"]) if purpose else [],
        "color": {"hex": data.color_hex, "relation": data.relation, "targets": targets(data.color_hex, data.relation)} if data.color_hex else None,
        "printer": printer,
        "items": out[:data.limit], "total": len(out),
        "excluded": [{"reason": r, "ids": sorted(ids)} for r, ids in sorted(excluded.items())],
    }


def purposes() -> list[dict]:
    return [{"id": k, "label": v["label"]} for k, v in PURPOSES.items()]
