import { icon } from "./icons.js";
import { photoPick } from "./colormatch.js";
import { lang } from "./i18n.js";
// Printadvies (topbalk ✨, telefoon Meer → Printadvies, Kleur zoeken → Printadvies): welk filament uit de
// voorraad past bij een print. Kies een toepassing (buiten, warm, lamp …) en/of de kleur van iets anders
// (kiezer, pipet, foto) met een relatie (zelfde, harmonie, complementair, contrast, neutraal).
// Vaste regels: POST /api/advice. Met een API-sleutel op de server ook een vrije vraag: POST /api/ai/advice.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HEX = /^#?([0-9a-f]{6})$/i;
const grams = (n) => `${new Intl.NumberFormat(lang() === "en" ? "en-GB" : "nl-NL").format(n)} g`;
const FIT = { goed: "past goed", redelijk: "redelijk", matig: "matig" };
const STORE = "advice";

export class Advice {
  constructor({ onPick, ballStyle, filaments, onSettings }) {
    this.onPick = onPick;
    this.ballStyle = ballStyle;
    this.filaments = filaments;
    this.onSettings = onSettings;
    this.dialog = document.getElementById("advice");
    this.dialog.addEventListener("click", (e) => this.click(e));
    this.dialog.addEventListener("change", (e) => this.change(e));
    this.dialog.addEventListener("input", (e) => this.input(e));
    this.dialog.addEventListener("submit", (e) => { e.preventDefault(); this.ask(); });
  }

  state() {
    try { return { purpose: null, useColor: false, hex: "#9E9E9E", relation: "zelfde", grams: "", empty: false, ...JSON.parse(localStorage.getItem(STORE) || "{}") }; }
    catch { return { purpose: null, useColor: false, hex: "#9E9E9E", relation: "zelfde", grams: "", empty: false }; }
  }

  remember() { localStorage.setItem(STORE, JSON.stringify(this.s)); }

  async open(start = {}) {
    this.s = { ...this.state(), ...start };
    if (start.hex) this.s.useColor = true;
    this.dialog.innerHTML = `<div class="editor"><div class="editor-body"><p class="hint-text">Laden…</p></div></div>`;
    if (!this.dialog.open) this.dialog.showModal();
    try {
      const r = await fetch("/api/advice/options");
      if (!r.ok) throw new Error(`fout ${r.status}`);
      this.opts = await r.json();
    } catch (e) {
      this.dialog.innerHTML = `<div class="editor"><div class="editor-body"><p class="form-error">Printadvies niet te laden: ${esc(e.message)}</p></div>
        <footer class="editor-foot"><span class="spacer"></span><button type="button" class="btn" data-act="close">Sluiten</button></footer></div>`;
      return;
    }
    this.render();
    this.run();
  }

  printerText() {
    const p = this.opts.printer;
    return `${p.name ? `${esc(p.name)} · ` : ""}${p.enclosed ? "met behuizing" : "zonder behuizing"} · nozzle tot ${p.max_nozzle} °C · bed tot ${p.max_bed} °C`;
  }

  render() {
    const s = this.s, o = this.opts;
    const chip = (id, label) => `<label class="adv-chip"><input type="radio" name="purpose" value="${esc(id)}"${(s.purpose || "") === id ? " checked" : ""}><span>${esc(label)}</span></label>`;
    const ai = o.ai || {};
    this.dialog.innerHTML = `
      <form class="editor advice" novalidate>
        <header class="editor-head">
          <h2>Printadvies</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <p class="hint-text">Waar is de print voor, en bij welke kleur moet hij passen? Je krijgt filamenten uit je voorraad die je printer aankan, met uitleg.</p>
          <fieldset class="adv-purposes">
            <legend>Toepassing</legend>
            <div class="adv-chips">${chip("", "Maakt niet uit")}${o.purposes.map((p) => chip(p.id, p.label)).join("")}</div>
          </fieldset>
          <fieldset class="adv-color">
            <legend><label class="check"><input type="checkbox" name="use_color"${s.useColor ? " checked" : ""}> Bij een kleur laten passen</label></legend>
            <div class="adv-color-body"${s.useColor ? "" : " hidden"}>
              <div class="match-pick">
                <input type="color" name="color" value="${esc(s.hex.toLowerCase())}" aria-label="Kleur">
                <input name="hex" value="${esc(s.hex)}" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Hexcode">
                ${"EyeDropper" in window ? `<button type="button" class="btn" data-act="dropper">${icon("pipette")}Pipet</button>` : ""}
                <label class="btn file-btn">${icon("camera")}Uit foto<input type="file" accept="image/*" capture="environment" hidden></label>
              </div>
              <div class="match-photo" hidden><canvas></canvas><p class="hint-text">Tik of klik op de plek met de kleur.</p></div>
              <div class="adv-relations" role="radiogroup" aria-label="Hoe moet de kleur passen?">
                ${o.relations.map((r) => `<label class="adv-chip"><input type="radio" name="relation" value="${esc(r.id)}"${s.relation === r.id ? " checked" : ""}><span>${esc(r.label)}</span></label>`).join("")}
              </div>
            </div>
          </fieldset>
          <div class="adv-extra">
            <label class="field adv-grams"><span>Nodig <span class="unit">(gram, optioneel)</span></span>
              <input type="number" name="grams" min="1" max="20000" step="1" inputmode="numeric" value="${esc(s.grams)}" placeholder="bv. 120"></label>
            <label class="check"><input type="checkbox" name="empty"${s.empty ? " checked" : ""}> Ook filament dat op is</label>
          </div>
          <p class="adv-printer hint-text">${icon("printer")}<span>${this.printerText()}</span>
            ${this.onSettings ? `<button type="button" class="link-btn" data-act="settings">Wijzigen</button>` : ""}</p>
          <div class="adv-result" aria-live="polite"></div>
          <section class="adv-ai">
            <h3>${icon("sparkles")}Vraag het de AI</h3>
            ${ai.available ? `
              <p class="hint-text">Beschrijf de print in je eigen woorden. Claude kiest uit je voorraad, met je printer en de keuzes hierboven als achtergrond.</p>
              <textarea name="question" rows="2" maxlength="1000" placeholder="bv. plantenbak voor op het balkon, moet passen bij grijze tegels"></textarea>
              <div class="adv-ai-actions"><button type="submit" class="btn primary">${icon("sparkles")}Vraag advies</button><span class="hint-text">kost enkele centen per vraag</span></div>
              <div class="adv-ai-out" aria-live="polite"></div>`
            : `<p class="hint-text">${ai.local
              ? "Vrije vragen aan de AI werken alleen met de server; hier in de app zonder server krijg je het advies van de vaste regels hierboven."
              : "Vrije vragen (“plantenbak voor op het balkon”) beantwoordt de AI als je een API-sleutel invult bij Instellingen → AI-advies."}</p>`}
          </section>
        </div>
        <footer class="editor-foot"><span class="spacer"></span><button type="button" class="btn" data-act="close">Sluiten</button></footer>
      </form>`;
    this.dialog.querySelector('input[type=file]').addEventListener("change", (e) => {
      if (e.target.files[0]) photoPick(this.dialog.querySelector(".match-photo"), e.target.files[0], (h) => this.setHex(h));
      e.target.value = "";
    });
  }

  setHex(v, fromText = false) {
    const m = HEX.exec(String(v).trim());
    const hexEl = this.dialog.querySelector('[name=hex]');
    hexEl.toggleAttribute("aria-invalid", !m);
    if (!m) return;
    const h = `#${m[1]}`.toUpperCase();
    this.dialog.querySelector('[name=color]').value = h.toLowerCase();
    if (!fromText) hexEl.value = h;
    this.s.hex = h;
    this.remember();
    this.schedule();
  }

  schedule() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 150); }

  input(e) {
    const n = e.target.name;
    if (n === "color") this.setHex(e.target.value);
    else if (n === "hex") this.setHex(e.target.value.startsWith("#") ? e.target.value : `#${e.target.value}`, true);
    else if (n === "grams") { this.s.grams = e.target.value; this.remember(); this.schedule(); }
  }

  change(e) {
    const n = e.target.name;
    if (n === "purpose") this.s.purpose = e.target.value || null;
    else if (n === "relation") this.s.relation = e.target.value;
    else if (n === "use_color") {
      this.s.useColor = e.target.checked;
      this.dialog.querySelector(".adv-color-body").hidden = !e.target.checked;
    } else if (n === "empty") this.s.empty = e.target.checked;
    else return;
    this.remember();
    this.run().then(() => {
      // Telefoon: na een keuze de uitkomst in beeld brengen als die onder de rand valt.
      const box = this.dialog.querySelector(".adv-result");
      if ((n === "purpose" || n === "relation") && box && box.getBoundingClientRect().top > innerHeight * 0.75) {
        box.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    });
  }

  async click(e) {
    if (e.target === this.dialog) return this.dialog.close();
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "close") this.dialog.close();
    else if (act === "settings") { this.dialog.close(); this.onSettings?.(); }
    else if (act === "dropper") { try { this.setHex((await new EyeDropper().open()).sRGBHex); } catch {} }
    const pick = e.target.closest("[data-pick]");
    if (pick) { this.dialog.close(); this.onPick(pick.dataset.pick); }
  }

  body() {
    const s = this.s;
    const g = Number(s.grams);
    return {
      purpose: s.purpose || null,
      color_hex: s.useColor ? s.hex : null,
      relation: s.relation,
      grams: Number.isInteger(g) && g > 0 ? g : null,
      in_stock: !s.empty,
      limit: 8,
    };
  }

  async run() {
    const box = this.dialog.querySelector(".adv-result");
    if (!box) return;
    const body = this.body();
    if (!body.purpose && !body.color_hex) {
      box.innerHTML = `<p class="hint-text adv-empty">Kies een toepassing of zet een kleur aan.</p>`;
      return;
    }
    const seq = (this.seq = (this.seq || 0) + 1);
    let r;
    try {
      const res = await fetch("/api/advice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      r = await res.json();
      if (!res.ok) throw new Error(typeof r.detail === "string" ? r.detail : `fout ${res.status}`);
    } catch (e) {
      if (seq === this.seq) box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
      return;
    }
    if (seq !== this.seq) return;
    this.last = r;
    const targets = r.color && r.color.relation !== "zelfde" && r.color.relation !== "contrast" && r.color.relation !== "neutraal"
      ? `<p class="adv-targets hint-text"><span>Richtkleur${r.color.targets.length > 1 ? "en" : ""}:</span>${r.color.targets.map((t) => `<span class="adv-dot" style="background:${esc(t)}" title="${esc(t)}"></span>`).join("")}</p>` : "";
    const items = r.items.length ? `<ol class="adv-list">${r.items.map((x) => this.row(x)).join("")}</ol>`
      : `<p class="adv-none">${icon("info")}<span>Niets uit je voorraad past${body.in_stock ? " (vink “ook filament dat op is” aan om verder te kijken)" : ""}.</span></p>`;
    const more = r.total > r.items.length ? `<p class="hint-text">En nog ${r.total - r.items.length} andere met een lagere score.</p>` : "";
    const excl = r.excluded.length ? `<details class="adv-excluded"><summary>Niet geschikt (${r.excluded.reduce((n, e) => n + e.ids.length, 0)})</summary>
      <ul>${r.excluded.map((e) => `<li><span>${esc(e.reason)}</span> <span class="mono">(${e.ids.map(esc).join(", ")})</span></li>`).join("")}</ul></details>` : "";
    const tips = r.tips.length ? `<ul class="adv-tips">${r.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "";
    box.innerHTML = targets + items + more + excl + tips;
  }

  swatch(id, hex) {
    const f = this.filaments().find((y) => y.id === id);
    return f ? this.ballStyle(f) : `background:${hex}`;
  }

  row(x) {
    const st = x.stock === "ok" || x.stock === "low" ? `nog ${grams(x.remaining)}` : x.stock === "empty" ? "op" : "";
    return `<li><button type="button" class="adv-item" data-pick="${esc(x.id)}">
      <span class="swatch" style="${this.swatch(x.id, x.color_hex)}" aria-hidden="true"></span>
      <span class="adv-text">
        <span class="adv-name"><span class="rid">${esc(x.id)}</span> ${esc(x.name)}${st ? ` <small class="hint-text adv-left">${st}</small>` : ""}</span>
        ${x.reasons.length ? `<small>${x.reasons.map(esc).join(" · ")}</small>` : ""}
        ${x.warnings.length ? `<small class="adv-warn">${icon("info")}${x.warnings.map(esc).join(" · ")}</small>` : ""}
      </span>
      <span class="adv-fit fit-${esc(x.fit)}" title="Score ${x.score} van 100">${FIT[x.fit]}<small>${x.score}</small></span>
    </button></li>`;
  }

  async ask() {
    const q = this.dialog.querySelector('[name="question"]');
    const out = this.dialog.querySelector(".adv-ai-out");
    const btn = this.dialog.querySelector('.adv-ai [type="submit"]');
    if (!q || q.value.trim().length < 3) { q?.focus(); return; }
    const body = this.body();
    btn.disabled = true;
    out.innerHTML = `<p class="hint-text">Even denken… (dit duurt meestal 10 tot 30 seconden)</p>`;
    try {
      const res = await fetch("/api/ai/advice", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q.value.trim(), purpose: body.purpose, color_hex: body.color_hex, relation: body.color_hex ? body.relation : null, grams: body.grams, lang: lang() === "en" ? "en" : "nl" }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof r.detail === "string" ? r.detail : `fout ${res.status}`);
      out.innerHTML = `<p class="adv-answer" data-no-i18n>${esc(r.answer)}</p>
        ${r.picks.length ? `<ol class="adv-list">${r.picks.map((p) => `<li><button type="button" class="adv-item" data-pick="${esc(p.filament_id)}">
          <span class="swatch" style="${this.swatch(p.filament_id, p.color_hex)}" aria-hidden="true"></span>
          <span class="adv-text"><span class="adv-name"><span class="rid">${esc(p.filament_id)}</span> ${esc(p.name)}${p.remaining != null && (p.stock === "ok" || p.stock === "low") ? ` <small class="hint-text adv-left">nog ${grams(p.remaining)}</small>` : ""}</span>
          <small data-no-i18n>${esc(p.reason)}</small></span></button></li>`).join("")}</ol>` : ""}`;
    } catch (e) {
      out.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  }
}
