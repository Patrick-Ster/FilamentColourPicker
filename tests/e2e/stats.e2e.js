// Browsertest statistieken: openen vanuit Voorraad, tegels, maandgrafiek met tooltip, tabel, periode.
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
  const norm = (t) => (t || '').replace(/ /g, ' ');
  const api = ctx.request;
  // leeg
  await page.goto(B + '/'); await page.waitForSelector('#wheel .seg');
  await page.click('#stock-btn'); await page.click('dialog[open] [data-act="stats"]');
  await page.waitForSelector('#stats[open] .stats-empty');
  check('lege staat', norm(await page.textContent('#stats .stats-empty')).includes('Nog geen verbruik'));
  await page.keyboard.press('Escape');
  // verbruik aanmaken: twee filamenten met prijs, een print via /api/usage en handmatig verbruik
  const a = await (await api.post(B + '/api/filaments/F010/spools', { data: { net_weight: 1000, status: 'open', remaining: 900, price: 20, shop: 'bol' } })).json();
  const b = await (await api.post(B + '/api/filaments/F003/spools', { data: { net_weight: 1000, status: 'open', remaining: 600 } })).json();
  await api.post(B + `/api/spools/${a.id}/load`, { data: { printer: 'Kobra' } });
  await api.post(B + '/api/usage', { data: { printer: 'Kobra', grams: 120, job: 'a.gcode' } });
  await api.post(B + `/api/spools/${a.id}/use`, { data: { grams: 30 } });
  await api.post(B + `/api/spools/${b.id}/use`, { data: { grams: 45 } });
  await page.reload(); await page.waitForSelector('#wheel .seg');
  await page.click('#stock-btn'); await page.click('dialog[open] [data-act="stats"]');
  await page.waitForSelector('#stats[open] .chart');
  const tiles = norm(await page.textContent('#stats .stats-tiles'));
  check('tegel verbruikt', tiles.includes('195 g'), tiles);
  check('tegel kosten (deels met prijs)', tiles.includes('€ 3,00') && tiles.includes('77% met prijs'), tiles);
  check('tegel prints', /1\s*prints gemeld/.test(tiles), tiles);
  check('12 maanden', await page.locator('#stats .bar-g').count() === 12);
  check('max-label op de hoogste kolom', norm(await page.textContent('#stats .chart .val')) === '195 g');
  await page.hover('#stats .bar-g:last-of-type');
  const tip = norm(await page.textContent('#stats .chart-tip'));
  check('tooltip', tip.startsWith('195 g') && tip.includes('€ 3,00') && tip.includes('1 print'), tip);
  const mats = norm(await page.textContent('#stats .hbars'));
  check('per materiaal', mats.indexOf('PETG') < mats.indexOf('PLA') && mats.includes('150 g') && mats.includes('45 g'), mats);
  const fil = norm(await page.textContent('#stats .stats-fil tbody'));
  check('per filament met tempo', fil.includes('F010') && fil.includes('150 g') && fil.includes('750 g'), fil);
  await page.screenshot({ path: OUT + 'stats.png' });
  // tabel
  await page.click('#stats .stats-table summary');
  check('tabelweergave', (await page.locator('#stats .stats-table tbody tr').count()) === 12);
  // periode
  await page.selectOption('#stats-period', '3');
  await page.waitForFunction(() => document.querySelectorAll('#stats .bar-g').length === 3, null, { timeout: 4000 }).catch(() => {});
  check('periode 3 maanden', (await page.locator('#stats .bar-g').count()) === 3);
  // donker thema
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(200);
  await page.screenshot({ path: OUT + 'stats-dark.png' });
  // filament openen vanuit de tabel
  await page.click('#stats .stats-fil [data-open="F003"]');
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F003', null, { timeout: 4000 }).catch(() => {});
  check('filament openen', (await page.textContent('.hub-id')) === 'F003');
  await page.reload(); await page.waitForSelector('#wheel .seg');
  await page.click('#stock-btn'); await page.click('dialog[open] [data-act="stats"]');
  await page.waitForSelector('#stats[open] .chart');
  check('periode onthouden', (await page.inputValue('#stats-period')) === '3');
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
