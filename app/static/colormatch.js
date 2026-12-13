// Kleur zoeken: kies een kleur (kiezer, pipet of uit een foto) en zie welke filamenten er het
// dichtst bij liggen, gemeten als kleurverschil voor het oog (CIEDE2000, berekend door de server).
import { icon } from "./icons.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const HEX = /^#?([0-9a-f]{6})$/i;
const STOCK = { ok: "op voorraad", low: "bijna op", empty: "op", unknown: "" };

export class ColorMatch {
  constructor({ api, onPick, onAdvice }) {
    this.api = api;
    this.onAdvice = onAdvice;   // (hex) → printadvies met deze kleur
    this.onPick = onPick;   // (id) → app selecteert het filament en draait het wiel
    this.dialog = document.getElementById("match");
    this.dialog.addEventListener("click", (e) => { if (e.target === this.dialog) this.dialog.close(); });
  }

  open(start) {
    const hex = HEX.test(start || "") ? `#${HEX.exec(start)[1]}`.toUpperCase() : localStorage.getItem("match-hex") || "#C62828";
    this.dialog.innerHTML = `
      <div class="editor match">
        <header class="editor-head">
          <h2>Kleur zoeken</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <p class="hint-text">Kies de kleur die je zoekt. Je ziet de filamenten die er het dichtst bij liggen.</p>
          <div class="match-pick">
            <input type="color" name="color" value="${hex}" aria-label="Kleur">
            <input name="hex" value="${hex}" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Hexcode">
            ${"EyeDropper" in window ? `<button type="button" class="btn" data-act="dropper">${icon("pipette")}Pipet</button>` : ""}
            <label class="btn file-btn">${icon("camera")}Uit foto<input type="file" accept="image/*" capture="environment" hidden></label>
          </div>
          <div class="match-photo" hidden>
            <canvas></canvas>
            <p class="hint-text">Tik of klik op de plek met de kleur.</p>
          </div>
          <label class="check"><input type="checkbox" name="in_stock"> Alleen filamenten op voorraad</label>
          ${this.onAdvice ? `<button type="button" class="btn small" data-act="advice">${icon("sparkles")}Printadvies met deze kleur</button>` : ""}
          <ol class="match-list" aria-live="polite"></ol>
        </div>
      </div>`;
    const $ = (sel) => this.dialog.querySelector(sel);
    const colorEl = $('[name=color]'), hexEl = $('[name=hex]'), list = $(".match-list");
    const stockEl = $('[name=in_stock]');
    stockEl.checked = localStorage.getItem("match-stock") === "1";
    let timer;
    const set = (v, fromText = false) => {
      const m = HEX.exec(v.trim());
      hexEl.toggleAttribute("aria-invalid", !m);
      if (!m) return;
      const h = `#${m[1]}`.toUpperCase();
      colorEl.value = h.toLowerCase();
      if (!fromText) hexEl.value = h;
      localStorage.setItem("match-hex", h);
      clearTimeout(timer);
      timer = setTimeout(() => this.search(h, stockEl.checked, list), 120);
    };
    colorEl.addEventListener("input", () => set(colorEl.value));
    hexEl.addEventListener("input", () => set(hexEl.value.startsWith("#") ? hexEl.value : `#${hexEl.value}`, true));
    stockEl.addEventListener("change", () => { localStorage.setItem("match-stock", stockEl.checked ? "1" : "0"); set(colorEl.value); });
    $('input[type=file]').addEventListener("change", (e) => { if (e.target.files[0]) this.photo(e.target.files[0], set); e.target.value = ""; });
    this.dialog.querySelector(".editor").addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "close") this.dialog.close();
      if (act === "advice") { this.dialog.close(); this.onAdvice(colorEl.value.toUpperCase()); }
      if (act === "dropper") {
        try { set((await new EyeDropper().open()).sRGBHex); } catch {}
      }
      const pick = e.target.closest("[data-pick]");
      if (pick) { this.dialog.close(); this.onPick(pick.dataset.pick); }
    });
    this.dialog.showModal();
    set(hex);
  }

  async search(hex, inStock, list) {
    let r;
    try {
      r = await this.api(`/api/match?hex=${encodeURIComponent(hex)}&limit=6${inStock ? "&in_stock=true" : ""}`);
    } catch (e) {
      list.innerHTML = `<li class="hint-text">${esc(e.message)}</li>`;
      return;
    }
    if (!r.matches.length) {
      list.innerHTML = `<li class="hint-text">Geen filamenten${inStock ? " op voorraad" : ""}.</li>`;
      return;
    }
    list.innerHTML = r.matches.map((m) => `
      <li><button type="button" data-pick="${esc(m.id)}">
        <span class="match-swatches"><span style="background:${esc(r.hex)}"></span><span style="background:${esc(m.matched_hex)}"></span></span>
        <span class="match-name"><strong>${esc(m.id)}</strong> ${esc(m.name)}${STOCK[m.stock] ? ` <span class="hint-text">· ${STOCK[m.stock]}</span>` : ""}</span>
        <span class="match-de de-${m.delta_e < 2 ? "same" : m.delta_e < 5 ? "near" : m.delta_e < 10 ? "rel" : "far"}" title="Kleurverschil ΔE (CIEDE2000): onder 2 zie je het alleen naast elkaar">
          ${esc(m.label)} <small>ΔE ${m.delta_e.toLocaleString("nl-NL", { maximumFractionDigits: 1 })}</small></span>
      </button></li>`).join("");
  }

  photo(file, set) {
    photoPick(this.dialog.querySelector(".match-photo"), file, set);
  }
}

// Foto: tonen op een canvas in `box` (met een <canvas>); klik = gemiddelde kleur van een klein
// vierkant (minder ruis). Ook gebruikt door het printadvies.
export function photoPick(box, file, set) {
  const canvas = box.querySelector("canvas");
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 900 / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(img.src);
    box.hidden = false;
    canvas.onclick = (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
      const y = Math.round(((e.clientY - rect.top) / rect.height) * canvas.height);
      const r = 4;
      const data = ctx.getImageData(Math.max(0, x - r), Math.max(0, y - r), r * 2 + 1, r * 2 + 1).data;
      let R = 0, G = 0, B = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) { R += data[i]; G += data[i + 1]; B += data[i + 2]; n++; }
      set("#" + [R, G, B].map((v) => Math.round(v / n).toString(16).padStart(2, "0")).join(""));
    };
  };
  img.src = URL.createObjectURL(file);
}
