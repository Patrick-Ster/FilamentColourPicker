// Browsertest RFID/NFC: losse lezer (POST /api/scan → live naar de browser), koppelen,
// spooltags, onbekende tags, /t/-links en telefoon-NFC (nagebootst). Verwacht seed/example.csv.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 860 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const hub = () => page.textContent('.hub-id');
  const api = ctx.request;
  const scan = (uid) => api.post(B + '/api/scan', { data: { uid, source: 'test-lezer' } }).then(r => r.json());
  const waitHub = (id) => page.waitForFunction((x) => document.querySelector('.hub-id')?.textContent === x, id, { timeout: 4000 }).then(() => true, () => false);
  const chips = () => page.locator('#tag-section .tag-chip').allTextContents();

  await page.goto(B + '/f/F001'); await page.waitForSelector('.seg');
  await page.waitForSelector('#tag-section .tags-row');
  check('kaart: tag-regel zonder tags', (await page.textContent('#tag-section')).includes('nog geen'));
  check('scanknop verborgen zonder Web NFC', await page.isHidden('#nfc-btn'));
  // wachten tot de live-verbinding staat
  await page.waitForFunction(() => true);
  for (let i = 0; i < 20 && (await scan('00000000')).listeners < 1; i++) await page.waitForTimeout(150);
  await page.waitForSelector('#tag[open]', { timeout: 3000 }).catch(() => {});
  check('onbekende scan van de lezer opent koppeldialoog', await page.isVisible('#tag[open]'));
  check('onbekende tag: ID ingevuld', (await page.inputValue('#tag [name=uid]')) === '00:00:00:00');
  await page.click('#tag [data-act="close"]');

  // ---- koppelen via dialoog; de lezer vult het ID in ----
  await page.click('[data-tag="add"]');
  await page.waitForSelector('#tag[open]');
  check('koppelen: filament voorgevuld', (await page.inputValue('#tag [name=filament]')) === 'F001');
  check('koppelen: wacht op tag', (await page.textContent('#tag .scan-state')).includes('Wacht'));
  await scan('04:A2:1B:7C');
  await page.waitForFunction(() => document.querySelector('#tag [name=uid]')?.value === '04:A2:1B:7C', null, { timeout: 3000 }).catch(() => {});
  check('scan tijdens dialoog vult het tag-ID in', (await page.inputValue('#tag [name=uid]')) === '04:A2:1B:7C');
  check('dialoog toont gelezen tag', await page.locator('#tag .scan-wait.got').count() === 1);
  await page.screenshot({ path: OUT + 'tag-link.png' });
  await page.click('#tag button[type=submit]');
  await page.waitForSelector('#tag[open]', { state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('#tag-section .tag-chip').length === 1, null, { timeout: 3000 }).catch(() => {});
  check('tag op de kaart', (await chips()).join().includes('04:A2:1B:7C'), JSON.stringify(await chips()));

  // ---- scan van een bekende tag draait het wiel ----
  await page.fill('#search', 'F009'); await page.keyboard.press('Enter');
  await waitHub('F009');
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    window.__frames = 0;
    new MutationObserver((ms) => { window.__frames += ms.length; })
      .observe(document.querySelector('.rings'), { attributes: true, subtree: true, attributeFilter: ['transform'] });
  });
  await scan('04a21b7c');
  check('scan → F001 gekozen', await waitHub('F001'));
  await page.waitForTimeout(800);
  const frames = await page.evaluate(() => window.__frames);
  check('wiel draait zichtbaar (animatie)', frames >= 5, `${frames} tussenstanden`);
  check('adres volgt', page.url().endsWith('/f/F001'));
  check('melding met filament', (await page.textContent('#toast')).includes('F001'));

  // ---- spooltag: filament van de spool + spool licht op ----
  const sp = await (await api.post(B + '/api/filaments/F004/spools', { data: { net_weight: 1000, tare_weight: 200 } })).json();
  await api.post(B + '/api/tags', { data: { uid: 'AABBCCDD', spool_id: sp.id } });
  await scan('AABBCCDD');
  check('spooltag → F004', await waitHub('F004'));
  await page.waitForSelector(`#stock-section .spool[data-id="${sp.id}"].flash`, { timeout: 3000 }).catch(() => {});
  check('spool licht op', await page.locator(`#stock-section .spool[data-id="${sp.id}"].flash`).count() === 1);
  await page.waitForFunction(() => document.querySelectorAll('#tag-section .tag-chip').length === 1, null, { timeout: 3000 }).catch(() => {});
  check('spooltag op kaart van F004', (await chips()).join().includes('spool #' + sp.id));
  await page.screenshot({ path: OUT + 'tag-card.png' });

  // ---- scan terwijl een ander venster open is: alleen een melding ----
  await page.click('#edit'); await page.waitForSelector('#editor[open]');
  await scan('04A21B7C');
  await page.waitForTimeout(600);
  check('open venster: geen wisseling', (await hub()) === 'F004' && await page.isVisible('#editor[open]'));
  check('open venster: melding', (await page.textContent('#toast')).includes('sluit eerst'));
  await page.keyboard.press('Escape');

  // ---- /t/-links ----
  await page.goto(B + '/t/04:a2:1b:7c'); await page.waitForSelector('.seg');
  check('/t/<uid> → /f/F001', page.url().endsWith('/f/F001') && (await hub()) === 'F001');
  await page.goto(B + `/t/AABBCCDD`); await page.waitForSelector('.seg');
  check('/t/<spooltag> → F004 met spool', page.url().includes('/f/F004') && (await hub()) === 'F004');
  await page.goto(B + '/t/DEADBEEF'); await page.waitForSelector('#tag[open]');
  check('/t/<onbekend> → koppeldialoog', (await page.inputValue('#tag [name=uid]')) === 'DE:AD:BE:EF');
  await page.fill('#tag [name=filament]', 'F002'); await page.press('#tag [name=filament]', 'Tab');
  await page.waitForTimeout(300);
  await page.click('#tag button[type=submit]');
  check('onbekende tag gekoppeld aan F002', await waitHub('F002'));

  // ---- ontkoppelen ----
  await page.waitForFunction(() => document.querySelectorAll('#tag-section .tag-chip').length === 1, null, { timeout: 3000 }).catch(() => {});
  await page.click('#tag-section [data-tag="remove"]');
  await page.waitForFunction(() => document.querySelector('#tag-section')?.textContent.includes('nog geen'), null, { timeout: 3000 }).catch(() => {});
  check('tag ontkoppeld', (await page.textContent('#tag-section')).includes('nog geen'));

  // ---- telefoon: Web NFC nagebootst ----
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  phone.on('pageerror', e => errors.push(String(e)));
  await phone.addInitScript(() => {
    window.__readers = [];
    window.NDEFReader = class { constructor() { window.__readers.push(this); } async scan() { window.__scanning = true; } async write(m) { window.__written = m; } };
    window.__tap = (serialNumber, url) => {
      const enc = new TextEncoder();
      const message = { records: url ? [{ recordType: 'url', data: enc.encode(url) }] : [] };
      for (const r of window.__readers) r.onreading?.({ serialNumber, message });
    };
  });
  await phone.goto(B + '/f/F003'); await phone.waitForSelector('.seg');
  // Op de telefoon staat Scan in de onderbalk (in plaats van Kleur).
  check('telefoon: scanknop in onderbalk', await phone.isVisible('[data-nav="scan"]') && !(await phone.isVisible('[data-nav="match"]')));
  await phone.tap('[data-nav="scan"]');
  await phone.waitForFunction(() => window.__scanning === true);
  check('telefoon: scannen actief', await phone.locator('#nfc-btn.active').count() === 1);
  await phone.waitForSelector('[data-nav="scan"].active', { timeout: 2000 }).catch(() => {});
  check('telefoon: onderbalk toont scannen', await phone.locator('[data-nav="scan"].active').count() === 1);
  await phone.evaluate(() => window.__tap('04:a2:1b:7c'));
  await phone.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F001', null, { timeout: 4000 }).catch(() => {});
  check('telefoon: tag → F001', (await phone.textContent('.hub-id')) === 'F001');
  await phone.evaluate((o) => window.__tap('11:22:33:44', o + '/f/F006'), B);
  await phone.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F006', null, { timeout: 4000 }).catch(() => {});
  check('telefoon: link /f/F006 op tag', (await phone.textContent('.hub-id')) === 'F006');
  await phone.evaluate(() => window.__tap('99:88:77:66'));
  await phone.waitForSelector('#tag[open]', { timeout: 3000 }).catch(() => {});
  check('telefoon: onbekende tag → koppelen', (await phone.inputValue('#tag [name=uid]').catch(() => '')) === '99:88:77:66');
  await phone.check('#tag [name=write]');
  await phone.tap('#tag button[type=submit]');
  await phone.waitForFunction(() => !!window.__written, null, { timeout: 3000 }).catch(() => {});
  const written = await phone.evaluate(() => window.__written?.records?.[0]?.data);
  check('telefoon: link op tag geschreven', written === B + '/t/99887766', String(written));
  const over = await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check('telefoon: geen horizontale scroll', !over);
  await phone.tap('#card [data-tab="stock"]'); await phone.waitForSelector('#card.full');
  await phone.waitForTimeout(350);
  await phone.screenshot({ path: OUT + 'tag-mobile.png' });

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
