import { icon } from "./icons.js";
// Import/export-dialoog (spec §3.5): exporteren als JSON/CSV, importeren met voorbeeldweergave.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 4 });
const show = (v) => (v === null || v === undefined || v === "" ? "—" : typeof v === "number" ? nf.format(v) : String(v));

const ACTION = {
  new: ["nieuw", "Nieuw"],
  changed: ["gewijzigd", "Gewijzigd"],
  unchanged: ["ongewijzigd", "Ongewijzigd"],
  error: ["fout", "Overgeslagen (fout)"],
};

export class Transfer {
  constructor({ toast, onImported, onLog }) {
    this.toast = toast;
    this.onLog = onLog;
    this.onImported = onImported;
    this.dialog = document.getElementById("transfer");
    this.dialog.addEventListener("click", (e) => { if (e.target === this.dialog) this.dialog.close(); });
  }

  open() {
    this.file = null;
    this.dialog.innerHTML = `
      <div class="editor transfer">
        <header class="editor-head">
          <h2>Import / export</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <section>
            <h3>Exporteren</h3>
            <p class="hint-text">Alle filamenten, ook gearchiveerde. Foto's zitten er niet in.</p>
            <div class="photo-actions">
              <a class="btn" href="/api/export?format=json" download>${icon("download")}JSON (back-up)</a>
              <a class="btn" href="/api/export?format=csv" download>${icon("download")}CSV (Excel)</a>
            </div>
          </section>
          <section>
            <h3>Logboek</h3>
            <p class="hint-text">Wie wanneer wat veranderde aan filamenten en nozzles.</p>
            <div class="photo-actions"><button type="button" class="btn" data-act="log">${icon("history")}Logboek openen</button></div>
          </section>
          <section>
            <h3>Slicerprofielen</h3>
            <p class="hint-text">Filamentprofielen met je gekalibreerde waarden (temperaturen, flow, pressure advance,
              retractie, max volumetric speed). Lege velden komen uit het algemene profiel van de slicer.
              Importeren: <em>Bestand → Importeren → Configuraties importeren</em> (pak de zip eerst uit), of per filament met
              de downloadknop op de kaart.</p>
            <div class="photo-actions slicer-actions">
              <select name="slicer" aria-label="Slicer">
                <option value="orca">OrcaSlicer</option>
                <option value="bambu">Bambu Studio</option>
                <option value="anycubic">Anycubic Slicer Next</option>
              </select>
              <a class="btn" data-act="profiles" download>${icon("download")}Alle profielen (zip)</a>
            </div>
          </section>
          <section>
            <h3>Importeren</h3>
            <p class="hint-text">CSV of JSON. Je ziet eerst wat er verandert; pas na <em>Importeren</em> wordt er iets opgeslagen.
              Bestaande ID's worden bijgewerkt, kolommen die ontbreken blijven ongemoeid, regels zonder ID krijgen een nieuw nummer.
              Excel-CSV met puntkomma en decimale komma werkt ook.</p>
            <div class="photo-actions">
              <label class="btn primary file-btn">${icon("upload")}Bestand kiezen
                <input type="file" accept=".csv,.json,text/csv,application/json" hidden>
              </label>
              <button type="button" class="btn" data-act="example">${icon("sparkles")}Voorbeelddata (15 filamenten)</button>
            </div>
            <div class="preview" aria-live="polite"></div>
          </section>
        </div>
        <footer class="editor-foot">
          <button type="button" class="btn" data-act="close">Sluiten</button>
          <button type="button" class="btn primary" data-act="apply" hidden>Importeren</button>
        </footer>
      </div>`;
    const sel = this.dialog.querySelector('select[name="slicer"]');
    const zip = this.dialog.querySelector('[data-act="profiles"]');
    const setSlicer = () => {
      localStorage.setItem("slicer", sel.value);
      const nz = localStorage.getItem("nozzle");
      zip.href = `/api/profiles.zip?slicer=${sel.value}${nz ? `&nozzle=${encodeURIComponent(nz)}` : ""}`;
      const dl = document.getElementById("download-profile");
      if (dl) dl.href = dl.href.replace(/slicer=\w+/, `slicer=${sel.value}`);
    };
    sel.value = ["orca", "bambu", "anycubic"].includes(localStorage.getItem("slicer")) ? localStorage.getItem("slicer") : "orca";
    sel.addEventListener("change", setSlicer);
    setSlicer();
    this.preview = this.dialog.querySelector(".preview");
    this.applyBtn = this.dialog.querySelector('[data-act="apply"]');
    this.dialog.querySelector('input[type="file"]').addEventListener("change", (e) => {
      if (e.target.files[0]) this.check(e.target.files[0]);
      e.target.value = "";
    });
    this.dialog.addEventListener("click", this.onClick ??= (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") this.dialog.close();
      if (act === "apply") this.apply();
      if (act === "example") this.loadExample();
      if (act === "log") { this.dialog.close(); this.onLog?.(); }
    });
    this.dialog.showModal();
  }

  async loadExample() {
    const r = await fetch("/api/example.csv");
    if (!r.ok) { this.toast("Voorbeelddata niet gevonden"); return; }
    this.check(new File([await r.blob()], "voorbeeld.csv", { type: "text/csv" }));
  }

  async send(dryRun) {
    const fd = new FormData();
    fd.append("file", this.file);
    const r = await fetch(`/api/import?dry_run=${dryRun}`, { method: "POST", body: fd });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : r.statusText);
    return body;
  }

  async check(file) {
    this.file = file;
    this.applyBtn.hidden = true;
    this.preview.innerHTML = `<p class="hint-text">${esc(file.name)} controleren…</p>`;
    let res;
    try {
      res = await this.send(true);
    } catch (e) {
      this.preview.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
      return;
    }
    this.render(res);
  }

  render(res) {
    const c = res.counts;
    const todo = c.new + c.changed;
    const rows = res.rows.filter((r) => r.action !== "unchanged");
    const where = res.format === "csv" ? "regel" : "item";
    this.preview.innerHTML = `
      <p class="file-name"><strong>${esc(this.file.name)}</strong></p>
      <div class="counts">
        ${Object.entries(ACTION).map(([k, [cls, label]]) => `<span class="badge ${cls}">${label}: ${c[k]}</span>`).join("")}
      </div>
      ${res.warnings.map((w) => `<p class="warn-line">${esc(w)}</p>`).join("")}
      ${rows.length ? `<ul class="import-rows">${rows.map((r) => `
        <li class="${ACTION[r.action][0]}">
          <div class="row-head">
            <span class="badge ${ACTION[r.action][0]}">${ACTION[r.action][0]}</span>
            <strong>${esc(r.id ?? "(geen ID)")}</strong>
            <span class="row-name">${esc(r.name ?? "")}</span>
            <span class="row-line">${where} ${r.line}</span>
          </div>
          ${r.id_assigned ? `<div class="hint-text">Geen ID in het bestand: krijgt ${esc(r.id)}.</div>` : ""}
          ${r.changes.length ? `<ul class="diff">${r.changes.map((ch) =>
            `<li>${esc(ch.label)}: <del>${esc(show(ch.old))}</del> → <ins>${esc(show(ch.new))}</ins></li>`).join("")}</ul>` : ""}
          ${r.errors.length ? `<ul class="diff errors">${r.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
        </li>`).join("")}</ul>` : ""}
      ${c.unchanged ? `<p class="hint-text">${c.unchanged} ongewijzigd, die worden overgeslagen.</p>` : ""}
      ${todo ? "" : `<p class="hint-text">Er is niets te importeren.</p>`}`;
    this.applyBtn.hidden = !todo;
    this.applyBtn.textContent = `Importeren (${[c.new && `${c.new} nieuw`, c.changed && `${c.changed} gewijzigd`].filter(Boolean).join(", ")})`;
  }

  async apply() {
    this.applyBtn.disabled = true;
    try {
      const res = await this.send(false);
      this.dialog.close();
      const parts = [res.counts.new && `${res.counts.new} toegevoegd`, res.counts.changed && `${res.counts.changed} bijgewerkt`];
      await this.onImported();
      this.toast(`Import klaar: ${parts.filter(Boolean).join(", ")}${res.counts.error ? ` · ${res.counts.error} overgeslagen` : ""}`);
    } catch (e) {
      this.preview.insertAdjacentHTML("afterbegin", `<p class="form-error">Importeren mislukt: ${esc(e.message)}</p>`);
    } finally {
      this.applyBtn.disabled = false;
    }
  }
}
