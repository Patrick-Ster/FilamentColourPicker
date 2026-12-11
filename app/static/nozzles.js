// Kalibratie per nozzle. De waarden op het filament gelden voor de standaardnozzle (meestal 0.4);
// een variant ("0.6") bevat alleen wat daarvoor anders is. De gekozen nozzle geldt voor alle
// filamenten en wordt per browser onthouden (een pc bij de printer met 0.6 houdt 0.6 vast).
import { icon } from "./icons.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const VARIANT_FIELDS = {
  nozzle_temp_first: { label: "Nozzle 1e laag", unit: "°C", int: true },
  nozzle_temp: { label: "Nozzle overig", unit: "°C", int: true },
  bed_temp: { label: "Bed", unit: "°C", int: true },
  flow_ratio: { label: "Flow ratio", unit: "" },
  pressure_advance: { label: "Pressure advance", unit: "" },
  retraction_length: { label: "Retractielengte", unit: "mm" },
  retraction_speed: { label: "Retractiesnelheid", unit: "mm/s" },
  max_volumetric_speed: { label: "Max volumetric speed", unit: "mm³/s" },
};
const KEY = "nozzle";

export function normalizeNozzle(raw) {
  let s = String(raw ?? "").trim().replace(/\s+/g, " ").replace(",", ".").replace(/\s*mm$/i, "");
  if (!s || s.length > 20 || !/^[0-9A-Za-z .+-]+$/.test(s)) return null;
  const m = /^(\d+(?:\.\d+)?)(.*)$/.exec(s);
  if (m) {
    let num = String(Number(m[1]));
    if (!num.includes(".")) num += ".0";
    s = num + m[2].toUpperCase();
  }
  return s;
}

export class Nozzles {
  constructor({ api, toast, onChanged }) {
    this.api = api;
    this.toast = toast;
    this.onChanged = onChanged;   // (filament) → app werkt state bij en toont de kaart opnieuw
    this.base = "0.4";
    this.dialog = document.getElementById("variant");
    this.dialog.addEventListener("click", (e) => { if (e.target === this.dialog) this.dialog.close(); });
  }

  setBase(base) { if (base) this.base = base; }
  active() { return normalizeNozzle(localStorage.getItem(KEY)) || this.base; }
  setActive(n) {
    if (!n || n === this.base) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, n);
  }
  isBase(n = this.active()) { return n === this.base; }

  // Waarden die voor de gekozen nozzle gelden; `own` = velden met een eigen waarde voor die nozzle.
  values(f) {
    const n = this.active();
    const v = (!this.isBase(n) && f.variants?.[n]) || null;
    return { values: v ? { ...f, ...v } : f, own: v ? Object.keys(v) : [], nozzle: n, hasVariant: Boolean(v) };
  }

  // Rij met nozzle-chips boven de tegels.
  row(f) {
    const n = this.active();
    const names = [this.base, ...Object.keys(f.variants || {}).filter((x) => x !== this.base)];
    if (!names.includes(n)) names.push(n);
    const chip = (x) => {
      const missing = x !== this.base && !f.variants?.[x];
      return `<button type="button" class="nz-chip${x === n ? " active" : ""}${missing ? " missing" : ""}" data-nz="${esc(x)}"
        aria-pressed="${x === n}" title="${x === this.base ? "Standaardnozzle: de waarden van het filament zelf" : missing ? "Nog geen eigen waarden: standaardwaarden" : `Eigen waarden voor ${x}`}">${esc(x)}${x === this.base ? "" : ""}</button>`;
    };
    const editLabel = this.isBase(n) ? "" : (f.variants?.[n] ? `Waarden ${esc(n)} wijzigen` : `Waarden voor ${esc(n)} invullen`);
    return `<div class="nozzle-row" role="group" aria-label="Nozzle">
      <span class="nz-label">${icon("crosshair")}Nozzle</span>
      ${names.map(chip).join("")}
      <button type="button" class="nz-chip add" data-nz-act="add" title="Andere nozzle toevoegen" aria-label="Nozzle toevoegen">${icon("plus")}</button>
      ${editLabel ? `<button type="button" class="btn small ghost nz-edit" data-nz-act="edit">${icon("pencil")}${editLabel}</button>` : ""}
    </div>`;
  }

  // Uitleg onder de tegels, alleen bij een andere dan de standaardnozzle.
  note(f) {
    const { nozzle, own, hasVariant } = this.values(f);
    if (this.isBase(nozzle)) return "";
    if (!hasVariant) return `<p class="nz-note">${icon("info")}Geen eigen waarden voor nozzle ${esc(nozzle)}: dit zijn de waarden van ${esc(this.base)}.</p>`;
    const labels = own.filter((k) => VARIANT_FIELDS[k]).map((k) => VARIANT_FIELDS[k].label.toLowerCase());
    return `<p class="nz-note">${icon("info")}Nozzle ${esc(nozzle)}: eigen ${labels.join(", ") || "notities"}; de rest van ${esc(this.base)}.</p>`;
  }

  bind(el, f, rerender) {
    el.querySelector(".nozzle-row")?.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-nz]");
      if (chip) { this.setActive(chip.dataset.nz); rerender(); return; }
      const act = e.target.closest("[data-nz-act]")?.dataset.nzAct;
      if (act === "add") this.openEdit(f, null);
      if (act === "edit") this.openEdit(f, this.active());
    });
  }

  openEdit(f, nozzle) {
    const v = (nozzle && f.variants?.[nozzle]) || {};
    const field = (k, d) => `<label class="field"><span>${d.label}${d.unit ? ` <span class="unit">(${d.unit})</span>` : ""}</span>
      <input name="${k}" type="text" inputmode="decimal" autocomplete="off" value="${v[k] ?? ""}" placeholder="${f[k] ?? "—"}">
      <span class="err" data-for="${k}"></span></label>`;
    this.dialog.innerHTML = `
      <form class="editor variant-form" novalidate>
        <header class="editor-head">
          <h2>${nozzle ? `${esc(f.id)} · nozzle ${esc(nozzle)}` : `${esc(f.id)} · andere nozzle`}</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <p class="hint-text">Vul alleen in wat voor deze nozzle anders is. Leeg = zelfde als ${esc(this.base)}
            (grijs voorbeeld).</p>
          ${nozzle ? "" : `<label class="field"><span>Nozzle</span><input name="nozzle" autocomplete="off" placeholder="bv. 0.6 of 0.4 HF">
            <span class="err" data-for="nozzle"></span></label>`}
          <div class="grid">${Object.entries(VARIANT_FIELDS).map(([k, d]) => field(k, d)).join("")}</div>
          <div class="grid">
            <label class="field"><span>Gekalibreerd op</span><input name="calibrated_at" type="date" value="${esc(v.calibrated_at || "")}"></label>
            <label class="field"><span>Notitie</span><input name="notes" autocomplete="off" value="${esc(v.notes || "")}"></label>
          </div>
          <p class="form-error" role="alert"></p>
        </div>
        <footer class="editor-foot">
          ${nozzle && f.variants?.[nozzle] ? `<button type="button" class="btn ghost danger" data-act="delete">${icon("trash-2")}Verwijderen</button><span class="push"></span>` : ""}
          <button type="button" class="btn" data-act="close">Annuleren</button>
          <button type="submit" class="btn primary">Opslaan</button>
        </footer>
      </form>`;
    const form = this.dialog.querySelector("form");
    form.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") this.dialog.close();
      if (act === "delete") {
        if (!confirm(`Eigen waarden voor nozzle ${nozzle} verwijderen?`)) return;
        try {
          const saved = await this.api(`/api/filaments/${encodeURIComponent(f.id)}/variants/${encodeURIComponent(nozzle)}`, { method: "DELETE" });
          this.dialog.close();
          this.toast(`Nozzle ${nozzle} verwijderd`);
          this.onChanged(saved);
        } catch (err) { form.querySelector(".form-error").textContent = err.message; }
      }
    });
    this.dialog.showModal();
    (form.elements.nozzle || form.elements.flow_ratio).focus();
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      form.querySelectorAll(".err").forEach((x) => { x.textContent = ""; });
      let target = nozzle;
      if (!target) {
        target = normalizeNozzle(form.elements.nozzle.value);
        const err = form.querySelector('.err[data-for="nozzle"]');
        if (!target) { err.textContent = "Bv. 0.6 of 0.4 HF"; return; }
        if (target === this.base) { err.textContent = `${this.base} is de standaard: pas het filament zelf aan`; return; }
      }
      const body = {};
      for (const k of [...Object.keys(VARIANT_FIELDS), "calibrated_at", "notes"]) {
        const raw = form.elements[k].value.trim();
        if (!raw) continue;
        if (VARIANT_FIELDS[k]) {
          const num = Number(raw.replace(",", "."));
          if (!Number.isFinite(num)) { form.querySelector(`.err[data-for="${k}"]`).textContent = "Geen getal"; return; }
          body[k] = num;
        } else body[k] = raw;
      }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const saved = await this.api(`/api/filaments/${encodeURIComponent(f.id)}/variants/${encodeURIComponent(target)}`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        this.setActive(target);
        this.dialog.close();
        this.toast(`Nozzle ${target} opgeslagen`);
        this.onChanged(saved);
      } catch (err) {
        form.querySelector(".form-error").textContent = err.message;
      } finally { btn.disabled = false; }
    });
  }
}
