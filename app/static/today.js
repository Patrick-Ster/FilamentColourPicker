// "Vandaag": één scherm met wat nu aandacht vraagt. Bron: /api/today.
//   • kerncijfers van vandaag (prints, gram, kosten) in de tijdzone van dit toestel;
//   • wat er in de printer zit;
//   • spools die moeten drogen (met knop Gedroogd);
//   • filamenten die bijna op of op zijn;
//   • het verbruik van de laatste 48 uur.
// Tik op een regel → dat filament in het wiel en de kaart open.
import { icon } from "./icons.js";
import { leftText } from "./stock.js";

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
    // Eén print met meerdere filamenten geeft meerdere regels: tel per printnaam en minuut.
    prints: new Set(today.filter((u) => u.source === "print").map((u) => `${u.job ?? u.id}|${u.created_at.slice(0, 16)}`)).size,
    grams: today.reduce((a, u) => a + u.grams, 0),
    cost: costs.length ? costs.reduce((a, u) => a + u.cost, 0) : null,
  };
}

export function duration(s) {
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} u${m % 60 ? ` ${m % 60} min` : ""}`;
}

// Melding na afronden: wat is afgeboekt en wat niet.
export function finishText({ job, used, missing }) {
  if (job.status === "cancelled") return `${job.name}: afgebroken, niets afgeboekt`;
  const parts = used.map((u) => `−${grams(u.grams)} ${u.filament_id}${u.short ? ` (${grams(u.short)} tekort)` : ""}`);
  const miss = missing.length ? ` · niet afgeboekt: ${missing.map((m) => `${m.filament_id || m.profile || "?"} ${grams(m.grams)} (${m.reason})`).join(", ")}` : "";
  return `Print ${job.name}: ${parts.join(", ") || "niets afgeboekt"}${miss}`;
}

export class Today {
  constructor({ api, toast, onOpen, onChanged, filaments, onPrintFile, onShopping }) {
    this.onPrintFile = onPrintFile; // knop "Print uit bestand" (G-code/3MF)
    this.onShopping = onShopping;   // knop "Bestellijst" onder Bijna op
    this.api = api;
    this.filaments = filaments || (() => []); // voor het kiezen bij een profiel zonder sample-ID
    this.toast = toast;
    this.onOpen = onOpen;       // (filamentId) → selecteren en kaart tonen
    this.onChanged = onChanged; // na Gedroogd: wiel en kaart verversen
    this.dialog = document.getElementById("today");
    this.dialog.addEventListener("click", (e) => this.click(e));
    this.dialog.addEventListener("change", (e) => this.change(e));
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

  // ---------- prints uit de slicer ----------
  jobCard(j) {
    const opts = this.filaments().map((f) => `<option value="${esc(f.id)}">${esc(f.id)} ${esc(f.brand)} ${esc(f.material)} ${esc(f.color_name)}</option>`).join("");
    const fil = j.filaments.map((f) => `<li>
        <span class="swatch" style="background:${esc(f.color_hex || "transparent")}"></span>
        ${f.name
          ? `<span class="job-fname"><code>${esc(f.filament_id)}</code> ${esc(f.name)}</span>`
          : `<label class="job-pick"><span>${esc(f.profile || `Filament ${f.idx + 1}`)}</span>
              <select data-slot="${f.idx}" aria-label="Filament voor ${esc(f.profile || `slot ${f.idx + 1}`)}"><option value="">Kies filament…</option>${opts}</select></label>`}
        <span class="today-end">${grams(f.grams)}</span>
      </li>`).join("");
    const meta = [
      j.printer && esc(j.printer),
      j.est_seconds && `~${duration(j.est_seconds)}`,
      grams(j.grams),
      `${j.source === "manual" ? "gepland" : "gesliced"} ${when(j.created_at)}`,
      j.slicer && esc(j.slicer),
    ].filter(Boolean).join(" · ");
    return `<li class="job" data-job="${j.id}">
      <div class="job-head">
        <strong class="job-name">${esc(j.name)}</strong>
        <span class="badge ${j.status === "printing" ? "job-printing" : ""}">${j.status === "printing" ? "bezig" : "gepland"}</span>
      </div>
      <small class="job-meta">${meta}</small>
      <ul class="job-fil">${fil}</ul>
      ${j.unmatched ? `<p class="job-warn">${icon("info")}Kies het filament bij profielen zonder sample-ID (F###), anders wordt dat deel niet afgeboekt.</p>` : ""}
      <div class="job-actions">
        <button type="button" class="btn small primary" data-job-act="finish">${icon("check")}Klaar</button>
        ${j.status === "planned" ? `<button type="button" class="btn small" data-job-act="start">${icon("printer")}Gestart</button>` : ""}
        <button type="button" class="btn small" data-job-act="partial" aria-expanded="false">Afgebroken…</button>
        <button type="button" class="btn small ghost icon-only" data-job-act="delete" aria-label="Print verwijderen" title="Verwijderen (niets afboeken)">${icon("trash-2")}</button>
      </div>
      <div class="job-partial" hidden>
        <label>Geprint <input type="number" name="pct" min="0" max="100" step="5" value="50" inputmode="numeric"> %</label>
        <button type="button" class="btn small primary" data-job-act="partial-ok">Afboeken</button>
        <span class="hint-text">0 % = niets afboeken</span>
      </div>
    </li>`;
  }

  async jobAction(li, act) {
    const id = li.dataset.job;
    if (act === "partial") {
      const box = li.querySelector(".job-partial");
      box.hidden = !box.hidden;
      li.querySelector('[data-job-act="partial"]').setAttribute("aria-expanded", String(!box.hidden));
      if (!box.hidden) box.querySelector("input").select();
      return;
    }
    li.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      if (act === "delete") {
        await this.api(`/api/jobs/${id}`, { method: "DELETE" });
        this.toast("Print verwijderd (niets afgeboekt)");
      } else if (act === "start") {
        await this.api(`/api/jobs/${id}/start`, { method: "POST" });
      } else if (act === "finish" || act === "partial-ok") {
        const pct = act === "finish" ? 100 : Math.max(0, Math.min(100, Number(li.querySelector('[name="pct"]').value) || 0));
        const res = await this.api(`/api/jobs/${id}/finish`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fraction: pct / 100 }),
        });
        this.toast(finishText(res));
        await this.onChanged?.();
      }
      await this.load();
    } catch (err) {
      li.querySelectorAll("button").forEach((b) => (b.disabled = false));
      this.toast(err.message);
    }
  }

  async change(e) {
    const sel = e.target.closest("select[data-slot]");
    if (!sel || !sel.value) return;
    const id = sel.closest("[data-job]").dataset.job;
    try {
      await this.api(`/api/jobs/${id}/filaments/${sel.dataset.slot}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filament_id: sel.value }),
      });
      await this.load();
    } catch (err) { this.toast(err.message); }
  }

  render({ printers, low, drying, recent, jobs = [], backup = null }) {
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
      f.state === "empty" ? "op" : `${f.spools} spool${f.spools === 1 ? "" : "s"}${f.days_left != null ? ` · ${leftText(f.days_left)}` : ""}`,
      f.state === "empty" ? `<span class="badge warn">op</span>` : f.state === "soon" ? `${grams(f.remaining)}<small>binnenkort op</small>` : grams(f.remaining),
    ));
    const used = recent.slice(0, 12).map((u) => this.row(
      u.filament_id, u.color_hex, u.name,
      `${when(u.created_at)} · ${SOURCE[u.source] || u.source}${u.job ? ` · ${esc(u.job)}` : ""}`,
      `−${grams(u.grams)}${u.cost != null ? `<small>${euro(u.cost)}</small>` : ""}`,
    ));
    const prints = jobs.length ? `<section class="today-sec">
      <h3>${icon("printer")}Prints <span class="today-count">${jobs.length}</span></h3>
      <ul class="job-list">${jobs.map((j) => this.jobCard(j)).join("")}</ul>
    </section>` : "";
    const warn = backup ? `<p class="job-warn today-backup">${icon("info")}<span>${esc(backup)}. Zie <em>Import/export → Back-up</em>.</span></p>` : "";
    const fileBtn = this.onPrintFile ? `<div class="today-actions"><button type="button" class="btn small" data-act="printfile">${icon("upload")}Print uit bestand…</button>
      <span class="hint-text">G-code of gesliced 3MF: filament en gewicht komen bij Prints.</span></div>` : "";
    return warn + tiles + fileBtn + prints +
      this.section("In de printer", "printer", inPrinter, "Geen spool in een printer. Zet er een in via de spool: ⋯ → In printer zetten.") +
      this.section("Moet drogen", "droplets", dry, "Geen open spools over hun droogtermijn.") +
      this.section("Bijna op of op", "package", short, "Niets bijna op, en bij het huidige verbruik ook niet binnen twee weken.") +
      (short.length && this.onShopping ? `<div class="today-actions"><button type="button" class="btn small" data-act="shopping">${icon("shopping-cart")}Bestellijst</button>
        <span class="hint-text">Met de vorige winkel en prijs; afvinken wat besteld is.</span></div>` : "") +
      this.section("Laatste verbruik", "history", used, "Geen verbruik in de laatste 48 uur.");
  }

  async click(e) {
    if (e.target === this.dialog || e.target.closest('[data-act="close"]')) { this.dialog.close(); return; }
    if (e.target.closest('[data-act="printfile"]')) { this.onPrintFile?.(); return; }
    if (e.target.closest('[data-act="shopping"]')) { this.dialog.close(); this.onShopping?.(); return; }
    const jb = e.target.closest("[data-job-act]");
    if (jb) { await this.jobAction(jb.closest("[data-job]"), jb.dataset.jobAct); return; }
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
