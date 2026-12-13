// Browsertest bestellijst: wat erop staat (bijna op + met de hand), vorige en goedkoopste aankoop, afvinken,
// nieuwe spool haalt hem eraf, kopiëren, delen via de app, openen vanuit Voorraad/Vandaag/Meer, Engels.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: B });
  await ctx.addInitScript(() => localStorage.setItem('tour-done', '1'));
  const api = ctx.request;
  const spool = async (fid, body) => {
    const r = await api.post(`${B}/api/filaments/${fid}/spools`, { data: { net_weight: 1000, tare_weight: 200, status: 'open', remaining: 800, ...body } });
    if (!r.ok()) throw new Error(await r.text());
    return r.json();
  };
  // F001: twee eerdere aankopen (lege spools), nu bijna op. F002: ruim voorraad.
  await spool('F001', { status: 'empty', remaining: 0, price: 19.99, shop: 'Amazon' });
  await spool('F001', { remaining: 90, price: 24.99, shop: 'bol' });
  await spool('F002', { remaining: 900, price: 21.5, shop: 'bol' });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(B + '/f/F002'); await page.waitForSelector('.seg');
  await page.waitForSelector('#stock-section [data-sp="shop"]');
  await page.click('#stock-section [data-sp="shop"]');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('op de bestellijst'));
  check('kaart: op de bestellijst gezet', true);
  await page.click('#toast .toast-act');
  await page.waitForSelector('#shopping[open] .shop-list');
  const rows = await page.$$eval('#shopping .shop-item', (els) => els.map((e) => e.dataset.fid));
  check('bijna op eerst, met de hand daarna', JSON.stringify(rows) === '["F001","F002"]', JSON.stringify(rows));
  const f1 = (await page.textContent('#shopping [data-fid="F001"]')).replace(/\u00a0/g, ' ');
  check('vorige aankoop', f1.includes('Vorige keer € 24,99 bij bol'), f1.replace(/\s+/g, ' '));
  check('goedkoopste aankoop', f1.includes('Goedkoopst: € 19,99/kg bij Amazon'));
  check('status bijna op', f1.includes('bijna op') && f1.includes('nog 90 g'));
  check('met de hand: verwijderknop', await page.isVisible('#shopping [data-fid="F002"] [data-act="remove"]') && !(await page.isVisible('#shopping [data-fid="F001"] [data-act="remove"]')));
  await page.screenshot({ path: OUT + 'shopping.png' });

  // Kopiëren.
  await page.click('#shopping [data-act="copy"]');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('gekopieerd'));
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check('kopiëren: per winkel', clip.startsWith('Bestellijst Filament-wiel') && clip.includes('bol:\n- F001 ') && clip.includes('- F002 '), JSON.stringify(clip));

  // Afvinken: naar "Besteld", niet meer in de tekst.
  await page.check('#shopping [data-fid="F001"] [data-act="ordered"]');
  await page.waitForSelector('#shopping .shop-sub');
  check('afgevinkt: onder Besteld', (await page.$$eval('#shopping .shop-item.ordered', (els) => els.map((e) => e.dataset.fid))).join() === 'F001');
  const txt = await (await api.get(`${B}/api/shopping.txt`)).text();
  check('besteld niet meer te bestellen', !txt.includes('F001') && txt.includes('F002'));
  // Met de hand eraf.
  await page.click('#shopping [data-fid="F002"] [data-act="remove"]');
  await page.waitForFunction(() => !document.querySelector('#shopping [data-fid="F002"]'));
  check('van de lijst gehaald', true);
  // Klikken opent de kaart.
  await page.click('#shopping [data-fid="F001"] [data-act="pick"]');
  await page.waitForFunction(() => location.pathname === '/f/F001');
  check('klik opent het filament', await page.isHidden('#shopping[open]'));

  // Nieuwe spool → bestelling binnen → eraf (F001 heeft dan genoeg).
  await page.waitForTimeout(1100); // created_at heeft secondenprecisie
  await spool('F001', { status: 'sealed', remaining: 1000, price: 22, shop: 'bol' });
  await page.click('#stock-btn'); await page.waitForSelector('#stock[open]');
  await page.click('#stock [data-act="shopping"]');
  await page.waitForSelector('#shopping[open] .shop-empty');
  check('nieuwe spool: van de lijst', (await page.textContent('#shopping')).includes('Niets te bestellen'));
  await page.keyboard.press('Escape');

  // Vandaag: knop bij Bijna op.
  await spool('F003', { remaining: 40 });
  await page.click('#today-btn'); await page.waitForSelector('#today [data-act="shopping"]');
  await page.click('#today [data-act="shopping"]');
  await page.waitForSelector('#shopping[open] [data-fid="F003"]');
  check('Vandaag → Bestellijst', await page.isHidden('#today[open]'));
  check('zonder prijs', (await page.textContent('#shopping [data-fid="F003"]')).includes('Nog geen prijs bekend'));
  await page.keyboard.press('Escape');
  await ctx.close();

  // Telefoon in de app: Meer → Bestellijst, Delen via de app, Engels.
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  await phone.addInitScript(() => {
    localStorage.setItem('tour-done', '1'); localStorage.setItem('lang', 'en');
    window.__shared = [];
    window.FilamentAndroid = { version: () => '0.5.0', nfcState: () => 'none', openNfcSettings() {}, writeUrl() {}, cancelWrite() {},
      print() {}, setDark() {}, openSettings() {}, lang: () => 'en', setLang() {}, shareText: (t) => window.__shared.push(t) };
  });
  const p2 = await phone.newPage();
  p2.on('pageerror', (e) => errors.push(String(e)));
  await p2.goto(B + '/'); await p2.waitForSelector('#wheel .seg');
  await p2.click('[data-nav="more"]'); await p2.waitForSelector('#more [data-act="shopping"]');
  check('Meer: Bestellijst (Engels)', (await p2.textContent('#more [data-act="shopping"]')).includes('Shopping list'));
  await p2.click('#more [data-act="shopping"]');
  await p2.waitForSelector('#shopping[open] [data-fid="F003"]');
  const en = await p2.textContent('#shopping');
  check('Engels: kop en status', en.includes('Shopping list') && en.includes('running low') && en.includes('No price known yet'), en.replace(/\s+/g, ' ').slice(0, 200));
  await p2.click('#shopping [data-act="share"]');
  await p2.waitForFunction(() => window.__shared.length === 1);
  const shared = await p2.evaluate(() => window.__shared[0]);
  check('Delen via de app, Engelse tekst', shared.startsWith('Shopping list Filament wheel') && shared.includes('Shop unknown:\n- F003'), JSON.stringify(shared));
  await p2.screenshot({ path: OUT + 'shopping-phone-en.png' });
  await phone.close();

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})().catch((e) => { console.log('FAIL crash ' + e); process.exit(1); });
