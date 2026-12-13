// Browsertest van de offline kopie in de Android-app: de server is onbereikbaar en de webapp draait op de kopie
// (https://appassets.androidplatform.net, API via window.FilamentLocal). De testserver speelt de kopie; alleen
// /api/session (mode "copy") en /api/sync/status doen hier wat de app doet.
const { chromium, devices } = require('playwright');
const B = process.env.BASE_URL || 'http://localhost:8090';
const ORIGIN = 'https://appassets.androidplatform.net';
const OUT = process.env.SHOTS_DIR || 'shots/';

const FAKE_NATIVE = () => {
  window.FilamentAndroid = {
    version: () => '0.7.0', nfcState: () => 'none', openNfcSettings() {}, writeUrl() {}, cancelWrite() {},
    print() {}, setDark() {}, openSettings() {},
    backupFolder: () => JSON.stringify({ folder: null, last: null, copied: 0, error: null }),
    reconnect() { window.__reconnect = (window.__reconnect || 0) + 1; },
  };
  window.FilamentLocal = {
    call: (id, method, url, type, body) => {
      window.__fwCall(method, url, type, body).then((r) => window.__localReply(id, r.status, r.headers, r.body));
    },
  };
};

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  let pending = 0;

  async function setup(ctx) {
    await ctx.exposeFunction('__fwCall', async (method, url, type, body) => {
      const json = (status, v) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(v)).toString('base64') });
      if (url.startsWith('/api/sync/status')) return json(200, { pending, problems: [], pulled_at: '2026-12-13T13:05:00Z', last_error: null });
      const headers = type ? { 'content-type': type } : {};
      const r = await fetch(B + url, { method, headers, body: body ? Buffer.from(body, 'base64') : undefined, redirect: 'manual' });
      const buf = Buffer.from(await r.arrayBuffer());
      if (url.startsWith('/api/session')) return json(200, { ...JSON.parse(buf.toString()), mode: 'copy' });
      if (method !== 'GET' && r.status < 300) pending++;   // zoals de wachtrij in de app
      const out = {};
      r.headers.forEach((v, k) => { out[k] = v; });
      return { status: r.status, headers: out, body: buf.toString('base64') };
    });
    await ctx.addInitScript(FAKE_NATIVE);
    await ctx.route(ORIGIN + '/**', async (route) => {
      const path = route.request().url().slice(ORIGIN.length);
      const r = await fetch(B + path, { method: route.request().method() });
      const headers = {};
      r.headers.forEach((v, k) => { headers[k] = v; });
      await route.fulfill({ status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) });
    });
  }

  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  await ctx.addInitScript(() => localStorage.setItem('tour-done', '1'));
  await setup(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(ORIGIN + '/');
  await page.waitForSelector('#wheel .seg');
  await page.waitForSelector('#copy-bar:not([hidden])');
  const text = () => page.textContent('#copy-bar .copy-text');
  check('balk offline kopie', (await text()).includes('Offline: kopie van 13 dec'), await text());
  check('zonder wachtende wijzigingen', (await text()).includes('Wijzigingen gaan later naar de server'));

  // Een wijziging in de kopie: de balk telt mee.
  const r = await page.evaluate(async () => (await fetch('/api/filaments/F001/spools', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ remaining: 500, net_weight: 1000 }) })).status);
  check('wijziging in de kopie', r === 201, String(r));
  await page.waitForFunction(() => document.querySelector('#copy-bar .copy-text').textContent.includes('1 wijziging wacht op de server'), null, { timeout: 8000 });
  check('1 wachtende wijziging', true);

  await page.click('#copy-bar [data-act="reconnect"]');
  check('opnieuw verbinden roept de app aan', await page.evaluate(() => window.__reconnect === 1));
  await page.screenshot({ path: OUT + 'copy-bar.png' });

  // Instellingen: geen back-up-naar-map (back-ups staan op de server); Meer: serveradres.
  await page.click('[data-nav="more"]');
  await page.waitForSelector('#more[open]');
  const more = await page.textContent('#more');
  check('Meer: serveradres van de app', more.includes('Serveradres van de app') && !more.includes('Opslag van de app'), '');
  await page.click('#more [data-act="settings"]');
  await page.waitForSelector('#settings[open] [name="low_stock"]');
  check('instellingen zonder back-up naar map', !(await page.$('#settings .backup-folder')));
  await page.click('#settings [data-act="close"]');

  // Engels
  const en = await browser.newContext({ ...devices['Pixel 7'] });
  await en.addInitScript(() => { localStorage.setItem('tour-done', '1'); localStorage.setItem('lang', 'en'); });
  await setup(en);
  const p2 = await en.newPage();
  p2.on('pageerror', (e) => errors.push(String(e)));
  await p2.goto(ORIGIN + '/');
  await p2.waitForSelector('#copy-bar:not([hidden])');
  await p2.waitForFunction(() => document.querySelector('#copy-bar').textContent.includes('Offline: copy from'), null, { timeout: 8000 }).catch(() => {});
  const t2 = await p2.textContent('#copy-bar');
  check('Engels', t2.includes('Offline: copy from 13 Dec') && t2.includes('Reconnect') && t2.includes('1 change waiting for the server'), t2);
  await p2.screenshot({ path: OUT + 'copy-bar-en.png' });

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})().catch((e) => { console.log('FAIL crash ' + e); process.exit(1); });
