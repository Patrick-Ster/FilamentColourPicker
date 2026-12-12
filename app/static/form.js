import { icon } from "./icons.js";
import { search as smdbSearch, colorNameNl } from "./spoolmandb.js";
// Beheerformulier: toevoegen, bewerken en dupliceren (spec §3.4), met foto en kleur pikken.

const MATERIALS = ["PLA", "PLA+", "PLA silk", "PETG", "ASA", "ABS", "TPU", "PA", "PC"];
const FINISHES = [
  ["", "Normaal"], ["matte", "Mat"], ["silk", "Silk"], ["transparent", "Transparant"],
  ["glitter", "Glitter"], ["multicolor", "Multicolor"],
];
// Velden die bij dupliceren worden meegenomen: merk/type-instellingen. Flow ratio, pressure
// advance, kalibratiedatum, notities en foto horen bij één spoel en worden leeggemaakt.
const DUPLICATE_FIELDS = [
  "brand", "material", "finish", "color_hex", "nozzle_temp_first", "nozzle_temp", "bed_temp",
  "retraction_length", "retraction_speed", "max_volumetric_speed", "dry_temp", "dry_hours",
];
const NUMBER_FIELDS = {
  nozzle_temp_first: { int: true, label: "Nozzle 1e laag", unit: "°C", min: 150, max: 350, step: 1 },
  nozzle_temp: { int: true, label: "Nozzle overig", unit: "°C", min: 150, max: 350, step: 1 },
  bed_temp: { int: true, label: "Bed", unit: "°C", min: 0, max: 120, step: 1 },
  flow_ratio: { label: "Flow ratio", unit: "", min: 0.8, max: 1.2, step: 0.001 },
  pressure_advance: { label: "Pressure advance", unit: "", min: 0, max: 1, step: 0.001 },
  retraction_length: { label: "Retractielengte", unit: "mm", min: 0, max: 10, step: 0.01 },
  retraction_speed: { label: "Retractiesnelheid", unit: "mm/s", min: 0, max: 100, step: 1 },
  max_volumetric_speed: { label: "Max volumetric speed", unit: "mm³/s", min: 0, max: 50, step: 0.1 },
  dry_temp: { int: true, label: "Drogen: temperatuur", unit: "°C", min: 20, max: 120, step: 1 },
  dry_hours: { label: "Drogen: duur", unit: "uur", min: 0, max: 96, step: 0.5 },
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HEX_RE = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;

export function normalizeHex(v) {
  const m = HEX_RE.exec((v || "").trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return "#" + h.toUpperCase();
}

const defaultProfile = (d) => [d.id, d.brand, d.material, d.color_name].map((x) => (x || "").trim()).filter(Boolean).join(" ");

// Vertaal FastAPI/pydantic-fouten naar Nederlandse meldingen per veld.
function translateError(e) {
  const c = e.ctx || {};
  switch (e.type) {
    case "missing": case "string_too_short": return "Verplicht";
    case "string_type": return e.input == null ? "Verplicht" : "Ongeldige tekst";
    case "greater_than_equal": return `Minimaal ${String(c.ge).replace(".", ",")}`;
    case "less_than_equal": return `Maximaal ${String(c.le).replace(".", ",")}`;
    case "int_parsing": case "int_from_float": return "Vul een geheel getal in";
    case "float_parsing": return "Vul een getal in";
    case "date_parsing": case "date_from_datetime_parsing": return "Ongeldige datum";
    case "literal_error": return "Ongeldige keuze";
    case "string_too_long": return `Maximaal ${c.max_length} tekens`;
    case "value_error": return (e.msg || "").replace(/^Value error, /, "");
    default: return e.msg || "Ongeldig";
  }
}

export class Editor {
  constructor({ api, toast, onSaved }) {
    this.api = api;
    this.toast = toast;
    this.onSaved = onSaved;
    this.dialog = document.getElementById("editor");
    this.dialog.addEventListener("cancel", (e) => { if (!this.confirmDiscard()) e.preventDefault(); });
  }

  // mode: "new" | "edit" | "duplicate"
  // opts.prefill: beginwaarden voor een nieuw filament (bv. van een Bambu-tag);
  // opts.then: (opgeslagen filament) → extra stap na opslaan (bv. tag koppelen).
  async open(mode, filament = null, all = [], opts = {}) {
    this.mode = mode;
    this.then = opts.then || null;
    this.original = mode === "edit" ? filament : null;
    this.all = all;
    this.photoFile = null;
    this.removePhoto = false;
    this.dirty = false;

    let data = mode === "new" && opts.prefill ? { ...opts.prefill } : {};
    if (mode === "edit") data = { ...filament };
    if (mode === "duplicate") {
      for (const k of DUPLICATE_FIELDS) data[k] = filament[k];
      if (filament.finish === "multicolor") data.extra_colors = filament.extra_colors;
    }
    if (mode !== "edit") {
      try { data.id = (await this.api("/api/next-id")).id; } catch (e) { data.id = ""; this.toast(e.message); }
    }
    data.color_hex = data.color_hex || "#888888";
    this.profileAuto = mode !== "edit" || !filament.slicer_profile || filament.slicer_profile === defaultProfile(filament);
    this.render(data);
    this.dialog.showModal();
    // Op een touchscreen geen autofocus: het toetsenbord zou het formulier meteen bedekken.
    if (!matchMedia("(pointer: coarse)").matches) {
      (mode === "duplicate" ? this.f("color_name") : this.f("smdb") || this.f("brand")).focus();
    }
  }

  f(name) { return this.form.elements[name]; }

  render(d) {
    const title = { new: "Nieuw filament", edit: `${d.id} bewerken`, duplicate: "Filament dupliceren" }[this.mode];
    const brands = [...new Set(this.all.map((x) => x.brand))].sort((a, b) => a.localeCompare(b, "nl"));
    const materials = [...new Set([...MATERIALS, ...this.all.map((x) => x.material)])];
    const num = (name) => {
      const n = NUMBER_FIELDS[name];
      return `<label class="field"><span>${n.label}${n.unit ? ` <span class="unit">(${n.unit})</span>` : ""}</span>
        <input name="${name}" type="text" inputmode="${n.int ? "numeric" : "decimal"}" autocomplete="off" value="${esc(d[name] == null ? "" : String(d[name]).replace(".", ","))}">
        <span class="err" data-for="${name}"></span></label>`;
    };
    const photoUrl = d.photo ? `/photos/${encodeURIComponent(d.photo)}` : "";

    this.dialog.innerHTML = `
      <form class="editor" novalidate>
        <header class="editor-head">
          <h2>${esc(title)}</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <p class="form-error" role="alert"></p>
          ${this.mode === "new" ? `<div class="smdb">
            <label class="field"><span>${icon("search")}Zoeken in de filamentdatabase <span class="unit">(optioneel)</span></span>
              <input name="smdb" type="search" autocomplete="off" spellcheck="false" placeholder="bv. eSun PLA+ rood" enterkeyhint="search"
                role="combobox" aria-expanded="false" aria-controls="smdb-results" aria-autocomplete="list"></label>
            <ul id="smdb-results" class="smdb-results" role="listbox" aria-label="Gevonden filamenten" hidden></ul>
            <p class="hint-text smdb-note">Vult merk, materiaal, kleur, temperaturen en het gewicht van de lege spool in.
              Bron: SpoolmanDB (open database, 6.600+ kleuren).</p>
          </div>` : ""}
          <fieldset>
            <legend>Filament</legend>
            <div class="grid">
              <label class="field">ID
                <input name="id" required pattern="[Ff]\\s*0*\\d{1,3}" autocapitalize="characters" spellcheck="false" value="${esc(d.id ?? "")}">
                <span class="hint-text">${this.mode === "edit" ? "Wijzigen hernoemt het filament; pas dan ook het sample en het slicerprofiel aan." : "Voorgesteld: het volgende vrije nummer."}</span>
                <span class="err" data-for="id"></span></label>
              <label class="field">Merk
                <input name="brand" required list="dl-brands" value="${esc(d.brand ?? "")}">
                <span class="err" data-for="brand"></span></label>
              <label class="field">Materiaal
                <input name="material" required list="dl-materials" value="${esc(d.material ?? "")}">
                <span class="err" data-for="material"></span></label>
              <label class="field">Kleurnaam
                <input name="color_name" required value="${esc(d.color_name ?? "")}">
                <span class="err" data-for="color_name"></span></label>
            </div>
            <datalist id="dl-brands">${brands.map((b) => `<option value="${esc(b)}">`).join("")}</datalist>
            <datalist id="dl-materials">${materials.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>

            <div class="grid">
              <div class="field">Kleur
                <div class="color-row">
                  <input type="color" name="color_picker" value="${esc(d.color_hex)}" aria-label="Kleurkiezer">
                  <input name="color_hex" required value="${esc(d.color_hex)}" spellcheck="false" autocapitalize="characters" aria-label="Hexkleur" maxlength="7">
                </div>
                <span class="err" data-for="color_hex"></span>
              </div>
              <label class="field">Afwerking
                <select name="finish">${FINISHES.map(([v, l]) => `<option value="${v}" ${(d.finish || "") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
                <span class="err" data-for="finish"></span></label>
            </div>
            <div class="field extra-colors" ${d.finish === "multicolor" ? "" : "hidden"}>
              Extra kleuren (multicolor)
              <div class="extra-list">${(d.extra_colors || []).map((c) => this.extraSwatch(c)).join("")}
                <button type="button" class="btn small" data-act="add-color">+ kleur</button></div>
              <span class="err" data-for="extra_colors"></span>
            </div>
          </fieldset>

          <fieldset>
            <legend>Slicerprofiel</legend>
            <label class="field">Profielnaam in Anycubic Slicer Next
              <div class="profile-row">
                <input name="slicer_profile" value="${esc(d.slicer_profile ?? "")}" spellcheck="false">
                <button type="button" class="btn small" data-act="profile-default">Standaard</button>
              </div>
              <span class="hint-text">Standaard: <code class="profile-preview"></code></span>
              <span class="err" data-for="slicer_profile"></span></label>
          </fieldset>

          <fieldset>
            <legend>Temperaturen</legend>
            <div class="grid three">${num("nozzle_temp_first")}${num("nozzle_temp")}${num("bed_temp")}</div>
          </fieldset>

          <fieldset>
            <legend>Kalibratie</legend>
            <div class="grid">${num("flow_ratio")}${num("pressure_advance")}${num("retraction_length")}${num("retraction_speed")}${num("max_volumetric_speed")}
              <label class="field full-sm">Gekalibreerd op
                <div class="profile-row">
                  <input name="calibrated_at" type="date" value="${esc(d.calibrated_at ?? "")}">
                  <button type="button" class="btn small" data-act="today">Vandaag</button>
                </div>
                <span class="err" data-for="calibrated_at"></span></label>
            </div>
          </fieldset>

          <fieldset>
            <legend>Drogen</legend>
            <div class="grid">${num("dry_temp")}${num("dry_hours")}</div>
          </fieldset>

          <fieldset>
            <legend>Notities en foto</legend>
            <label class="field">Notities
              <textarea name="notes" rows="3">${esc(d.notes ?? "")}</textarea>
              <span class="err" data-for="notes"></span></label>
            <div class="field">Foto van het sample
              <div class="photo-edit">
                <div class="photo-box" ${photoUrl ? "" : "hidden"}>
                  <img class="photo-preview" alt="Voorbeeld" src="${photoUrl}" crossorigin="anonymous">
                  <span class="photo-hint">Tik in de foto om de kleur over te nemen</span>
                </div>
                <div class="photo-actions">
                  <label class="btn small file-btn">${icon("upload")}Foto kiezen
                    <input type="file" name="photo_file" accept="image/jpeg,image/png,image/webp" hidden>
                  </label>
                  <button type="button" class="btn small danger" data-act="remove-photo" ${photoUrl ? "" : "hidden"}>Foto verwijderen</button>
                </div>
              </div>
            </div>
          </fieldset>

          <fieldset>
            <label class="check"><input type="checkbox" name="archived" ${d.archived ? "checked" : ""}>
              Gearchiveerd <span class="hint-text">(spoel op, sample bewaard: niet in het wiel, wel te vinden met zoeken)</span></label>
          </fieldset>
        </div>
        <footer class="editor-foot">
          <button type="button" class="btn" data-act="close">Annuleren</button>
          <button type="submit" class="btn primary">Opslaan</button>
        </footer>
      </form>`;

    this.form = this.dialog.querySelector("form");
    this.wire();
    this.updateProfilePreview();
  }

  extraSwatch(c) {
    return `<span class="extra"><input type="color" value="${esc(c)}" aria-label="Extra kleur">
      <button type="button" class="icon-btn" data-act="remove-color" aria-label="Kleur verwijderen">${icon("x")}</button></span>`;
  }

  wire() {
    const form = this.form;
    form.addEventListener("input", (e) => {
      this.dirty = true;
      const n = e.target.name;
      if (n) this.clearError(n);
      if (n === "color_picker") this.f("color_hex").value = e.target.value.toUpperCase();
      if (n === "color_hex") {
        const hex = normalizeHex(e.target.value);
        if (hex) this.f("color_picker").value = hex;
      }
      if (n === "slicer_profile") this.profileAuto = e.target.value.trim() === "" || e.target.value === defaultProfile(this.values());
      if (["id", "brand", "material", "color_name"].includes(n)) this.updateProfilePreview();
    });
    this.f("color_hex").addEventListener("blur", (e) => {
      const hex = normalizeHex(e.target.value);
      if (hex) e.target.value = hex;
    });
    this.f("id").addEventListener("blur", (e) => {
      const m = /^\s*f\s*0*(\d{1,3})\s*$/i.exec(e.target.value);
      if (m) { e.target.value = "F" + m[1].padStart(3, "0"); this.updateProfilePreview(); }
    });
    this.f("finish").addEventListener("change", (e) => {
      const box = form.querySelector(".extra-colors");
      box.hidden = e.target.value !== "multicolor";
      if (!box.hidden && !box.querySelector(".extra")) this.addColor();
    });
    this.f("photo_file").addEventListener("change", (e) => this.pickFile(e.target.files[0]));
    form.querySelector(".photo-preview").addEventListener("click", (e) => this.pickColorFromPhoto(e));

    form.addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (!act) return;
      if (act === "close") { if (this.confirmDiscard()) this.dialog.close(); }
      if (act === "add-color") this.addColor();
      if (act === "remove-color") { e.target.closest(".extra").remove(); this.dirty = true; }
      if (act === "profile-default") { this.f("slicer_profile").value = defaultProfile(this.values()); this.profileAuto = true; this.dirty = true; }
      if (act === "today") { this.f("calibrated_at").value = new Date().toLocaleDateString("sv-SE"); this.dirty = true; }
      if (act === "remove-photo") this.clearPhoto();
    });
    form.addEventListener("submit", (e) => { e.preventDefault(); this.save(); });
    if (this.f("smdb")) this.wireSmdb();
  }

  // ---------- filamentdatabase (SpoolmanDB) ----------
  wireSmdb() {
    const input = this.f("smdb");
    const list = this.form.querySelector(".smdb-results");
    let hits = [], active = -1, token = 0, timer = 0;
    const show = () => {
      list.hidden = !hits.length && !input.value.trim();
      input.setAttribute("aria-expanded", String(!list.hidden));
      list.innerHTML = hits.length ? hits.map((h, i) => `<li role="option" id="smdb-${i}" data-i="${i}" aria-selected="${i === active}">
          <span class="swatch" style="background:${esc(h.hex)}"></span>
          <span class="smdb-name"><strong>${esc(h.brand)}</strong> ${esc(h.material)} · ${esc(colorNameNl(h.name))}</span>
          <span class="smdb-meta">${[h.nozzle_temp && `${h.nozzle_temp} °C`, h.tare_weight && `spool ${h.tare_weight} g`].filter(Boolean).join(" · ")}</span>
        </li>`).join("") : `<li class="smdb-empty" role="presentation">${this.smdbError ? esc(this.smdbError) : "Niets gevonden. Probeer alleen merk en kleur."}</li>`;
      if (active >= 0) input.setAttribute("aria-activedescendant", `smdb-${active}`); else input.removeAttribute("aria-activedescendant");
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value;
      timer = setTimeout(async () => {
        const my = ++token;
        try { hits = await smdbSearch(q, 8); this.smdbError = ""; } catch (e) { hits = []; this.smdbError = `Database niet te laden: ${e.message}`; }
        if (my !== token) return;
        active = hits.length ? 0 : -1;
        if (!q.trim()) { hits = []; list.hidden = true; input.setAttribute("aria-expanded", "false"); return; }
        show();
      }, 120);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!hits.length) return;
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length;
        show();
        e.preventDefault();
      } else if (e.key === "Enter") {
        e.preventDefault(); // niet het formulier versturen
        if (hits[active]) this.applySmdb(hits[active]);
      } else if (e.key === "Escape" && !list.hidden) {
        list.hidden = true;
        input.setAttribute("aria-expanded", "false");
        e.preventDefault();
        e.stopPropagation();
      }
    });
    list.addEventListener("mousedown", (e) => e.preventDefault()); // focus blijft in het zoekveld
    list.addEventListener("click", (e) => {
      const li = e.target.closest("[data-i]");
      if (li) this.applySmdb(hits[Number(li.dataset.i)]);
    });
  }

  applySmdb(h) {
    const set = (name, value) => {
      if (value == null || value === "") return;
      this.f(name).value = value;
      this.clearError(name);
    };
    set("brand", h.brand);
    set("material", h.material);
    set("color_name", colorNameNl(h.name));
    set("color_hex", h.hex.toUpperCase());
    this.f("color_picker").value = h.hex.toUpperCase();
    set("nozzle_temp", h.nozzle_temp);
    set("bed_temp", h.bed_temp);
    const fin = this.f("finish");
    fin.value = h.finish || "";
    const box = this.form.querySelector(".extra-colors");
    box.querySelectorAll(".extra").forEach((x) => x.remove());
    box.hidden = fin.value !== "multicolor";
    if (fin.value === "multicolor") {
      const btn = box.querySelector('[data-act="add-color"]');
      for (const c of (h.extra_colors.length ? h.extra_colors : ["#FFFFFF"])) btn.insertAdjacentHTML("beforebegin", this.extraSwatch(c.toUpperCase()));
    }
    this.dirty = true;
    this.updateProfilePreview();
    const input = this.f("smdb");
    input.value = "";
    const list = this.form.querySelector(".smdb-results");
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    this.form.querySelector(".smdb-note").innerHTML = `${icon("check")}Ingevuld: ${esc(h.brand)} ${esc(h.material)} ${esc(h.name)}` +
      `${h.tare_weight ? ` · lege spool ${h.tare_weight} g (komt bij + Spool)` : ""}. Controleer de waarden en vul je eigen kalibratie aan.`;
    this.f("color_name").focus();
  }

  addColor() {
    const btn = this.form.querySelector('[data-act="add-color"]');
    btn.insertAdjacentHTML("beforebegin", this.extraSwatch("#FFFFFF"));
    this.dirty = true;
  }

  updateProfilePreview() {
    const def = defaultProfile(this.values());
    this.form.querySelector(".profile-preview").textContent = def || "—";
    const input = this.f("slicer_profile");
    if (this.profileAuto) input.value = def;
  }

  values() {
    const g = (n) => this.f(n).value.trim();
    const v = {
      id: g("id"), brand: g("brand"), material: g("material"), color_name: g("color_name"),
      color_hex: normalizeHex(g("color_hex")) || g("color_hex"),
      finish: this.f("finish").value || null,
      slicer_profile: g("slicer_profile"),
      calibrated_at: g("calibrated_at"),
      notes: this.f("notes").value.trim(),
      archived: this.f("archived").checked,
      extra_colors: null,
    };
    // type="number" slikt "0,97" in sommige browsers stil als leeg; daarom tekstvelden met eigen parsing.
    for (const n of Object.keys(NUMBER_FIELDS)) v[n] = g(n).replace(/\s/g, "").replace(",", ".");
    if (v.finish === "multicolor") {
      v.extra_colors = [...this.form.querySelectorAll(".extra input")].map((i) => i.value.toUpperCase());
    }
    return v;
  }

  // ---------- foto ----------
  pickFile(file) {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { this.showError("photo_file", "Foto is groter dan 20 MB"); return; }
    this.photoFile = file;
    this.removePhoto = false;
    this.dirty = true;
    const img = this.form.querySelector(".photo-preview");
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = URL.createObjectURL(file);
    img.src = this.objectUrl;
    this.form.querySelector(".photo-box").hidden = false;
    this.form.querySelector('[data-act="remove-photo"]').hidden = false;
  }

  clearPhoto() {
    this.photoFile = null;
    this.removePhoto = !!this.original?.photo;
    this.dirty = true;
    this.form.querySelector(".photo-preview").removeAttribute("src");
    this.form.querySelector(".photo-box").hidden = true;
    this.form.querySelector('[data-act="remove-photo"]').hidden = true;
    this.f("photo_file").value = "";
  }

  // Gemiddelde kleur van een vlakje van 7×7 px rond de aangetikte plek.
  pickColorFromPhoto(e) {
    const img = e.currentTarget;
    if (!img.naturalWidth) return;
    const rect = img.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * img.naturalWidth);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const r = 3;
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r);
    const w = Math.min(canvas.width - x0, 2 * r + 1), h = Math.min(canvas.height - y0, 2 * r + 1);
    let px;
    try { px = ctx.getImageData(x0, y0, w, h).data; } catch { this.toast("Kleur pikken lukt niet bij deze foto"); return; }
    let rs = 0, gs = 0, bs = 0, n = 0;
    for (let i = 0; i < px.length; i += 4) { rs += px[i]; gs += px[i + 1]; bs += px[i + 2]; n++; }
    const hex = "#" + [rs, gs, bs].map((s) => Math.round(s / n).toString(16).padStart(2, "0")).join("").toUpperCase();
    this.f("color_hex").value = hex;
    this.f("color_picker").value = hex;
    this.clearError("color_hex");
    this.dirty = true;
    this.toast(`Kleur ${hex} overgenomen`);
  }

  // ---------- fouten ----------
  clearError(name) {
    const el = this.form.querySelector(`.err[data-for="${name}"]`);
    if (el) el.textContent = "";
    this.f(name)?.removeAttribute?.("aria-invalid");
  }

  clearErrors() {
    this.form.querySelectorAll(".err").forEach((el) => (el.textContent = ""));
    this.form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
    this.form.querySelector(".form-error").textContent = "";
  }

  showError(name, msg) {
    const el = this.form.querySelector(`.err[data-for="${name}"]`);
    const input = this.f(name);
    if (el) {
      el.textContent = msg;
      if (input?.setAttribute) input.setAttribute("aria-invalid", "true");
      return el;
    }
    this.form.querySelector(".form-error").textContent = msg;
    return this.form.querySelector(".form-error");
  }

  focusFirstError() {
    const el = this.form.querySelector(".err:not(:empty), .form-error:not(:empty)");
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    const input = el.closest(".field")?.querySelector("input, select, textarea");
    input?.focus({ preventScroll: true });
  }

  clientValidate(v) {
    let ok = true;
    const bad = (n, m) => { this.showError(n, m); ok = false; };
    if (!/^F\d{3}$/.test(v.id) && !/^\s*f\s*0*\d{1,3}\s*$/i.test(v.id)) bad("id", "Gebruik de vorm F###, bv. F012");
    for (const n of ["brand", "material", "color_name"]) if (!v[n]) bad(n, "Verplicht");
    if (!normalizeHex(v.color_hex)) bad("color_hex", "Ongeldige hexkleur, gebruik #RRGGBB");
    for (const [n, spec] of Object.entries(NUMBER_FIELDS)) {
      if (v[n] === "") continue;
      const x = /^-?\d*\.?\d+$/.test(v[n]) ? Number(v[n]) : NaN;
      if (!Number.isFinite(x)) bad(n, "Vul een getal in");
      else if (x < spec.min) bad(n, `Minimaal ${String(spec.min).replace(".", ",")}`);
      else if (x > spec.max) bad(n, `Maximaal ${String(spec.max).replace(".", ",")}`);
      else if (spec.int && !Number.isInteger(x)) bad(n, "Vul een geheel getal in");
    }
    if (v.finish === "multicolor" && !(v.extra_colors || []).length) bad("extra_colors", "Voeg minstens één extra kleur toe");
    return ok;
  }

  // ---------- opslaan ----------
  async save() {
    this.clearErrors();
    const v = this.values();
    if (!this.clientValidate(v)) { this.focusFirstError(); return; }

    const submit = this.form.querySelector('[type="submit"]');
    submit.disabled = true;
    submit.textContent = "Opslaan…";
    try {
      const isEdit = this.mode === "edit";
      const url = isEdit ? `/api/filaments/${this.original.id}` : "/api/filaments";
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(v),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 422 && Array.isArray(body.detail)) {
        for (const e of body.detail) this.showError(e.loc?.[1] ?? "", translateError(e));
        this.focusFirstError();
        return;
      }
      if (res.status === 409) { this.showError("id", body.detail); this.focusFirstError(); return; }
      if (!res.ok) throw new Error(body.detail || res.statusText);

      let saved = body;
      if (this.photoFile) {
        const fd = new FormData();
        fd.append("file", this.photoFile);
        const pr = await fetch(`/api/filaments/${saved.id}/photo`, { method: "POST", body: fd });
        const pb = await pr.json().catch(() => ({}));
        if (pr.ok) saved = pb;
        else this.toast(`Opgeslagen, maar de foto niet: ${pb.detail || pr.statusText}`);
      } else if (this.removePhoto) {
        saved = await this.api(`/api/filaments/${saved.id}/photo`, { method: "DELETE" });
      }
      this.dirty = false;
      this.dialog.close();
      this.onSaved(saved, this.mode);
      if (this.then) {
        const next = this.then;
        this.then = null;
        try { await next(saved); } catch (err) { this.toast(err.message); }
      }
    } catch (e) {
      this.form.querySelector(".form-error").textContent = `Opslaan mislukt: ${e.message}`;
    } finally {
      submit.disabled = false;
      submit.textContent = "Opslaan";
    }
  }

  confirmDiscard() {
    return !this.dirty || confirm("Wijzigingen niet opslaan?");
  }
}
