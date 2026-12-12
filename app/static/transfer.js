import { icon } from "./icons.js";
// Import/export-dialoog (spec §3.5): exporteren als JSON/CSV, importeren met voorbeeldweergave.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 4 });
const show = (v) => (v === null || v === undefined || v === "" ? "—" : typeof v === "number" ? nf.format(v) : String(v));

const KIND = { auto: "automatisch", handmatig: "handmatig", "voor-terugzetten": "vóór terugzetten", "voor-import": "vóór import" };
const RESULT = { created: "nieuwe back-up gemaakt", unchanged: "niets veranderd, overgeslagen", error: "mislukt" };
const stamp = (iso) => (iso ? new Date(iso).toLocaleString("nl-NL", { dateStyle: "medium", timeStyle: "short" }) : "onbekend");
const mb = (n) => (n < 1e6
  ? `${Math.max(1, Math.round(n / 1e3))} kB`
  : `${new Intl.NumberFormat("nl-NL", { maximumFractionDigits: n < 10e6 ? 1 : 0 }).format(n / 1e6)} MB`);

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

  // ---------- back-ups ----------
  async loadBackups() {
    const box = this.dialog.querySelector(".backup-box");
    try {
      const r = await fetch("/api/backups");
      if (!r.ok) throw new Error(r.statusText);
      box.innerHTML = this.renderBackups(await r.json());
    } catch (e) {
      box.innerHTML = `<p class="form-error">Back-ups niet te laden: ${esc(e.message)}</p>`;
    }
  }

  renderBackups({ dir, same_disk, auto, keep, hour, last, problem, backups }) {
    const plan = auto
      ? `Automatisch elke dag om ${hour}:00, alleen als er iets veranderd is. De laatste ${keep} automatische blijven bewaard; handmatige blijven staan tot je ze verwijdert. Aanpassen bij Instellingen.`
      : "Automatische back-up staat uit (zet hem aan bij Instellingen).";
    const lastLine = last ? `Laatste automatische ronde: ${stamp(last.at)} · ${RESULT[last.result] || esc(last.result)}` : auto ? "Eerste automatische back-up volgt kort na het opstarten." : "";
    const items = backups.map((b) => `<li class="backup${b.damaged ? " damaged" : ""}">
        <div class="backup-main">
          <strong>${stamp(b.created_at)}</strong> <span class="badge${b.kind === "handmatig" ? "" : " muted"}">${KIND[b.kind] || esc(b.kind)}</span>
          <span class="backup-meta">${b.damaged ? "beschadigd of onvolledig" : `${b.counts.filaments ?? "?"} filamenten · ${b.counts.spools ?? 0} spools · ${b.counts.photos ?? 0} foto's · ${mb(b.size)}${b.version ? ` · v${esc(b.version)}` : ""}`}</span>
        </div>
        <div class="backup-actions">
          <a class="btn small" href="/api/backups/${encodeURIComponent(b.name)}" download>${icon("download")}Download</a>
          ${b.damaged ? "" : `<button type="button" class="btn small" data-act="bk-restore" data-name="${esc(b.name)}">${icon("history")}Terugzetten</button>`}
          <button type="button" class="btn small ghost icon-only" data-act="bk-delete" data-name="${esc(b.name)}" aria-label="Back-up verwijderen" title="Verwijderen">${icon("trash-2")}</button>
        </div>
      </li>`).join("");
    return `
      ${problem ? `<p class="job-warn">${icon("info")}<span>${esc(problem)}</span></p>` : ""}
      <p class="hint-text">${plan} ${esc(lastLine)}</p>
      ${same_disk ? `<p class="job-warn">${icon("info")}<span>De back-ups staan op dezelfde schijf als de gegevens (<code>${esc(dir)}</code>).
        Gaat die schijf kapot, dan ben je beide kwijt. Koppel <code>BACKUP_DIR</code> aan een andere schijf of download af en toe een back-up.</span></p>` : `<p class="hint-text">Map: <code>${esc(dir)}</code></p>`}
      ${backups.length ? `<ul class="backup-list">${items}</ul>` : `<p class="hint-text">Nog geen back-ups.</p>`}`;
  }

  async backupAction(act, name) {
    try {
      if (act === "bk-now") {
        const r = await fetch("/api/backups", { method: "POST" });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.detail || r.statusText);
        this.toast(`Back-up gemaakt (${mb(body.size)})`);
      } else if (act === "bk-delete") {
        if (!confirm("Deze back-up verwijderen?")) return;
        const r = await fetch(`/api/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
        if (!r.ok) throw new Error(r.statusText);
      } else if (act === "bk-restore") {
        if (!confirm("Alle huidige gegevens (filamenten, spools, verbruik, foto's) vervangen door deze back-up?\n\nEr wordt eerst een veiligheidskopie van de huidige toestand gemaakt.")) return;
        await this.restoreFrom(fetch(`/api/backups/${encodeURIComponent(name)}/restore`, { method: "POST" }));
        return;
      }
    } catch (e) {
      this.toast(`Back-up: ${e.message}`);
    }
    await this.loadBackups();
  }

  async restoreFile(file) {
    if (!confirm(`Alle huidige gegevens vervangen door de back-up "${file.name}"?\n\nEr wordt eerst een veiligheidskopie van de huidige toestand gemaakt.`)) return;
    const fd = new FormData();
    fd.append("file", file);
    await this.restoreFrom(fetch("/api/backups/restore", { method: "POST", body: fd }));
  }

  async restoreFrom(request) {
    const box = this.dialog.querySelector(".backup-box");
    box.setAttribute("aria-busy", "true");
    try {
      const r = await request;
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : r.statusText);
      this.toast(`Teruggezet: ${body.counts.filaments} filamenten. De app wordt opnieuw geladen…`);
      setTimeout(() => location.reload(), 1200);
    } catch (e) {
      this.toast(`Terugzetten mislukt: ${e.message}`);
      await this.loadBackups();
    } finally {
      box.removeAttribute("aria-busy");
    }
  }

  // Downloadlinks en voorbeeldregels met het adres van deze app en de gekozen printer.
  async slicerLink() {
    const input = this.dialog.querySelector('[name="pp-printer"]');
    input.value = localStorage.getItem("printer") || "";
    try {
      const known = await (await fetch("/api/printers")).json();
      this.dialog.querySelector("#pp-printers").innerHTML = known.map((p) => `<option value="${esc(p.printer)}">`).join("");
      if (!input.value && known[0]) input.value = known[0].printer;
    } catch {}
    const origin = location.origin;
    const update = () => {
      const printer = input.value.trim().replace(/["'`$\\]/g, "");
      if (printer) localStorage.setItem("printer", printer);
      const q = `url=${encodeURIComponent(origin)}${printer ? `&printer=${encodeURIComponent(printer)}` : ""}`;
      this.dialog.querySelector('[data-act="pp-py"]').href = `/api/slicer/script.py?${q}`;
      this.dialog.querySelector('[data-act="pp-ps1"]').href = `/api/slicer/script.ps1?${q}`;
      this.dialog.querySelector('[data-pp="py"]').textContent =
        `"C:\\Program Files\\Python312\\python.exe" "C:\\Users\\jij\\Documents\\Filament-wiel\\filament_wiel_job.py"`;
      this.dialog.querySelector('[data-pp="ps1"]').textContent =
        `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\jij\\Documents\\Filament-wiel\\filament_wiel_job.ps1"`;
      const p = printer || "Printer 1";
      this.dialog.querySelector('[data-pp="ha"]').textContent = `rest_command:
  filament_print_start:
    url: "${origin}/api/jobs/start"
    method: post
    content_type: "application/json"
    payload: '{"printer": "${p}"}'
  filament_print_finish:
    url: "${origin}/api/jobs/finish"
    method: post
    content_type: "application/json"
    payload: '{"printer": "${p}", "fraction": {{ fraction | default(1) }}}'`;
    };
    input.addEventListener("input", update);
    update();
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
            <p class="hint-text">Alle filamenten met spools en tags, ook gearchiveerde, om te bewerken of uit te wisselen. Foto's, verbruik en logboek zitten er niet in: gebruik daarvoor de back-up hieronder.</p>
            <div class="photo-actions">
              <a class="btn" href="/api/export?format=json" download>${icon("download")}JSON</a>
              <a class="btn" href="/api/export?format=csv" download>${icon("download")}CSV (Excel)</a>
            </div>
          </section>
          <section class="backup-sec">
            <h3>Back-up</h3>
            <p class="hint-text">Volledige back-up: database met alle filamenten, spools, verbruik, logboek en prints, plus de foto's.
              Terugzetten vervangt alles; de huidige toestand wordt eerst apart bewaard.</p>
            <div class="photo-actions">
              <button type="button" class="btn" data-act="bk-now">${icon("archive")}Nu back-up maken</button>
              <label class="btn file-btn">${icon("upload")}Terugzetten uit bestand…
                <input type="file" name="backup-file" accept=".zip,application/zip" hidden>
              </label>
            </div>
            <div class="backup-box" aria-live="polite"></div>
          </section>
          <section>
            <h3>QR-labels</h3>
            <p class="hint-text">Stickers met een QR-code per sample: scannen met de telefooncamera opent dat filament.
              A4-stickervellen (24, 14 of 40 per vel) of een labelprinter. Eén label: de QR-knop op de filamentkaart.</p>
            <div class="photo-actions"><a class="btn" href="/labels" target="_blank" rel="noopener">${icon("qr-code")}Labels printen</a></div>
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
          <section class="slicer-link">
            <h3>Slicer-koppeling: geplande prints</h3>
            <p class="hint-text">Na het slicen geeft een klein script door wat je gaat printen: filament en gewicht per kleur.
              Na de print boekt Home Assistant of de knop <em>Klaar</em> bij <strong>Vandaag</strong> het af van de voorraad.
              Werkt met OrcaSlicer en Anycubic Slicer Next. De filamentprofielnaam begint met het sample-ID
              (<code>F012 …</code>, zoals de profielen hierboven) of is gelijk aan het veld <em>Slicerprofiel</em>.
              Anders kies je het filament later bij Vandaag.</p>
            <div class="grid">
              <label class="field"><span>Printer <span class="unit">(zoals in de app)</span></span>
                <input name="pp-printer" list="pp-printers" autocomplete="off" placeholder="bv. Printer 1">
                <datalist id="pp-printers"></datalist></label>
            </div>
            <div class="photo-actions">
              <a class="btn" data-act="pp-py" download>${icon("download")}Script (Python)</a>
              <a class="btn" data-act="pp-ps1" download>${icon("download")}Script (Windows PowerShell)</a>
            </div>
            <details class="howto">
              <summary>Installeren in de slicer</summary>
              <ol>
                <li>Sla het script op, bv. in <code>Documenten\\Filament-wiel</code>. Python-versie: Python 3 moet geïnstalleerd zijn
                  (python.org). Geen Python op Windows? Neem de PowerShell-versie.</li>
                <li>Slicer → procesprofiel → <em>Overig</em> (Others) → <em>Nabewerkingsscripts</em> (Post-processing Scripts).
                  Zet daar één regel (paden aanpassen; de slicer zet het G-code-pad er zelf achter):
                  <pre class="code" data-pp="py"></pre>
                  <pre class="code" data-pp="ps1"></pre></li>
                <li>Sla het procesprofiel op. Slice en exporteer of verstuur: bij <strong>Vandaag</strong> verschijnt de print
                  als <em>gepland</em>. De G-code zelf wordt niet aangepast.</li>
                <li>Opnieuw slicen van hetzelfde bestand vervangt de geplande print. Lukt doorgeven niet, dan gaat het slicen
                  gewoon door (melding in de slicer).</li>
              </ol>
            </details>
            <details class="howto">
              <summary>Home Assistant: start en klaar doorgeven</summary>
              <p class="hint-text">Gebruik dit <em>in plaats van</em> verbruik via <code>/api/usage</code>, anders wordt het dubbel afgeboekt.
                In <code>configuration.yaml</code>, daarna een automatisering op de status van je printer
                (bv. <em>printing</em> → start, <em>finished</em> → klaar, <em>cancelled</em> → klaar met <code>fraction</code> 0 of het percentage/100).</p>
              <pre class="code" data-pp="ha"></pre>
            </details>
          </section>
          <section>
            <h3>Importeren</h3>
            <p class="hint-text">CSV of JSON. Je ziet eerst wat er verandert; pas na <em>Importeren</em> wordt er iets opgeslagen.
              Bestaande ID's worden bijgewerkt, kolommen die ontbreken blijven ongemoeid, regels zonder ID krijgen een nieuw nummer.
              Excel-CSV met puntkomma en decimale komma werkt ook.</p>
            <div class="photo-actions">
              <label class="btn primary file-btn">${icon("upload")}Bestand kiezen
                <input type="file" name="import-file" accept=".csv,.json,text/csv,application/json" hidden>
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
    this.slicerLink();
    this.preview = this.dialog.querySelector(".preview");
    this.applyBtn = this.dialog.querySelector('[data-act="apply"]');
    this.dialog.querySelector('[name="backup-file"]').addEventListener("change", (e) => {
      if (e.target.files[0]) this.restoreFile(e.target.files[0]);
      e.target.value = "";
    });
    this.loadBackups();
    this.dialog.querySelector('[name="import-file"]').addEventListener("change", (e) => {
      if (e.target.files[0]) this.check(e.target.files[0]);
      e.target.value = "";
    });
    this.dialog.addEventListener("click", this.onClick ??= (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") this.dialog.close();
      if (act === "apply") this.apply();
      if (act === "example") this.loadExample();
      if (act === "log") { this.dialog.close(); this.onLog?.(); }
      if (act?.startsWith("bk-")) this.backupAction(act, e.target.closest("[data-act]").dataset.name);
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
