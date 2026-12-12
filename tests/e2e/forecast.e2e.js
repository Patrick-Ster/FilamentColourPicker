// Browsertest voorspelling: "op over ~N" op de kaart, in het voorraadoverzicht en "binnenkort op" bij Vandaag.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const api = ctx.request;
  // F001: 1000 g, 2 × 70 g vandaag → 10 g/dag (minimaal 14 dagen) → 860 g = 86 dagen ≈ 3 maanden
  const a = await (await api.post(B + '/api/filaments/F001/spools', { data: { net_weight: 1000, status: 'open', remaining: 1000 } })).json();
  for (const g of [70, 70]) await api.post(B + `/api/spools/${a.id}/use`, { data: { grams: g } });
  // F002: 500 g, 2 × 130 g → 18,6 g/dag → 240 g = 12 dagen: binnenkort op
  const b = await (await api.post(B + '/api/filaments/F002/spools', { data: { net_weight: 1000, status: 'open', remaining: 500 } })).json();
  for (const g of [130, 130]) await api.post(B + `/api/spools/${b.id}/use`, { data: { grams: g } });

  const f1 = await (await api.get(B + '/api/filaments/F001')).json();
  check('API: voorspelling', f1.stock.days_left === 86 && f1.stock.per_week === 70, JSON.stringify(f1.stock));

  await page.goto(B + '/f/F001'); await page.waitForSelector('#stock-section .forecast');
  const t1 = await page.textContent('#stock-section .forecast');
  check('kaart: op over ~3 maanden', t1.includes('Op over ~3 maanden') && t1.includes('70 g per week'), t1);
  await page.goto(B + '/f/F002'); await page.waitForSelector('#stock-section .forecast');
  check('kaart: binnenkort gemarkeerd', await page.locator('#stock-section .forecast.soon').count() === 1, await page.textContent('#stock-section .forecast'));
  await page.locator('#stock-section').scrollIntoViewIfNeeded();
  await page.screenshot({ path: OUT + 'forecast-card.png' });

  await page.click('#stock-btn'); await page.waitForSelector('#stock[open] .stock-list');
  check('overzicht: korte voorspelling', (await page.textContent('.stock-list button[data-id="F002"]')).includes('~12 d'));
  await page.keyboard.press('Escape');

  await page.evaluate(() => document.querySelector('#today-btn').click());
  await page.waitForSelector('#today[open] .today-sec');
  const today = await page.textContent('#today');
  check('Vandaag: binnenkort op', today.includes('binnenkort op') && today.includes('op over ~12 dagen'));
  check('Vandaag: F001 niet in de lijst', !(await page.locator('#today [data-id="F001"]').count()) || !today.includes('op over ~3 maanden'));
  await page.screenshot({ path: OUT + 'forecast-today.png' });
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
