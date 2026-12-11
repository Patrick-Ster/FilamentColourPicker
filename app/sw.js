// Filament-wiel service worker (geïnstalleerde app en offline gebruik).
// De server vult de versie en de precache-lijst in (zie render_sw in main.py, route /sw.js).
//
// Strategie
//   • /static/*?v=…   cache-first: het adres verandert per versie, dus de inhoud nooit.
//   • pagina's (/, /f/…) network-first; offline de laatst geladen pagina.
//   • GET /api/* (gegevens) network-first; offline de laatst bekende antwoorden, met de kop
//     X-Offline: 1 zodat de app kan melden dat het oude gegevens zijn.
//   • Wijzigingen (POST/PUT/DELETE), live-events, exports en foto-uploads: nooit uit de cache.
const VERSION = "__VERSION__";
const SHELL = `fw-shell-${VERSION}`;
const DATA = "fw-data";
const PRECACHE = __PRECACHE__;
const NO_CACHE_API = [/^\/api\/events/, /^\/api\/export/, /\.csv$/, /\.zip$/, /^\/api\/import/, /^\/api\/backups/];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // Eén voor één: een ontbrekend bestand mag de installatie niet blokkeren.
    await Promise.all(PRECACHE.map((url) => cache.add(new Request(url, { credentials: "same-origin" })).catch(() => {})));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("fw-shell-") && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") self.skipWaiting();
  if (event.data === "clear-data") event.waitUntil(Promise.all([caches.delete(DATA)]));
});

// Alleen goede, eigen antwoorden bewaren (geen doorverwijzing naar de loginpagina).
const cacheable = (res) => res && res.ok && res.type === "basic" && !res.redirected;

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (cacheable(res)) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreVary: true });
    if (!hit) throw err;
    const headers = new Headers(hit.headers);
    headers.set("X-Offline", "1");
    return new Response(await hit.blob(), { status: hit.status, statusText: hit.statusText, headers });
  }
}

async function page(request) {
  try {
    const res = await fetch(request);
    if (cacheable(res)) (await caches.open(SHELL)).put("/", res.clone());
    return res;
  } catch {
    // De app leest het filament-ID zelf uit de URL, dus "/" werkt ook voor /f/F012.
    const hit = (await caches.match("/")) || (await caches.match(request));
    return hit || new Response(OFFLINE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
}

async function cacheFirst(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (cacheable(res)) (await caches.open(SHELL)).put(request, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin || req.method !== "GET") return;
  const path = url.pathname;
  if (req.mode === "navigate") {
    // Login, tags en de labelpagina (server-gegenereerd, niet offline nodig) gewoon via het netwerk.
    if (path === "/login" || path === "/logout" || path === "/labels" || path.startsWith("/t/")) return;
    event.respondWith(page(req));
  } else if (path.startsWith("/static/") || path.startsWith("/photos/")) {
    event.respondWith(cacheFirst(req));
  } else if (path.startsWith("/api/") && !NO_CACHE_API.some((re) => re.test(path))) {
    event.respondWith(networkFirst(req, DATA));
  }
});

const OFFLINE_HTML = `<!DOCTYPE html><html lang="nl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Filament-wiel · offline</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f3f2ee;color:#1b1b1f;text-align:center;padding:1.5rem}
@media (prefers-color-scheme:dark){body{background:#0e0e10;color:#ececf0}}button{font:inherit;padding:.6rem 1.2rem;border-radius:10px;border:1px solid #8885;background:none;color:inherit}</style>
<div><h1 style="font-size:1.3rem">Geen verbinding</h1><p>Filament-wiel is niet bereikbaar en er is nog geen kopie op dit toestel.</p>
<button onclick="location.reload()">Opnieuw proberen</button></div></html>`;
