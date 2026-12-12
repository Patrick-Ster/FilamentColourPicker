// RFID/NFC-tags: scannen (telefoon via Web NFC, losse lezer via /api/events), koppelen aan een
// filament of spool, en de tag-regel op de kaart.
//
// Bronnen van een scan:
//   • Android + Chrome: de knop "Scan" in de kopbalk leest tags met de telefoon (Web NFC).
//   • Losse lezer (ESP32 + PN532): POST /api/scan → de server stuurt het door naar elke open browser.
//   • Link op de tag (/t/<uid>, ook voor iPhone): de server stuurt door naar /f/<id>.
import { icon } from "./icons.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const grams = (n) => `${new Intl.NumberFormat("nl-NL").format(n)} g`;

// Zelfde regels als de server: scheidingstekens weg, hoofdletters.
export function normalizeUid(raw) {
  const uid = String(raw ?? "").replace(/[\s:-]/g, "").toUpperCase();
  return /^[0-9A-Z]{4,64}$/.test(uid) ? uid : null;
}
export const prettyUid = (uid) =>
  /^[0-9A-F]+$/.test(uid) && uid.length % 2 === 0 ? uid.match(/../g).join(":") : uid;

// Uit een NFC-bericht: een link naar deze app (/t/<uid> of /f/<id>) gaat voor op het serienummer.
function fromMessage(message) {
  for (const rec of message?.records || []) {
    if (rec.recordType !== "url" && rec.recordType !== "absolute-url") continue;
    try {
      const url = new URL(new TextDecoder().decode(rec.data), location.origin);
      if (url.origin !== location.origin) continue;
      const t = /^\/t\/([^/]+)/.exec(url.pathname);
      if (t) return { uid: normalizeUid(decodeURIComponent(t[1])) };
      const f = /^\/f\/([^/]+)/.exec(url.pathname);
      if (f) return { filamentId: decodeURIComponent(f[1]).toUpperCase() };
    } catch {}
  }
  return null;
}

export class Tags {
  constructor({ api, toast, onFound, current, onUsage, onNewFromTag, onJob, onRestored }) {
    this.onUsage = onUsage;
    this.onNewFromTag = onNewFromTag;
    this.onRestored = onRestored; // back-up teruggezet → herladen
    this.onJob = onJob;         // printopdracht gepland/gestart/klaar (slicer, Home Assistant) // ({prefill, uid, tray_uid, weight}) → nieuw-filamentformulier     // verbruik na een print (Home Assistant) → voorraad verversen
    this.api = api;
    this.toast = toast;
    this.onFound = onFound;     // (filamentId, spoolId|null, label) → app selecteert en draait het wiel
    this.current = current;     // () → het getoonde filament
    this.dialog = document.getElementById("tag");
    this.btn = document.getElementById("nfc-btn");
    this.nfc = "NDEFReader" in window;
    this.reader = null;
    this.scanning = null;       // AbortController zolang de telefoon luistert
    this.waiting = null;        // koppeldialoog wacht op een scan: (uid) → void
    this.dialog.addEventListener("click", (e) => { if (e.target === this.dialog) this.dialog.close(); });
    this.dialog.addEventListener("close", () => { this.waiting = null; if (this.dialogScan) this.stopScan(); });
  }

  init() {
    if (this.nfc) {
      this.btn.hidden = false;
      this.btn.addEventListener("click", () => (this.scanning ? this.stopScan() : this.startScan()));
    }
    this.listen();
  }

  // ---------- losse lezer: live via Server-Sent Events ----------
  listen() {
    if (!("EventSource" in window)) return;
    const es = new EventSource("/api/events");
    es.addEventListener("scan", (e) => {
      let ev;
      try { ev = JSON.parse(e.data); } catch { return; }
      this.received(ev.uid, ev.known ? ev : null, "lezer", ev);
    });
    es.addEventListener("usage", (e) => {
      try { this.onUsage?.(JSON.parse(e.data)); } catch {}
    });
    es.addEventListener("restored", (e) => {
      try { this.onRestored?.(JSON.parse(e.data)); } catch {}
    });
    es.addEventListener("job", (e) => {
      try { this.onJob?.(JSON.parse(e.data)); } catch {}
    });
    this.events = es;
  }

  // ---------- telefoon: Web NFC ----------
  async startScan({ fromDialog = false } = {}) {
    if (!this.nfc) return false;
    this.stopScan();
    const ctrl = new AbortController();
    try {
      this.reader = this.reader || new NDEFReader();
      await this.reader.scan({ signal: ctrl.signal });
    } catch (e) {
      this.toast(e.name === "NotAllowedError" ? "NFC geweigerd: sta NFC toe voor deze site" : `NFC lukt niet: ${e.message}`);
      return false;
    }
    this.scanning = ctrl;
    this.dialogScan = fromDialog;
    this.reader.onreading = ({ serialNumber, message }) => {
      const link = fromMessage(message);
      if (link?.filamentId && !this.waiting) return this.onFound(link.filamentId, null, link.filamentId);
      const uid = link?.uid || normalizeUid(serialNumber);
      if (!uid) return this.toast("Deze tag heeft geen leesbaar ID");
      navigator.vibrate?.(60);
      this.received(uid, null, "telefoon");
    };
    this.reader.onreadingerror = () => this.toast("Tag niet goed gelezen — houd hem stil tegen de achterkant");
    this.btn.classList.add("active");
    this.btn.title = "Scannen staat aan — tik om te stoppen";
    if (!fromDialog) this.toast("Houd een tag tegen de achterkant van je telefoon");
    return true;
  }

  stopScan() {
    this.scanning?.abort();
    this.scanning = null;
    this.dialogScan = false;
    this.btn.classList.remove("active");
    this.btn.title = "Tag scannen met je telefoon (NFC)";
  }

  // ---------- een scan verwerken ----------
  async received(uid, known, source, ev = {}) {
    if (!uid) return;
    if (this.waiting) return this.waiting(uid, ev);
    if (ev.auto_linked) this.toast("Andere tag van dezelfde Bambu-spool herkend en gekoppeld");
    let tag = known;
    if (!tag) {
      try {
        tag = await this.api(`/api/tags/${encodeURIComponent(uid)}`);
      } catch (e) {
        if (!/onbekend/i.test(e.message)) return this.toast(`Tag opzoeken mislukt: ${e.message}`);
        tag = null;
      }
    }
    if (tag) {
      this.onFound(tag.filament_id, tag.spool_id, tag.label || prettyUid(uid));
      return;
    }
    if (document.querySelector("dialog[open]")) {
      return this.toast(`Onbekende tag ${prettyUid(uid)} (${source}) — sluit eerst het venster om hem te koppelen`);
    }
    this.openLink({ uid, bambu: ev.bambu, suggestions: ev.suggestions });
  }

  // ---------- kaart ----------
  async renderInto(el, f) {
    const token = (this.token = (this.token || 0) + 1);
    let list = [];
    try { list = await this.api(`/api/filaments/${f.id}/tags`); } catch {}
    if (token !== this.token || !el.isConnected) return;
    const chip = (t) => `<li class="tag-chip" data-uid="${esc(t.uid)}" title="${t.kind === "spool" ? `Op spool #${t.spool_id}` : "Op het sample"}${t.last_seen_at ? ` · laatst gescand ${new Date(t.last_seen_at).toLocaleString("nl-NL")}` : ""}">
        ${icon(t.kind === "spool" ? "disc" : "tag")}<code>${esc(t.label)}</code>${t.kind === "spool" ? `<span>spool #${t.spool_id}</span>` : ""}
        <button type="button" class="icon-btn" data-tag="remove" aria-label="Tag ${esc(t.label)} ontkoppelen">${icon("x")}</button></li>`;
    el.innerHTML = `
      <div class="tags-row">
        <span class="tags-title">${icon("nfc")}NFC-tags</span>
        ${list.length ? `<ul class="tag-list">${list.map(chip).join("")}</ul>` : `<span class="hint-text">nog geen</span>`}
        <button type="button" class="btn small ghost" data-tag="add">${icon("plus")}Tag koppelen</button>
      </div>`;
    el.onclick = async (e) => {
      const btn = e.target.closest("[data-tag]");
      if (!btn) return;
      if (btn.dataset.tag === "add") return this.openLink({ filament: f });
      const uid = btn.closest("[data-uid]").dataset.uid;
      if (!confirm(`Tag ${prettyUid(uid)} ontkoppelen?`)) return;
      try {
        await this.api(`/api/tags/${encodeURIComponent(uid)}`, { method: "DELETE" });
        this.toast("Tag ontkoppeld");
        this.renderInto(el, f);
      } catch (err) { this.toast(err.message); }
    };
  }

  // ---------- koppelen ----------
  bambuCard(b, suggestions) {
    const temps = b.nozzle_min ? `${b.nozzle_min}–${b.nozzle_max}&nbsp;°C` : "";
    const meta = [b.weight && grams(b.weight), b.diameter && `${String(b.diameter).replace(".", ",")}&nbsp;mm`, temps,
      b.bed_temp && `bed ${b.bed_temp}&nbsp;°C`, b.dry_temp && `drogen ${b.dry_temp}&nbsp;°C${b.dry_hours ? ` · ${b.dry_hours}&nbsp;u` : ""}`,
      b.produced && `gemaakt ${esc(b.produced.slice(0, 10))}`].filter(Boolean).join(" · ");
    const sw = b.extra_colors?.length
      ? `background: conic-gradient(${[b.color_hex, ...b.extra_colors].map(esc).join(", ")}, ${esc(b.color_hex)})`
      : `background:${esc(b.color_hex || "#888")}`;
    return `<div class="bambu-card">
      <span class="swatch" style="${sw}"></span>
      <div><strong>Bambu Lab ${esc(b.detail || b.filament_type || "")}</strong>
        <span class="hint-text">${meta}${b.material_id ? ` · ${esc(b.material_id)}` : ""}</span></div>
      ${this.onNewFromTag ? `<button type="button" class="btn small" data-act="new-from-tag">${icon("plus")}Nieuw filament</button>` : ""}
    </div>
    ${suggestions?.length ? `<div class="bambu-sugg"><span class="hint-text">Lijkt op:</span>${suggestions.map((x) => `
      <button type="button" class="chip" data-sugg="${esc(x.id)}" title="${esc(x.label)} (ΔE ${x.delta_e})">
        <span class="swatch" style="background:${esc(x.color_hex)}"></span>${esc(x.id)} ${esc(x.name)}</button>`).join("")}</div>` : ""}`;
  }

  async openLink({ uid = null, filament = null, bambu = null, suggestions = [] } = {}) {
    let b = bambu;
    const f = filament || (b ? null : this.current());
    const readerHint = this.nfc
      ? "Houd de tag tegen je telefoon, scan hem met de losse lezer, of typ het ID."
      : "Scan de tag met de losse lezer, of typ het ID (staat vaak in de app van je lezer).";
    this.dialog.innerHTML = `
      <form class="editor tag-form" novalidate>
        <header class="editor-head">
          <h2>${uid ? "Onbekende tag" : "Tag koppelen"}</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <div class="scan-wait${uid ? " got" : ""}" aria-live="polite">
            <span class="pulse">${icon("nfc")}</span>
            <div><strong class="scan-state">${uid ? `Tag ${esc(prettyUid(uid))}` : "Wacht op een tag…"}</strong>
            <span class="hint-text">${uid ? "Koppel hem aan een filament of een van zijn spools." : readerHint}</span></div>
          </div>
          <div class="bambu-slot">${b ? this.bambuCard(b, suggestions) : ""}</div>
          <label class="field"><span>Tag-ID</span>
            <input name="uid" autocomplete="off" spellcheck="false" placeholder="bv. 04:A2:1B:7C" value="${esc(uid ? prettyUid(uid) : "")}">
            <small class="err" data-for="uid"></small></label>
          <label class="field"><span>Filament</span>
            <input name="filament" autocomplete="off" spellcheck="false" placeholder="F012" value="${esc(f?.id || "")}">
            <small class="err" data-for="filament"></small></label>
          <fieldset class="target"><legend>Koppelen aan</legend><div class="target-list"></div></fieldset>
          <label class="check bambu-new-spool" ${b?.weight ? "" : "hidden"}><input type="checkbox" name="newspool" ${b?.weight ? "checked" : ""}>
            <span>Nieuwe spool toevoegen (<span class="ns-weight">${b?.weight ? grams(b.weight) : ""}</span>, dicht) en de tag daaraan koppelen</span></label>
          ${this.nfc ? `<label class="check"><input type="checkbox" name="write"> Link op de tag schrijven
            <span class="hint-text">Dan opent ook een iPhone het filament. Lukt niet op Bambu-spooltags (beveiligd).</span></label>` : ""}
          <p class="form-error" role="alert"></p>
        </div>
        <footer class="editor-foot"><button type="button" class="btn" data-act="close">Annuleren</button><button type="submit" class="btn primary">Koppelen</button></footer>
      </form>`;
    const form = this.dialog.querySelector("form");
    const els = form.elements;
    const err = (name, msg) => { form.querySelector(`.err[data-for="${name}"]`).textContent = msg || ""; };
    form.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="close"]')) this.dialog.close();
      const sugg = e.target.closest("[data-sugg]");
      if (sugg) { els.filament.value = sugg.dataset.sugg; loadTargets(); }
      if (e.target.closest('[data-act="new-from-tag"]') && b) {
        this.dialog.close();
        this.onNewFromTag({ prefill: b.prefill, uid: normalizeUid(els.uid.value), tray_uid: b.tray_uid, weight: b.weight });
      }
    });

    const loadTargets = async () => {
      const id = els.filament.value.trim().toUpperCase();
      const box = form.querySelector(".target-list");
      err("filament", "");
      box.innerHTML = "";
      if (!id) return;
      let spools;
      try { spools = await this.api(`/api/filaments/${encodeURIComponent(id)}/spools`); } catch (e) {
        err("filament", e.message);
        return;
      }
      if (els.filament.value.trim().toUpperCase() !== id) return;
      const live = spools.filter((s) => s.status !== "empty");
      box.innerHTML = `<label class="radio"><input type="radio" name="target" value="" checked> Sample / filament ${esc(id)}</label>` +
        live.map((s) => `<label class="radio"><input type="radio" name="target" value="${s.id}"> Spool #${s.id} · ${grams(s.remaining)}</label>`).join("");
    };
    els.filament.addEventListener("change", loadTargets);
    await loadTargets();

    this.waiting = (scanned, ev = {}) => {
      if (ev.bambu) {
        b = ev.bambu;
        form.querySelector(".bambu-slot").innerHTML = this.bambuCard(b, ev.suggestions);
        const ns = form.querySelector(".bambu-new-spool");
        ns.hidden = !b.weight;
        els.newspool.checked = Boolean(b.weight);
        ns.querySelector(".ns-weight").textContent = b.weight ? grams(b.weight) : "";
      }
      els.uid.value = prettyUid(scanned);
      err("uid", "");
      form.querySelector(".scan-wait").classList.add("got");
      form.querySelector(".scan-state").textContent = `Tag ${prettyUid(scanned)}`;
      navigator.vibrate?.(60);
    };
    this.dialog.showModal();
    if (this.nfc && !uid) this.startScan({ fromDialog: true });
    (uid ? els.filament : els.uid).focus();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const tagUid = normalizeUid(els.uid.value);
      if (!tagUid) return err("uid", "Vul een geldig tag-ID in (letters/cijfers)");
      const target = form.querySelector('input[name="target"]:checked');
      if (!target) return err("filament", "Kies een bestaand filament");
      const body = target.value ? { uid: tagUid, spool_id: Number(target.value) } : { uid: tagUid, filament_id: els.filament.value.trim() };
      if (b?.tray_uid) body.tray_uid = b.tray_uid;
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        if (b?.weight && els.newspool?.checked) {
          const sp = await this.api(`/api/filaments/${encodeURIComponent(els.filament.value.trim())}/spools`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ net_weight: b.weight, status: "sealed" }),
          });
          delete body.filament_id;
          body.spool_id = sp.id;
        }
        const tag = await this.api("/api/tags", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const write = els.write?.checked;
        this.dialog.close();
        this.toast(`Tag ${tag.label} gekoppeld`);
        this.onFound(tag.filament_id, tag.spool_id, tag.label, { quiet: true });
        if (write) this.writeLink(tag.uid);
      } catch (e2) {
        form.querySelector(".form-error").textContent = e2.message;
      } finally { btn.disabled = false; }
    });
  }

  async writeLink(uid) {
    this.toast("Houd de tag nog één keer tegen je telefoon om de link te schrijven");
    try {
      this.stopScan();
      const writer = new NDEFReader();
      await writer.write({ records: [{ recordType: "url", data: `${location.origin}/t/${uid}` }] });
      this.toast("Link op de tag gezet");
    } catch (e) {
      this.toast(`Schrijven lukte niet: ${e.message}`);
    }
  }
}
