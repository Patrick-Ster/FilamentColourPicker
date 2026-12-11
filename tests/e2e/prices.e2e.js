// Browsertest prijzen: prijs bij een spool, €/kg, kosten bij verbruik, voorraadwaarde, melding na print.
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
  await page.goto(B + '/f/F003'); await page.waitForSelector('[data-sp="add"]');
  await page.waitForTimeout(700);
  // ---- spool met prijs toevoegen ----
  await page.click('[data-sp="add"]'); await page.waitForSelector('#spool[open]');
  await page.fill('#spool [name=price]', 'twintig');
  await page.click('#spool button[type=submit]');
  check('ongeldige prijs geweigerd', norm(await page.textContent('#spool .err[data-for="price"]')).includes('19,99'));
  await page.fill('#spool [name=net_weight]', '750');
  await page.fill('#spool [name=price]', '€ 24,75');
  check('€/kg voorbeeld', norm(await page.textContent('#spool .price-result')) === '€ 33,00 per kg', norm(await page.textContent('#spool .price-result')));
  await page.fill('#spool [name=shop]', 'bol');
  await page.selectOption('#spool [name=status]', 'open');
  await page.fill('#spool [name=remaining]', '500');
  await page.screenshot({ path: OUT + 'prices-form.png' });
  await page.click('#spool button[type=submit]');
  await page.waitForSelector('#spool[open]', { state: 'detached' });
  await page.waitForSelector('#stock-section .spool');
  const meta = norm(await page.textContent('#stock-section .spool-meta'));
  check('prijs, €/kg en winkel op de spool', meta.includes('€ 24,75 (€ 33,00/kg) bij bol'), meta);
  check('waarde in de kop', norm(await page.textContent('#stock-section .stock-total')).includes('€ 16,50'));
  // ---- tweede spool: prijs/winkel voorgevuld ----
  await page.click('[data-sp="add"]'); await page.waitForSelector('#spool[open]');
  check('prijs voorgevuld', (await page.inputValue('#spool [name=price]')) === '24,75');
  check('winkel voorgevuld', (await page.inputValue('#spool [name=shop]')) === 'bol');
  check('netto voorgevuld', (await page.inputValue('#spool [name=net_weight]')) === '750');
  await page.click('#spool [data-act=close]');
  // ---- verbruik met kosten ----
  await page.click('#stock-section [data-sp="use"]'); await page.waitForSelector('#spool[open]');
  await page.fill('#spool [name=grams]', '30');
  check('kosten in voorbeeld', norm(await page.textContent('#spool .result')).includes('kosten € 0,99'), norm(await page.textContent('#spool .result')));
  await page.click('#spool button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('verbruikt'), null, { timeout: 4000 }).catch(() => {});
  check('melding met kosten', norm(await page.textContent('#toast')).includes('€ 0,99 verbruikt'), norm(await page.textContent('#toast')));
  // ---- overzicht: voorraadwaarde ----
  await page.waitForTimeout(400);
  await page.click('#stock-btn'); await page.waitForSelector('#stock-overview[open], dialog[open] .stock-summary');
  const sum = norm(await page.textContent('.stock-summary'));
  check('voorraadwaarde in overzicht', sum.includes('€ 15,51') && sum.includes('voorraadwaarde'), sum);
  await page.screenshot({ path: OUT + 'prices-overview.png' });
  await page.keyboard.press('Escape');
  // ---- melding na print met kosten ----
  const sp = (await (await ctx.request.get(B + '/api/filaments/F003/spools')).json())[0];
  await ctx.request.post(B + `/api/spools/${sp.id}/load`, { data: { printer: 'Kobra' } });
  await page.waitForTimeout(500);
  const r = await (await ctx.request.post(B + '/api/usage', { data: { printer: 'Kobra', grams: 15 } })).json();
  check('API: kosten', r.cost === 0.5, JSON.stringify(r.cost));
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('Print'), null, { timeout: 4000 }).catch(() => {});
  check('printmelding met kosten', norm(await page.textContent('#toast')).includes('−15 g (€ 0,50)'), norm(await page.textContent('#toast')));
  // ---- CSV ----
  const csv = await (await ctx.request.get(B + '/api/stock.csv')).text();
  check('CSV met prijs en winkel', csv.includes('24.75,33.00,bol'), csv.split('\n')[1]);
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
