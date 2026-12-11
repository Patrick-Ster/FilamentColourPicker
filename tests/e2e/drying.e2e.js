// Browsertest droogbeheer: waarschuwing op de spool, knop Gedroogd, filter en overzicht.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const api = ctx.request;
  // F010 = PETG (termijn 30 dagen): 45 dagen open → moet drogen. F011 PETG 5 dagen → niet.
  const a = await (await api.post(B + '/api/filaments/F010/spools', { data: { net_weight: 1000, status: 'open', remaining: 700, opened_at: ago(45) } })).json();
  await api.post(B + '/api/filaments/F011/spools', { data: { net_weight: 1000, status: 'open', remaining: 900, opened_at: ago(5) } });
  await api.post(B + '/api/filaments/F003/spools', { data: { net_weight: 1000, status: 'open', remaining: 400, opened_at: ago(20) } });
  check('API: spool moet drogen', a.dry.due && a.dry.limit === 30);

  await page.goto(B + '/f/F010'); await page.waitForSelector('#stock-section .spool');
  check('badge op de kaart', await page.locator('#stock-section .dry-badge').count() === 1);
  check('melding op de spool', (await page.textContent('#stock-section .dry-note')).includes('45 dagen'));
  await page.waitForTimeout(900);
  await page.locator('#stock-section').scrollIntoViewIfNeeded();
  await page.screenshot({ path: OUT + 'drying-card.png' });

  // filter "Moet drogen": alleen F010 in het wiel
  await page.selectOption('#stock-filter', 'dry');
  await page.waitForTimeout(300);
  const n = await page.locator('.seg').count();
  check('filter moet drogen: 1 segment', n === 1, String(n));
  check('kaart blijft F010', (await page.textContent('.hub-id')) === 'F010');
  await page.selectOption('#stock-filter', 'all');

  // overzicht toont de lijst; Gedroogd daar haalt hem weg
  await page.goto(B + '/f/F003'); await page.waitForSelector('#stock-section .spool');
  await page.click('#stock-btn'); await page.waitForSelector('.dry-list:not([hidden]) li');
  check('overzicht: teller', (await page.textContent('.stock-summary')).includes('moet drogen'));
  check('overzicht: lijst', (await page.textContent('.dry-list')).includes('F010'));
  await page.screenshot({ path: OUT + 'drying-overview.png' });
  await page.click('.dry-list [data-dried]');
  await page.waitForFunction(() => !document.querySelector('.dry-list li'), null, { timeout: 4000 }).catch(() => {});
  check('Gedroogd uit het overzicht', await page.locator('.dry-list li').count() === 0);
  check('kaart blijft op F003', (await page.textContent('#card')).includes('F003'));
  await page.keyboard.press('Escape');

  // Gedroogd op de kaart (nieuwe spool die weer te lang open is)
  await api.post(B + '/api/filaments/F010/spools', { data: { net_weight: 1000, status: 'open', remaining: 300, opened_at: ago(60) } });
  await page.goto(B + '/f/F010'); await page.waitForSelector('#stock-section [data-sp="dried"].warn-btn');
  await page.click('#stock-section [data-sp="dried"].warn-btn');
  await page.waitForFunction(() => !document.querySelector('#stock-section .dry-note'), null, { timeout: 4000 }).catch(() => {});
  check('Gedroogd op de kaart', await page.locator('#stock-section .dry-note').count() === 0 && await page.locator('#stock-section .dry-badge').count() === 0);
  const shown = await page.waitForFunction(() => /gedroogd \d/.test(document.querySelector('#stock-section')?.textContent || ''), null, { timeout: 4000 }).then(() => true, () => false);
  check('gedroogd-datum zichtbaar', shown);
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
