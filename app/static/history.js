// Geschiedenis: per filament (knop op de kaart) of alles (Import/export → Logboek).
// Wijzigingen aan kalibratiewaarden kunnen worden teruggezet.
import { icon } from "./icons.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LABELS = {
  id: "ID", brand: "merk", material: "materiaal", color_name: "kleurnaam", color_hex: "kleur", extra_colors: "extra kleuren",
  finish: "afwerking", slicer_profile: "slicerprofiel", nozzle_temp_first: "nozzle 1e laag", nozzle_temp: "nozzle",
  bed_temp: "bed", flow_ratio: "flow ratio", pressure_advance: "pressure advance", retraction_length: "retractielengte",
  retraction_speed: "retractiesnelheid", max_volumetric_speed: "max volumetric speed", dry_temp: "droogtemperatuur",
  dry_hours: "droogduur", calibrated_at: "gekalibreerd op", notes: "notities", archived: "gearchiveerd", nieuw: "nieuw",
};
const show = (k, v) => {
  if (v === null || v === undefined || v === "") return "—";
  if (k === "archived") return v ? "ja" : "nee";
  if (typeof v === "number") return v.toLocaleString("nl-NL", { maximumFractionDigits: 4 });
  return String(v);
};
function when(iso) {
  const d = new Date(iso);
  return d.toLocaleString("nl-NL", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric", hour: "2-digit", minute: "2-digit" });
}

export class History {
  constructor({ api, toast, onRestored, onOpen }) {
    this.api = api;
    this.toast = toast;
    this.onRestored = onRestored;  // (filament) → kaart verversen
    this.onOpen = onOpen;          // (id) → filament kiezen (vanuit het logboek)
    this.dialog = document.getElementById("history");
    this.dialog.addEventListener("click", (e) => { if (e.target === this.dialog) this.dialog.close(); });
  }

  entry(e, { global }) {
    const keys = Object.keys({ ...e.before, ...e.after }).filter((k) => !k.startsWith("_") && k !== "nieuw");
    const note = e.after?.nieuw ? `<p class="hist-note">Nieuw filament uit een import.</p>` : "";
    const rows = keys.map((k) => `<tr><th>${esc(LABELS[k] || k)}</th><td class="old">${esc(show(k, e.before[k]))}</td>
      <td class="arrow">→</td><td>${esc(show(k, e.after[k]))}</td></tr>`).join("");
    const title = global
      ? (e.filament_id ? `<button type="button" class="link" data-open="${esc(e.filament_id)}">${esc(e.label)}</button>` : `<span>${esc(e.label)}</span>`)
      : "";
    return `<li class="hist k-${esc(e.kind)}">
      <div class="hist-head">
        ${title}
        <span class="badge">${esc(e.kind_label)}${e.nozzle ? ` · ${esc(e.nozzle)}` : ""}</span>
        <span class="hist-meta">${esc(when(e.created_at))}${e.user ? ` · ${esc(e.user)}` : ""}</span>
        ${e.calibration && e.filament_id ? `<button type="button" class="btn small ghost" data-restore="${e.id}" title="Kalibratiewaarden terugzetten naar vóór deze wijziging">${icon("undo-2")}Terugzetten</button>` : ""}
      </div>
      ${rows ? `<table class="hist-diff">${rows}</table>` : ""}${note}
    </li>`;
  }

  async open(f = null) {
    const global = !f;
    this.dialog.innerHTML = `
      <div class="editor">
        <header class="editor-head">
          <h2>${global ? "Logboek" : `Geschiedenis ${esc(f.id)}`}</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <p class="hint-text">${global ? "Alle wijzigingen aan filamenten, nieuwste eerst." : "Wijzigingen aan dit filament, nieuwste eerst. <em>Terugzetten</em> zet alleen kalibratiewaarden terug."}</p>
          <ol class="hist-list"><li class="hint-text">Laden…</li></ol>
          <div class="hist-more" hidden><button type="button" class="btn small" data-act="more">Oudere wijzigingen</button></div>
        </div>
      </div>`;
    const list = this.dialog.querySelector(".hist-list");
    const more = this.dialog.querySelector(".hist-more");
    let last = null;
    const loadPage = async () => {
      const url = global ? `/api/history?limit=100${last ? `&before_id=${last}` : ""}` : `/api/filaments/${encodeURIComponent(f.id)}/history`;
      let items;
      try { items = await this.api(url); } catch (e) { list.innerHTML = `<li class="hint-text">${esc(e.message)}</li>`; return; }
      if (!last) list.innerHTML = "";
      if (!items.length && !last) list.innerHTML = `<li class="hint-text">Nog geen wijzigingen vastgelegd.</li>`;
      list.insertAdjacentHTML("beforeend", items.map((e) => this.entry(e, { global })).join(""));
      last = items.length ? items[items.length - 1].id : last;
      more.hidden = !global || items.length < 100;
    };
    this.dialog.querySelector(".editor").onclick = async (e) => {
      if (e.target.closest('[data-act="close"]')) return this.dialog.close();
      if (e.target.closest('[data-act="more"]')) return loadPage();
      const open = e.target.closest("[data-open]");
      if (open) { this.dialog.close(); return this.onOpen(open.dataset.open); }
      const r = e.target.closest("[data-restore]");
      if (r) {
        if (!confirm("Kalibratiewaarden terugzetten naar vóór deze wijziging?")) return;
        try {
          const saved = await this.api(`/api/history/${r.dataset.restore}/restore`, { method: "POST" });
          this.toast("Kalibratie teruggezet");
          this.onRestored(saved);
          last = null;
          loadPage();
        } catch (err) { this.toast(err.message); }
      }
    };
    if (!this.dialog.open) this.dialog.showModal();
    loadPage();
  }
}
