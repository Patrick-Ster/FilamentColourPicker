// Filamentkaart als onderblad op de telefoon (tot 700 px breed).
//
// Twee standen:
//   • peek — alleen de kop (greep, kleurbol met naam, tabbladen) boven de onderbalk; het wiel blijft
//     bruikbaar en de kaart volgt het wiel.
//   • full — het blad schuift omhoog en toont de inhoud van het gekozen tabblad; het wiel erachter wordt
//     gedimd. Terug met omlaag slepen, tikken op de kop of de achtergrond, Escape of de terugknop van
//     Android (het blad zet daarvoor een eigen stap in de geschiedenis).
//
// Op grotere schermen doet deze klasse niets: CSS toont dan alle onderdelen onder elkaar.
import { MOBILE } from "./mobile.js";

const TAB_KEY = "filament-wiel.card-tab";
const TABS = ["settings", "stock", "notes"];

export class CardSheet {
  constructor(card) {
    this.card = card;
    this.mq = matchMedia(MOBILE);
    this.full = false;
    this.tab = sessionStorage.getItem(TAB_KEY) || "settings";
    if (!TABS.includes(this.tab)) this.tab = "settings";
    this.drag = null;
    this.justDragged = false;
  }

  get active() { return this.mq.matches; }

  init() {
    this.backdrop = document.getElementById("sheet-backdrop");
    this.backdrop?.addEventListener("click", () => this.collapse());
    this.card.addEventListener("pointerdown", (e) => this.down(e));
    this.card.addEventListener("pointermove", (e) => this.move(e));
    this.card.addEventListener("pointerup", (e) => this.up(e));
    this.card.addEventListener("pointercancel", (e) => this.up(e, true));
    this.card.addEventListener("click", (e) => this.click(e), true);
    // Tabbladen met de pijltjestoetsen (WAI-ARIA tabs-patroon).
    this.card.addEventListener("keydown", (e) => {
      const tab = e.target.closest?.(".card-tabs [data-tab]");
      if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      const all = [...this.card.querySelectorAll(".card-tabs [data-tab]")];
      let i = all.indexOf(tab);
      i = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length;
      this.showTab(all[i].dataset.tab);
      all[i].focus();
      e.preventDefault();
      e.stopPropagation();
    });
    addEventListener("popstate", () => { if (this.full) this.set(false, { fromHistory: true }); });
    addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.full && !document.querySelector("dialog[open]")) this.collapse();
    });
    this.mq.addEventListener("change", () => { if (!this.active) this.set(false); this.measure(); });
    addEventListener("resize", () => this.measure());
    this.measure();
  }

  // Na elke nieuwe kaartinhoud: tabblad en stand opnieuw toepassen, kophoogte meten.
  rendered() {
    const tabs = [...this.card.querySelectorAll(".card-tabs [data-tab]")].map((b) => b.dataset.tab);
    this.showTab(tabs.includes(this.tab) ? this.tab : "settings", { remember: false });
    this.card.classList.toggle("full", this.full);
    this.card.querySelector(".sheet-grip")?.setAttribute("aria-expanded", String(this.full));
    this.measure();
  }

  // Hoogte van de kop = hoogte van het blad in de peek-stand. Ook gebruikt voor ruimte onder het wiel.
  measure() {
    const root = document.documentElement;
    if (!this.active) { root.style.removeProperty("--peek"); return; }
    const head = this.card.querySelector(".sheet-head") || this.card.querySelector(".card-empty");
    const h = head ? Math.ceil(head.getBoundingClientRect().height) : 0;
    if (h) root.style.setProperty("--peek", `${Math.min(h, 260)}px`);
  }

  showTab(name, { remember = true } = {}) {
    this.tab = name;
    if (remember) sessionStorage.setItem(TAB_KEY, name);
    this.card.querySelectorAll(".card-tabs [data-tab]").forEach((b) => {
      const on = b.dataset.tab === name;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    this.card.querySelectorAll(".card-panel").forEach((p) => p.classList.toggle("active", p.dataset.panel === name));
  }

  open(tab) {
    if (tab && this.card.querySelector(`.card-tabs [data-tab="${tab}"]`)) this.showTab(tab);
    if (this.active) this.set(true);
  }

  collapse() {
    if (!this.full) return;
    // Eigen geschiedenisstap terugnemen; popstate klapt het blad dan in.
    if (history.state?.sheet) history.back();
    else this.set(false);
  }

  set(full, { fromHistory = false } = {}) {
    full = Boolean(full) && this.active && Boolean(this.card.querySelector(".sheet-head"));
    if (full === this.full) return;
    this.full = full;
    this.card.classList.toggle("full", full);
    document.body.classList.toggle("sheet-open", full);
    if (this.backdrop) this.backdrop.hidden = !full;
    this.card.querySelector(".sheet-grip")?.setAttribute("aria-expanded", String(full));
    if (full) {
      if (!history.state?.sheet) history.pushState({ ...(history.state || {}), sheet: 1 }, "", location.href);
      this.card.scrollTop = 0;
    } else {
      this.card.scrollTop = 0;
      if (!fromHistory && history.state?.sheet) history.replaceState({ ...history.state, sheet: 0 }, "", location.href);
    }
  }

  toggle() { if (this.full) this.collapse(); else this.set(true); }

  // ---------- slepen aan de kop ----------
  down(e) {
    if (!this.active || e.button > 0) return;
    const head = e.target.closest(".sheet-head");
    if (!head) return;
    this.drag = { y: e.clientY, t: performance.now(), h: this.card.getBoundingClientRect().height, id: e.pointerId, moving: false };
  }

  move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dy = e.clientY - d.y;
    if (!d.moving) {
      if (Math.abs(dy) < 8) return;
      d.moving = true;
      this.card.setPointerCapture?.(e.pointerId);
      this.card.classList.add("dragging");
      d.max = this.maxHeight();
      d.min = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--peek")) || 120;
    }
    const h = Math.max(d.min * 0.85, Math.min(d.max, d.h - dy));
    this.card.style.height = `${h}px`;
    d.last = { h, dy, t: performance.now() };
    e.preventDefault();
  }

  up(e, cancelled = false) {
    const d = this.drag;
    this.drag = null;
    if (!d || !d.moving) return;
    this.card.classList.remove("dragging");
    this.card.style.height = "";
    this.justDragged = true;
    setTimeout(() => (this.justDragged = false), 50);
    if (cancelled || !d.last) return;
    const v = d.last.dy / Math.max(1, d.last.t - d.t); // px/ms, positief = omlaag
    const middle = (d.min + d.max) / 2;
    const toFull = v < -0.35 ? true : v > 0.35 ? false : d.last.h > middle;
    if (toFull) this.set(true);
    else this.collapse();
  }

  maxHeight() {
    // Gelijk aan de CSS-hoogte van het volle blad.
    const nav = document.querySelector(".bottom-nav")?.getBoundingClientRect().height || 0;
    return innerHeight - nav - 48;
  }

  // Tik op de kop: in- of uitklappen. Tik op een tabblad: dat tabblad, blad open.
  click(e) {
    if (!this.active) {
      return;
    }
    if (this.justDragged) { e.preventDefault(); e.stopPropagation(); return; }
    const tab = e.target.closest(".card-tabs [data-tab]");
    if (tab) {
      const same = tab.dataset.tab === this.tab;
      this.showTab(tab.dataset.tab);
      if (!this.full) this.set(true);
      else if (same) this.card.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (e.target.closest(".sheet-grip, .card-hero")) this.toggle();
  }
}
