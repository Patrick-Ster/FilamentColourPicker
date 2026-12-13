// Taal van de webapp. Nederlands is de brontaal: alle teksten staan in het Nederlands in de code.
// Voor Engels vertaalt dit bestand de pagina terwijl die verandert (MutationObserver) met de lijst
// uit i18n-en.js: exacte teksten, patronen met getallen ({n}), maanden ({m}) of vrije tekst ({s}),
// en anders per stukje tussen " · ". Wat niet in de lijst staat (eigen namen, notities), blijft zoals
// het is. De keuze geldt per apparaat (localStorage), net als het thema.

const KEY = "lang";
const ATTRS = ["placeholder", "title", "aria-label", "alt"];
const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE"]);
const MONTHS = { jan: "Jan", feb: "Feb", mrt: "Mar", apr: "Apr", mei: "May", jun: "Jun", jul: "Jul",
  aug: "Aug", sep: "Sep", okt: "Oct", nov: "Nov", dec: "Dec" };
const M_RE = "(jan|feb|mrt|apr|mei|jun|jul|aug|sep|okt|nov|dec)";

export const LANGS = [["nl", "Nederlands"], ["en", "English"]];
export const lang = () => (localStorage.getItem(KEY) === "en" ? "en" : "nl");
export const langChosen = () => localStorage.getItem(KEY) != null;
export function setLang(l, reload = true) {
  localStorage.setItem(KEY, l === "en" ? "en" : "nl");
  try { window.FilamentAndroid?.setLang?.(l === "en" ? "en" : "nl"); } catch {} // meldingen en widget volgen
  if (reload) location.reload();
}

let exact = null;
let patterns = [];

// "Restant {n} g" → /^Restant (\d…) g$/ ; {n} getal, {m} Nederlandse maand, {s} willekeurige tekst.
function compile(dict) {
  exact = new Map();
  patterns = [];
  for (const [nl, en] of Object.entries(dict)) {
    if (!/\{[nms]\}/.test(nl)) { exact.set(nl, en); continue; }
    const kinds = [];
    const src = nl.split(/(\{[nms]\})/).map((p) => {
      if (p === "{n}") { kinds.push("n"); return "([-−+]?\\d+(?:[.,]\\d+)*)"; }
      if (p === "{m}") { kinds.push("m"); return M_RE; }
      if (p === "{s}") { kinds.push("s"); return "(.+?)"; }
      return p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("");
    patterns.push({ re: new RegExp(`^${src}$`), kinds, en });
  }
  // Langere patronen eerst: specifieker.
  patterns.sort((a, b) => b.re.source.length - a.re.source.length);
}

function fill(p, m) {
  const vals = m.slice(1).map((v, i) => (p.kinds[i] === "m" ? MONTHS[v] : p.kinds[i] === "s" ? tr(v) : v));
  let k = 0;
  return p.en.replace(/\{(\d|[nms])\}/g, (_, x) => (/\d/.test(x) ? vals[Number(x) - 1] : vals[k++]) ?? "");
}

const dates = (t) => t.replace(new RegExp(`\\b(\\d{1,2}) ${M_RE}\\b`, "g"), (_, d, mo) => `${d} ${MONTHS[mo]}`)
  .replace(/\bvandaag\b/g, "today").replace(/\bgisteren\b/g, "yesterday");

function one(t) {
  const e = exact.get(t);
  if (e != null) return e;
  for (const p of patterns) { const m = p.re.exec(t); if (m) return fill(p, m); }
  return null;
}

// Vertaal één tekst. Geeft de tekst zelf terug als er niets bekend is.
export function tr(text) {
  if (!exact || text == null) return text;
  const s = String(text);
  const t = s.replace(/\s+/g, " ").trim();
  if (!t || !/[A-Za-z]/.test(t)) return s;
  let out = one(t);
  if (out == null && t.includes(" · ")) {
    const parts = t.split(" · ");
    const done = parts.map((x) => one(x) ?? dates(x));
    if (done.some((x, i) => x !== parts[i])) out = done.join(" · ");
  }
  if (out == null && t.includes(": ")) {
    // "Opslaan mislukt: <melding van de server>"
    const i = t.indexOf(": ");
    const head = one(t.slice(0, i + 1));
    if (head != null) out = `${head} ${tr(t.slice(i + 2))}`;
  }
  if (out == null) { const d = dates(t); if (d !== t) out = d; }
  if (out == null) return s;
  const lead = s.match(/^\s*/)[0];
  const trail = s.match(/\s*$/)[0];
  return lead + out + trail;
}

const skip = (el) => !el || SKIP.has(el.tagName) || el.closest?.("[data-no-i18n]");

function text(node) {
  if (skip(node.parentElement)) return;
  const v = node.nodeValue;
  const o = tr(v);
  if (o !== v) node.nodeValue = o;
}

function attrs(el) {
  if (skip(el)) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v) { const o = tr(v); if (o !== v) el.setAttribute(a, o); }
  }
  if (el.tagName === "INPUT" && (el.type === "button" || el.type === "submit") && el.value) {
    const o = tr(el.value); if (o !== el.value) el.value = o;
  }
}

function walk(root) {
  if (root.nodeType === 3) return text(root);
  if (root.nodeType !== 1) return;
  attrs(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeType === 3 ? text(n) : attrs(n);
}

let started = false;
export async function startI18n() {
  if (lang() !== "en" || started) return;
  started = true;
  const { EN } = await import("./i18n-en.js");
  compile(EN);
  document.documentElement.lang = "en";
  for (const f of ["alert", "confirm", "prompt"]) {
    const orig = window[f].bind(window);
    window[f] = (msg, ...rest) => orig(tr(msg), ...rest);
  }
  walk(document.documentElement);
  document.documentElement.classList.remove("i18n-wait");
  new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === "characterData") text(m.target);
      else if (m.type === "attributes") attrs(m.target);
      else m.addedNodes.forEach(walk);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}
