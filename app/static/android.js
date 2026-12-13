// Brug naar de Android-app (map android/ in de repo). Doet niets in een gewone browser.
//
// De app laadt deze webapp in een WebView en zet daar het object `window.FilamentAndroid` in.
// Een WebView kent geen Web NFC en geen window.print(); dit bestand vult die aan met de native app,
// zodat tags.js en de labelpagina ongewijzigd werken:
//   • NDEFReader.scan()  → de app leest tags (ook Bambu-spooltags: MIFARE Classic, blokken uitgelezen)
//   • NDEFReader.write() → de app schrijft een link op de volgende tag
//   • window.print()     → het Android-afdrukmenu (ook "Opslaan als pdf")
// Een gewoon (klassiek) script, vóór app.js geladen, zodat "NDEFReader" in window al klopt.
(function () {
  "use strict";
  var native = window.FilamentAndroid;
  if (!native) return;
  document.documentElement.classList.add("in-app");

  // Taal: de app onthoudt hem voor alle pagina's (lokaal en server hebben elk een eigen localStorage)
  // en voor zijn eigen teksten. Nog niets in de app, wel in de webapp (versie 0.4.0): die keuze doorgeven.
  try {
    var appLang = native.lang ? native.lang() : "";
    if (appLang === "en" || appLang === "nl") localStorage.setItem("lang", appLang);
    else if (localStorage.getItem("lang") && native.setLang) native.setLang(localStorage.getItem("lang"));
  } catch (e) {}

  // ---------- lokale modus: de gegevens staan in de app zelf (geen server) ----------
  // De API draait dan in de app (Kotlin, mobile/shared). fetch("/api/…") en EventSource("/api/events")
  // gaan via window.FilamentLocal; een WebView geeft de body van POST-verzoeken niet door aan de app.
  var local = window.FilamentLocal;
  if (local) {
    document.documentElement.classList.add("local-mode");
    // Geen service worker: alles komt al uit de app.
    try { delete Navigator.prototype.serviceWorker; } catch (e) {}

    var calls = {}, callId = 1;
    var b64 = function (buf) {
      var bytes = new Uint8Array(buf), out = "", chunk = 0x8000;
      for (var i = 0; i < bytes.length; i += chunk) out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      return btoa(out);
    };
    var unb64 = function (text) {
      var bin = atob(text || ""), out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    };
    window.__localReply = function (id, status, headers, body) {
      var c = calls[id];
      if (!c) return;
      delete calls[id];
      var nobody = status === 204 || status === 304;
      c.resolve(new Response(nobody ? null : unb64(body), { status: status, headers: headers || {} }));
    };
    var realFetch = window.fetch.bind(window);
    var isLocalApi = function (url) {
      try {
        var u = new URL(url, location.href);
        return u.origin === location.origin && (u.pathname.indexOf("/api/") === 0 || u.pathname === "/healthz");
      } catch (e) { return false; }
    };
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!isLocalApi(url)) return realFetch(input, init);
      var req = new Request(input, init);
      var u = new URL(req.url);
      return req.arrayBuffer().then(function (buf) {
        return new Promise(function (resolve, reject) {
          var id = callId++;
          calls[id] = { resolve: resolve, reject: reject };
          local.call(id, req.method, u.pathname + u.search, req.headers.get("Content-Type") || "", buf.byteLength ? b64(buf) : "");
        });
      });
    };

    // Live-gebeurtenissen (scans, printopdrachten): de app roept __localEvent(type, json) aan.
    var sources = new Set();
    window.__localEvent = function (type, data) {
      sources.forEach(function (es) { es._dispatch(type, data); });
    };
    var RealEventSource = window.EventSource;
    function LocalEventSource(url) {
      if (!isLocalApi(url)) return new RealEventSource(url);
      this.url = url;
      this.readyState = 1;
      this.onopen = this.onmessage = this.onerror = null;
      this._l = {};
      sources.add(this);
      var self = this;
      setTimeout(function () { self._dispatch("open"); }, 0);
    }
    LocalEventSource.prototype.addEventListener = function (type, fn) { (this._l[type] = this._l[type] || []).push(fn); };
    LocalEventSource.prototype.removeEventListener = function (type, fn) {
      var l = this._l[type] || [], i = l.indexOf(fn);
      if (i >= 0) l.splice(i, 1);
    };
    LocalEventSource.prototype.close = function () { this.readyState = 2; sources.delete(this); };
    LocalEventSource.prototype._dispatch = function (type, data) {
      var ev = type === "open" ? new Event("open") : new MessageEvent(type, { data: data });
      var handler = type === "open" ? this.onopen : type === "message" ? this.onmessage : null;
      if (typeof handler === "function") handler.call(this, ev);
      (this._l[type] || []).forEach(function (fn) { fn.call(this, ev); }, this);
    };
    window.EventSource = LocalEventSource;
  }

  var readers = new Set();   // NDEFReaders die nu scannen
  var writes = {};           // id → {resolve, reject} van een wachtende write()
  var nextId = 1;

  function bytes(b64) {
    var bin = atob(b64 || ""), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return new DataView(out.buffer);
  }

  function readingEvent(tag) {
    var ev = new Event("reading");
    ev.serialNumber = tag.serialNumber || "";
    ev.message = {
      records: (tag.records || []).map(function (r) {
        return { recordType: r.recordType, mediaType: r.mediaType || undefined, id: r.id || undefined,
                 encoding: r.encoding || undefined, lang: r.lang || undefined, data: bytes(r.data) };
      }),
    };
    return ev;
  }

  function sameOriginLink(tag) {
    for (var i = 0; i < (tag.records || []).length; i++) {
      var r = tag.records[i];
      if (r.recordType !== "url" && r.recordType !== "absolute-url") continue;
      try {
        var url = new URL(new TextDecoder().decode(bytes(r.data)), location.origin);
        if (url.origin === location.origin && /^\/(t|f)\//.test(url.pathname)) return url.href;
      } catch (e) {}
    }
    return null;
  }

  function postScan(tag) {
    var body = { uid: tag.uid, source: "android-app" };
    if (tag.blocks) body.blocks = tag.blocks;
    return fetch("/api/scan", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }).catch(function () {});
  }

  // De app roept dit aan bij elke tag die tegen de telefoon wordt gehouden.
  window.__filamentNfcTag = function (tag) {
    if (!tag || !tag.uid) return;
    var bambu = tag.blocks && Object.keys(tag.blocks).length > 0;
    // Bambu-spool: de server leest de blokken en stuurt het resultaat (met voorstel) via /api/events
    // terug naar alle open schermen, ook dit. Zo gaat het precies als bij de losse ESP32-lezer.
    if (bambu) return postScan(tag);
    if (readers.size) {
      readers.forEach(function (r) { r._emit(readingEvent(tag)); });
      return;
    }
    // Niemand luistert: een tag met een link naar deze app opent die; anders zoals een losse lezer.
    var link = sameOriginLink(tag);
    if (link) { location.href = link; return; }
    postScan(tag);
  };

  window.__filamentNfcError = function (message) {
    readers.forEach(function (r) {
      var ev = new Event("readingerror");
      ev.message = message;
      r._emitError(ev);
    });
  };

  window.__filamentNfcWritten = function (id, error) {
    var w = writes[id];
    if (!w) return;
    delete writes[id];
    if (error) w.reject(new DOMException(error, "NetworkError"));
    else w.resolve();
  };

  function NDEFReader() {
    this.onreading = null;
    this.onreadingerror = null;
    this._listeners = { reading: [], readingerror: [] };
  }
  NDEFReader.prototype.addEventListener = function (type, fn) { (this._listeners[type] || []).push(fn); };
  NDEFReader.prototype.removeEventListener = function (type, fn) {
    var l = this._listeners[type] || [];
    var i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  };
  NDEFReader.prototype._emit = function (ev) {
    if (typeof this.onreading === "function") this.onreading(ev);
    this._listeners.reading.forEach(function (fn) { fn(ev); });
  };
  NDEFReader.prototype._emitError = function (ev) {
    if (typeof this.onreadingerror === "function") this.onreadingerror(ev);
    this._listeners.readingerror.forEach(function (fn) { fn(ev); });
  };
  NDEFReader.prototype.scan = function (opts) {
    var self = this, signal = opts && opts.signal;
    var state = native.nfcState();
    if (state === "none") return Promise.reject(new DOMException("Deze telefoon heeft geen NFC", "NotSupportedError"));
    if (state === "off") {
      native.openNfcSettings();
      return Promise.reject(new DOMException("NFC staat uit: zet NFC aan en probeer opnieuw", "NotReadableError"));
    }
    if (signal && signal.aborted) return Promise.reject(new DOMException("Afgebroken", "AbortError"));
    readers.add(self);
    if (signal) signal.addEventListener("abort", function () { readers.delete(self); });
    return Promise.resolve();
  };
  NDEFReader.prototype.write = function (message, opts) {
    var signal = opts && opts.signal;
    var recs = (message && message.records) || (typeof message === "string" ? [{ recordType: "text", data: message }] : []);
    var url = null;
    for (var i = 0; i < recs.length; i++) {
      if (recs[i].recordType === "url" && typeof recs[i].data === "string") { url = recs[i].data; break; }
    }
    if (!url) return Promise.reject(new DOMException("De app kan alleen een link op een tag schrijven", "NotSupportedError"));
    if (native.nfcState() !== "on") return Promise.reject(new DOMException("NFC staat uit", "NotReadableError"));
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      writes[id] = { resolve: resolve, reject: reject };
      native.writeUrl(id, url);
      if (signal) signal.addEventListener("abort", function () {
        if (!writes[id]) return;
        native.cancelWrite(id);
        delete writes[id];
        reject(new DOMException("Afgebroken", "AbortError"));
      });
    });
  };
  window.NDEFReader = NDEFReader;

  window.print = function () { native.print(document.title || "Filament-wiel"); };

  // Systeembalken van de app in dezelfde kleur als het thema van de webapp (licht/donker/automatisch).
  var root = document.documentElement;
  function syncTheme() {
    var dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    if (native.setDark) native.setDark(dark);
  }
  syncTheme();
  new MutationObserver(syncTheme).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTheme);
})();
