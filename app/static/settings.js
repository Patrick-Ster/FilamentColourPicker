import { icon } from "./icons.js";
import { LANGS, lang, setLang } from "./i18n.js";
// Instellingen (Meer → Instellingen): waarden die eerst alleen via omgevingsvariabelen konden.
// GET/PUT /api/settings. Een veld dat gelijk is aan de standaard gaat als null mee, zodat de server
// het terugzet en een latere andere standaard (nieuwe versie, andere omgevingsvariabele) doorwerkt.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const SCALAR = ["low_stock", "default_nozzle", "backup_keep", "backup_hour", "public_url"];

export class SettingsView {
  constructor({ toast, onSaved, onTour }) {
    this.toast = toast;
    this.onSaved = onSaved;
    this.onTour = onTour;
    this.dialog = document.getElementById("settings");
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) return this.dialog.close();
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") this.dialog.close();
      else if (act === "dry-add") this.addDry();
      else if (act === "dry-del") e.target.closest(".dry-row").remove();
      else if (act === "reset") this.reset();
      else if (act === "tour") { this.dialog.close(); this.onTour?.(); }
      else if (act === "bf-choose") window.FilamentAndroid?.chooseBackupFolder?.();
      else if (act === "bf-sync") { window.FilamentAndroid?.syncBackupFolder?.(); this.folderBusy = true; this.updateFolder(); }
      else if (act === "bf-clear") window.FilamentAndroid?.clearBackupFolder?.();
      else if (act === "ai-remove") this.removeKey();
    });
    this.dialog.addEventListener("submit", (e) => { e.preventDefault(); this.save(); });
    // Android (telefoon-modus) meldt een gekozen map en elke kopieerronde.
    window.__backupFolder = (st) => { this.folder = st; this.folderBusy = false; this.updateFolder(); };
  }

  // ---- back-up naar map (alleen Android-app zonder server) ----
  folderStatus() {
    try { return this.folder ?? JSON.parse(window.FilamentAndroid?.backupFolder?.() || "null"); } catch { return null; }
  }

  folderHtml() {
    const st = this.folderStatus() || {};
    const when = st.last ? new Date(st.last).toLocaleString(lang() === "en" ? "en-GB" : "nl-NL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
    const state = !st.folder ? "Nog geen map gekozen."
      : this.folderBusy ? `Map: ${esc(st.folder)} · bezig met kopiëren…`
      : `Map: ${esc(st.folder)}${when ? ` · laatst gekopieerd ${esc(when)}` : ""}`;
    return `
      <p class="field-title">Ook naar een map kopiëren</p>
      <p class="hint-text">Bijvoorbeeld een map die Google Drive, Nextcloud of Syncthing bijhoudt, of een SD-kaart. Nieuwe back-ups gaan er vanzelf heen (elk kwartier); opgeruimde automatische back-ups verdwijnen er ook.</p>
      <p class="bf-state">${state}</p>
      ${st.error ? `<p class="form-error">${esc(st.error)}</p>` : ""}
      <div class="bf-actions">
        <button type="button" class="btn small" data-act="bf-choose">${icon("download")}${st.folder ? "Andere map…" : "Map kiezen…"}</button>
        ${st.folder ? `<button type="button" class="btn small" data-act="bf-sync"${this.folderBusy ? " disabled" : ""}>${icon("refresh-cw")}Nu kopiëren</button>
          <button type="button" class="btn small ghost" data-act="bf-clear">Stoppen</button>` : ""}
      </div>`;
  }

  updateFolder() {
    const box = this.dialog.querySelector(".backup-folder");
    if (box) box.innerHTML = this.folderHtml();
  }

  async open() {
    this.dialog.innerHTML = `<div class="editor"><div class="editor-body"><p class="hint-text">Laden…</p></div></div>`;
    this.dialog.showModal();
    try {
      const r = await fetch("/api/settings");
      if (!r.ok) throw new Error(r.statusText || `fout ${r.status}`);
      this.data = await r.json();
      this.ai = await fetch("/api/ai").then((x) => (x.ok ? x.json() : null)).catch(() => null);
    } catch (e) {
      this.dialog.innerHTML = `<div class="editor"><div class="editor-body"><p class="form-error">Instellingen niet te laden: ${esc(e.message)}</p></div>
        <footer class="editor-foot"><button type="button" class="btn" data-act="close">Sluiten</button></footer></div>`;
      return;
    }
    this.render();
  }

  render() {
    const v = this.data;
    const d = v.defaults;
    const std = (x, unit = "") => `<span class="hint-text">Standaard: ${x === null || x === undefined || x === "" ? "geen" : esc(x) + unit}</span>`;
    const field = (name, label, input, hint, cls = "") =>
      `<label class="field${cls}"><span>${label}</span>${input}${hint}<span class="err" data-err="${name}"></span></label>`;
    const num = (name, min, max) => `<input type="number" name="${name}" min="${min}" max="${max}" step="1" inputmode="numeric" value="${esc(v[name])}" required>`;
    const local = Boolean(window.FilamentLocal);
    this.dialog.innerHTML = `
      <form class="editor settings-form" novalidate>
        <header class="editor-head">
          <h2>Instellingen</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <fieldset>
            <legend>Weergave</legend>
            <div class="grid">
              ${field("lang", "Taal / Language",
                `<select name="lang" data-no-i18n>${LANGS.map(([k, l]) => `<option value="${k}"${k === lang() ? " selected" : ""}>${l}</option>`).join("")}</select>`,
                `<span class="hint-text">Alleen op dit apparaat.</span>`)}
              ${this.onTour ? `<div class="field"><span>Rondleiding</span><button type="button" class="btn" data-act="tour">${icon("info")}Rondleiding opnieuw</button></div>` : ""}
            </div>
          </fieldset>
          <fieldset>
            <legend>Voorraad</legend>
            <div class="grid">
              ${field("low_stock", 'Bijna op onder <span class="unit">(gram)</span>', num("low_stock", 0, 10000), std(d.low_stock, " g"))}
              ${field("default_nozzle", 'Standaardnozzle <span class="unit">(mm)</span>',
                `<input name="default_nozzle" list="settings-nozzles" autocomplete="off" value="${esc(v.default_nozzle)}" placeholder="0.4">
                 <datalist id="settings-nozzles"><option value="0.2"><option value="0.4"><option value="0.6"><option value="0.8"></datalist>`,
                std(d.default_nozzle))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Drogen</legend>
            <p class="hint-text">Na hoeveel dagen open een spool weer gedroogd moet worden. 0 = nooit. Een eigen materiaal toevoegen kan ook.</p>
            <div class="dry-table" role="group" aria-label="Droogtermijnen per materiaal">
              ${Object.entries(v.dry_days).map(([m, days]) => this.dryRow(m, days, m in d.dry_days ? d.dry_days[m] : null)).join("")}
            </div>
            <button type="button" class="btn small" data-act="dry-add">${icon("plus")}Materiaal toevoegen</button>
            <p class="err" data-err="dry_days"></p>
          </fieldset>
          <fieldset>
            <legend>Back-up</legend>
            <div class="grid">
              ${field("backup_keep", 'Automatische bewaren <span class="unit">(0 = uit)</span>', num("backup_keep", 0, 365), std(d.backup_keep))}
              ${field("backup_hour", 'Elke dag om <span class="unit">(uur, 0–23)</span>', num("backup_hour", 0, 23), std(d.backup_hour, ":00"))}
            </div>
            ${local ? `<p class="hint-text">In de app: de back-up gebeurt bij het verversen van de widget en melding, rond dit uur.</p>` : ""}
            ${local && window.FilamentAndroid?.backupFolder ? `<div class="backup-folder" aria-live="polite">${this.folderHtml()}</div>` : ""}
          </fieldset>
          <fieldset>
            <legend>Printer</legend>
            <p class="hint-text">Voor het printadvies: materialen die je printer niet haalt vallen af. De waarden staan in de specificaties van je printer (nozzle- en bedtemperatuur, behuizing).</p>
            <div class="grid">
              ${field("printer_name", "Naam <span class=\"unit\">(optioneel)</span>",
                `<input name="printer_name" maxlength="60" autocomplete="off" value="${esc(v.printer?.name || "")}" placeholder="bv. Anycubic Kobra 3">`, "")}
              ${field("printer_max_nozzle", 'Max. nozzle <span class="unit">(°C)</span>', `<input type="number" name="printer_max_nozzle" min="180" max="500" step="5" inputmode="numeric" value="${esc(v.printer?.max_nozzle ?? 260)}" required>`, std(d.printer?.max_nozzle ?? 260, " °C"))}
              ${field("printer_max_bed", 'Max. bed <span class="unit">(°C)</span>', `<input type="number" name="printer_max_bed" min="0" max="150" step="5" inputmode="numeric" value="${esc(v.printer?.max_bed ?? 100)}" required>`, std(d.printer?.max_bed ?? 100, " °C"))}
            </div>
            <label class="check"><input type="checkbox" name="printer_enclosed"${v.printer?.enclosed ? " checked" : ""}> Gesloten behuizing (nodig voor ABS, ASA, PC en nylon zonder kromtrekken)</label>
            <p class="err" data-err="printer"></p>
          </fieldset>
          ${this.ai && !this.ai.local ? `<fieldset>
            <legend>AI-advies</legend>
            <p class="hint-text">Optioneel: vrije vragen in het printadvies ("plantenbak voor op het balkon, past bij grijze tegels") beantwoordt Claude van Anthropic met je voorraad en printer. Daarvoor is een eigen API-sleutel nodig (console.anthropic.com → API keys); een vraag kost enkele centen. De sleutel blijft op de server en gaat niet mee in back-ups of exports.</p>
            <p class="ai-state">${this.ai.source === "app" ? "Sleutel ingesteld." : this.ai.source === "env" ? "Sleutel ingesteld via de omgevingsvariabele ANTHROPIC_API_KEY." : "Nog geen sleutel ingesteld."}</p>
            <div class="grid">
              ${field("ai_key", this.ai.source === "app" ? "Andere sleutel" : "API-sleutel",
                `<input name="ai_key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-…">`, "")}
              ${this.ai.source === "app" ? `<div class="field"><span>&nbsp;</span><button type="button" class="btn ghost" data-act="ai-remove">${icon("trash-2")}Sleutel verwijderen</button></div>` : ""}
            </div>
          </fieldset>` : ""}
          <fieldset>
            <legend>QR-labels</legend>
            ${field("public_url", "Adres in de QR-code",
              `<input name="public_url" type="url" inputmode="url" autocomplete="off" spellcheck="false" value="${esc(v.public_url || "")}" placeholder="https://filament.voorbeeld.nl">`,
              `<span class="hint-text">Leeg: ${local ? "de QR-code bevat alleen het ID (F012); de app opent dat filament" : "het adres waarmee je deze pagina nu opent"}.${d.public_url ? ` Standaard: ${esc(d.public_url)}` : ""}</span>`)}
          </fieldset>
          <p class="form-error" role="alert"></p>
        </div>
        <footer class="editor-foot">
          ${v.changed.length ? `<button type="button" class="btn ghost" data-act="reset">${icon("undo-2")}Alles naar standaard</button><span class="spacer"></span>` : ""}
          <button type="button" class="btn" data-act="close">Annuleren</button>
          <button type="submit" class="btn primary">${icon("check")}Opslaan</button>
        </footer>
      </form>`;
  }

  dryRow(material, days, base) {
    const custom = base === null;
    return `<div class="dry-row${custom ? " custom" : ""}">
      ${custom
        ? `<input name="dry-mat" value="${esc(material)}" maxlength="20" aria-label="Materiaal" placeholder="bv. PA-CF" autocapitalize="characters">`
        : `<span class="dry-mat" data-mat="${esc(material)}">${esc(material)}</span>`}
      <input type="number" name="dry-days" min="0" max="3650" step="1" inputmode="numeric" value="${esc(days)}" aria-label="Dagen voor ${esc(material || "nieuw materiaal")}" required>
      <span class="unit">dagen${!custom && base !== days ? ` <span class="hint-text">(standaard ${esc(base)})</span>` : ""}</span>
      ${custom ? `<button type="button" class="btn small ghost icon-only" data-act="dry-del" aria-label="Materiaal verwijderen" title="Verwijderen">${icon("trash-2")}</button>` : "<span></span>"}
    </div>`;
  }

  addDry() {
    const table = this.dialog.querySelector(".dry-table");
    table.insertAdjacentHTML("beforeend", this.dryRow("", 30, null));
    table.lastElementChild.querySelector("input").focus();
  }

  collect() {
    const f = this.dialog.querySelector("form");
    const d = this.data.defaults;
    const out = {};
    for (const k of SCALAR) {
      const raw = f.elements[k].value.trim();
      let val = raw;
      if (["low_stock", "backup_keep", "backup_hour"].includes(k)) val = raw === "" ? null : Number(raw);
      else if (raw === "") val = null;
      out[k] = val === d[k] ? null : val;
    }
    const dry = {};
    for (const row of this.dialog.querySelectorAll(".dry-row")) {
      const name = (row.querySelector(".dry-mat")?.dataset.mat ?? row.querySelector('[name="dry-mat"]').value).trim().toUpperCase();
      const days = row.querySelector('[name="dry-days"]').value.trim();
      if (!name && !days) continue;
      dry[name] = days === "" ? null : Number(days);
    }
    out.dry_days = dry;
    const printer = {
      name: f.elements.printer_name.value.trim() || null,
      enclosed: f.elements.printer_enclosed.checked,
      max_nozzle: Number(f.elements.printer_max_nozzle.value),
      max_bed: Number(f.elements.printer_max_bed.value),
    };
    const dp = d.printer || {};
    const same = ["name", "enclosed", "max_nozzle", "max_bed"].every((k) => (printer[k] ?? null) === (dp[k] ?? null));
    out.printer = same ? null : printer;
    return out;
  }

  showErrors(detail) {
    const f = this.dialog.querySelector("form");
    f.querySelectorAll(".err").forEach((e) => { e.textContent = ""; });
    f.querySelectorAll("[aria-invalid]").forEach((e) => e.removeAttribute("aria-invalid"));
    const general = f.querySelector(".form-error");
    general.textContent = "";
    if (typeof detail === "string") { general.textContent = detail; return; }
    for (const err of detail || []) {
      const key = err.loc?.[1];
      const box = f.querySelector(`[data-err="${key}"]`);
      const msg = String(err.msg || "").replace(/^Value error, /, "");
      if (box) {
        box.textContent = msg;
        f.elements[key]?.setAttribute?.("aria-invalid", "true");
      } else general.textContent = msg;
    }
    f.querySelector('[aria-invalid="true"]')?.focus();
  }

  async put(body) {
    const r = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { this.showErrors(data.detail || `Opslaan mislukt (${r.status})`); return null; }
    return data;
  }

  async save() {
    const btn = this.dialog.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      const data = await this.put(this.collect());
      if (!data) return;
      const key = this.dialog.querySelector('[name="ai_key"]')?.value.trim();
      if (key) {
        const r = await fetch("/api/ai/key", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          const box = this.dialog.querySelector('[data-err="ai_key"]');
          box.textContent = typeof e.detail === "string" ? e.detail : `Sleutel niet opgeslagen (${r.status})`;
          return;
        }
      }
      const wanted = this.dialog.querySelector('[name="lang"]').value;
      if (wanted !== lang()) return setLang(wanted);
      this.dialog.close();
      this.toast("Instellingen opgeslagen");
      this.onSaved?.(data);
    } catch (e) {
      this.showErrors(`Opslaan mislukt: ${e.message}`);
    } finally {
      btn.disabled = false;
    }
  }

  async removeKey() {
    const r = await fetch("/api/ai/key", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: null }) });
    if (!r.ok) return this.toast(`Niet gelukt (${r.status})`);
    this.ai = await r.json();
    this.render();   // let op: niet-opgeslagen wijzigingen in het formulier gaan hierbij verloren
    this.toast("API-sleutel verwijderd");
  }

  async reset() {
    if (!confirm("Alle instellingen terugzetten naar de standaard?")) return;
    const body = Object.fromEntries([...SCALAR, "dry_days", "printer"].map((k) => [k, null]));
    const data = await this.put(body);
    if (!data) return;
    this.data = data;
    this.render();
    this.toast("Instellingen teruggezet naar de standaard");
    this.onSaved?.(data);
  }
}
