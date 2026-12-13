import { Wheel } from "./wheel.js";
import { Editor } from "./form.js";
import { Transfer } from "./transfer.js";
import { SettingsView } from "./settings.js";
import { Pending, UNDO_MS } from "./undo.js";
import { PrintFile } from "./printfile.js";
import { startI18n, lang } from "./i18n.js";
import { Tour } from "./tour.js";
import { Shopping } from "./shopping.js";
import { Advice } from "./advice.js";
import { Stock, STOCK_LABEL, euro } from "./stock.js";
import { Stats } from "./stats.js";
import { Tags } from "./tags.js";
import { Nozzles } from "./nozzles.js";
import { ColorMatch } from "./colormatch.js";
import { History } from "./history.js";
import { Pwa } from "./pwa.js";
import { Mobile } from "./mobile.js";
import { CardSheet } from "./sheet.js";
import { initMenus } from "./menu.js";
import { Today, finishText, duration } from "./today.js";

const VIEW_KEY = "filament-wiel.view";
const FILTER_KEY = "filament-wiel.material";
const STOCK_KEY = "filament-wiel.stock";
const STOCK_FILTERS = { all: () => true, in: (f) => f.stock.state === "ok" || f.stock.state === "low", short: (f) => f.stock.state === "low" || f.stock.state === "empty", dry: (f) => f.stock.dry > 0 };
const ALL = "__alle__";

const $ = (sel) => document.querySelector(sel);
const state = {
  all: [],          // alle filamenten, incl. gearchiveerd, in wielvolgorde (tint)
  view: null,       // "rings" | "filter"
  material: null,   // gekozen materiaal in filterweergave (sleutel, lowercase) of ALL
  selected: null,   // geselecteerd filament-object
  stock: localStorage.getItem(STOCK_KEY) || "all", // voorraadfilter: all | in | short
  user: null,       // ingelogde gebruiker (alleen bij login via cloudflared)
};

const sheet = new CardSheet(document.getElementById("card"));
// Kaart naar voren halen na een bewuste keuze (zoeken, scannen, uit een lijst); draaien aan het wiel niet.
const reveal = (tab) => sheet.open(tab);
const wheel = new Wheel($("#wheel"), { onSelect: (f) => showFilament(f) });
// Verwijderen met uitstel (ongedaan maken), zie undo.js.
// keepalive: het verzoek gaat ook door als de pagina net wordt gesloten.
const sendDelete = (path) => fetch(path, { method: "DELETE", keepalive: true }).then(async (r) => {
  if (!r.ok && r.status !== 404) {
    let d = r.statusText;
    try { d = (await r.json()).detail || d; } catch {}
    throw Object.assign(new Error(typeof d === "string" ? d : `fout ${r.status}`), { status: r.status });
  }
});
const pending = new Pending({
  send: sendDelete,
  onDone: (key) => {
    if (document.visibilityState === "hidden") return;
    if (key.startsWith("spool:")) afterStockChange(null, { quiet: true });
    else load().then(render);
  },
  onError: async (key, e) => {
    if (document.visibilityState === "hidden") return;
    toast(`Verwijderen mislukt: ${e.message}`);
    await load();
    render();
  },
});

const transfer = new Transfer({ toast: (m) => toast(m), onImported: afterImport, onLog: () => historyView.open() });
const tour = new Tour({ isEmpty: () => !state.all.length });
const settingsView = new SettingsView({ toast: (m) => toast(m), onSaved: afterSettings, onTour: () => tour.start() });
const editor = new Editor({ api, toast: (m) => toast(m), onSaved: afterSave });
const stock = new Stock({ api, toast: (m, o) => toast(m, o), pending, onChanged: afterStockChange, onStats: () => statsView.open(),
  onShopping: () => shoppingView.open(), onShopAdd: (fid) => shoppingView.add(fid) });
const statsView = new Stats({
  api, onOpen: (id) => { const f = state.all.find((x) => x.id === id); if (f) { selectFilament(f, { animate: true }); reveal(); } },
});
const colorMatch = new ColorMatch({
  api, onAdvice: (hex) => adviceView.open({ hex }), onPick: (id) => { const f = state.all.find((x) => x.id === id); if (f) { selectFilament(f, { animate: true }); reveal(); } },
});
const historyView = new History({
  api, toast: (m) => toast(m), onRestored: (f) => variantSaved(f),
  onOpen: (id) => { const f = state.all.find((x) => x.id === id); if (f) { selectFilament(f, { animate: true }); reveal(); } },
});
const todayView = new Today({
  api, toast: (m) => toast(m),
  onOpen: (id) => { const f = state.all.find((x) => x.id === id); if (f) { selectFilament(f, { animate: true }); reveal(); } },
  onChanged: () => afterStockChange(null, { quiet: true }),
  filaments: () => state.all.filter((f) => !f.archived),
  onPrintFile: () => printFile.pick(),
  onShopping: () => shoppingView.open(),
});
// Bestellijst: kiezen opent de kaart, net als in de voorraadlijst.
const shoppingView = new Shopping({
  toast: (m, o) => toast(m, o), ballStyle, filaments: () => state.all,
  onPick: (id) => {
    const f = state.all.find((x) => x.id === id);
    if (!f) return;
    if (!f.archived && !visible().includes(f)) setStockFilter("all");
    searchInput.value = f.id;
    selectFilament(f);
    reveal();
  },
});
// Printadvies: kiezen opent de kaart, net als bij de bestellijst.
const adviceView = new Advice({
  ballStyle, filaments: () => state.all, onSettings: () => settingsView.open(),
  onPick: (id) => shoppingView.onPick(id),
});
const printFile = new PrintFile({
  api, toast: (m) => toast(m, { ms: 5000 }),
  printers: async () => (await api("/api/printers")).map((p) => p.printer),
  onPlanned: () => todayView.refresh(),
});
// QR-code gescand met de scanner van de Android-app (Meer → QR-code scannen).
export function idFromQr(text) {
  const t = String(text || "").trim();
  const m = /\/f\/(F?\s*\d{1,3})(?:[/?#]|$)/i.exec(t);
  return normalizeId(m ? m[1] : t);
}
window.__qrResult = (text, error) => {
  if (error) return toast(error, { ms: 5000 });
  const id = idFromQr(text);
  const f = id && state.all.find((x) => x.id === id);
  if (f) { selectFilament(f, { animate: true }); reveal(); toast(`${f.id} ${f.brand} ${f.material} ${f.color_name}`); }
  else toast(id ? `${id} bestaat (nog) niet` : `QR-code niet herkend: ${String(text).slice(0, 60)}`, { ms: 4000 });
};

// Bestand gedeeld met de Android-app (G-code/3MF): de app zet het klaar op een eigen adres.
window.__sharedPrint = async (url, name) => {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`fout ${r.status}`);
    printFile.open(await r.blob(), name);
  } catch (e) { toast(`Gedeeld bestand niet te lezen: ${e.message}`); }
};
const nozzles = new Nozzles({ api, toast: (m) => toast(m), onChanged: (f) => variantSaved(f) });
const tags = new Tags({
  api, toast: (m) => toast(m), onFound: (...a) => showScanned(...a), current: () => state.selected,
  onUsage: (ev) => usageArrived(ev),
  onNewFromTag: (t) => newFromTag(t),
  onJob: (ev) => jobArrived(ev),
  // Back-up teruggezet (ook vanuit een ander apparaat): alles is anders, dus opnieuw laden.
  onRestored: () => { toast("Back-up teruggezet: de app wordt opnieuw geladen…"); setTimeout(() => location.reload(), 1500); },
});

// Nieuw filament uit een Bambu-tag: formulier voorgevuld; na opslaan een dichte spool met het gewicht
// van de tag toevoegen en de tag (met tray-ID, zodat de andere kant mee herkend wordt) eraan koppelen.
function newFromTag({ prefill, uid, tray_uid, weight }) {
  editor.open("new", null, state.all, {
    prefill,
    then: async (saved) => {
      const json = { "Content-Type": "application/json" };
      let spoolId = null;
      if (weight) {
        const sp = await api(`/api/filaments/${saved.id}/spools`, { method: "POST", headers: json, body: JSON.stringify({ net_weight: weight, status: "sealed" }) });
        spoolId = sp.id;
      }
      if (uid) {
        const body = spoolId ? { uid, spool_id: spoolId } : { uid, filament_id: saved.id };
        if (tray_uid) body.tray_uid = tray_uid;
        await api("/api/tags", { method: "POST", headers: json, body: JSON.stringify(body) });
      }
      await afterStockChange(saved.id);
      toast(`${saved.id} aangemaakt${spoolId ? " met spool" : ""}${uid ? " en tag gekoppeld" : ""}`);
    },
  });
}

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const matKey = (m) => m.trim().toLowerCase();
export { icon } from "./icons.js";
import { icon } from "./icons.js";
const emptyCard = (html) => `<p class="card-empty">${icon("search")}<span>${html}</span></p>`;
const nf = (digits) => new Intl.NumberFormat("nl-NL", { maximumFractionDigits: digits });

export function normalizeId(raw) {
  const m = /^\s*f\s*0*(\d{1,3})\s*$/i.exec(raw);
  return m ? "F" + m[1].padStart(3, "0") : null;
}

// Melding onderin. Met action/onAction staat er een knop in (bv. "Ongedaan maken") en blijft hij langer.
function toast(msg, { action, onAction, ms } = {}) {
  const t = $("#toast");
  const text = document.createElement("span");
  text.textContent = msg;
  t.replaceChildren(text);
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "toast-act";
    b.textContent = action;
    b.addEventListener("click", () => { t.hidden = true; clearTimeout(toast.timer); onAction?.(); }, { once: true });
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms ?? (action ? UNDO_MS : 2200));
}

async function api(path, opts = {}) {
  let r;
  try {
    r = await fetch(path, opts);
  } catch {
    // Netwerkfout (geen verbinding, server weg). Bij lezen geeft de service worker de cache terug;
    // komt het toch hier, dan is er echt niets. Een wijziging is dan niet opgeslagen.
    const write = (opts.method || "GET").toUpperCase() !== "GET";
    throw new Error(write ? "Geen verbinding: wijziging niet opgeslagen" : "Geen verbinding met de server");
  }
  pwa.noteResponse(r);
  if (!r.ok) {
    let detail = r.statusText;
    try { detail = (await r.json()).detail || detail; } catch {}
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return r.status === 204 ? null : r.json();
}

async function copyText(text) {
  // navigator.clipboard werkt alleen via https/localhost; daarom een terugvaloptie voor http in het LAN.
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  return ok;
}

// ---------- data & wiel ----------
async function load() {
  const gone = pending.hidden("filament:");
  state.all = (await api("/api/filaments?archived=all&sort=hue")).filter((f) => !gone.has(f.id));
}

function tracksStock() {
  return state.all.some((f) => !f.archived && f.stock.state !== "unknown");
}

function visible() {
  const keep = STOCK_FILTERS[tracksStock() ? state.stock : "all"] || STOCK_FILTERS.all;
  return state.all.filter((f) => !f.archived && keep(f));
}

function materialGroups() {
  const groups = new Map();
  for (const f of visible()) {
    const k = matKey(f.material);
    if (!groups.has(k)) groups.set(k, { key: k, label: f.material, items: [] });
    groups.get(k).items.push(f);
  }
  return [...groups.values()].sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label, "nl"));
}

function render() {
  const groups = materialGroups();
  if (!state.view) {
    state.view = localStorage.getItem(VIEW_KEY) || "rings";
  }
  document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.view === state.view)));
  const stockSel = $("#stock-filter");
  stockSel.hidden = !tracksStock();
  stockSel.value = state.stock;

  const chips = $("#material-filter");
  const legend = $("#ring-legend");
  if (state.view === "rings") {
    chips.hidden = true;
    wheel.setRings(groups);
    legend.textContent = groups.length > 1
      ? "Buiten → binnen: " + groups.map((g) => `${g.label} (${g.items.length})`).join(" · ")
      : "";
  } else {
    if (!state.material) state.material = localStorage.getItem(FILTER_KEY);
    if (state.material !== ALL && !groups.some((g) => g.key === state.material)) {
      state.material = groups[0]?.key ?? ALL;
    }
    chips.hidden = false;
    chips.replaceChildren(
      chip(ALL, `Alle (${visible().length})`),
      ...groups.map((g) => chip(g.key, `${g.label} (${g.items.length})`)),
    );
    const items = state.material === ALL ? visible() : groups.find((g) => g.key === state.material).items;
    wheel.setRings(items.length ? [{ key: "filter", label: "", items }] : []);
    legend.textContent = "";
  }
  renderFinishLegend();
  // Selectie in het wiel tonen als die er (nog) in staat.
  if (state.selected && !state.selected.archived) wheel.select(state.selected.id, { animate: false, silent: true });
}

// Legenda van de speciale afwerkingen die nu in het wiel staan.
const LEGEND_ORDER = ["silk", "transparent", "glitter", "multicolor"];
function renderFinishLegend() {
  const present = new Set(visible().map((f) => f.finish).filter(Boolean));
  const items = LEGEND_ORDER.filter((k) => present.has(k));
  const el = $("#finish-legend");
  // Voorraadmarkeringen in het wiel alleen uitleggen als ze er staan.
  const shown = visible();
  const marks = [
    shown.some((f) => f.stock.state === "low") && `<span class="legend-item mark"><svg class="mark-low" viewBox="0 0 20 10" aria-hidden="true"><path d="M2 8 Q10 1 18 8"/></svg>bijna op</span>`,
    shown.some((f) => f.stock.dry > 0) && `<span class="legend-item mark"><svg class="mark-dry" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="3.6"/></svg>moet drogen</span>`,
  ].filter(Boolean);
  el.hidden = !items.length && !marks.length;
  el.innerHTML = items.map((k) => {
    const demo = { finish: k, color_hex: "#7E8CA3", extra_colors: ["#E53935", "#FDD835", "#43A047"] };
    return `<span class="legend-item"><span class="swatch fin-${k}" style="${esc(ballStyle(demo))}"></span>${FINISH_LABEL[k]}</span>`;
  }).join("") + marks.join("");
}

function chip(key, label) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.setAttribute("aria-pressed", String(key === state.material));
  b.addEventListener("click", () => {
    state.material = key;
    localStorage.setItem(FILTER_KEY, key);
    render();
    // Als de huidige selectie niet meer in het wiel staat, het segment onder de pijl kiezen.
    if (!state.selected || !wheel.locate(state.selected.id)) wheel.step(0);
  });
  return b;
}

function setView(view) {
  state.view = view;
  localStorage.setItem(VIEW_KEY, view);
  render();
  if (!state.selected || (!state.selected.archived && !wheel.locate(state.selected.id))) wheel.step(0);
}

// Selecteer een filament (van zoeken, deep link of wiel).
function selectFilament(f, { animate = true } = {}) {
  if (!f.archived) {
    if (state.view === "filter" && state.material !== ALL && matKey(f.material) !== state.material) {
      state.material = matKey(f.material);
      localStorage.setItem(FILTER_KEY, state.material);
      state.selected = f;
      render();
    }
    if (wheel.select(f.id, { animate })) return; // onSelect → showFilament
  }
  wheel.clearSelection();
  showFilament(f);
}

// ---------- kaart ----------
function showFilament(f) {
  state.selected = f;
  document.documentElement.style.setProperty("--sel", f.color_hex);
  const url = `/f/${f.id}`;
  if (location.pathname !== url) history.replaceState(history.state, "", url); // state: open onderblad
  document.title = `${f.id} ${f.brand} ${f.material} ${f.color_name} · Filament-wiel`;
  // Zoekbalk gelijk houden met de selectie, behalve terwijl je erin typt.
  const input = document.getElementById("search");
  if (document.activeElement !== input) {
    input.value = f.id;
    document.getElementById("search-msg").textContent = "";
  }
  renderCard(f);
}

// Achtergrond voor kleurbol/swatch, in dezelfde stijl als de wielsegmenten.
const CHECKER = "repeating-conic-gradient(#9a9a9a 0 25%, #dedede 0 50%) 0 0 / 10px 10px";
function ballStyle(f) {
  const c = f.color_hex;
  switch (f.finish) {
    case "multicolor": {
      const cs = [c, ...(f.extra_colors || [])];
      return `background: conic-gradient(${cs.map((x, i) => `${x} ${(i / cs.length) * 100}% ${((i + 1) / cs.length) * 100}%`).join(",")})`;
    }
    case "silk":
      return `background: linear-gradient(135deg, rgb(255 255 255 / 0) 0%, rgb(255 255 255 / .6) 45%, rgb(255 255 255 / .6) 55%, rgb(0 0 0 / .25) 100%), ${c}`;
    case "glitter":
      return `background: radial-gradient(circle, rgb(255 255 255 / .9) 0 1.2px, transparent 1.6px) 0 0 / 9px 9px, ` +
        `radial-gradient(circle, rgb(255 255 255 / .7) 0 0.9px, transparent 1.3px) 4px 5px / 9px 9px, ${c}`;
    case "transparent":
      return `background: repeating-linear-gradient(45deg, rgb(255 255 255 / .45) 0 3px, transparent 3px 8px), ` +
        `linear-gradient(${c}99, ${c}99), ${CHECKER}`;
    default:
      return `background: ${c}`;
  }
}

const finishClass = (f) => (f.finish ? ` fin-${f.finish}` : "");

const FINISH_LABEL = { matte: "mat", silk: "silk", transparent: "transparant", glitter: "glitter", multicolor: "multicolor" };

// Tegel met waarde; `html` is al opgemaakt (met eenheden), null = niet ingevuld.
// Lege tegels worden niet getoond maar in één regel samengevat (zie statsBlock).
function stat(ic, label, html, title = "") {
  const empty = html === null || html === undefined || html === "";
  return { label, empty, html: empty ? "" : `<div class="stat"${title ? ` title="${esc(title)}"` : ""}><dt>${icon(ic)}${label}</dt>
    <dd>${html}</dd></div>` };
}

function statsBlock(list) {
  const filled = list.filter((t) => !t.empty);
  const missing = list.filter((t) => t.empty).map((t) => t.label);
  if (!filled.length) {
    return `<div class="stats-empty">${icon("sliders-horizontal")}<div><strong>Nog geen printinstellingen</strong>
      <span>Vul temperaturen, flow en retractie in na het kalibreren.</span></div>
      <button type="button" class="btn small" data-act="fill">${icon("pencil")}Invullen</button></div>`;
  }
  return `<dl class="stats">${filled.map((t) => t.html).join("")}</dl>` +
    (missing.length ? `<p class="stats-missing">Nog niet ingevuld: ${missing.map(esc).join(", ")}</p>` : "");
}

function renderCard(f, { animate = true } = {}) {
  const card0 = f;
  const nz = nozzles.values(f);
  f = nz.values; // waarden voor de gekozen nozzle
  const n = (v, digits = 0) => (v === null || v === undefined ? null : nf(digits).format(v));
  // getal met kleine eenheid; null blijft null
  const u = (v, unit, digits = 0) => (n(v, digits) === null ? null : `${n(v, digits)}${unit ? `<small>${unit}</small>` : ""}`);
  const join = (parts, sep) => (parts.every((p) => p === null) ? null : parts.map((p) => p ?? "—").join(sep));
  const dot = `<span class="sep">·</span>`;
  const date = f.calibrated_at
    ? new Date(f.calibrated_at + "T00:00:00").toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric" })
    : null;

  const stats = [
    stat("flame", "Nozzle", join([n(f.nozzle_temp_first), n(f.nozzle_temp)], " / ") && `${join([n(f.nozzle_temp_first), n(f.nozzle_temp)], " / ")}<small>°C</small>`, "Nozzle: eerste laag / overige lagen"),
    stat("heater", "Bed", u(f.bed_temp, "°C")),
    stat("waves", "Flow ratio", u(f.flow_ratio, "", 3)),
    stat("gauge", "Pressure adv.", u(f.pressure_advance, "", 4), "Pressure advance"),
    stat("undo-2", "Retractie", join([u(f.retraction_length, "mm", 2), u(f.retraction_speed, "mm/s", 1)], dot), "Retractielengte · retractiesnelheid"),
    stat("zap", "Max vol. speed", u(f.max_volumetric_speed, "mm³/s", 1), "Max volumetric speed"),
    stat("wind", "Drogen", join([u(f.dry_temp, "°C"), u(f.dry_hours, "uur", 1)].filter(Boolean), dot) || null),
    stat("calendar-check", "Gekalibreerd", date && esc(date), "Gekalibreerd op"),
  ];

  const badges = [
    `<span class="badge">${esc(f.material)}</span>`,
    f.finish ? `<span class="badge">${esc(FINISH_LABEL[f.finish] || f.finish)}</span>` : "",
    f.calibrated ? "" : `<span class="badge warn">niet gekalibreerd</span>`,
    f.archived ? `<span class="badge warn">gearchiveerd</span>` : "",
  ].join("");

  const card = $("#card");
  card.classList.remove("enter");
  if (animate) {
    void card.offsetWidth; // animatie opnieuw starten
    card.classList.add("enter");
  }
  // Telefoon: de kaart is een onderblad. Kop (greep, kleurbol, tabbladen) is altijd zichtbaar;
  // de inhoud is verdeeld over tabbladen. Op grotere schermen staat alles gewoon onder elkaar.
  const st = card0.stock || {};
  const stockMark = st.state === "low" || st.state === "empty" || st.dry > 0 ? `<span class="tab-dot" aria-hidden="true"></span>` : "";
  const hasNotes = Boolean(f.notes || f.photo);
  card.innerHTML = `
    <div class="sheet-head">
    <button type="button" class="sheet-grip" aria-label="Kaart groter of kleiner" aria-expanded="false"><span></span></button>
    <div class="card-hero">
      <div class="ball${finishClass(f)}" style="${esc(ballStyle(f))}" title="${esc(f.color_hex)}"></div>
      <div class="card-title">
        <h2><span class="brand">${esc(f.brand)}</span>${esc(f.material)} ${esc(f.color_name)}</h2>
        <div class="meta"><span class="id-chip">${esc(f.id)}</span>${badges}</div>
      </div>
    </div>
    <div class="card-tabs" role="tablist" aria-label="Kaartonderdelen">
      <button type="button" role="tab" data-tab="settings" aria-controls="panel-settings">${icon("sliders-horizontal")}Instellingen</button>
      <button type="button" role="tab" data-tab="stock" aria-controls="panel-stock">${icon("package")}Voorraad${st.spools ? `<span class="tab-count">${st.spools}</span>` : ""}${stockMark}</button>
      ${hasNotes ? `<button type="button" role="tab" data-tab="notes" aria-controls="panel-notes">${icon("pencil")}Notities</button>` : ""}
    </div>
    </div>
    <div class="card-panel" id="panel-settings" data-panel="settings" role="tabpanel">
    <div class="profile">
      <div><span class="label">Slicerprofiel</span><code id="profile-name">${esc(f.slicer_profile || "—")}</code></div>
      <a class="btn icon-only" id="download-profile" href="${profileUrl(f)}" download
         title="Profiel downloaden voor ${SLICERS[slicerPref()]} (kies de slicer bij Import/export)" aria-label="Slicerprofiel downloaden">${icon("download")}</a>
      <button type="button" class="btn primary" id="copy-profile" ${f.slicer_profile ? "" : "disabled"}>${icon("copy")}Kopieer</button>
    </div>
    ${nozzles.row(card0)}
    ${statsBlock(stats)}
    ${nozzles.note(card0)}
    </div>
    <div class="card-panel" id="panel-stock" data-panel="stock" role="tabpanel">
    <section class="stock" id="stock-section" aria-label="Voorraad"></section>
    <section class="tags" id="tag-section" aria-label="NFC-tags"></section>
    </div>
    ${hasNotes ? `<div class="card-panel" id="panel-notes" data-panel="notes" role="tabpanel">
    ${f.notes ? `<p class="notes">${esc(f.notes)}</p>` : ""}
    ${f.photo ? `<figure class="photo"><img src="/photos/${encodeURIComponent(f.photo)}" alt="Foto van sample ${esc(f.id)}" loading="lazy"></figure>` : ""}
    </div>` : ""}
    <div class="actions">
      <button type="button" class="btn" id="edit">${icon("pencil")}Bewerken</button>
      <button type="button" class="btn" id="duplicate" title="Nieuw filament met dezelfde merk/type-instellingen">${icon("copy-plus")}Dupliceren</button>
      <button type="button" class="btn ghost icon-only" id="history-btn" aria-label="Geschiedenis" title="Geschiedenis en kalibraties terugzetten">${icon("history")}</button>
      <a class="btn ghost icon-only" id="label-btn" href="/labels?which=selected&id=${encodeURIComponent(f.id)}" target="_blank" rel="noopener" aria-label="QR-label printen" title="QR-label printen">${icon("qr-code")}</a>
      <button type="button" class="btn" id="archive">${icon(f.archived ? "archive-restore" : "archive")}${f.archived ? "Terugzetten" : "Archiveren"}</button>
      <button type="button" class="btn ghost danger push icon-only" id="delete" aria-label="Verwijderen" title="Verwijderen">${icon("trash-2")}</button>
    </div>`;

  $("#copy-profile").addEventListener("click", async () => {
    toast((await copyText(f.slicer_profile)) ? "Profielnaam gekopieerd" : "Kopiëren lukte niet — selecteer de tekst handmatig");
  });
  $("#delete").addEventListener("click", () => deleteFilament(card0));
  $("#edit").addEventListener("click", () => editor.open("edit", card0, state.all));
  card.querySelector('[data-act="fill"]')?.addEventListener("click", () => editor.open("edit", card0, state.all));
  $("#duplicate").addEventListener("click", () => editor.open("duplicate", card0, state.all));
  $("#archive").addEventListener("click", () => toggleArchive(card0));
  $("#history-btn").addEventListener("click", () => historyView.open(card0));
  nozzles.bind(card, card0, () => renderCard(card0, { animate: false }));
  sheet.rendered();
  if (pendingSpool != null) sheet.open("stock"); // gescande spool: meteen de voorraad tonen
  stock.renderInto($("#stock-section"), card0).then(() => flashSpool());
  tags.renderInto($("#tag-section"), card0);
}

// ---------- slicerprofielen ----------
export const SLICERS = { orca: "OrcaSlicer", bambu: "Bambu Studio", anycubic: "Anycubic Slicer Next" };
export function slicerPref() {
  const v = localStorage.getItem("slicer");
  return v in SLICERS ? v : "orca";
}
const profileUrl = (f) =>
  `/api/filaments/${encodeURIComponent(f.id)}/profile.json?slicer=${slicerPref()}` +
  (nozzles.isBase() ? "" : `&nozzle=${encodeURIComponent(nozzles.active())}`);

function variantSaved(saved) {
  const i = state.all.findIndex((x) => x.id === saved.id);
  if (i >= 0) state.all[i] = saved;
  if (state.selected?.id === saved.id) showFilament(saved);
}

// Verbruik na een print (Home Assistant → /api/usage): melding en voorraad bijwerken.
async function usageArrived(ev) {
  const f = state.all.find((x) => x.id === ev.filament_id);
  const cost = ev.cost != null ? ` (${euro(ev.cost)})` : "";
  toast(`Print${ev.job ? ` ${ev.job}` : ""}: −${ev.grams} g${cost} van ${ev.filament_id}${f ? ` ${f.color_name}` : ""} · nog ${ev.remaining} g`);
  todayView.refresh(); // staat Vandaag open: meteen bijwerken
  if (document.querySelector("dialog[open]")) return;
  await load();
  render();
  if (state.selected) {
    const cur = state.all.find((x) => x.id === state.selected.id);
    if (cur) selectFilament(cur, { animate: false });
  }
}

// Printopdracht uit de slicer of Home Assistant (SSE "job").
async function jobArrived(ev) {
  const j = ev.job || {};
  if (ev.event === "planned") {
    toast(`Print gepland: ${j.name} · ${Math.round(j.grams)} g${j.est_seconds ? ` · ~${duration(j.est_seconds)}` : ""}${j.unmatched ? " · kies filament bij Vandaag" : ""}`);
  } else if (ev.event === "started") {
    toast(`Print gestart: ${j.name}`);
  } else if (ev.event === "finished") {
    toast(finishText(ev));
  }
  todayView.refresh();
  if (ev.event !== "finished" || document.querySelector("dialog[open]:not(#today)")) return;
  await afterStockChange(null, { quiet: true });
}

// ---------- RFID/NFC ----------
// Gescande tag: draai het wiel naar het filament en laat bij een spooltag die spool oplichten.
let pendingSpool = null;
function flashSpool() {
  if (pendingSpool == null) return;
  const li = document.querySelector(`#stock-section .spool[data-id="${pendingSpool}"]`);
  pendingSpool = null;
  if (!li) return;
  li.closest("details")?.setAttribute("open", "");
  li.scrollIntoView({ block: "nearest", behavior: "smooth" });
  li.classList.remove("flash");
  void li.offsetWidth;
  li.classList.add("flash");
}

async function showScanned(filamentId, spoolId, label, { quiet = false } = {}) {
  let f = state.all.find((x) => x.id === filamentId);
  if (!f) {
    await load();
    render();
    f = state.all.find((x) => x.id === filamentId);
  }
  if (!f) return toast(`Tag ${label} hoort bij ${filamentId}, maar dat filament bestaat niet meer`);
  if (!quiet) {
    const open = document.querySelector("dialog[open]");
    if (open) return toast(`Gescand: ${f.id} ${f.brand} ${f.color_name} — sluit eerst het venster`);
    toast(`${spoolId != null ? `Spool #${spoolId} · ` : ""}${f.id} ${f.brand} ${f.material} ${f.color_name}`);
  }
  pendingSpool = spoolId;
  closeResults();
  searchInput.blur();
  if (state.selected?.id === f.id) {
    if (f.archived || wheel.locate(f.id)) showFilament(f); // kaart opnieuw (spool laten oplichten)
    else selectFilament(f);
  } else {
    selectFilament(f, { animate: true });
  }
}

// Na wegen/verbruik/spool wijzigen: voorraadstand in wiel en kaart verversen.
async function afterStockChange(id, { quiet = false } = {}) {
  await load();
  render();
  // quiet: vanuit het overzicht; de gekozen kaart blijft staan (wel ververst).
  const f = state.all.find((x) => x.id === (quiet ? state.selected?.id : id));
  if (f) selectFilament(f, { animate: false });
}

// Velden die de API bij PUT accepteert (zonder afgeleide/alleen-lezen velden).
const WRITABLE = [
  "id", "brand", "material", "color_name", "color_hex", "extra_colors", "finish", "slicer_profile",
  "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance", "retraction_length",
  "retraction_speed", "max_volumetric_speed", "dry_temp", "dry_hours", "calibrated_at", "notes", "archived",
];

async function toggleArchive(f) {
  const body = Object.fromEntries(WRITABLE.map((k) => [k, f[k]]));
  body.archived = !f.archived;
  try {
    const saved = await api(`/api/filaments/${f.id}`, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    await afterSave(saved, "archive");
    toast(saved.archived ? `${saved.id} gearchiveerd (niet meer in het wiel)` : `${saved.id} staat weer in het wiel`,
      { action: "Ongedaan maken", onAction: () => toggleArchive(saved) });
  } catch (e) {
    toast(`Mislukt: ${e.message}`);
  }
}

async function afterSave(saved, mode) {
  await load();
  render();
  const f = state.all.find((x) => x.id === saved.id) || saved;
  selectFilament(f);
  if (mode !== "archive") reveal();
  searchInput.value = f.id;
  const msg = {
    new: `${f.id} toegevoegd`, duplicate: `${f.id} toegevoegd`, edit: `${f.id} opgeslagen`,
    archive: f.archived ? `${f.id} gearchiveerd (niet meer in het wiel)` : `${f.id} staat weer in het wiel`,
  }[mode];
  toast(msg || "Opgeslagen");
}

// Geen bevestigingsvraag meer: het filament verdwijnt meteen, het echte verwijderen volgt na
// UNDO_MS (of bij weggaan van de pagina). Tot dan zet "Ongedaan maken" alles terug.
async function deleteFilament(f) {
  // Buur in het wiel onthouden zodat er na verwijderen iets geselecteerd blijft.
  const hit = wheel.locate(f.id);
  const neighbour = hit && hit.ring.n > 1 ? hit.ring.items[(hit.i + 1) % hit.ring.n].id : null;
  const key = `filament:${f.id}`;
  pending.add(key, `/api/filaments/${encodeURIComponent(f.id)}`);
  state.all = state.all.filter((x) => x.id !== f.id);
  state.selected = null;
  render();
  toast(`${f.id} verwijderd`, {
    action: "Ongedaan maken",
    onAction: async () => {
      if (!pending.cancel(key)) return toast("Al verwijderd");
      await load();
      render();
      const back = state.all.find((x) => x.id === f.id);
      if (back) selectFilament(back, { animate: true });
      toast(`${f.id} is terug`);
    },
  });
  const next = neighbour && state.all.find((x) => x.id === neighbour);
  if (next) selectFilament(next, { animate: false });
  else {
    wheel.clearSelection();
    history.replaceState(null, "", "/");
    $("#card").innerHTML = emptyCard("Kies een filament in het wiel of zoek op ID.");
  }
}

// ---------- zoeken ----------
const searchInput = $("#search");
const resultsEl = $("#results");
const msgEl = $("#search-msg");
let results = [];
let activeResult = -1;

function textMatches(q) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return state.all
    .filter((f) => {
      const hay = [f.id, f.brand, f.material, f.color_name, f.slicer_profile, f.notes].join(" ").toLowerCase();
      return terms.every((t) => hay.includes(t));
    })
    .sort((a, b) => a.archived - b.archived || a.id.localeCompare(b.id))
    .slice(0, 8);
}

function renderResults() {
  resultsEl.replaceChildren(...results.map((f, i) => {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(i === activeResult));
    li.innerHTML = `<span class="swatch${finishClass(f)}" style="${esc(ballStyle(f))}"></span>
      <span class="rid">${esc(f.id)}</span>
      <span class="rname">${esc(f.brand)} ${esc(f.material)} ${esc(f.color_name)}</span>
      ${f.archived ? '<span class="tag">gearchiveerd</span>' : f.stock.state === "empty" || f.stock.state === "low" ? `<span class="tag">${STOCK_LABEL[f.stock.state]}</span>` : ""}`;
    li.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(f); });
    return li;
  }));
  resultsEl.hidden = results.length === 0;
}

function closeResults() {
  results = [];
  activeResult = -1;
  resultsEl.hidden = true;
}

function pick(f) {
  closeResults();
  msgEl.textContent = "";
  searchInput.value = f.id;
  selectFilament(f);
  reveal();
}

// Exacte ID-match selecteert direct; anders een resultatenlijst.
function runSearch({ commit = false } = {}) {
  const q = searchInput.value.trim();
  msgEl.textContent = "";
  if (!q) { closeResults(); return; }
  const id = normalizeId(q);
  if (id) {
    const f = state.all.find((x) => x.id === id);
    closeResults();
    if (f) {
      if (state.selected?.id !== f.id) selectFilament(f);
      if (commit) { searchInput.value = f.id; searchInput.blur(); reveal(); } // Enter: kaart openen (telefoon)
    }
    else msgEl.textContent = "Geen filament met dit ID";
    return;
  }
  results = textMatches(q);
  activeResult = commit && results.length ? 0 : -1;
  if (commit && results.length) { pick(results[0]); return; }
  renderResults();
  if (!results.length) msgEl.textContent = "Niets gevonden";
}

let searchTimer;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  // Kort wachten zodat "f1" niet al naar F001 springt terwijl je "f12" typt.
  searchTimer = setTimeout(() => runSearch(), normalizeId(searchInput.value) ? 350 : 120);
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && results.length) {
    activeResult = (activeResult + 1) % results.length; renderResults(); e.preventDefault();
  } else if (e.key === "ArrowUp" && results.length) {
    activeResult = (activeResult - 1 + results.length) % results.length; renderResults(); e.preventDefault();
  } else if (e.key === "Enter") {
    clearTimeout(searchTimer);
    if (activeResult >= 0 && results[activeResult]) pick(results[activeResult]);
    else runSearch({ commit: true });
    e.preventDefault();
  } else if (e.key === "Escape") {
    closeResults();
    msgEl.textContent = "";
  }
});
searchInput.addEventListener("blur", () => setTimeout(closeResults, 100));
searchInput.addEventListener("focus", () => searchInput.select());

// ---------- overige invoer ----------
$("#new").addEventListener("click", () => editor.open("new", null, state.all));
$("#transfer-btn").addEventListener("click", () => transfer.open());
$("#settings-btn").addEventListener("click", () => settingsView.open());
$("#match-btn").addEventListener("click", () => colorMatch.open());
$("#advice-btn").addEventListener("click", () => adviceView.open());
$("#today-btn").addEventListener("click", () => todayView.open());
$("#stock-btn").addEventListener("click", () => stock.openOverview(state.all, {
  ballStyle,
  onPick: (id) => {
    const f = state.all.find((x) => x.id === id);
    if (!f) return;
    // Staat hij door het voorraadfilter niet in het wiel, dan het filter op Alles zetten.
    if (!f.archived && !visible().includes(f)) setStockFilter("all");
    searchInput.value = f.id;
    selectFilament(f);
    reveal();
  },
}));
$("#stock-filter").addEventListener("change", (e) => setStockFilter(e.target.value));

function setStockFilter(value) {
  state.stock = value;
  localStorage.setItem(STOCK_KEY, value);
  render();
  if (!state.selected || state.selected.archived || !wheel.locate(state.selected.id)) wheel.step(0);
}

async function afterImport() {
  const keep = state.selected?.id;
  await load();
  render();
  const f = keep && state.all.find((x) => x.id === keep);
  if (f) selectFilament(f, { animate: false });
  else wheel.step(0);
}
document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));

document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select, [contenteditable], dialog") || e.target === $("#wheel")) return;
  if (document.querySelector("dialog[open]")) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === "ArrowRight") { wheel.step(1); e.preventDefault(); }
  if (e.key === "ArrowLeft") { wheel.step(-1); e.preventDefault(); }
  if (e.key === "/" ) { searchInput.focus(); e.preventDefault(); }
});

// Na Instellingen: standaardnozzle bijwerken en alles opnieuw laden (voorraadstatus, droogadvies).
async function afterSettings(prefs) {
  if (prefs?.default_nozzle) nozzles.setBase(prefs.default_nozzle);
  await afterImport();
}

// ---------- sessie ----------
async function showSession() {
  try {
    const { user, default_nozzle, mode } = await api("/api/session");
    window.__fwMode = mode || "server";
    if (mode === "copy") showCopyBar();
    if (default_nozzle && default_nozzle !== nozzles.base) {
      nozzles.setBase(default_nozzle);
      if (state.selected) renderCard(state.selected);
    }
    state.user = user || null;
    $("#logout").hidden = !user;
    if (user) $("#logout button").title = `Ingelogd als ${user}`;
  } catch {}
}

// Offline kopie van de server (Android-app zonder verbinding): wat er nog naar de server moet.
let copyTimer = null;
async function showCopyBar() {
  const bar = $("#copy-bar");
  bar.hidden = false;
  if (!bar.dataset.ready) {
    bar.dataset.ready = "1";
    bar.querySelector('[data-act="reconnect"]').addEventListener("click", () => window.FilamentAndroid?.reconnect?.());
  }
  try {
    const st = await api("/api/sync/status");
    const when = st.pulled_at ? new Date(st.pulled_at).toLocaleString(lang() === "en" ? "en-GB" : "nl-NL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
    const head = when ? `Offline: kopie van ${when}.` : "Offline: kopie op deze telefoon.";
    const tail = st.pending ? (st.pending === 1 ? "1 wijziging wacht op de server." : `${st.pending} wijzigingen wachten op de server.`)
      : "Wijzigingen gaan later naar de server.";
    const box = bar.querySelector(".copy-text");
    if (box.dataset.text !== head + tail) {   // alleen bij verandering, anders vertaalt i18n steeds opnieuw
      box.dataset.text = head + tail;
      box.innerHTML = `<span>${esc(head)}</span> <span>${esc(tail)}</span>`;
    }
  } catch {}
  clearTimeout(copyTimer);
  copyTimer = setTimeout(showCopyBar, 5000);
}

// Themaknop: automatisch (systeem) → licht → donker → automatisch. Keuze blijft bewaard.
const THEMES = {
  auto: { icon: "sun-moon", label: "Thema: automatisch (volgt systeem)", next: "light" },
  light: { icon: "sun", label: "Thema: licht", next: "dark" },
  dark: { icon: "moon", label: "Thema: donker", next: "auto" },
};
let showTheme = () => {};
function initTheme() {
  const btn = $("#theme-btn");
  if (!btn || !window.setTheme) return;
  const show = showTheme = () => {
    const t = THEMES[window.getTheme()] || THEMES.auto;
    btn.innerHTML = icon(t.icon);
    btn.title = `${t.label} — klik om te wisselen`;
    btn.setAttribute("aria-label", t.label);
  };
  btn.addEventListener("click", () => {
    window.setTheme(THEMES[window.getTheme()]?.next || "light");
    show();
  });
  show();
}

// Versie rechtsonder: de server zet hem al in de pagina; hier alleen de buildtijd in lokale tijd.
function showVersion() {
  const el = $("#version");
  const { version, build } = el.dataset;
  if (!version) return;
  let text = `Filament-wiel v${version}`;
  const d = build ? new Date(build.replace(/Z$/, ":00Z")) : null;
  if (d && !Number.isNaN(d.getTime())) {
    text += ` · build ${d.toLocaleString("nl-NL", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`;
  }
  el.textContent = text;
  el.title = build ? `Gebouwd ${build}` : "Niet uit een Docker-image (ontwikkelversie)";
}

// ---------- installeerbare app & telefoonbediening ----------
const pwa = new Pwa({ toast: (m) => toast(m), onChange: () => updateChrome() });
const mobile = new Mobile({
  pwa,
  info: () => ({ user: state.user, version: $("#version").textContent, scanning: Boolean(tags.scanning) }),
  actions: {
    wheel: () => { sheet.collapse(); mobile.showChrome(); scrollTo({ top: 0, behavior: "smooth" }); },
    search: () => { sheet.collapse(); mobile.showChrome(); scrollTo({ top: 0 }); searchInput.focus(); },
    scan: () => $("#nfc-btn").click(),
    match: () => colorMatch.open(),
    stock: () => $("#stock-btn").click(),
    newFilament: () => $("#new").click(),
    stats: () => statsView.open(),
    shopping: () => shoppingView.open(),
    advice: () => adviceView.open(),
    today: () => todayView.open(),
    log: () => historyView.open(),
    transfer: () => transfer.open(),
    settings: () => settingsView.open(),
    printFile: () => printFile.pick(),
    qrScan: () => window.FilamentAndroid?.scanQr?.(),
    labels: () => window.open("/labels", "_blank", "noopener"),
    logout: () => logout(),
    themeChanged: () => showTheme(),
  },
});

function updateChrome() {
  $("#offline-bar").hidden = !pwa.offline;
  $("#install-btn").hidden = !pwa.canInstall;
  $("#update-btn").hidden = !pwa.waiting;
  mobile.sync();
}
$("#install-btn").addEventListener("click", () => pwa.install());
$("#update-btn").addEventListener("click", () => pwa.update());

// Uitloggen wist eerst de offline-kopie van de gegevens op dit toestel.
async function logout() {
  await Pwa.clear();
  $("#logout").submit();
}
$("#logout").addEventListener("submit", (e) => { e.preventDefault(); logout(); });

// Snelkoppelingen (lang drukken op het app-icoon) openen /?open=stock|match|scan|new.
function openFromShortcut(what) {
  if (what === "stock") $("#stock-btn").click();
  else if (what === "today") todayView.open();
  else if (what === "match") colorMatch.open();
  else if (what === "advice") adviceView.open();
  else if (what === "new") $("#new").click();
  else if (what === "search") { scrollTo({ top: 0 }); searchInput.focus(); }
  else if (what === "scan") {
    if (tags.nfc) $("#nfc-btn").click();
    else tags.openLink({});
  }
}

// ---------- start ----------
async function start() {
  // Engels: vertaalt de pagina vanaf nu mee (eerst laden, anders flitst het Nederlands).
  await startI18n().catch((e) => console.warn("i18n", e));
  showVersion();
  initTheme();
  showSession();
  stock.init();
  tags.init();
  mobile.init({ nfc: tags.nfc });
  sheet.init();
  initMenus();
  // Scanstatus van de NFC-knop ook in de onderbalk tonen.
  new MutationObserver(() => mobile.sync()).observe($("#nfc-btn"), { attributes: true, attributeFilter: ["class"] });
  pwa.init().then(updateChrome);
  updateChrome();
  // Verwijderingen die nog wachtten toen de pagina vorige keer sloot (hooguit enkele ms extra).
  await pending.resume().catch(() => {});
  try {
    await load();
  } catch (e) {
    $("#card").innerHTML = emptyCard(`Kon de filamenten niet laden: ${esc(e.message)}`);
    return;
  }
  render();
  const m = /^\/f\/([^/]+)\/?$/.exec(location.pathname);
  const wanted = m && normalizeId(decodeURIComponent(m[1]));
  const f = wanted && state.all.find((x) => x.id === wanted);
  const params = new URLSearchParams(location.search);
  if (f) {
    const spool = Number(params.get("spool"));
    if (spool) pendingSpool = spool;
    selectFilament(f, { animate: false });
    searchInput.value = f.id;
  } else if (m) {
    msgEl.textContent = "Geen filament met dit ID";
    history.replaceState(null, "", "/");
    wheel.step(0);
  } else if (!state.all.length) {
    $("#card").innerHTML = emptyCard("Nog geen filamenten. Voeg er een toe met <strong>Nieuw</strong>, of laad voorbeelddata via <strong>Import/export</strong>.");
  } else {
    wheel.step(0);
  }
  // /t/<uid> van een onbekende tag stuurt door naar /?tag=<uid>: direct laten koppelen.
  const shortcut = params.get("open");
  if (shortcut) {
    history.replaceState(null, "", location.pathname);
    openFromShortcut(shortcut);
  }
  const unknownTag = params.get("tag");
  if (unknownTag) {
    history.replaceState(null, "", location.pathname);
    tags.openLink({ uid: unknownTag.toUpperCase() });
  }
  // Eerste keer: rondleiding, behalve als je via een link/scan direct ergens heen gaat.
  if (!m && !shortcut && !unknownTag) tour.maybeStart();
}

start();
