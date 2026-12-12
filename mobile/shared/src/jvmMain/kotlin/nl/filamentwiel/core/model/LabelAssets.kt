package nl.filamentwiel.core.model

/** Vaste tekst voor de labelpagina (gegenereerd uit app/labels.py). */
internal object LabelAssets {
    const val SCREEN_CSS = """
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

    const val SCRIPT = """document.documentElement.classList.add("js");
const form = document.getElementById("opts");
// Afdrukken: staan er nog niet toegepaste wijzigingen (getypte maten, adres), dan eerst toepassen.
let dirty = false;
form.addEventListener("input", (ev) => { if (ev.target.matches("input[type=number], input[type=url]")) dirty = true; });
document.getElementById("print").addEventListener("click", () => {
  if (!dirty) return window.print();
  const flag = document.createElement("input");
  Object.assign(flag, { type: "hidden", name: "print", value: "1" });
  form.append(flag);
  form.requestSubmit();
});
const url = new URL(location.href);
if (url.searchParams.has("print")) {
  url.searchParams.delete("print");
  history.replaceState(null, "", url);
  window.addEventListener("load", () => setTimeout(() => window.print(), 100));
}
// Keuzes (formaat, maten, wat erop staat, adres) onthouden tussen bezoeken. Komt de pagina zonder
// formaat binnen (vanuit de app), dan de vorige keuzes toepassen.
const KEYS = ["format", "w", "h", "temps", "color", "base"];
const read = () => Object.fromEntries(KEYS.filter((k) => form[k]).map((k) => [k, form[k].type === "checkbox" ? form[k].checked : form[k].value]));
try {
  const saved = JSON.parse(localStorage.getItem("labels-opts") || "null");
  if (saved && !new URLSearchParams(location.search).has("format")) {
    const now = read();
    let differs = false;
    for (const k of KEYS) {
      if (!(k in saved) || !form[k]) continue;
      if (form[k].type === "checkbox") { if (form[k].checked !== saved[k]) { form[k].checked = saved[k]; differs = true; } }
      else if (saved[k] && form[k].value !== saved[k]) { form[k].value = saved[k]; differs = true; }
    }
    if (differs || saved.format !== now.format) form.requestSubmit();
  }
} catch {}
// Keuzelijsten en vinkjes meteen toepassen; getypte velden met Enter of Bijwerken
// (anders herlaadt de pagina terwijl je nog in het volgende veld typt).
form.addEventListener("change", (ev) => {
  if (ev.target.name === "id") form.which.value = "selected";
  if (!ev.target.matches("select, input[type=checkbox]")) return;
  form.requestSubmit();
});
form.addEventListener("submit", () => {
  try { localStorage.setItem("labels-opts", JSON.stringify(read())); } catch {}
});
"""
}
