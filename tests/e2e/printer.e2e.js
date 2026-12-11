// Browsertest spool in printer + verbruik na een print (zoals Home Assistant het stuurt).
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
// Acties als In printer / Uit printer zitten in het ⋯-menu van de spool.
const menuAct = async (page, act) => {
  const li = page.locator(`#stock-section .spool:has([data-sp="${act}"])`).first();
  await li.locator('[data-menu]').click();
  await li.locator(`[role="menuitem"][data-sp="${act}"]`).click();
};
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const api = ctx.request;
  const sp = await (await api.post(B + '/api/filaments/F001/spools', { data: { net_weight: 1000, tare_weight: 200, status: 'sealed' } })).json();
  await page.goto(B + '/f/F001'); await page.waitForSelector('[data-sp="load"]', { state: 'attached' });
  await menuAct(page, 'load'); await page.waitForSelector('#spool[open]');
  await page.click('#spool button[type=submit]');
  check('printer verplicht', (await page.textContent('#spool .err[data-for="printer"]')) === 'Verplicht');
  await page.fill('#spool [name=printer]', 'Kobra 3');
  await page.fill('#spool [name=slot]', '2');
  await page.click('#spool button[type=submit]');
  await page.waitForSelector('#spool[open]', { state: 'detached' });
  await page.waitForSelector('.printer-badge');
  check('badge: in printer + slot', (await page.textContent('.printer-badge')).includes('Kobra 3 · slot 2'));
  check('dichte spool wordt open', (await page.textContent('#stock-section')).includes('open'));
  // tweede spool, zelfde plek → eerste gaat eruit (preview zegt het)
  const sp2 = await (await api.post(B + '/api/filaments/F002/spools', { data: { net_weight: 1000, status: 'open', remaining: 500 } })).json();
  await page.goto(B + '/f/F002'); await page.waitForSelector('[data-sp="load"]', { state: 'attached' });
  await menuAct(page, 'load'); await page.waitForSelector('#spool[open]');
  check('printernaam onthouden', (await page.inputValue('#spool [name=printer]')) === 'Kobra 3');
  await page.fill('#spool [name=slot]', '2');
  check('waarschuwing bezette plek', (await page.textContent('#spool .result')).includes('F001'));
  await page.fill('#spool [name=slot]', '1');
  await page.click('#spool button[type=submit]');
  await page.waitForSelector('#spool[open]', { state: 'detached' });
  // ---- Home Assistant stuurt verbruik ----
  await page.goto(B + '/f/F001'); await page.waitForSelector('.printer-badge');
  await page.waitForTimeout(500);
  const r = await (await api.post(B + '/api/usage', { data: { printer: 'kobra 3', slot: '2', grams: '23.4', job: 'houder.gcode' } })).json();
  check('API: afgetrokken', r.grams === 23 && r.remaining === 977, JSON.stringify(r));
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('houder.gcode'), null, { timeout: 4000 }).catch(() => {});
  check('melding na print', (await page.textContent('#toast')).includes('−23 g van F001'), await page.textContent('#toast'));
  await page.waitForFunction(() => document.querySelector('#stock-section')?.textContent.includes('977 g'), null, { timeout: 4000 }).catch(() => {});
  check('voorraad live bijgewerkt', (await page.textContent('#stock-section')).includes('977 g'));
  await page.waitForTimeout(500);
  await page.screenshot({ path: OUT + 'printer-card.png' });
  // ---- uit printer ----
  await menuAct(page, 'unload');
  const back = await page.waitForSelector('#stock-section [data-sp="load"]', { state: 'attached', timeout: 4000 }).then(() => true, () => false);
  check('uit printer', back && await page.locator('.printer-badge').count() === 0);
  const bad = await api.post(B + '/api/usage', { data: { printer: 'Kobra 3', slot: 2, grams: 5 } });
  check('geen spool meer op plek → 409', bad.status() === 409);
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
