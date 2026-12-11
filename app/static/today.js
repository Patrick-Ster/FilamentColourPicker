// "Vandaag": één scherm met wat nu aandacht vraagt. Bron: /api/today.
//   • kerncijfers van vandaag (prints, gram, kosten) in de tijdzone van dit toestel;
//   • wat er in de printer zit;
//   • spools die moeten drogen (met knop Gedroogd);
//   • filamenten die bijna op of op zijn;
//   • het verbruik van de laatste 48 uur.
// Tik op een regel → dat filament in het wiel en de kaart open.
import { icon } from "./icons.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("nl-NL");
const grams = (g) => `${nf.format(Math.round(g))} g`;
const euro = (n) => `€ ${new Intl.NumberFormat("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
const SOURCE = { print: "print", manual: "handmatig", weigh: "gewogen" };
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

export function when(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (dayKey(d) === dayKey(now)) return `vandaag ${time}`;
  if (dayKey(d) === dayKey(y)) return `gisteren ${time}`;
  return d.toLocaleDateString("nl-NL", { day: "numeric", month: "short" }) + ` ${time}`;
}

// Kerncijfers van vandaag (lokale tijd) uit de recente regels.
export function totals(recent, now = new Date()) {
  const today = recent.filter((u) => dayKey(new Date(u.created_at)) === dayKey(now));
  const costs = today.filter((u) => u.cost != null);
  return {
    prints: today.filter((u) => u.source === "print").length,
    grams: today.reduce((a, u) => a + u.grams, 0),
    cost: costs.length ? costs.reduce((a, u) => a + u.cost, 0) : null,
  };
}

export class Today {
  constructor({ api, toast, onOpen, onChanged }) {
    this.api = api;
    this.toast = toast;
    this.onOpen = onOpen;       // (filamentId) → selecteren en kaart tonen
    this.onChanged = onChanged; // na Gedroogd: wiel en kaart verversen
    this.dialog = document.getElementById("today");
    this.dialog.addEventListener("click", (e) => this.click(e));
  }

  get isOpen() { return this.dialog.open; }

  async open() {
    this.dialog.innerHTML = `
      <div class="editor today">
        <header class="editor-head">
          <h2>Vandaag</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body today-body" aria-live="polite"><p class="hint-text">Laden…</p></div>
      </div>`;
    if (!this.dialog.open) this.dialog.showModal();
    await this.load();
  }

  async refresh() { if (this.isOpen) await this.load(); }

  async load() {
    const body = this.dialog.querySelector(".today-body");
    try {
      this.data = await this.api("/api/today");
    } catch (e) {
      body.innerHTML = `<p class="hint-text">Laden mislukt: ${esc(e.message)}</p>`;
      return;
    }
    body.innerHTML = this.render(this.data);
  }

  row(id, color, main, sub, end = "", extra = "") {
    return `<li class="today-row">
      <button type="button" class="today-open" data-open="${esc(id)}">
        <span class="swatch" style="background:${esc(color || "#999")}"></span>
        <span class="today-main"><span class="today-name"><code>${esc(id)}</code> ${esc(main)}</span>${sub ? `<small>${sub}</small>` : ""}</span>
        ${end ? `<span class="today-end">${end}</span>` : ""}
      </button>${extra}
    </li>`;
  }

  section(title, ic, rows, empty) {
    return `<section class="today-sec">
      <h3>${icon(ic)}${title}${rows.length ? ` <span class="today-count">${rows.length}</span>` : ""}</h3>
      ${rows.length ? `<ul class="today-list">${rows.join("")}</ul>` : `<p class="hint-text">${empty}</p>`}
    </section>`;
  }

  render({ printers, low, drying, recent }) {
    const t = totals(recent);
    const tiles = `<div class="stock-summary today-tiles">
      <div><span>Prints vandaag</span><strong>${nf.format(t.prints)}</strong></div>
      <div><span>Verbruikt vandaag</span><strong>${grams(t.grams)}</strong></div>
      <div><span>Kosten vandaag</span><strong>${t.cost != null ? euro(t.cost) : "—"}</strong></div>
    </div>`;
    const inPrinter = printers.flatMap((p) => p.spools.map((s) => this.row(
      s.filament_id, s.color_hex, s.name,
      `${esc(p.printer)}${s.slot ? ` · slot ${s.slot}` : ""} · spool #${s.spool_id}`,
      grams(s.remaining),
    )));
    const dry = drying.map((d) => this.row(
      d.filament_id, d.color_hex, d.name,
      `spool #${d.spool.id} · ${d.spool.dry.days} dagen open, termijn ${d.spool.dry.limit}${d.dry_temp ? ` · ${d.dry_temp} °C${d.dry_hours ? `, ${String(d.dry_hours).replace(".", ",")} uur` : ""}` : ""}`,
      "",
      `<button type="button" class="btn small warn-btn" data-dried="${d.spool.id}">${icon("wind")}Gedroogd</button>`,
    ));
    const short = low.map((f) => this.row(
      f.filament_id, f.color_hex, f.name,
      f.state === "empty" ? "op" : `${f.spools} spool${f.spools === 1 ? "" : "s"}`,
      f.state === "empty" ? `<span class="badge warn">op</span>` : grams(f.remaining),
    ));
    const used = recent.slice(0, 12).map((u) => this.row(
      u.filament_id, u.color_hex, u.name,
      `${when(u.created_at)} · ${SOURCE[u.source] || u.source}${u.job ? ` · ${esc(u.job)}` : ""}`,
      `−${grams(u.grams)}${u.cost != null ? `<small>${euro(u.cost)}</small>` : ""}`,
    ));
    return tiles +
      this.section("In de printer", "printer", inPrinter, "Geen spool in een printer. Zet er een in via de spool: ⋯ → In printer zetten.") +
      this.section("Moet drogen", "droplets", dry, "Geen open spools over hun droogtermijn.") +
      this.section("Bijna op of op", "package", short, "Niets bijna op.") +
      this.section("Laatste verbruik", "history", used, "Geen verbruik in de laatste 48 uur.");
  }

  async click(e) {
    if (e.target === this.dialog || e.target.closest('[data-act="close"]')) { this.dialog.close(); return; }
    const dried = e.target.closest("[data-dried]");
    if (dried) {
      dried.disabled = true;
      try {
        await this.api(`/api/spools/${dried.dataset.dried}/dried`, { method: "POST" });
        this.toast("Gedroogd: teller staat weer op 0");
        await this.onChanged?.();
        await this.load();
      } catch (err) {
        dried.disabled = false;
        this.toast(err.message);
      }
      return;
    }
    const id = e.target.closest("[data-open]")?.dataset.open;
    if (id) { this.dialog.close(); this.onOpen(id); }
  }
}
