// Ongedaan maken: verwijderen gebeurt pas na een paar seconden. Tot dan staat er een melding met de
// knop "Ongedaan maken". Het item is meteen uit beeld (de app filtert `hidden()`).
// Bij weggaan van de pagina of de app op de achtergrond zetten wordt alles wat nog wacht direct
// verstuurd. Een verzoek tijdens het sluiten kan de browser laten vallen; daarom staat elk wachtend
// verwijderverzoek ook in localStorage en wordt het bij de volgende start alsnog uitgevoerd.
export const UNDO_MS = 7000;
const STORE = "pending-deletes";

const readStore = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
const writeStore = (m) => {
  try { Object.keys(m).length ? localStorage.setItem(STORE, JSON.stringify(m)) : localStorage.removeItem(STORE); } catch {}
};

export class Pending {
  // send(path): DELETE-verzoek, gooit bij een fout. onError(key, e), onDone(key).
  constructor({ send, onError, onDone } = {}) {
    this.items = new Map(); // key → { path, timer }
    this.send = send;
    this.onError = onError;
    this.onDone = onDone;
    addEventListener("pagehide", () => this.flushAll());
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") this.flushAll(); });
  }

  // Overgebleven verzoeken van een vorige keer (pagina gesloten binnen de wachttijd) alsnog uitvoeren.
  async resume() {
    const left = readStore();
    for (const [key, path] of Object.entries(left)) {
      try { await this.send(path); } catch (e) { if (!e.status) continue; } // netwerkfout: volgende start opnieuw
      const m = readStore(); delete m[key]; writeStore(m);
    }
    return Object.keys(left).length;
  }

  // key: bv. "filament:F012" of "spool:7"; path: het API-pad voor DELETE.
  add(key, path, ms = UNDO_MS) {
    this.flush(key);
    const timer = setTimeout(() => this.flush(key), ms);
    this.items.set(key, { path, timer });
    const m = readStore(); m[key] = path; writeStore(m);
  }

  has(key) { return this.items.has(key); }

  // Alle sleutels met een voorvoegsel, zonder het voorvoegsel ("filament:" → ["F012"]).
  hidden(prefix) {
    return new Set([...this.items.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
  }

  cancel(key) {
    const it = this.items.get(key);
    if (!it) return false;
    clearTimeout(it.timer);
    this.items.delete(key);
    const m = readStore(); delete m[key]; writeStore(m);
    return true;
  }

  async flush(key) {
    const it = this.items.get(key);
    if (!it) return;
    clearTimeout(it.timer);
    this.items.delete(key);
    try {
      await this.send(it.path);
      const m = readStore(); delete m[key]; writeStore(m);
      this.onDone?.(key);
    } catch (e) {
      // Antwoord van de server (bv. 409): niet opnieuw proberen. Netwerkfout: bij de volgende start opnieuw.
      if (e.status) { const m = readStore(); delete m[key]; writeStore(m); }
      this.onError?.(key, e);
    }
  }

  flushAll() { for (const k of [...this.items.keys()]) this.flush(k); }
}
