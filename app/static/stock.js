// Voorraad: spools per filament op de kaart, dialogen voor wegen/verbruik/spool, en het overzicht.
// Restant = gewogen bruto gewicht − gewicht van de lege spool (berekend door de server).

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
import { icon } from "./icons.js";
import { spoolFor } from "./spoolmandb.js";
const grams = (n) => `${new Intl.NumberFormat("nl-NL").format(n)} g`;
export const euro = (n) => `€ ${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
const costOf = (s, g) => (s.price != null && s.net_weight ? s.price * g / s.net_weight : null);

// "€ 22,99", "22.99", "1.234,50" → getal; leeg → null; anders NaN.
export function parseEuro(v) {
  let t = String(v ?? "").replace(/€|eur|\s/gi, "");
  if (!t) return null;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : NaN;
}
const STATUS = { sealed: "dicht", open: "open", empty: "op" };
// Voorspelling uit de API (stock.days_left): "op over ~5 weken". short: "~5 wk" voor smalle lijsten.
export function leftText(days, { short = false } = {}) {
  if (days == null) return "";
  if (days < 1) return short ? "< 1 dag" : "binnen een dag op";
  if (days < 14) return short ? `~${days} d` : `op over ~${days} dag${days === 1 ? "" : "en"}`;
  if (days < 61) { const w = Math.round(days / 7); return short ? `~${w} wk` : `op over ~${w} weken`; }
  if (days < 365) { const m = Math.round(days / 30.4); return short ? `~${m} mnd` : `op over ~${m} maanden`; }
  return short ? "> 1 jaar" : "voorraad voor meer dan een jaar";
}

export const STOCK_LABEL = { ok: "op voorraad", low: "bijna op", empty: "op", unknown: "" };

function shortDate(iso) {
  if (!iso) return null;
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso);
  if (Number.isNaN(d.getTime())) return null;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("nl-NL", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

// "1.000", "640", "640,4" → hele grammen; leeg → null; anders NaN.
export function parseGrams(v) {
  const s = String(v ?? "").trim().replace(/\s|g$/gi, "");
  if (!s) return null;
  if (!/^\d{1,3}(\.\d{3})*(,\d+)?$|^\d+([.,]\d+)?$/.test(s)) return NaN;
  const normal = /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(",", ".");
  return Math.round(Number(normal));
}

const days = (n) => `${n} ${n === 1 ? "dag" : "dagen"}`;

function bar(spool, low) {
  const cls = spool.status === "empty" ? "empty" : spool.remaining <= low ? "low" : "";
  return `<div class="bar ${cls}" role="img" aria-label="${spool.percent}% over"><span style="width:${spool.percent}%"></span></div>`;
}

export class Stock {
  constructor({ api, toast, pending, onChanged, onStats, onShopping, onShopAdd }) {
    this.pending = pending;
    this.onStats = onStats;
    this.onShopping = onShopping; // bestellijst openen (voorraadoverzicht)
    this.onShopAdd = onShopAdd;   // dit filament op de bestellijst zetten (kaart)
    this.api = api;
    this.toast = toast;
    this.onChanged = onChanged;   // (filamentId) → app laadt opnieuw en toont de kaart
    this.dialog = document.getElementById("spool");
    this.overviewDialog = document.getElementById("stock");
    this.low = 150;
    this.token = 0;
    for (const d of [this.dialog, this.overviewDialog]) {
      d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
    }
  }

  async init() {
    try { this.low = (await this.api("/api/tare")).low_stock ?? this.low; } catch {}
  }

  // ---------- kaart ----------
  async renderInto(el, f) {
    const token = ++this.token;
    this.filament = f;
    let list;
    try {
      list = await this.api(`/api/filaments/${f.id}/spools`);
      const gone = this.pending?.hidden("spool:");
      if (gone?.size) list = list.filter((s) => !gone.has(String(s.id)));
    } catch (e) {
      if (token === this.token) el.innerHTML = `<p class="hint-text">Voorraad laden mislukt: ${esc(e.message)}</p>`;
      return;
    }
    if (token !== this.token || !el.isConnected) return; // inmiddels een ander filament gekozen
    this.spools = list;
    const active = list.filter((s) => s.status !== "empty");
    const empty = list.filter((s) => s.status === "empty");
    const total = active.reduce((a, s) => a + s.remaining, 0);
    const value = active.some((s) => s.value != null) ? active.reduce((a, s) => a + (s.value || 0), 0) : null;
    el.innerHTML = `
      <div class="stock-head">
        <h3>Voorraad${active.length ? ` <span class="stock-total">${grams(total)}${value != null ? ` · ${euro(value)}` : ""}</span>` : ""}</h3>
        ${f.stock.state === "low" || f.stock.state === "empty" ? `<span class="badge warn">${STOCK_LABEL[f.stock.state]}</span>` : ""}
        ${f.stock.dry ? `<span class="badge dry-badge" title="Open spool ligt langer dan de droogtermijn voor dit materiaal">${icon("droplets")}moet drogen</span>` : ""}
        ${this.onShopAdd ? `<button type="button" class="btn small ghost icon-only" data-sp="shop" aria-label="Op de bestellijst" title="Op de bestellijst">${icon("shopping-cart")}</button>` : ""}
        <button type="button" class="btn small" data-sp="add">${icon("plus")}Spool</button>
      </div>
      ${f.stock.days_left != null ? `<p class="forecast${f.stock.days_left <= 14 ? " soon" : ""}" title="Gemiddeld verbruik van de laatste 90 dagen">${icon("hourglass")}<span>${leftText(f.stock.days_left)[0].toUpperCase() + leftText(f.stock.days_left).slice(1)} · ~${grams(f.stock.per_week)} per week</span></p>` : ""}
      ${list.length ? "" : `<p class="hint-text">Nog niet bijgehouden. Voeg een spool toe en weeg hem af en toe.</p>`}
      ${active.length ? `<ul class="spools">${active.map((s) => this.spoolItem(s)).join("")}</ul>` : ""}
      ${!active.length && empty.length ? `<p class="hint-text">Alle spools zijn op.</p>` : ""}
      ${empty.length ? `<details class="empty-spools"><summary>${empty.length} lege spool${empty.length > 1 ? "s" : ""}</summary>
        <ul class="spools">${empty.map((s) => this.spoolItem(s)).join("")}</ul></details>` : ""}`;
    el.onclick = (e) => {
      const btn = e.target.closest("[data-sp]");
      if (!btn) return;
      const spool = this.spools.find((s) => String(s.id) === btn.closest("[data-id]")?.dataset.id);
      ({
        add: () => this.openSpool(null), weigh: () => this.openWeigh(spool), use: () => this.openUse(spool),
        edit: () => this.openSpool(spool), load: () => this.openLoad(spool), unload: () => this.unload(spool),
        dried: () => this.dried(spool), shop: () => this.onShopAdd(f.id),
      })[btn.dataset.sp]?.();
    };
  }

  spoolItem(s) {
    const meta = [
      s.weighed_at ? `gewogen ${shortDate(s.weighed_at)}` : s.status === "sealed" ? "nog dicht" : "nog niet gewogen",
      s.opened_at && `geopend ${shortDate(s.opened_at)}`,
      s.dried_at && `gedroogd ${shortDate(s.dried_at)}`,
      s.price != null && `${euro(s.price)}${s.net_weight !== 1000 ? ` (${euro(s.price_per_kg)}/kg)` : ""}${s.shop ? ` bij ${s.shop}` : ""}`,
    ].filter(Boolean).join(" · ");
    const live = s.status !== "empty";
    const d = s.dry || {};
    const dryDue = s.status === "open" && d.due;
    const item = (act, ic, label, sub = "") =>
      `<button type="button" role="menuitem" tabindex="-1" data-sp="${act}">${icon(ic)}<span>${label}${sub ? `<small>${esc(sub)}</small>` : ""}</span></button>`;
    const dryNote = d.due
      ? `<div class="dry-note">${icon("droplets")}<span><strong>Drogen</strong>: ${days(d.days)} open sinds ${d.since === s.dried_at ? "de laatste keer drogen" : "openen"}, termijn ${days(d.limit)}${this.filament?.dry_temp ? ` · ${this.filament.dry_temp}&nbsp;°C${this.filament.dry_hours ? `, ${String(this.filament.dry_hours).replace(".", ",")} uur` : ""}` : ""}</span></div>`
      : "";
    return `<li class="spool st-${s.status}" data-id="${s.id}">
      <div class="spool-top">
        <span class="badge">${STATUS[s.status]}</span>
        <strong>${grams(s.remaining)}</strong>
        <span class="spool-of">van ${grams(s.net_weight)} · ${s.percent}%</span>
        ${s.printer ? `<span class="badge printer-badge" title="Verbruik na een print wordt van deze spool afgetrokken">${icon("printer")}${esc(s.printer)}${s.slot ? ` · slot ${s.slot}` : ""}</span>` : ""}
      </div>
      ${bar(s, this.low)}
      <div class="spool-meta">${esc(meta)}${s.notes ? ` · ${esc(s.notes)}` : ""}</div>
      ${dryNote}
      <div class="spool-actions">
        ${live ? `<button type="button" class="btn small primary" data-sp="weigh">${icon("scale")}Gewogen</button>
        <button type="button" class="btn small" data-sp="use">${icon("minus")}Verbruik</button>` : ""}
        ${dryDue ? `<button type="button" class="btn small warn-btn" data-sp="dried" title="Spool is gedroogd: teller begint opnieuw">${icon("wind")}Gedroogd</button>` : ""}
        <div class="menu-wrap">
          <button type="button" class="btn small ghost icon-only" data-menu aria-haspopup="menu" aria-expanded="false"
            aria-label="Meer acties voor spool #${s.id}" title="Meer acties">${icon("ellipsis")}</button>
          <div class="menu" role="menu" aria-label="Spool #${s.id}" hidden>
            ${live ? (s.printer
              ? item("unload", "log-out", "Uit printer halen")
              : item("load", "printer", "In printer zetten", "Verbruik na een print gaat dan automatisch van deze spool af")) : ""}
            ${s.status === "open" && !dryDue ? item("dried", "wind", "Gedroogd (vandaag)", d.limit ? `${days(d.days ?? 0)} van ${days(d.limit)} sinds openen of drogen` : "") : ""}
            ${item("edit", "pencil", "Spool wijzigen", "Gewicht, status, prijs, notities of verwijderen")}
          </div>
        </div>
      </div>
    </li>`;
  }

  // ---------- printer ----------
  async openLoad(s) {
    let known = [];
    try { known = await this.api("/api/printers"); } catch {}
    const names = [...new Set([localStorage.getItem("printer"), ...known.map((p) => p.printer)].filter(Boolean))];
    const occupied = known.flatMap((p) => p.spools.map((x) => ({ ...x, printer: p.printer })));
    const form = this.shell("In printer zetten", `
      <p class="hint-text">${this.name()} · ${grams(s.remaining)}. Verbruik dat Home Assistant na een print doorgeeft,
        gaat dan van deze spool af. Een spool die al op die plek zat, gaat eruit.</p>
      <div class="grid">
        <label class="field"><span>Printer</span>
          <input name="printer" list="printer-names" autocomplete="off" value="${esc(names[0] || "")}" placeholder="bv. Printer 1">
          <datalist id="printer-names">${names.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
          <span class="err" data-for="printer"></span></label>
        <label class="field"><span>Slot <span class="unit">(AMS/ACE, anders leeg)</span></span>
          <input name="slot" type="text" inputmode="numeric" autocomplete="off" placeholder="—">
          <span class="err" data-for="slot"></span></label>
      </div>
      <p class="result" aria-live="polite"></p>`,
      `<button type="button" class="btn" data-act="close">Annuleren</button><button type="submit" class="btn primary">In printer</button>`);
    const out = form.querySelector(".result");
    const preview = () => {
      const p = form.elements.printer.value.trim().toLowerCase();
      const slot = Number(form.elements.slot.value) || null;
      const other = occupied.find((x) => x.printer.toLowerCase() === p && (x.slot ?? null) === slot && x.spool_id !== s.id);
      out.textContent = other ? `Nu in deze plek: ${other.filament_id} ${other.name} — die gaat eruit` : "";
    };
    form.addEventListener("input", preview);
    preview();
    form.elements.printer.focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const printer = form.elements.printer.value.trim();
      const rawSlot = form.elements.slot.value.trim();
      const slot = rawSlot ? Number(rawSlot) : null;
      form.querySelector('.err[data-for="printer"]').textContent = printer ? "" : "Verplicht";
      const badSlot = rawSlot && !(Number.isInteger(slot) && slot >= 1 && slot <= 32);
      form.querySelector('.err[data-for="slot"]').textContent = badSlot ? "Een getal van 1 tot 32" : "";
      if (!printer || badSlot) return;
      localStorage.setItem("printer", printer);
      this.submit(form, `/api/spools/${s.id}/load`, { printer, slot })
        .then((r) => r && this.toast(`In ${printer}${slot ? ` slot ${slot}` : ""}`));
    });
  }

  async unload(s) {
    try {
      await this.api(`/api/spools/${s.id}/unload`, { method: "POST" });
      await this.onChanged(this.filament.id);
      this.toast("Uit de printer gehaald");
    } catch (e) { this.toast(e.message); }
  }

  async dried(s) {
    try {
      await this.api(`/api/spools/${s.id}/dried`, { method: "POST" });
      await this.onChanged(this.filament.id);
      this.toast("Gedroogd: teller staat weer op 0");
    } catch (e) { this.toast(e.message); }
  }

  // ---------- dialogen ----------
  shell(title, body, foot) {
    this.dialog.innerHTML = `
      <form class="editor spool-form" novalidate>
        <header class="editor-head">
          <h2>${title}</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">${body}<p class="form-error" role="alert"></p></div>
        <footer class="editor-foot">${foot}</footer>
      </form>`;
    const form = this.dialog.querySelector("form");
    form.addEventListener("click", (e) => { if (e.target.closest('[data-act="close"]')) this.dialog.close(); });
    this.dialog.showModal();
    return form;
  }

  name() {
    const f = this.filament;
    return `${f.id} ${esc(f.brand)} ${esc(f.material)} ${esc(f.color_name)}`;
  }

  async defaultTare() {
    try {
      const r = await this.api(`/api/tare?brand=${encodeURIComponent(this.filament.brand)}`);
      this.low = r.low_stock ?? this.low;
      this.shops = r.shops || [];
      return r.tare_weight;
    } catch { return null; }
  }

  async submit(form, path, body, method = "POST") {
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const saved = await this.api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      this.dialog.close();
      await this.onChanged(this.filament.id);
      return saved;
    } catch (e) {
      form.querySelector(".form-error").textContent = e.message;
      return null;
    } finally {
      btn.disabled = false;
    }
  }

  gramField(name, label, value, hint = "") {
    return `<label class="field"><span>${label} <span class="unit">(g)</span></span>
      <input name="${name}" type="text" inputmode="numeric" autocomplete="off" value="${value ?? ""}">
      ${hint ? `<span class="hint-text">${hint}</span>` : ""}<span class="err" data-for="${name}"></span></label>`;
  }

  read(form, name, { required = false, min = 0 } = {}) {
    const el = form.elements[name];
    const err = form.querySelector(`.err[data-for="${name}"]`);
    const v = parseGrams(el.value);
    let msg = "";
    if (v === null && required) msg = "Verplicht";
    else if (Number.isNaN(v)) msg = "Vul een gewicht in grammen in";
    else if (v !== null && v < min) msg = `Minimaal ${min}`;
    err.textContent = msg;
    el.setAttribute("aria-invalid", String(Boolean(msg)));
    return msg ? undefined : v;
  }

  async openWeigh(s) {
    const last = s.tare_weight ?? (await this.defaultTare());
    const known = last == null ? await spoolFor(this.filament.brand, this.filament.material) : null;
    const tare = last ?? known?.tare_weight ?? null;
    const form = this.shell("Gewogen", `
      <p class="hint-text">${this.name()} · nu ${grams(s.remaining)}</p>
      <div class="grid">
        ${this.gramField("gross", "Weegschaal", "", "spool + filament")}
        ${this.gramField("tare_weight", "Lege spool", tare, s.tare_weight == null && last != null ? "laatst gebruikt bij dit merk" : known ? "volgens de filamentdatabase; weeg er een voor de zekerheid" : "")}
      </div>
      <p class="result" aria-live="polite"></p>`,
      `<button type="button" class="btn" data-act="close">Annuleren</button><button type="submit" class="btn primary">Opslaan</button>`);
    const out = form.querySelector(".result");
    const preview = () => {
      const g = parseGrams(form.elements.gross.value), t = parseGrams(form.elements.tare_weight.value);
      out.textContent = Number.isFinite(g) && Number.isFinite(t) && g !== null && t !== null
        ? `Restant: ${grams(Math.max(0, g - t))} (${Math.max(0, Math.min(100, Math.round((100 * (g - t)) / s.net_weight)))}%)${g - t <= 0 ? " · spool wordt op gezet" : ""}`
        : "";
    };
    form.addEventListener("input", preview);
    form.elements.gross.focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const gross = this.read(form, "gross", { required: true });
      const t = this.read(form, "tare_weight", { required: true });
      if (gross === undefined || t === undefined) return;
      this.submit(form, `/api/spools/${s.id}/weigh`, { gross, tare_weight: t }).then((r) => r && this.toast(`Restant ${grams(r.remaining)}`));
    });
  }

  openUse(s) {
    const form = this.shell("Verbruik aftrekken", `
      <p class="hint-text">${this.name()} · nu ${grams(s.remaining)}. Bijvoorbeeld het gewicht van een print uit de slicer;
        de volgende keer wegen corrigeert eventuele afwijkingen.</p>
      <div class="grid">${this.gramField("grams", "Verbruikt", "")}</div>
      <p class="result" aria-live="polite"></p>`,
      `<button type="button" class="btn" data-act="close">Annuleren</button><button type="submit" class="btn primary">Aftrekken</button>`);
    const out = form.querySelector(".result");
    form.addEventListener("input", () => {
      const g = parseGrams(form.elements.grams.value);
      const c = Number.isFinite(g) && g ? costOf(s, Math.min(g, s.remaining)) : null;
      out.textContent = Number.isFinite(g) && g ? `Restant: ${grams(Math.max(0, s.remaining - g))}${c != null ? ` · kosten ${euro(c)}` : ""}` : "";
    });
    form.elements.grams.focus();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const g = this.read(form, "grams", { required: true, min: 1 });
      if (g === undefined) return;
      const c = costOf(s, Math.min(g, s.remaining));
      this.submit(form, `/api/spools/${s.id}/use`, { grams: g })
        .then((r) => r && this.toast(`Restant ${grams(r.remaining)}${c != null ? ` · ${euro(c)} verbruikt` : ""}`));
    });
  }

  async openSpool(s) {
    const isNew = !s;
    const lastTare = await this.defaultTare();  // ook voor de winkellijst
    // Nog nooit een spool van dit merk: gewicht van de lege spool uit de filamentdatabase (SpoolmanDB).
    const known = isNew && lastTare == null ? await spoolFor(this.filament.brand, this.filament.material) : null;
    const tare = isNew ? lastTare ?? known?.tare_weight ?? null : s.tare_weight;
    // Nieuwe spool: prijs en winkel van de laatst toegevoegde spool van dit filament voorinvullen.
    const prev = isNew ? [...(this.spools || [])].filter((x) => x.price != null).sort((a, b) => b.id - a.id)[0] : null;
    const d = s || { net_weight: prev?.net_weight ?? known?.net_weight ?? 1000, status: "sealed", remaining: null, opened_at: null, dried_at: null, notes: "",
      price: prev?.price ?? null, shop: prev?.shop ?? "" };
    const priceText = d.price != null ? String(d.price.toFixed(2)).replace(".", ",") : "";
    const today = new Date().toISOString().slice(0, 10);
    const form = this.shell(isNew ? "Spool toevoegen" : "Spool wijzigen", `
      <p class="hint-text">${this.name()}</p>
      <div class="grid">
        ${this.gramField("net_weight", "Filament op een volle spool", d.net_weight, "staat op het etiket, meestal 1000")}
        ${this.gramField("tare_weight", "Lege spool", tare, isNew && lastTare != null ? "laatst gebruikt bij dit merk" : known ? `volgens de filamentdatabase (${esc(known.brand)}); weeg er een voor de zekerheid` : "weeg een lege spool van dit merk")}
        <label class="field"><span>Status</span>
          <select name="status">
            ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === d.status ? "selected" : ""}>${v[0].toUpperCase() + v.slice(1)}</option>`).join("")}
          </select></label>
        ${this.gramField("remaining", "Restant", isNew ? "" : d.remaining, isNew ? "leeg = volle spool" : "of gebruik <em>Gewogen</em>")}
        <label class="field"><span>Geopend op</span><input name="opened_at" type="date" max="${today}" value="${d.opened_at ?? ""}"></label>
        <label class="field"><span>Gedroogd op</span><input name="dried_at" type="date" max="${today}" value="${d.dried_at ?? ""}"></label>
        <label class="field"><span>Prijs <span class="unit">(€, hele spool)</span></span>
          <input name="price" type="text" inputmode="decimal" autocomplete="off" placeholder="bv. 19,99" value="${esc(priceText)}">
          ${prev ? `<span class="hint-text">zoals de vorige spool</span>` : ""}<span class="err" data-for="price"></span></label>
        <label class="field"><span>Winkel</span><input name="shop" type="text" maxlength="100" list="shop-list" value="${esc(d.shop ?? "")}">
          <datalist id="shop-list">${[...new Set((this.shops || []))].map((x) => `<option value="${esc(x)}">`).join("")}</datalist></label>
      </div>
      <p class="result price-result" aria-live="polite"></p>
      <label class="field"><span>Notities</span><input name="notes" type="text" maxlength="1000" value="${esc(d.notes ?? "")}"></label>`,
      `${isNew ? "" : `<button type="button" class="btn danger" data-act="delete">Verwijderen</button><span class="spacer"></span>`}
       <button type="button" class="btn" data-act="close">Annuleren</button><button type="submit" class="btn primary">Opslaan</button>`);
    const priceOut = form.querySelector(".price-result");
    const syncPrice = () => {
      const p = parseEuro(form.elements.price.value);
      const net = parseGrams(form.elements.net_weight.value);
      priceOut.textContent = Number.isFinite(p) && p != null && net > 0 ? `${euro(p * 1000 / net)} per kg` : "";
    };
    form.elements.price.addEventListener("input", () => {
      syncPrice();
      form.querySelector('.err[data-for="price"]').textContent = "";
      form.elements.price.removeAttribute("aria-invalid");
    });
    form.elements.net_weight.addEventListener("input", syncPrice);
    syncPrice();
    const statusEl = form.elements.status;
    const syncStatus = () => { form.elements.remaining.disabled = statusEl.value === "empty"; };
    statusEl.addEventListener("change", syncStatus);
    syncStatus();
    form.querySelector('[data-act="delete"]')?.addEventListener("click", async () => {
      // Uitgesteld (ongedaan maken); de voorraadstand telt pas na het echte verwijderen mee.
      const fid = this.filament.id;
      const key = `spool:${s.id}`;
      this.pending.add(key, `/api/spools/${s.id}`);
      this.dialog.close();
      await this.onChanged(fid);
      this.toast("Spool verwijderd", {
        action: "Ongedaan maken",
        onAction: async () => {
          if (!this.pending.cancel(key)) return this.toast("Al verwijderd");
          await this.onChanged(fid);
          this.toast("Spool is terug");
        },
      });
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const net = this.read(form, "net_weight", { required: true, min: 1 });
      const t = this.read(form, "tare_weight");
      const rem = statusEl.value === "empty" ? null : this.read(form, "remaining");
      if ([net, t, rem].includes(undefined)) return;
      const price = parseEuro(form.elements.price.value);
      if (Number.isNaN(price)) {
        form.querySelector('.err[data-for="price"]').textContent = "Bedrag, bv. 19,99";
        form.elements.price.setAttribute("aria-invalid", "true");
        return;
      }
      form.querySelector('.err[data-for="price"]').textContent = "";
      form.elements.price.setAttribute("aria-invalid", "false");
      const body = {
        price, shop: form.elements.shop.value.trim() || null,
        net_weight: net, tare_weight: t, status: statusEl.value, remaining: rem,
        opened_at: form.elements.opened_at.value || null, dried_at: form.elements.dried_at.value || null,
        notes: form.elements.notes.value.trim() || null,
      };
      const path = isNew ? `/api/filaments/${this.filament.id}/spools` : `/api/spools/${s.id}`;
      this.submit(form, path, body, isNew ? "POST" : "PUT").then((r) => r && this.toast(isNew ? "Spool toegevoegd" : "Spool opgeslagen"));
    });
  }

  // ---------- overzicht ----------
  openOverview(all, { onPick, ballStyle }) {
    const order = { empty: 0, low: 1, ok: 2 };
    const tracked = all.filter((f) => !f.archived && f.stock.state !== "unknown")
      .sort((a, b) => order[a.stock.state] - order[b.stock.state] || a.stock.remaining - b.stock.remaining || a.id.localeCompare(b.id));
    const short = tracked.filter((f) => f.stock.state !== "ok").length;
    const totalG = tracked.reduce((a, f) => a + f.stock.remaining, 0);
    const untracked = all.filter((f) => !f.archived && f.stock.state === "unknown").length;
    const priced = tracked.filter((f) => f.stock.value != null);
    const totalValue = priced.reduce((a, f) => a + f.stock.value, 0);
    const dryCount = all.filter((f) => !f.archived).reduce((a, f) => a + (f.stock.dry || 0), 0);
    this.overviewDialog.innerHTML = `
      <div class="editor">
        <header class="editor-head">
          <h2>Voorraad</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <div class="stock-summary">
            <div><strong>${tracked.length}</strong><span>bijgehouden</span></div>
            <div class="${short ? "warn" : ""}"><strong>${short}</strong><span>bijna op of op</span></div>
            <div><strong>${(totalG / 1000).toLocaleString("nl-NL", { maximumFractionDigits: 1 })} kg</strong><span>totaal op voorraad</span></div>
            ${priced.length ? `<div title="Restant × prijs per gram, alleen spools met een prijs"><strong>${euro(totalValue)}</strong><span>voorraadwaarde${priced.length < tracked.length ? ` (${priced.length} van ${tracked.length})` : ""}</span></div>` : ""}
            <div class="${dryCount ? "warn" : ""}"><strong>${dryCount}</strong><span>moet drogen</span></div>
          </div>
          <div class="dry-list" hidden></div>
          ${untracked ? `<p class="hint-text">${untracked} filamenten zonder voorraadgegevens staan niet in deze lijst.</p>` : ""}
          ${tracked.length ? `<ul class="stock-list">${tracked.map((f) => `
            <li><button type="button" data-id="${f.id}">
              <span class="swatch" style="${esc(ballStyle(f))}"></span>
              <span class="rid">${f.id}</span>
              <span class="rname">${esc(f.brand)} ${esc(f.material)} ${esc(f.color_name)}</span>
              <span class="stock-g ${f.stock.state}">${f.stock.state === "empty" ? "op" : grams(f.stock.remaining)}${f.stock.spools > 1 ? ` <small>(${f.stock.spools})</small>` : ""}${f.stock.days_left != null ? `<small class="stock-left${f.stock.days_left <= 14 ? " soon" : ""}" title="${leftText(f.stock.days_left)} (verbruik laatste 90 dagen)">${leftText(f.stock.days_left, { short: true })}</small>` : ""}</span>
              <span class="bar ${f.stock.state === "ok" ? "" : f.stock.state}"><span style="width:${Math.min(100, Math.round(f.stock.remaining / 10))}%"></span></span>
            </button></li>`).join("")}</ul>` : `<p>Nog geen voorraad bijgehouden. Kies een filament en klik bij Voorraad op <strong>+ Spool</strong>.</p>`}
        </div>
        <footer class="editor-foot">
          <a class="btn" href="/api/stock.csv" download>${icon("download")}Lijst als CSV</a>
          ${this.onShopping ? `<button type="button" class="btn" data-act="shopping">${icon("shopping-cart")}Bestellijst</button>` : ""}
          ${this.onStats ? `<button type="button" class="btn" data-act="stats">${icon("chart-column")}Statistieken</button>` : ""}
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="close">Sluiten</button>
        </footer>
      </div>`;
    this.overviewDialog.onclick = async (e) => {
      if (e.target === this.overviewDialog || e.target.closest('[data-act="close"]')) { this.overviewDialog.close(); return; }
      if (e.target.closest('[data-act="stats"]')) { this.overviewDialog.close(); this.onStats(); return; }
      if (e.target.closest('[data-act="shopping"]')) { this.overviewDialog.close(); this.onShopping(); return; }
      const dried = e.target.closest("[data-dried]");
      if (dried) {
        dried.disabled = true;
        try {
          await this.api(`/api/spools/${dried.dataset.dried}/dried`, { method: "POST" });
          dried.closest("li").remove();
          this.toast("Gedroogd: teller staat weer op 0");
          await this.onChanged(dried.dataset.fid, { quiet: true });
        } catch (err) { this.toast(err.message); dried.disabled = false; }
        return;
      }
      const id = e.target.closest("[data-id]")?.dataset.id;
      if (id) { this.overviewDialog.close(); onPick(id); }
    };
    this.overviewDialog.showModal();
    if (dryCount) this.renderDryList(this.overviewDialog.querySelector(".dry-list"), ballStyle, all);
  }

  async renderDryList(el, ballStyle, all) {
    let list;
    try { list = await this.api("/api/drying"); } catch { return; }
    if (!list.length) return;
    const byId = new Map(all.map((f) => [f.id, f]));
    el.innerHTML = `<h3>${icon("droplets")}Moet drogen</h3>
      <ul class="stock-list">${list.map((x) => {
        const f = byId.get(x.filament_id);
        const how = x.dry_temp ? `${x.dry_temp}&nbsp;°C${x.dry_hours ? ` · ${String(x.dry_hours).replace(".", ",")} u` : ""}` : "";
        return `<li class="dry-row"><button type="button" data-id="${esc(x.filament_id)}">
            <span class="swatch" style="${esc(f ? ballStyle(f) : `background:${x.color_hex}`)}"></span>
            <span class="rid">${esc(x.filament_id)}</span>
            <span class="rname">${esc(x.name)} <small>· ${grams(x.spool.remaining)}${x.spool.printer ? ` · ${esc(x.spool.printer)}` : ""}</small></span>
            <span class="dry-days" title="Termijn ${days(x.spool.dry.limit)}">${days(x.spool.dry.days)} open${how ? ` · <small>${how}</small>` : ""}</span>
          </button>
          <button type="button" class="btn small" data-dried="${x.spool.id}" data-fid="${esc(x.filament_id)}">${icon("wind")}Gedroogd</button></li>`;
      }).join("")}</ul>`;
    el.hidden = false;
  }
}
