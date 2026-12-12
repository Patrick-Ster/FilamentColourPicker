import { icon } from "./icons.js";
import { LANGS, lang, setLang, startI18n } from "./i18n.js";
// Rondleiding bij de eerste start: een paar stappen die elk één onderdeel van het scherm aanwijzen
// (spotlight met een uitlegkaartje). Opnieuw te starten via Instellingen. Daarna "tour-done" in
// localStorage. In automatische browsertests (navigator.webdriver) start hij niet vanzelf, zodat
// bestaande tests niet op een venster stuiten; tests die hem willen zien zetten "tour-force".

const DONE = "tour-done";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const visible = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

const STEPS = [
  { title: "Welkom bij Filament-wiel", lang: true,
    text: "Een kleurenwiel van je filamentsamples, met voorraad, kalibratie en verbruik. In een minuut zie je waar alles zit." },
  { title: "Het wiel", target: ["#wheel"],
    text: "Elk segment is een filament. Draai met slepen, scrollen of de pijltjestoetsen; klik op een kleur voor de kaart met temperaturen, kalibratie en voorraad." },
  { title: "Zoeken en filteren", target: [".search", '[data-nav="search"]'],
    text: "Zoek op ID (F012), merk, kleur of type. Met het filter toon je alleen wat op voorraad is, bijna op is of moet drogen." },
  { title: "Nieuw filament toevoegen", target: ["#new"],
    text: "Hier maak je een filament aan. Zoek het op in de filamentdatabase: merk, temperaturen en spoolgewicht worden dan ingevuld." },
  { title: "Vandaag, voorraad en meer", target: ['[data-nav="more"]', ".top-actions"],
    text: "Wat er in de printer zit, wat bijna op is of moet drogen, prints uit de slicer, statistieken, labels, back-ups en instellingen." },
  { title: "Beginnen", empty: true,
    text: "Geen gegevens? Laad de voorbeelddata via Import/export, of begin met je eerste filament." },
];

export class Tour {
  constructor({ isEmpty } = {}) {
    this.isEmpty = isEmpty || (() => false);
    this.dialog = document.createElement("dialog");
    this.dialog.id = "tour";
    this.dialog.className = "tour";
    this.dialog.setAttribute("aria-label", "Rondleiding");
    document.body.append(this.dialog);
    this.dialog.addEventListener("cancel", (e) => { e.preventDefault(); this.finish(); });
    this.dialog.addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (act === "next") this.go(this.i + 1);
      else if (act === "prev") this.go(this.i - 1);
      else if (act === "skip" || act === "done") this.finish();
      else if (act === "lang") this.chooseLang(b.dataset.lang);
    });
    this.place = () => this.position();
  }

  // Vanzelf bij de eerste start.
  maybeStart() {
    if (localStorage.getItem(DONE)) return false;
    if (navigator.webdriver && !localStorage.getItem("tour-force")) return false;
    this.start();
    return true;
  }

  start() {
    const again = "Je vindt de rondleiding terug bij Instellingen.";
    this.steps = STEPS.map((s) => (s.empty ? { ...s, text: this.isEmpty() ? s.text : "", after: again } : s));
    addEventListener("resize", this.place);
    if (!this.dialog.open) this.dialog.showModal();
    this.go(0);
  }

  async chooseLang(l) {
    if (l === lang()) return;
    if (l === "nl") return setLang("nl"); // terug naar Nederlands: opnieuw laden (de rondleiding loopt dan opnieuw)
    setLang("en", false);
    await startI18n(); // vertaalt de pagina meteen, zonder herladen
    this.go(this.i);
  }

  go(i) {
    this.i = Math.max(0, Math.min(i, this.steps.length - 1));
    const s = this.steps[this.i];
    const last = this.i === this.steps.length - 1;
    this.target = (s.target || []).map((sel) => document.querySelector(sel)).find(visible) || null;
    this.dialog.innerHTML = `
      <div class="tour-spot"${this.target ? "" : " hidden"}></div>
      <div class="tour-card" role="document">
        <p class="tour-step">Stap ${this.i + 1} van ${this.steps.length}</p>
        <h2>${esc(s.title)}</h2>
        ${s.text ? `<p>${esc(s.text)}</p>` : ""}
        ${s.after ? `<p class="hint-text">${esc(s.after)}</p>` : ""}
        ${s.lang ? `<div class="segmented tour-lang" role="radiogroup" aria-label="Taal / Language" data-no-i18n>
          ${LANGS.map(([k, l]) => `<button type="button" role="radio" data-act="lang" data-lang="${k}" aria-checked="${k === lang()}">${l}</button>`).join("")}</div>` : ""}
        <div class="tour-foot">
          ${last ? "" : `<button type="button" class="btn ghost" data-act="skip">Overslaan</button>`}
          <span class="spacer"></span>
          ${this.i ? `<button type="button" class="btn" data-act="prev">Vorige</button>` : ""}
          ${last ? `<button type="button" class="btn primary" data-act="done">${icon("check")}Beginnen</button>`
                 : `<button type="button" class="btn primary" data-act="next">Volgende</button>`}
        </div>
      </div>`;
    this.position();
    this.dialog.querySelector(".tour-card .primary").focus();
  }

  position() {
    if (!this.dialog.open) return;
    const spot = this.dialog.querySelector(".tour-spot");
    const card = this.dialog.querySelector(".tour-card");
    card.style.top = card.style.left = "";
    card.classList.toggle("center", !this.target);
    if (!this.target) return;
    const pad = 6;
    const r = this.target.getBoundingClientRect();
    Object.assign(spot.style, { top: `${r.top - pad}px`, left: `${r.left - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    const vw = innerWidth, vh = innerHeight;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    // Onder, boven, rechts of links van het doel: de eerste plek waar het kaartje helemaal past.
    // Past het nergens (groot doel op een klein scherm), dan onderin over het doel heen.
    const gap = pad + 12;
    const midX = Math.min(Math.max(8, r.left + r.width / 2 - cw / 2), vw - cw - 8);
    const midY = Math.min(Math.max(8, r.top + r.height / 2 - ch / 2), vh - ch - 8);
    const spots = [
      [r.bottom + gap, midX], [r.top - gap - ch, midX],
      [midY, r.right + gap], [midY, r.left - gap - cw],
    ];
    const fits = ([t, l]) => t >= 8 && l >= 8 && t + ch <= vh - 8 && l + cw <= vw - 8;
    const [top, left] = spots.find(fits) || [vh - ch - 8, (vw - cw) / 2];
    card.style.top = `${top}px`;
    card.style.left = `${left}px`;
  }

  finish() {
    localStorage.setItem(DONE, "1");
    removeEventListener("resize", this.place);
    this.dialog.close();
  }
}
