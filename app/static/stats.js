// Statistieken: verbruik per maand (kolommen), per materiaal (balken) en per filament (tabel met tempo).
// Eén reeks per grafiek, dus geen legenda; waarden ook als tabel. Tekst in tekstkleuren, nooit in de
// reekskleur. Bron: /api/stats.
import { icon } from "./icons.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("nl-NL");
const nf1 = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 1 });
const euro = (n) => `€ ${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
const weight = (g) => (g >= 10000 ? `${nf1.format(g / 1000)} kg` : `${nf.format(Math.round(g))} g`);
const MONTHS = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const monthLabel = (k, withYear = false) => {
  const [y, m] = k.split("-").map(Number);
  return `${MONTHS[m - 1]}${withYear ? ` ${y}` : ""}`;
};
const PERIODS = [["3", "3 maanden"], ["6", "6 maanden"], ["12", "12 maanden"], ["all", "Alles"]];
const KEY = "stats-period";

// Nette as: 0 en 3–5 ronde stappen tot boven het maximum.
function ticks(max) {
  if (max <= 0) return [0, 100];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw);
  const out = [];
  for (let v = 0; v < max + step; v += step) out.push(v);
  return out;
}
const tick = (v) => (v >= 10000 ? `${nf1.format(v / 1000)}K` : nf.format(v));

function weeksText(w) {
  if (w == null) return "—";
  if (w < 1) return "< 1 week";
  if (w < 8) return `~${Math.round(w)} ${Math.round(w) === 1 ? "week" : "weken"}`;
  if (w < 104) return `~${Math.round(w / 4.35)} mnd`;
  return "> 2 jaar";
}

export class Stats {
  constructor({ api, onOpen }) {
    this.api = api;
    this.onOpen = onOpen;
    this.dialog = document.getElementById("stats");
    this.period = localStorage.getItem(KEY) || "12";
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog || e.target.closest('[data-act="close"]')) { this.dialog.close(); return; }
      const id = e.target.closest("[data-open]")?.dataset.open;
      if (id) { this.dialog.close(); this.onOpen(id); }
    });
  }

  async open() {
    this.dialog.innerHTML = `
      <div class="editor stats">
        <header class="editor-head">
          <h2>Statistieken</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <div class="stats-filters">
            <label class="visually-hidden" for="stats-period">Periode</label>
            <select id="stats-period">${PERIODS.map(([v, l]) => `<option value="${v}" ${v === this.period ? "selected" : ""}>${l}</option>`).join("")}</select>
          </div>
          <div class="stats-body" aria-live="polite"><p class="hint-text">Laden…</p></div>
        </div>
      </div>`;
    this.dialog.querySelector("#stats-period").addEventListener("change", (e) => {
      this.period = e.target.value;
      localStorage.setItem(KEY, this.period);
      this.load();
    });
    if (!this.dialog.open) this.dialog.showModal();
    await this.load();
  }

  async load() {
    const body = this.dialog.querySelector(".stats-body");
    body.classList.add("loading");  // vorige weergave blijft staan, gedimd
    try {
      this.data = await this.api(`/api/stats?months=${encodeURIComponent(this.period)}`);
    } catch (e) {
      body.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
      return;
    } finally { body.classList.remove("loading"); }
    this.render(body);
  }

  render(body) {
    const d = this.data;
    const t = d.totals;
    if (!t.entries) {
      body.innerHTML = `<p class="hint-text stats-empty">${icon("chart-column")}<span>Nog geen verbruik in deze periode. Verbruik komt uit
        <strong>− Verbruik</strong> en <strong>Gewogen</strong> bij een spool, en uit prints die Home Assistant doorgeeft.</span></p>`;
      return;
    }
    const partial = t.cost_grams && t.cost_grams < t.grams;
    body.innerHTML = `
      <div class="stock-summary stats-tiles">
        <div><strong>${weight(t.grams)}</strong><span>verbruikt</span></div>
        <div ${partial ? `title="Alleen verbruik van spools met een prijs: ${weight(t.cost_grams)} van ${weight(t.grams)}"` : ""}>
          <strong>${t.cost_grams ? euro(t.cost) : "—"}</strong><span>${t.cost_grams ? (partial ? `kosten (${Math.round(100 * t.cost_grams / t.grams)}% met prijs)` : "kosten") : "kosten (geen prijzen)"}</span></div>
        <div><strong>${nf.format(t.prints)}</strong><span>prints gemeld</span></div>
        <div><strong>${weight(t.per_month)}</strong><span>gemiddeld per maand</span></div>
      </div>
      <section class="stats-sec">
        <h3>Verbruik per maand</h3>
        <div class="chart-wrap">${this.monthChart(d.months)}<div class="chart-tip" role="tooltip" hidden></div></div>
        <details class="stats-table"><summary>Als tabel</summary>
          <table><thead><tr><th>Maand</th><th class="num">Verbruikt</th><th class="num">Kosten</th><th class="num">Prints</th></tr></thead>
          <tbody>${d.months.map((m) => `<tr><td>${monthLabel(m.month, true)}</td><td class="num">${weight(m.grams)}</td>
            <td class="num">${m.cost ? euro(m.cost) : "—"}</td><td class="num">${m.prints}</td></tr>`).join("")}</tbody></table>
        </details>
      </section>
      <section class="stats-sec">
        <h3>Per materiaal</h3>
        ${this.materialBars(d.materials)}
      </section>
      <section class="stats-sec">
        <h3>Per filament <span class="unit">top ${d.filaments.length}</span></h3>
        <p class="hint-text">Tempo = verbruik per week sinds het eerste verbruik in deze periode; <em>op over</em> = restant ÷ tempo.</p>
        <div class="table-scroll"><table class="stats-fil">
          <thead><tr><th>Filament</th><th class="num">Verbruikt</th><th class="num">Kosten</th><th class="num">Per week</th><th class="num">Restant</th><th class="num">Op over</th></tr></thead>
          <tbody>${d.filaments.map((f) => `<tr>
            <td><button type="button" class="link fil-link" data-open="${esc(f.id)}"><span class="swatch" style="background:${esc(f.color_hex)}"></span>
              <span class="rid">${esc(f.id)}</span> <span class="rname">${esc(f.name)}</span></button></td>
            <td class="num">${weight(f.grams)}</td><td class="num">${f.cost ? euro(f.cost) : "—"}</td>
            <td class="num">${weight(f.per_week)}</td><td class="num">${f.remaining != null ? weight(f.remaining) : "—"}</td>
            <td class="num ${f.weeks_left != null && f.weeks_left < 4 && !f.rough ? "soon" : ""} ${f.rough ? "rough" : ""}"
              ${f.rough && f.weeks_left != null ? `title="Schatting op minder dan 2 weken verbruik"` : ""}>${weeksText(f.weeks_left)}${f.rough && f.weeks_left != null ? "*" : ""}</td></tr>`).join("")}</tbody>
        </table></div>
        ${d.filaments.some((f) => f.rough && f.weeks_left != null) ? `<p class="hint-text">* minder dan 2 weken verbruik bekend: ruwe schatting.</p>` : ""}
      </section>`;
    this.wireTips(body);
  }

  monthChart(months) {
    const W = 680, H = 220, L = 44, R = 8, T = 14, B = 26;
    const max = Math.max(0, ...months.map((m) => m.grams));
    const ts = ticks(max);
    const top = ts[ts.length - 1];
    const y = (v) => T + (H - T - B) * (1 - v / top);
    const band = (W - L - R) / months.length;
    const bw = Math.min(24, band * 0.62);
    const maxI = months.findIndex((m) => m.grams === max && max > 0);
    const every = months.length > 24 ? 6 : months.length > 12 ? 3 : 1;
    const grid = ts.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${tick(v)}</text>`).join("");
    const bars = months.map((m, i) => {
      const cx = L + band * i + band / 2;
      const x = cx - bw / 2;
      const h = y(0) - y(m.grams);
      const r = Math.min(4, h, bw / 2);
      const path = h > 0
        ? `M${x},${y(0)} V${y(m.grams) + r} Q${x},${y(m.grams)} ${x + r},${y(m.grams)} H${x + bw - r} Q${x + bw},${y(m.grams)} ${x + bw},${y(m.grams) + r} V${y(0)} Z`
        : "";
      const tip = `${weight(m.grams)}|${monthLabel(m.month, true)}${m.cost ? ` · ${euro(m.cost)}` : ""}${m.prints ? ` · ${m.prints} print${m.prints > 1 ? "s" : ""}` : ""}`;
      const label = i % every === 0 || i === months.length - 1
        ? `<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${monthLabel(m.month, m.month.endsWith("-01") || i === 0)}</text>` : "";
      const value = i === maxI ? `<text class="val" x="${cx}" y="${y(m.grams) - 5}" text-anchor="middle">${weight(m.grams)}</text>` : "";
      return `<g class="bar-g" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip.replace("|", ", "))}">
        <rect class="hit" x="${L + band * i}" y="${T}" width="${band}" height="${H - T - B}"/>
        ${path ? `<path class="bar" d="${path}"/>` : ""}${value}${label}</g>`;
    }).join("");
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Verbruik per maand in gram">${grid}
      <line class="base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>${bars}</svg>`;
  }

  materialBars(mats) {
    const max = Math.max(1, ...mats.map((m) => m.grams));
    return `<ul class="hbars">${mats.map((m) => `<li title="${esc(m.material)}: ${weight(m.grams)}${m.cost ? ` · ${euro(m.cost)}` : ""}">
      <span class="hb-label">${esc(m.material)}</span>
      <span class="hb-track"><span class="hb-bar" style="--p:${Math.max(0.005, m.grams / max).toFixed(4)}"></span><span class="hb-val">${weight(m.grams)}</span></span>
    </li>`).join("")}</ul>`;
  }

  wireTips(body) {
    const wrap = body.querySelector(".chart-wrap");
    if (!wrap) return;
    const tip = wrap.querySelector(".chart-tip");
    const show = (g) => {
      const [val, rest] = g.dataset.tip.split("|");
      tip.innerHTML = "";
      const s = document.createElement("strong"); s.textContent = val;
      const r = document.createElement("span"); r.textContent = rest;
      tip.append(s, r);
      tip.hidden = false;
      const box = wrap.getBoundingClientRect();
      const b = g.querySelector(".hit").getBoundingClientRect();
      const left = Math.min(Math.max(b.left - box.left + b.width / 2, 70), box.width - 70);
      tip.style.left = `${left}px`;
      wrap.querySelectorAll(".bar-g.on").forEach((x) => x.classList.remove("on"));
      g.classList.add("on");
    };
    const hide = () => { tip.hidden = true; wrap.querySelectorAll(".bar-g.on").forEach((x) => x.classList.remove("on")); };
    wrap.querySelectorAll(".bar-g").forEach((g) => {
      g.addEventListener("pointerenter", () => show(g));
      g.addEventListener("focus", () => show(g));
      g.addEventListener("blur", hide);
    });
    wrap.addEventListener("pointerleave", hide);
  }
}
