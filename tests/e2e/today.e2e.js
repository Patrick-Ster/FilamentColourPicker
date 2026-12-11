// Browsertest 12d: spool-⋯-menu, voorraadmarkeringen in het wiel en het overzicht Vandaag.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const post = (path, body) => page.request.post(B + path, { data: body }).then(r => r.json());
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

  // Gegevens: F001 bijna op en lang open (moet drogen), F002 ruim en in de printer, met een print.
  const low = await post('/api/filaments/F001/spools', { net_weight: 1000, status: 'open', remaining: 90, opened_at: ago(200) });
  const ok = await post('/api/filaments/F002/spools', { net_weight: 1000, status: 'open', remaining: 900, opened_at: ago(1) });
  await post(`/api/spools/${ok.id}/load`, { printer: 'Kobra 3', slot: 1 });
  await post('/api/usage', { printer: 'Kobra 3', slot: 1, grams: 42, job: 'clip.gcode' });

  await page.goto(B + '/f/F001'); await page.waitForSelector('.seg');
  for (const w of [1200, 1024, 760]) {
    await page.setViewportSize({ width: w, height: 900 });
    const hb = await page.evaluate(() => [document.querySelector('.topbar').getBoundingClientRect().height, document.documentElement.scrollWidth <= innerWidth]);
    check(`kopbalk één rij op ${w}px`, hb[0] < 70 && hb[1], JSON.stringify(hb));
  }
  await page.setViewportSize({ width: 1200, height: 900 });

  // ---- wielmarkeringen ----
  const seg = (id) => page.locator(`.seg:has(title:text-matches("^${id} "))`);
  check('F001: oranje rand (bijna op)', await seg('F001').locator('.seg-low').count() === 1);
  check('F001: droogstip', await seg('F001').locator('.seg-dry').count() === 1);
  check('F002: geen markering', await seg('F002').locator('.seg-low, .seg-dry').count() === 0);
  check('titel noemt de status', (await seg('F001').locator('title').textContent()).includes('bijna op · moet drogen'));
  const legend = await page.textContent('#finish-legend');
  check('legenda legt markeringen uit', legend.includes('bijna op') && legend.includes('moet drogen'), legend);
  await page.locator('.wheel-wrap').screenshot({ path: OUT + 'wheel-marks.png' });

  // ---- spool-⋯-menu ----
  await page.waitForSelector('#stock-section .spool');
  const actions = await page.$$eval('#stock-section .spool:first-child .spool-actions > .btn', (b) => b.map((x) => x.dataset.sp));
  check('zichtbaar: Gewogen, Verbruik, Gedroogd (termijn over)', JSON.stringify(actions) === '["weigh","use","dried"]', JSON.stringify(actions));
  const menuBtn = page.locator('#stock-section .spool:first-child [data-menu]');
  check('menu dicht', (await menuBtn.getAttribute('aria-expanded')) === 'false' && !(await page.isVisible('#stock-section [role="menu"]')));
  await menuBtn.click();
  check('menu open', (await menuBtn.getAttribute('aria-expanded')) === 'true');
  const items = await page.$$eval('#stock-section [role="menu"]:not([hidden]) [role="menuitem"]', (b) => b.map((x) => x.dataset.sp));
  check('menu: In printer, Wijzigen (Gedroogd staat al als knop)', JSON.stringify(items) === '["load","edit"]', JSON.stringify(items));
  check('focus op eerste item', await page.evaluate(() => document.activeElement?.dataset.sp === 'load'));
  await page.keyboard.press('ArrowDown');
  check('pijl omlaag → volgende', await page.evaluate(() => document.activeElement?.dataset.sp === 'edit'));
  await page.screenshot({ path: OUT + 'spool-menu.png' });
  await page.keyboard.press('Escape');
  check('Escape sluit, focus terug op knop', (await menuBtn.getAttribute('aria-expanded')) === 'false' && await page.evaluate(() => document.activeElement?.hasAttribute('data-menu')));
  await menuBtn.click();
  await page.mouse.click(30, 870);
  check('klik ernaast sluit', (await menuBtn.getAttribute('aria-expanded')) === 'false');
  await menuBtn.click();
  await page.click('#stock-section [role="menuitem"][data-sp="edit"]');
  await page.waitForSelector('#spool[open]');
  check('menu-item opent spoolvenster', await page.isVisible('#spool[open]'));
  check('menu dicht na keuze', (await menuBtn.getAttribute('aria-expanded')) === 'false');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#spool[open]', { state: 'detached' }).catch(() => {});

  // ---- Vandaag ----
  await page.click('#today-btn');
  await page.waitForSelector('#today[open] .today-sec');
  const txt = await page.textContent('#today');
  check('kerncijfers: 1 print, 42 g', /Prints vandaag\s*1/.test(txt) && txt.includes('42 g'), txt.slice(0, 120));
  const secs = await page.$$eval('#today .today-sec', (s) => s.map((x) => [x.querySelector('h3').textContent.trim(), x.querySelectorAll('.today-row').length]));
  check('in printer: F002 Kobra 3 slot 1', txt.includes('Kobra 3 · slot 1'), JSON.stringify(secs));
  check('moet drogen: F001', secs.find((s) => s[0].startsWith('Moet drogen'))?.[1] === 1);
  check('bijna op: F001', secs.find((s) => s[0].startsWith('Bijna op'))?.[1] === 1);
  check('laatste verbruik: clip.gcode', txt.includes('clip.gcode') && txt.includes('vandaag'));
  await page.screenshot({ path: OUT + 'today.png' });
  await page.click('#today [data-dried]');
  await page.waitForFunction(() => document.querySelector('#today')?.textContent.includes('Geen open spools over hun droogtermijn'), null, { timeout: 4000 }).catch(() => {});
  check('Gedroogd vanuit Vandaag', (await page.textContent('#today')).includes('Geen open spools over hun droogtermijn'));
  await page.waitForTimeout(300);
  check('droogstip weg uit het wiel', await seg('F001').locator('.seg-dry').count() === 0);
  // Live: een nieuwe print verschijnt terwijl Vandaag openstaat
  await post('/api/usage', { printer: 'Kobra 3', slot: 1, grams: 8, job: 'live.gcode' });
  await page.waitForFunction(() => document.querySelector('#today')?.textContent.includes('live.gcode'), null, { timeout: 4000 }).catch(() => {});
  check('Vandaag ververst live bij een print', (await page.textContent('#today')).includes('live.gcode'));
  await page.click('#today .today-open[data-open="F002"]');
  await page.waitForSelector('#today[open]', { state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F002', null, { timeout: 3000 }).catch(() => {});
  check('regel → filament gekozen', (await page.textContent('.hub-id')) === 'F002');

  // ---- telefoon ----
  const m = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
  m.on('pageerror', e => errors.push(String(e)));
  await m.goto(B + '/?open=today'); await m.waitForSelector('#today[open] .today-sec', { timeout: 5000 }).catch(() => {});
  check('telefoon: snelkoppeling ?open=today', await m.isVisible('#today[open]'));
  check('telefoon: geen horizontale scroll in Vandaag', await m.evaluate(() => { const b = document.querySelector('.today-body'); return b.scrollWidth <= b.clientWidth; }));
  await m.screenshot({ path: OUT + 'today-mobile.png' });
  await m.keyboard.press('Escape');
  await m.click('[data-nav="more"]');
  check('telefoon: Vandaag in Meer', await m.isVisible('#more [data-act="today"]'));
  await m.keyboard.press('Escape');
  await m.goto(B + '/f/F001'); await m.waitForSelector('.seg');
  await m.tap('#card [data-tab="stock"]'); await m.waitForSelector('#card.full');
  await m.waitForSelector('#stock-section .spool');
  await m.tap('#stock-section .spool:first-child [data-menu]');
  const box = await m.locator('#stock-section [role="menu"]:not([hidden])').boundingBox();
  const nav = await m.locator('.bottom-nav').boundingBox();
  check('telefoon: menu past boven de onderbalk', box && box.y + box.height <= nav.y && box.x >= 0, JSON.stringify(box));
  await m.screenshot({ path: OUT + 'spool-menu-mobile.png' });

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
