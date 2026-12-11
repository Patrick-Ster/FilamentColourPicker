// Installeerbare app: service worker registreren, updates melden, installeren, offline-status.
//
// Let op: service workers (en dus installeren en offline werken) bestaan alleen in een veilige
// context: https (bv. via cloudflared) of localhost. Via http://192.168.x.x werkt de site gewoon,
// maar zonder deze extra's.

export class Pwa {
  constructor({ toast, onChange }) {
    this.toast = toast;
    this.onChange = onChange || (() => {});  // knoppen (installeren, offline-balk) bijwerken
    this.deferred = null;                       // beforeinstallprompt-event (Chrome/Edge/Android)
    this.offlineData = false;                   // laatste gegevens kwamen uit de cache
    this.supported = "serviceWorker" in navigator && window.isSecureContext;
    this.standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    this.ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  async init() {
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferred = e;
      this.onChange();
    });
    window.addEventListener("appinstalled", () => {
      this.deferred = null;
      this.standalone = true;
      this.toast("Geïnstalleerd: Filament-wiel staat nu tussen je apps");
      this.onChange();
    });
    window.addEventListener("online", () => this.onChange());
    window.addEventListener("offline", () => this.onChange());
    if (!this.supported) return;
    try {
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      this.watchUpdates(reg);
      // Bij terugkeren naar de app even kijken of er een nieuwe versie is.
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    } catch (e) {
      console.warn("Service worker niet geregistreerd:", e);
    }
  }

  watchUpdates(reg) {
    const ask = (worker) => {
      if (!navigator.serviceWorker.controller) return; // eerste installatie: niets te verversen
      this.waiting = worker;
      this.onChange();
      this.toast("Nieuwe versie klaar — tik op Bijwerken in het menu, of herlaad");
    };
    if (reg.waiting) ask(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => { if (w.state === "installed") ask(w); });
    });
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloaded || !this.updating) return;
      reloaded = true;
      location.reload();
    });
  }

  update() {
    if (!this.waiting) return location.reload();
    this.updating = true;
    this.waiting.postMessage("skip-waiting");
  }

  get canInstall() { return Boolean(this.deferred) && !this.standalone; }
  get iosHint() { return this.ios && !this.standalone; }
  get offline() { return !navigator.onLine || this.offlineData; }

  async install() {
    if (!this.deferred) return false;
    this.deferred.prompt();
    const { outcome } = await this.deferred.userChoice.catch(() => ({ outcome: "dismissed" }));
    this.deferred = null;
    this.onChange();
    return outcome === "accepted";
  }

  // Door api() aangeroepen met elk antwoord: kwam het uit de offline-cache?
  noteResponse(res) {
    const off = res.headers.get("X-Offline") === "1";
    if (off !== this.offlineData) {
      this.offlineData = off;
      this.onChange();
    }
  }

  // Bij uitloggen: bewaarde gegevens van dit toestel wissen.
  static async clear() {
    if (!("caches" in window)) return;
    try { await Promise.all((await caches.keys()).map((k) => caches.delete(k))); } catch {}
  }
}
