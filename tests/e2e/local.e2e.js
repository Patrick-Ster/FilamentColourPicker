// Browsertest van de lokale modus van de Android-app: de webapp draait op https://appassets.androidplatform.net
// en praat via window.FilamentLocal met de API in de app (zie app/static/android.js en MainActivity.LocalBridge).
// Hier speelt de testserver (BASE_URL) de app: GET's van die origin gaan erheen (zoals shouldInterceptRequest),
// en FilamentLocal.call stuurt het verzoek door en antwoordt met window.__localReply, net als de app.
const { chromium, devices } = require('playwright');
const B = process.env.BASE_URL || 'http://localhost:8090';
const ORIGIN = 'https://appassets.androidplatform.net';

const FAKE_NATIVE = () => {
  window.FilamentAndroid = {
    version: () => '0.3.0', nfcState: () => 'none', openNfcSettings() {}, writeUrl() {}, cancelWrite() {},
    print() {}, setDark() {}, openSettings() { window.__settings = true; },
    // Back-up naar map: het systeemvenster "kiest" meteen Documents/Filament, kopiëren duurt even.
    backupFolder: () => JSON.stringify(window.__bf || { folder: null, last: null, copied: 0, error: null }),
    chooseBackupFolder() { window.__bfCalls = (window.__bfCalls || 0) + 1;
      setTimeout(() => { window.__bf = { folder: 'Filament', last: null, copied: 0, error: null }; window.__backupFolder(window.__bf); }, 50); },
    syncBackupFolder() { setTimeout(() => { window.__bf = { ...window.__bf, last: Date.now(), copied: 2 }; window.__backupFolder(window.__bf); }, 300); },
    clearBackupFolder() { window.__bf = null; setTimeout(() => window.__backupFolder({ folder: null, last: null, copied: 0, error: null }), 0); },
  };
  window.FilamentLocal = {
    call: (id, method, url, type, body) => {
      window.__fwCall(method, url, type, body).then((r) => window.__localReply(id, r.status, r.headers, r.body));
    },
  };
};

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const errors = [];
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const bridged = [];

  await ctx.exposeFunction('__fwCall', async (method, url, type, body) => {
    bridged.push(`${method} ${url}`);
    const headers = type ? { 'content-type': type } : {};
    const r = await fetch(B + url, { method, headers, body: body ? Buffer.from(body, 'base64') : undefined, redirect: 'manual' });
    const out = {};
    r.headers.forEach((v, k) => { out[k] = v; });
    return { status: r.status, headers: out, body: Buffer.from(await r.arrayBuffer()).toString('base64') };
  });
  await ctx.addInitScript(FAKE_NATIVE);
  const direct = [];
  await ctx.route(ORIGIN + '/**', async (route) => {
    const req = route.request();
    const path = req.url().slice(ORIGIN.length);
    direct.push(`${req.method()} ${path}`);
    const r = await fetch(B + path, { method: req.method() });
    const headers = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    await route.fulfill({ status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) });
  });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(ORIGIN + '/');
  await page.waitForSelector('#wheel .seg');

  check('lokale modus aan', await page.evaluate(() => document.documentElement.classList.contains('local-mode')));
  check('geen service worker', await page.evaluate(() => !('serviceWorker' in navigator)));
  check('filamenten via de brug', bridged.some((c) => c.startsWith('GET /api/filaments')), bridged.slice(0, 3).join(', '));
  check('API niet rechtstreeks', !direct.some((c) => c.includes('/api/')), direct.filter((c) => c.includes('/api/')).join(', '));
  check('wiel heeft segmenten', (await page.locator('#wheel .seg').count()) > 0);

  // POST met JSON
  const made = await page.evaluate(async () => {
    const r = await fetch('/api/filaments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brand: 'Lokaal', material: 'PLA', color_name: 'Groen', color_hex: '#00aa00' }) });
    return { status: r.status, body: await r.json() };
  });
  check('POST via de brug', made.status === 201 || made.status === 200, JSON.stringify(made).slice(0, 80));
  check('nieuw ID', /^F\d{3}$/.test(made.body.id || ''));

  // 422 met foutenlijst
  const bad = await page.evaluate(async () => {
    const r = await fetch('/api/filaments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return { status: r.status, body: await r.json() };
  });
  check('422 met foutenlijst', bad.status === 422 && Array.isArray(bad.body.detail));

  // 204 zonder body
  const del = await page.evaluate(async (id) => (await fetch(`/api/filaments/${id}`, { method: 'DELETE' })).status, made.body.id);
  check('DELETE', del === 204 || del === 200, String(del));

  // multipart (import, proef)
  const imp = await page.evaluate(async () => {
    const fd = new FormData();
    fd.append('file', new Blob(['brand,material,color_name,color_hex\nX,PLA,Rood,#ff0000\n'], { type: 'text/csv' }), 'a.csv');
    const r = await fetch('/api/import?dry_run=true', { method: 'POST', body: fd });
    return { status: r.status, body: await r.json() };
  });
  check('multipart-import via de brug', imp.status === 200, JSON.stringify(imp.body).slice(0, 100));

  // EventSource-vervanger
  const ev = await page.evaluate(() => new Promise((resolve) => {
    const es = new EventSource('/api/events');
    let opened = false;
    es.onopen = () => { opened = true; };
    es.addEventListener('scan', (e) => { es.close(); resolve({ opened, data: e.data }); });
    setTimeout(() => window.__localEvent('scan', JSON.stringify({ type: 'scan', uid: '04AABB' })), 50);
    setTimeout(() => resolve({ opened, data: null }), 2000);
  }));
  check('live-gebeurtenis komt binnen', ev.opened && ev.data && JSON.parse(ev.data).uid === '04AABB', JSON.stringify(ev));

  // foto's en statische bestanden gaan rechtstreeks (shouldInterceptRequest)
  check('statische bestanden rechtstreeks', direct.some((c) => c.startsWith('GET /static/app.js')));

  // menu: opslag van de app
  await page.reload(); await page.waitForSelector('#wheel .seg');
  await page.click('[data-nav="more"]');
  await page.waitForSelector('#more[open]');
  check('menu: opslag van de app', (await page.textContent('#more')).includes('Opslag van de app'));
  await page.click('#more [data-act="appServer"]');
  check('menu → keuzescherm van de app', await page.evaluate(() => window.__settings === true));

  // Instellingen: back-up naar een map (alleen in de app zonder server).
  await page.reload(); await page.waitForSelector('#wheel .seg');
  await page.click('[data-nav="more"]'); await page.waitForSelector('#more[open]');
  await page.click('#more [data-act="settings"]');
  await page.waitForSelector('#settings .backup-folder');
  check('map: nog niet gekozen', (await page.textContent('.backup-folder')).includes('Nog geen map gekozen'));
  await page.click('.backup-folder [data-act="bf-choose"]');
  await page.waitForFunction(() => document.querySelector('.backup-folder').textContent.includes('Map: Filament'));
  check('map gekozen via systeemvenster', await page.evaluate(() => window.__bfCalls === 1));
  await page.click('.backup-folder [data-act="bf-sync"]');
  check('nu kopiëren: bezig', (await page.textContent('.backup-folder')).includes('bezig'));
  await page.waitForFunction(() => document.querySelector('.backup-folder').textContent.includes('laatst gekopieerd'));
  check('nu kopiëren: klaar', true);
  await page.screenshot({ path: (process.env.SHOTS_DIR || 'shots/') + 'local-backup-folder.png' });
  await page.click('.backup-folder [data-act="bf-clear"]');
  await page.waitForFunction(() => document.querySelector('.backup-folder').textContent.includes('Nog geen map'));
  check('stoppen', true);

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})().catch((e) => { console.log('FAIL crash ' + e); process.exit(1); });
