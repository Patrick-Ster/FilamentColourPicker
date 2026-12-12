"""QR-labels per sample: een printbare pagina (A4-stickervellen of een labelprinter).

Elke QR-code bevat ``<adres>/f/F012``: scannen met de telefooncamera opent dat filament in de app
(in de Android-app zonder server: ``filamentwiel://f/F012``, zie Labels.APP_LINK_BASE in mobile/shared)
(van buitenaf eerst de login). Het adres is standaard ``PUBLIC_URL`` of het adres waarop je de app
nu gebruikt; op de pagina zelf aan te passen (bv. het cloudflared-adres, dat ook buiten huis werkt).
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlencode

import segno

URL_RE = re.compile(r"^https?://[A-Za-z0-9.\-:\[\]]+(/[\w.\-/]*)?$")
MAX_LABELS = 1000


@dataclass(frozen=True)
class Sheet:
    name: str
    cols: int = 1
    rows: int = 1
    w: float = 50.0        # mm
    h: float = 30.0
    top: float = 0.0       # paginamarge boven/links
    left: float = 0.0
    gap_x: float = 0.0
    gap_y: float = 0.0
    roll: bool = False     # labelprinter: één label per pagina, paginaformaat = label

    @property
    def per_page(self) -> int:
        return self.cols * self.rows


# Maten van gangbare stickervellen (Avery/Herma/Zweckform en gelijkwaardig).
FORMATS: dict[str, Sheet] = {
    "a4-24": Sheet("A4 · 24 per vel · 70 × 37 mm (bv. Avery 3474)", 3, 8, 70, 37, top=0.5),
    "a4-14": Sheet("A4 · 14 per vel · 99,1 × 38,1 mm (bv. Avery L7163)", 2, 7, 99.1, 38.1, top=15.15, left=4.65, gap_x=2.5),
    "a4-40": Sheet("A4 · 40 per vel · 48,5 × 25,4 mm (bv. Avery 3657)", 4, 10, 48.5, 25.4, top=21.5, left=8),
    "roll": Sheet("Labelprinter (rol of losse labels)", roll=True),
}


def sheet_for(fmt: str, w: Optional[float], h: Optional[float]) -> Sheet:
    base = FORMATS.get(fmt, FORMATS["a4-24"])
    if base.roll:
        w = min(max(w or base.w, 20.0), 150.0)
        h = min(max(h or base.h, 12.0), 150.0)
        return Sheet(base.name, w=w, h=h, roll=True)
    return base


def clean_base(url: Optional[str], fallback: str) -> str:
    """Adres voor in de QR-code; ongeldige invoer valt terug op het standaardadres."""
    url = (url or "").strip().rstrip("/")
    if url and URL_RE.match(url):
        return url
    return fallback.rstrip("/")


def qr_svg(data: str) -> str:
    # Foutcorrectie M: blijft leesbaar met een kras of vlek, code blijft klein genoeg voor 25 mm.
    # Rand van 2 modules: samen met de witruimte van het label genoeg stilte rond de code, ook op
    # vellen waar de labels tegen elkaar aan liggen.
    q = segno.make(data, error="m", micro=False)
    return q.svg_inline(scale=1, border=2, omitsize=True, dark="#000", svgclass="qr")


def temps(f: dict) -> str:
    parts = []
    if f.get("nozzle_temp") or f.get("nozzle_temp_first"):
        n1, n2 = f.get("nozzle_temp_first"), f.get("nozzle_temp")
        parts.append(f"{n1}/{n2} °C" if n1 and n2 and n1 != n2 else f"{n2 or n1} °C")
    if f.get("bed_temp"):
        parts.append(f"bed {f['bed_temp']}")
    return " · ".join(parts)


def label_html(f: dict, base: str, show_temps: bool, show_color: bool) -> str:
    e = html.escape
    line2 = f"{f['brand']} {f['material']}"
    extra = temps(f) if show_temps else ""
    swatch = f'<span class="sw" style="background:{e(f["color_hex"])}"></span>' if show_color else ""
    return (
        f'<div class="label" data-id="{e(f["id"])}">'
        f'<div class="qrbox">{qr_svg(f"{base}/f/{f["id"]}")}</div>'
        f'<div class="txt"><div class="id">{swatch}{e(f["id"])}</div>'
        f'<div class="l2">{e(line2)}</div><div class="l3">{e(f["color_name"])}</div>'
        + (f'<div class="l4">{e(extra)}</div>' if extra else "")
        + "</div></div>"
    )


def page_css(s: Sheet) -> str:
    pad = max(1.2, min(2.5, s.h * 0.07))
    qr = min(s.h - 2 * pad, s.w * 0.48)
    # Lettergrootte meeschalen met het label (37 mm hoog ≈ 13 pt voor het ID).
    k = min(s.h / 37, s.w / 70 * 1.25)
    if s.roll:
        page = f"@page {{ size: {s.w}mm {s.h}mm; margin: 0; }}"
        grid = f".sheet {{ width: {s.w}mm; height: {s.h}mm; }}"
    else:
        page = "@page { size: A4; margin: 0; }"
        grid = (f".sheet {{ width: 210mm; height: 297mm; padding: {s.top}mm 0 0 {s.left}mm;"
                f" display: grid; grid-template-columns: repeat({s.cols}, {s.w}mm);"
                f" grid-auto-rows: {s.h}mm; column-gap: {s.gap_x}mm; row-gap: {s.gap_y}mm; align-content: start; }}")
    return f"""{page}
{grid}
.label {{ width: {s.w}mm; height: {s.h}mm; padding: {pad}mm; display: flex; gap: {pad}mm; align-items: center; overflow: hidden; }}
.qrbox {{ width: {qr:.2f}mm; height: {qr:.2f}mm; flex: none; }}
.qrbox svg {{ width: 100%; height: 100%; display: block; shape-rendering: crispEdges; }}
.txt {{ min-width: 0; line-height: 1.15; }}
.id {{ font: 700 {13 * k:.1f}pt/1.1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; display: flex; align-items: center; gap: {1.2 * k:.2f}mm; }}
.sw {{ width: {3.2 * k:.2f}mm; height: {3.2 * k:.2f}mm; border-radius: 50%; border: .2mm solid #000; flex: none; }}
.l2, .l3, .l4 {{ font-size: {8.5 * k:.1f}pt; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }}
.l3 {{ font-weight: 600; }}
.l4 {{ font-size: {7.5 * k:.1f}pt; color: #333; }}
"""


SCREEN_CSS = """
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #000; background: #e9e7e2; }
.controls { position: sticky; top: 0; z-index: 2; background: #fbfaf8; border-bottom: 1px solid #d9d6cf; padding: .8rem 1rem; }
.controls form { display: flex; flex-wrap: wrap; gap: .6rem 1rem; align-items: end; max-width: 1100px; margin: 0 auto; }
.controls h1 { font-size: 1.05rem; margin: 0 1rem 0 0; flex-basis: 100%; display: flex; gap: .6rem; align-items: center; }
.controls h1 a { font-size: .85rem; font-weight: 400; color: #555; }
.controls label[hidden] { display: none; }
.controls label { display: grid; gap: .2rem; font-size: .78rem; color: #444; }
.controls label.check { display: flex; gap: .35rem; align-items: center; font-size: .85rem; color: #111; }
.controls select, .controls input[type=text], .controls input[type=number], .controls input[type=url] {
  font: inherit; font-size: .9rem; padding: .35rem .5rem; border: 1px solid #bbb; border-radius: 7px; background: #fff; min-width: 0; }
.controls input[type=number] { width: 5.5rem; }
.controls input[type=url] { width: 19rem; max-width: 100%; }
.controls button { font: inherit; font-size: .9rem; padding: .45rem .9rem; border-radius: 8px; border: 1px solid #222; background: #fff; cursor: pointer; }
.controls button.primary { background: #111; color: #fff; }
.controls .summary { flex-basis: 100%; font-size: .82rem; color: #555; margin: 0; }
.controls .summary.warn { color: #8a5300; }
.controls details { flex-basis: 100%; font-size: .85rem; }
.controls details .ids { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: .15rem .8rem; max-height: 14rem; overflow: auto; margin-top: .4rem; padding: .4rem; background: #fff; border: 1px solid #ddd; border-radius: 8px; }
.controls details .ids label { display: flex; gap: .35rem; align-items: center; font-size: .82rem; color: #111; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.controls .js-only { display: none; }
.js .controls .js-only { display: inline-block; }
.sheets { padding: 1rem; display: grid; justify-content: center; gap: 1rem; }
.sheet { background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.18); }
.sheet .label { outline: .2mm dashed #c9c5bc; outline-offset: -.1mm; }
.label.skip { visibility: hidden; }
.empty { text-align: center; color: #555; padding: 3rem 1rem; }
/* Telefoon/tablet: voorbeeld verkleind zodat een heel vel past (afdrukken blijft op ware grootte). */
@media screen and (max-width: 860px) { .sheets { zoom: .7; } }
@media screen and (max-width: 600px) { .sheets { zoom: .42; padding: .5rem; } }
@media screen and (max-width: 600px) {
  .controls form > label:not(.check) { flex: 1 1 100%; }
  .controls form > label:not(.check) :is(select, input[type=url]) { width: 100%; }
  .controls details summary { padding: .55rem 0; }
  .controls button { min-height: 2.5rem; }
}
@media print {
  body { background: #fff; }
  .controls { display: none; }
  .sheets { padding: 0; display: block; }
  .sheet { box-shadow: none; break-after: page; overflow: hidden; }
  .sheet:last-child { break-after: auto; }
  .sheet .label { outline: none; }
}
"""


def render_page(*, filaments: list[dict], all_filaments: list[dict], materials: list[str], sheet: Sheet,
                fmt: str, which: str, material: str, archived: bool, start: int, show_temps: bool,
                show_color: bool, base: str, chosen: list[str], version: str) -> str:
    e = html.escape
    filaments = filaments[:MAX_LABELS]
    per = sheet.per_page
    start = 1 if sheet.roll else min(max(start, 1), per)
    cells = [None] * (start - 1) + filaments
    pages = [cells[i:i + per] for i in range(0, len(cells), per)] if filaments else []
    body = "".join(
        '<section class="sheet">'
        + "".join('<div class="label skip"></div>' if f is None else label_html(f, base, show_temps, show_color) for f in page)
        + "</section>"
        for page in pages
    ) or '<p class="empty">Geen filamenten bij deze keuze.</p>'

    def opt(value: str, label: str, current: str) -> str:
        return f'<option value="{e(value)}"{" selected" if value == current else ""}>{e(label)}</option>'

    chosen_set = set(chosen)
    id_boxes = "".join(
        f'<label><input type="checkbox" name="id" value="{e(f["id"])}"{" checked" if f["id"] in chosen_set else ""}>'
        f'{e(f["id"])} {e(f["brand"])} {e(f["material"])} {e(f["color_name"])}</label>'
        for f in all_filaments
    )
    unit = "label" if len(filaments) == 1 else "labels"
    if sheet.roll:
        summary = f"{len(filaments)} {unit}, elk op een eigen pagina van {sheet.w:g} × {sheet.h:g} mm."
    else:
        n = len(pages)
        summary = (f"{len(filaments)} {unit} op {n} vel{'' if n == 1 else 'len'}"
                   + (f", beginnend bij label {start}" if start > 1 else "") + ".")
    summary += " Afdrukken op 100 % (werkelijke grootte), zonder marges en zonder kop- en voetteksten."
    host_warn = ""
    if re.match(r"^https?://(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)", base):
        host_warn = ('<p class="summary warn">Het adres in de QR-code is een thuisnetwerkadres: scannen werkt dan alleen thuis. '
                     "Vul je cloudflared-adres in om ook onderweg te scannen.</p>")
    elif base.startswith("filamentwiel:"):
        host_warn = ('<p class="summary">De QR-codes openen de Android-app (<code>filamentwiel://f/F012</code>): scan ze in de app '
                     "met <strong>Meer → QR-code scannen</strong>, of met de camera als die de app aanbiedt. Heb je een eigen server "
                     "met een openbaar adres, vul dat dan hier in.</p>")
    # Beide sets velden staan altijd in het formulier (verborgen wat niet geldt), zodat ze bewaard
    # blijven bij wisselen van formaat en bij het onthouden van keuzes.
    roll_dims = f"{sheet.w:g}" if sheet.roll else str(int(FORMATS["roll"].w)), f"{sheet.h:g}" if sheet.roll else str(int(FORMATS["roll"].h))
    roll_fields = (
        f'<label{"" if sheet.roll else " hidden"}>Breedte (mm)<input type="number" name="w" min="20" max="150" step="1" value="{roll_dims[0]}"></label>'
        f'<label{"" if sheet.roll else " hidden"}>Hoogte (mm)<input type="number" name="h" min="12" max="150" step="1" value="{roll_dims[1]}"></label>'
        f'<label{" hidden" if sheet.roll else ""}>Begin bij label<input type="number" name="start" min="1" max="{per}" value="{start}" '
        f'title="Voor een deels gebruikt vel: sla de eerste labels over"></label>'
    )
    return f"""<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Labels · Filament-wiel</title>
<link rel="icon" href="/static/icons/favicon.png">
<script src="/static/android.js"></script>
<script type="module">import("/static/i18n.js").then((m) => m.startI18n());</script>
<style>{SCREEN_CSS}{page_css(sheet)}</style>
</head>
<body>
<header class="controls">
  <form method="get" action="/labels" id="opts">
    <h1>QR-labels <a href="/">terug naar de app</a></h1>
    <label>Formaat<select name="format">{"".join(opt(k, v.name, fmt) for k, v in FORMATS.items())}</select></label>
    {roll_fields}
    <label>Welke<select name="which">{opt("all", "Alle filamenten", which)}{opt("stock", "Met voorraad", which)}{opt("selected", "Gekozen (hieronder)", which)}</select></label>
    <label>Materiaal<select name="material">{opt("", "Alle", material)}{"".join(opt(m, m, material) for m in materials)}</select></label>
    <label class="check"><input type="checkbox" name="archived" value="1"{" checked" if archived else ""}>gearchiveerde ook</label>
    <label class="check"><input type="checkbox" name="temps" value="1"{" checked" if show_temps else ""}>temperaturen</label>
    <label class="check"><input type="checkbox" name="color" value="1"{" checked" if show_color else ""}>kleurbolletje</label>
    <label>Adres in de QR-code<input type="url" name="base" value="{e(base)}" placeholder="https://filament.voorbeeld.nl"></label>
    <button type="submit" id="apply">Bijwerken</button>
    <button type="button" class="primary js-only" id="print">Afdrukken</button>
    <details{" open" if which == "selected" else ""}><summary>Filamenten kiezen ({len(chosen_set)} gekozen)</summary><div class="ids">{id_boxes}</div></details>
    <p class="summary" id="summary">{e(summary)}</p>
    {host_warn}
  </form>
</header>
<main class="sheets" data-version="{e(version)}">{body}</main>
<script>
document.documentElement.classList.add("js");
const form = document.getElementById("opts");
// Afdrukken: staan er nog niet toegepaste wijzigingen (getypte maten, adres), dan eerst toepassen.
let dirty = false;
form.addEventListener("input", (ev) => {{ if (ev.target.matches("input[type=number], input[type=url]")) dirty = true; }});
document.getElementById("print").addEventListener("click", () => {{
  if (!dirty) return window.print();
  const flag = document.createElement("input");
  Object.assign(flag, {{ type: "hidden", name: "print", value: "1" }});
  form.append(flag);
  form.requestSubmit();
}});
const url = new URL(location.href);
if (url.searchParams.has("print")) {{
  url.searchParams.delete("print");
  history.replaceState(null, "", url);
  window.addEventListener("load", () => setTimeout(() => window.print(), 100));
}}
// Keuzes (formaat, maten, wat erop staat, adres) onthouden tussen bezoeken. Komt de pagina zonder
// formaat binnen (vanuit de app), dan de vorige keuzes toepassen.
const KEYS = ["format", "w", "h", "temps", "color", "base"];
const read = () => Object.fromEntries(KEYS.filter((k) => form[k]).map((k) => [k, form[k].type === "checkbox" ? form[k].checked : form[k].value]));
try {{
  const saved = JSON.parse(localStorage.getItem("labels-opts") || "null");
  if (saved && !new URLSearchParams(location.search).has("format")) {{
    const now = read();
    let differs = false;
    for (const k of KEYS) {{
      if (!(k in saved) || !form[k]) continue;
      if (form[k].type === "checkbox") {{ if (form[k].checked !== saved[k]) {{ form[k].checked = saved[k]; differs = true; }} }}
      else if (saved[k] && form[k].value !== saved[k]) {{ form[k].value = saved[k]; differs = true; }}
    }}
    if (differs || saved.format !== now.format) form.requestSubmit();
  }}
}} catch {{}}
// Keuzelijsten en vinkjes meteen toepassen; getypte velden met Enter of Bijwerken
// (anders herlaadt de pagina terwijl je nog in het volgende veld typt).
form.addEventListener("change", (ev) => {{
  if (ev.target.name === "id") form.which.value = "selected";
  if (!ev.target.matches("select, input[type=checkbox]")) return;
  form.requestSubmit();
}});
form.addEventListener("submit", () => {{
  try {{ localStorage.setItem("labels-opts", JSON.stringify(read())); }} catch {{}}
}});
</script>
</body>
</html>"""


def query(**params) -> str:
    return urlencode({k: v for k, v in params.items() if v not in (None, "", False)}, doseq=True)
