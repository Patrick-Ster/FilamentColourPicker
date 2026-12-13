"""Optioneel AI-advies via de Claude API (Anthropic).

Alleen als er een API-sleutel is: omgevingsvariabele ANTHROPIC_API_KEY, of de sleutel die je in de
app invult. Die laatste staat in een eigen bestand in de datamap (`ai-key`, alleen leesbaar voor de
eigenaar), niet in de database, zodat hij niet in back-ups en exports terechtkomt.

Het model krijgt de vraag, je voorraad (compact), je printer en de uitkomst van de vaste regels, en
kiest daaruit filamenten met een korte uitleg. Het antwoord is JSON volgens een vast schema; ID's die
niet in je voorraad staan, vallen weg.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field

MODEL = os.environ.get("AI_MODEL", "claude-opus-5-5")
KEY_FILE = "ai-key"


class AiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class AskIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    question: str = Field(..., min_length=3, max_length=1000)
    purpose: Optional[str] = None
    color_hex: Optional[str] = None
    relation: Optional[str] = None
    grams: Optional[int] = Field(None, ge=1, le=20000)
    lang: str = Field("nl", pattern="^(nl|en)$")


class KeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    key: Optional[str] = Field(None, max_length=300)


def key_path(data_dir: Path) -> Path:
    return data_dir / KEY_FILE


def stored_key(data_dir: Path) -> Optional[str]:
    try:
        return key_path(data_dir).read_text().strip() or None
    except OSError:
        return None


def api_key(data_dir: Path) -> tuple[Optional[str], str]:
    """(sleutel, bron): bron is 'app', 'env' of 'none'. De sleutel uit de app gaat voor."""
    own = stored_key(data_dir)
    if own:
        return own, "app"
    env = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    return (env, "env") if env else (None, "none")


def save_key(data_dir: Path, key: Optional[str]) -> None:
    p = key_path(data_dir)
    if not key:
        p.unlink(missing_ok=True)
        return
    if not key.startswith("sk-ant-") or any(c.isspace() for c in key):
        raise AiError(422, "Dat lijkt geen Anthropic API-sleutel (die begint met sk-ant-)")
    p.write_text(key)
    p.chmod(0o600)


def status(data_dir: Path) -> dict:
    _, source = api_key(data_dir)
    return {"available": source != "none", "source": source, "model": MODEL}


SCHEMA = {
    "type": "object",
    "properties": {
        "answer": {"type": "string"},
        "picks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"filament_id": {"type": "string"}, "reason": {"type": "string"}},
                "required": ["filament_id", "reason"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["answer", "picks"],
    "additionalProperties": False,
}

SYSTEM = (
    "Je bent de adviseur in een app die een verzameling 3D-printfilament bijhoudt. De gebruiker vraagt "
    "welk filament (materiaal en kleur) het best past bij een print. Kies uitsluitend filamenten uit de "
    "meegegeven voorraad, op ID, hooguit vijf, de beste eerst. Houd rekening met de printer (behuizing, "
    "maximale temperaturen), het materiaal voor het gebruik (hitte, uv, water, flexibiliteit, voedsel), "
    "de kleur (harmonie, contrast, zichtbaarheid van details, warmte in de zon) en of er genoeg op "
    "voorraad is. De vaste regels van de app geven al een rangorde; wijk daarvan af als de vraag daarom "
    "vraagt en zeg dan waarom. Past niets goed, zeg dat eerlijk en noem wat je zou moeten kopen. "
    "'answer' is een kort advies van 2 tot 5 zinnen in gewone taal, zonder opmaak; 'reason' per keuze "
    "één zin. Schrijf in de taal die de gebruiker vraagt."
)


def _inventory(filaments: list[dict]) -> list[dict]:
    rows = []
    for f in filaments:
        if f.get("archived"):
            continue
        st = f.get("stock") or {}
        rows.append({
            "id": f["id"], "brand": f["brand"], "material": f["material"], "color": f["color_name"],
            "hex": f["color_hex"], "finish": f.get("finish"), "stock": st.get("state"), "grams": st.get("remaining"),
            "nozzle": f.get("nozzle_temp"), "bed": f.get("bed_temp"),
        })
    return rows


def ask(key: str, data: AskIn, filaments: list[dict], printer: dict, rules: Optional[dict]) -> dict:
    """Vraag het model; geeft {answer, picks: [{filament_id, reason}]} met alleen bestaande ID's."""
    import anthropic  # pas laden als het nodig is

    known = {f["id"] for f in filaments if not f.get("archived")}
    context = {
        "printer": printer,
        "purpose": data.purpose, "color_hex": data.color_hex, "relation": data.relation, "grams": data.grams,
        "rules_top": [{"id": x["id"], "score": x["score"], "reasons": x["reasons"], "warnings": x["warnings"]}
                      for x in (rules or {}).get("items", [])],
        "inventory": _inventory(filaments),
    }
    lang = "Nederlands" if data.lang == "nl" else "English"
    client = anthropic.Anthropic(api_key=key, timeout=90.0)
    try:
        resp = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=SYSTEM,
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
            messages=[{"role": "user", "content": (
                f"Taal van het antwoord: {lang}.\n\nVraag: {data.question}\n\n"
                f"Gegevens (JSON):\n{json.dumps(context, ensure_ascii=False)}"
            )}],
        )
    except anthropic.AuthenticationError:
        raise AiError(502, "De API-sleutel wordt geweigerd (ongeldig of ingetrokken)") from None
    except anthropic.PermissionDeniedError:
        raise AiError(502, "De API-sleutel heeft geen toegang tot dit model") from None
    except anthropic.RateLimitError:
        raise AiError(503, "Te veel vragen of tegoed op; probeer het later opnieuw") from None
    except anthropic.APIStatusError as exc:
        raise AiError(502, f"De AI-dienst gaf een fout ({exc.status_code})") from None
    except anthropic.APIConnectionError:
        raise AiError(503, "Geen verbinding met de AI-dienst") from None
    if resp.stop_reason == "refusal":
        raise AiError(502, "De AI wilde deze vraag niet beantwoorden")
    if resp.stop_reason == "max_tokens":
        raise AiError(502, "Het AI-antwoord was te lang en is afgebroken")
    texts = [b.text for b in resp.content if b.type == "text"]
    try:
        out = json.loads(texts[-1])
    except (IndexError, ValueError):
        raise AiError(502, "Het AI-antwoord was onleesbaar") from None
    picks, seen = [], set()
    for p in out.get("picks") or []:
        fid = str(p.get("filament_id", "")).strip()
        fid = fid if fid in known else fid.upper()
        if fid in known and fid not in seen:
            seen.add(fid)
            picks.append({"filament_id": fid, "reason": str(p.get("reason", ""))[:400]})
    return {"answer": str(out.get("answer", ""))[:3000], "picks": picks[:5], "model": resp.model}
