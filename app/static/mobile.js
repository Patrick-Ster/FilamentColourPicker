// Telefoonbediening: onderbalk (Wiel · Zoeken · Scan/Kleur · Voorraad · Meer), het menu "Meer"
// en de kopbalk die bij omlaag scrollen wegschuift. De knoppen doen niets zelf: ze roepen de
// bestaande acties van de app aan, zodat desktop en telefoon precies hetzelfde gedrag hebben.
import { icon } from "./icons.js";

export const MOBILE = "(max-width: 700px)";

const THEME_CHOICES = [
  { key: "auto", label: "Auto", icon: "sun-moon" },
  { key: "light", label: "Licht", icon: "sun" },
  { key: "dark", label: "Donker", icon: "moon" },
];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export class Mobile {
  // actions: { wheel, search, scan, match, stock, newFilament, stats, labels, transfer, settings, log, logout, themeChanged }
  // info(): { user, version, scanning } — actuele stand voor het menu
  constructor({ pwa, actions, info }) {
    this.pwa = pwa;
    this.actions = actions;
    this.info = info || (() => ({}));
    this.nav = document.querySelector(".bottom-nav");
    this.sheet = document.getElementById("more");
    this.mq = matchMedia(MOBILE);
  }

  init({ nfc }) {
    // Met Web NFC (Chrome op Android) is scannen belangrijker dan kleur zoeken; dat gaat dan naar "Meer".
    this.nfc = nfc;
    this.nav.querySelector('[data-nav="scan"]').hidden = !nfc;
    this.nav.querySelector('[data-nav="match"]').hidden = nfc;
    this.nav.addEventListener("click", (e) => {
      const b = e.target.closest("[data-nav]");
      if (!b) return;
      const key = b.dataset.nav;
      if (key === "more") return this.openMore();
      this.actions[key]?.();
    });
    this.sheet.addEventListener("click", (e) => {
      if (e.target === this.sheet) return this.sheet.close();
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (act === "theme") {
        window.setTheme?.(b.dataset.theme);
        this.actions.themeChanged?.();
        this.renderMore();
        return;
      }
      this.sheet.close();
      if (act === "install") this.pwa.install();
      else if (act === "update") this.pwa.update();
      else if (act === "appServer") window.FilamentAndroid?.openSettings();
      else this.actions[act]?.();
    });
    this.hideOnScroll();
    this.sync();
  }

  get active() { return this.mq.matches; }

  // Kopbalk wegschuiven bij omlaag scrollen, terug bij omhoog scrollen of bovenaan.
  hideOnScroll() {
    let last = scrollY;
    let ticking = false;
    const run = () => {
      ticking = false;
      const y = scrollY;
      const hide = this.active && y > 80 && y > last + 4 && !document.querySelector(".search input:focus");
      const show = y < 80 || y < last - 4;
      if (hide) document.body.classList.add("chrome-hidden");
      else if (show) document.body.classList.remove("chrome-hidden");
      if (Math.abs(y - last) > 4) last = y;
    };
    addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(run); } }, { passive: true });
  }

  showChrome() { document.body.classList.remove("chrome-hidden"); }

  // Scanstatus en installeerbaarheid in de onderbalk weergeven.
  sync() {
    const scan = this.nav.querySelector('[data-nav="scan"]');
    scan.classList.toggle("active", Boolean(this.info().scanning));
    const more = this.nav.querySelector('[data-nav="more"]');
    more.classList.toggle("dot", Boolean(this.pwa.waiting));
    if (this.sheet.open) this.renderMore();
  }

  openMore() {
    this.renderMore();
    this.sheet.showModal();
  }

  renderMore() {
    const { user, version } = this.info();
    const theme = window.getTheme?.() || "auto";
    const item = (act, ic, label, sub = "") =>
      `<button type="button" class="more-item" data-act="${act}">${icon(ic)}<span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></button>`;
    let app = "";
    // In de Android-app: geen installeeradvies, wel het serveradres van de app.
    if (window.FilamentAndroid) {
      app = (this.pwa.waiting ? item("update", "refresh-cw", "Bijwerken", "Er staat een nieuwe versie klaar") : "") +
        (window.FilamentLocal && window.__fwMode !== "copy"
          ? item("appServer", "smartphone", "Opslag van de app", "Gegevens staan op deze telefoon · eigen server kiezen")
          : item("appServer", "smartphone", "Serveradres van de app", "Thuis- en extern adres wijzigen"));
    }
    else if (this.pwa.waiting) app = item("update", "refresh-cw", "Bijwerken", "Er staat een nieuwe versie klaar");
    else if (this.pwa.canInstall) app = item("install", "download-cloud", "App installeren", "Op je beginscherm, zonder adresbalk");
    else if (this.pwa.iosHint) app = `<p class="more-hint">${icon("smartphone")}<span>Installeren op iPhone/iPad: tik in Safari op <strong>Deel</strong> en kies <strong>Zet op beginscherm</strong>.</span></p>`;
    else if (!this.pwa.supported && !this.pwa.standalone) app = `<p class="more-hint">${icon("smartphone")}<span>Installeren en offline werken kan alleen via <strong>https</strong> (bv. je cloudflared-adres) of localhost.</span></p>`;
    this.sheet.innerHTML = `
      <div class="sheet">
        <div class="sheet-grip" aria-hidden="true"></div>
        <div class="more-list">
          ${item("today", "calendar-check", "Vandaag", "Printer, drogen, bijna op, laatste verbruik")}
          ${item("newFilament", "plus", "Nieuw filament")}
          ${window.FilamentAndroid?.scanQr ? item("qrScan", "qr-code", "QR-code scannen", "Label van een sample of spool") : ""}
          ${this.nfc ? item("match", "palette", "Kleur zoeken", "Welk filament komt het dichtst bij?") : ""}
          ${item("advice", "sparkles", "Printadvies", "Welk filament past bij je print?")}
          ${item("shopping", "shopping-cart", "Bestellijst", "Wat bijna op is, met de vorige winkel")}
          ${item("stats", "chart-column", "Statistieken")}
          ${item("printFile", "printer", "Print uit bestand", "G-code of gesliced 3MF registreren")}
          ${item("log", "history", "Logboek")}
          ${item("labels", "qr-code", "QR-labels printen", "Stickers met een QR-code per sample")}
          ${item("transfer", "arrow-down-up", "Import / export")}
          ${item("settings", "sliders-horizontal", "Instellingen", "Bijna op, droogtermijnen, back-up, QR-adres")}
        </div>
        <div class="more-theme" role="group" aria-label="Thema">
          ${THEME_CHOICES.map((t) => `<button type="button" data-act="theme" data-theme="${t.key}" aria-pressed="${t.key === theme}">${icon(t.icon)}<span>${t.label}</span></button>`).join("")}
        </div>
        ${app}
        ${user ? item("logout", "log-out", "Uitloggen", `Ingelogd als ${user}`) : ""}
        <p class="more-version">${esc(version || "")}</p>
      </div>`;
  }
}
