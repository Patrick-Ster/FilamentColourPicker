// Browsertest van de brug naar de Android-app (app/static/android.js). De native app wordt nagebootst
// met een window.FilamentAndroid dat de aanroepen bijhoudt; tags "lezen" = window.__filamentNfcTag(…)
// aanroepen zoals MainActivity dat doet.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const pad = (bytes) => { const b = Buffer.alloc(16); Buffer.from(bytes).copy(b); return b.toString('hex').toUpperCase(); };
const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16LE(x, i * 2)); return b; };
const f32 = (x) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return b; };
const blocks = {
  1: pad(Buffer.from('A00-R0\0\0GFA00')),
  2: pad(Buffer.from('PLA')),
  4: pad(Buffer.from('PLA Matte')),
  5: pad(Buffer.concat([Buffer.from([0xC6, 0x28, 0x28, 0xFF]), u16(1000), Buffer.alloc(2), f32(1.75)])),
  6: pad(u16(55, 8, 1, 55, 230, 190)),
};
const b64 = (s) => Buffer.from(s).toString('base64');

const FAKE_NATIVE = () => {
  window.__calls = [];
  const log = (name, ...args) => window.__calls.push([name, ...args]);
  window.FilamentAndroid = {
    version: () => '0.1.0',
    nfcState: () => 'on',
    openNfcSettings: () => log('openNfcSettings'),
    writeUrl: (id, url) => log('writeUrl', id, url),
    cancelWrite: (id) => log('cancelWrite', id),
    print: (title) => log('print', title),
    setDark: (dark) => log('setDark', dark),
    openSettings: () => log('openSettings'),
    scanQr: () => log('scanQr'),
  };
};

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  await ctx.addInitScript(FAKE_NATIVE);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // 404 = onbekende tag opzoeken (/api/tags/<uid>): hoort bij de koppelflow.
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('status of 404')) errors.push(m.text()); });
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const calls = (name) => page.evaluate((n) => window.__calls.filter((c) => c[0] === n), name);
  const tag = (t) => page.evaluate((x) => window.__filamentNfcTag(x), t);
  const hub = () => page.textContent('.hub-id');
  const waitHub = (id) => page.waitForFunction((x) => document.querySelector('.hub-id')?.textContent === x, id, { timeout: 5000 }).catch(() => {});
  const scans = [];
  page.on('request', (r) => { if (r.url().endsWith('/api/scan') && r.method() === 'POST') scans.push(r.postDataJSON()); });

  await page.goto(B + '/'); await page.waitForSelector('#wheel .seg');
  // SSE-verbinding moet open zijn voordat scans via de server terugkomen.
  for (let i = 0; i < 30; i++) {
    const r = await (await ctx.request.post(B + '/api/scan', { data: { uid: 'FFFFFFF0', source: 'warmup' } })).json();
    if (r.listeners >= 1) break;
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

  check('klasse in-app op <html>', await page.evaluate(() => document.documentElement.classList.contains('in-app')));
  check('NDEFReader aanwezig', await page.evaluate(() => typeof window.NDEFReader === 'function'));
  check('Scan in de onderbalk (NFC via de app)', await page.isVisible('[data-nav="scan"]'));
  check('thema doorgegeven (licht)', (await calls('setDark')).some((c) => c[1] === false));

  // ---- tag met link naar een filament, zonder dat de webapp scant: opent het filament ----
  await tag({ uid: '0411223344', serialNumber: '04:11:22:33:44', records: [{ recordType: 'url', data: b64(B + '/f/F004') }] });
  await page.waitForURL(/\/f\/F004/, { timeout: 5000 }).catch(() => {});
  await page.waitForSelector('#wheel .seg');
  await waitHub('F004');
  check('NDEF-link /f/F004 opent het filament', (await hub()) === 'F004', await hub());

  // ---- gekoppelde tag, niet scannend: via /api/scan en de server terug ----
  await ctx.request.post(B + '/api/tags', { data: { uid: '04AABBCCDD', filament_id: 'F002' } });
  for (let i = 0; i < 30; i++) {
    const r = await (await ctx.request.post(B + '/api/scan', { data: { uid: 'FFFFFFF1', source: 'warmup' } })).json();
    if (r.listeners >= 1) break;
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(500); // koppeldialoog van de opwarm-scan afwachten en sluiten
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  scans.length = 0;
  await tag({ uid: '04AABBCCDD', serialNumber: '04:aa:bb:cc:dd', records: [] });
  await waitHub('F002');
  check('gekoppelde tag selecteert F002', (await hub()) === 'F002', await hub());
  check('scan ging naar /api/scan met bron android-app', scans.some((s) => s.uid === '04AABBCCDD' && s.source === 'android-app'), JSON.stringify(scans));

  // ---- scannen aan via de onderbalk: tag gaat direct naar de webapp ----
  await page.click('[data-nav="scan"]');
  await page.waitForTimeout(200);
  check('scannen staat aan', await page.evaluate(() => document.querySelector('[data-nav="scan"]').classList.contains('active')));
  scans.length = 0;
  await tag({ uid: '04AABBCCDD', serialNumber: '04:aa:bb:cc:dd', records: [] });
  await page.waitForTimeout(300);
  check('scannend: geen omweg via /api/scan', scans.length === 0, JSON.stringify(scans));
  await page.click('[data-nav="scan"]'); // weer uit

  // ---- onbekende tag: koppeldialoog ----
  await tag({ uid: '04DEADBEEF', serialNumber: '04:de:ad:be:ef', records: [] });
  await page.waitForSelector('#tag[open]', { timeout: 5000 }).catch(() => {});
  check('onbekende tag opent koppeldialoog', await page.isVisible('#tag[open]'));
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

  // ---- Bambu-spooltag: blokken naar de server, kaart met gegevens ----
  scans.length = 0;
  await tag({ uid: '11223355', serialNumber: '11:22:33:55', records: [], blocks });
  await page.waitForSelector('#tag[open] .bambu-card', { timeout: 5000 }).catch(() => {});
  check('Bambu: blokken naar /api/scan', scans.some((s) => s.uid === '11223355' && s.blocks && s.blocks['5']));
  const card = ((await page.textContent('#tag .bambu-card').catch(() => '')) || '').replace(/ /g, ' ');
  check('Bambu-kaart met tag-gegevens', card.includes('PLA Matte') && card.includes('1.000 g'), card.slice(0, 120));
  await page.screenshot({ path: OUT + 'android-bambu.png' });

  // ---- link op een tag schrijven ----
  const writing = page.evaluate(() => new NDEFReader().write({ records: [{ recordType: 'url', data: location.origin + '/t/04DEADBEEF' }] }).then(() => 'ok', (e) => e.message));
  await page.waitForTimeout(100);
  const w = await calls('writeUrl');
  check('write() vraagt de app om te schrijven', w.length === 1 && w[0][2].endsWith('/t/04DEADBEEF'));
  await page.evaluate((id) => window.__filamentNfcWritten(id, null), w[0][1]);
  check('write() klaar na bevestiging', (await writing) === 'ok');
  const failing = page.evaluate(() => new NDEFReader().write({ records: [{ recordType: 'url', data: 'x' }] }).then(() => 'ok', (e) => e.message));
  await page.waitForTimeout(100);
  const w2 = (await calls('writeUrl')).pop();
  await page.evaluate((id) => window.__filamentNfcWritten(id, 'Deze tag is beveiligd tegen schrijven'), w2[1]);
  check('write() geeft de foutmelding van de app door', (await failing).includes('beveiligd'));
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

  // ---- menu Meer ----
  await page.click('[data-nav="more"]');
  await page.waitForSelector('#more[open] .more-item');
  check('Meer: serveradres van de app', await page.isVisible('#more [data-act="appServer"]'));
  check('Meer: geen installeeradvies in de app', !(await page.isVisible('#more [data-act="install"]')) && !(await page.isVisible('#more .more-hint')));
  await page.click('#more [data-theme="dark"]');
  await page.waitForTimeout(150);
  check('donker thema doorgegeven aan de app', (await calls('setDark')).some((c) => c[1] === true));
  await page.click('#more [data-theme="auto"]');
  await page.screenshot({ path: OUT + 'android-more.png' });
  await page.click('#more [data-act="appServer"]');
  check('serveradres opent de instellingen van de app', (await calls('openSettings')).length === 1);

  // ---- labels: afdrukken via de app ----
  await page.goto(B + '/labels?format=a4-24&which=selected&id=F001');
  await page.click('#print');
  await page.waitForTimeout(200);
  const p = await calls('print');
  check('Afdrukken op de labelpagina gaat via de app', p.length === 1 && /Labels/.test(p[0][1]), JSON.stringify(p));

  // ---- snelkoppelingen van de app: ?open=search en ?open=today ----
  await page.goto(B + '/?open=search'); await page.waitForSelector('#wheel .seg');
  await page.waitForTimeout(300);
  check('snelkoppeling Zoek F-nummer zet de cursor in het zoekveld', await page.evaluate(() => document.activeElement?.id === 'search'));
  check('snelkoppeling haalt ?open= uit de adresbalk', await page.evaluate(() => !location.search.includes('open=')));

  // ---- QR-code scannen (scanner van Play-services) ----
  await page.goto(B + '/'); await page.waitForSelector('#wheel .seg');
  await page.click('[data-nav="more"]');
  await page.click('#more [data-act="qrScan"]');
  check('Meer → QR-code scannen roept de scanner aan', (await calls('scanQr')).length === 1);
  await page.evaluate(() => window.__qrResult('filamentwiel://f/F003', null));
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F003');
  check('QR filamentwiel://f/F003 opent F003', true);
  await page.evaluate(() => window.__qrResult('https://filament.voorbeeld.nl/f/F005', null));
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F005');
  check('QR met serveradres opent F005', true);
  await page.evaluate(() => window.__qrResult('iets anders', null));
  await page.waitForFunction(() => /niet herkend/.test(document.querySelector('#toast')?.textContent || ''));
  check('onbekende QR-code: melding', true);

  // ---- gewone browser: niets veranderd ----
  const plain = await browser.newContext({ ...devices['Pixel 7'] });
  const pp = await plain.newPage();
  await pp.goto(B + '/'); await pp.waitForSelector('#wheel .seg');
  check('gewone browser: geen NDEFReader-nabootsing', await pp.evaluate(() => !('NDEFReader' in window) && !document.documentElement.classList.contains('in-app')));
  check('gewone browser: geen app-menu-item', await pp.evaluate(() => !document.querySelector('[data-act="appServer"]')));
  await pp.click('[data-nav="more"]');
  check('gewone browser: geen QR-scanner in Meer', await pp.locator('#more [data-act="qrScan"]').count() === 0);

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
