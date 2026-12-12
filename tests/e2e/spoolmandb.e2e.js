// Browsertest filamentdatabase (SpoolmanDB): zoeken in het formulier Nieuw filament (ook op Nederlandse
// kleurnaam), kiezen vult de velden, opslaan, en bij + Spool het gewicht van de lege spool.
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
  await page.goto(B + '/'); await page.waitForSelector('.seg');
  await page.click('#new'); await page.waitForSelector('#editor[open] [name=smdb]');
  check('zoekveld heeft de focus', await page.evaluate(() => document.activeElement?.name === 'smdb'));
  await page.fill('#editor [name=smdb]', 'esun pla+ rood');
  await page.waitForSelector('#editor .smdb-results li[data-i]');
  const first = await page.textContent('#editor .smdb-results li[data-i="0"]');
  check('Nederlandse kleurnaam vindt Red', /eSun/.test(first) && /PLA\+/.test(first) && /Rood/.test(first), first.trim().replace(/\s+/g, ' '));
  await page.screenshot({ path: OUT + 'spoolmandb-search.png' });
  await page.keyboard.press('Enter');
  const v = await page.evaluate(() => Object.fromEntries(['brand', 'material', 'color_name', 'color_hex', 'nozzle_temp', 'bed_temp', 'finish']
    .map((n) => [n, document.querySelector(`#editor [name=${n}]`).value])));
  check('Enter vult in, formulier niet verstuurd', await page.isVisible('#editor[open]') && v.brand === 'eSun' && v.material === 'PLA+' && v.color_name === 'Rood', JSON.stringify(v));
  check('kleur en temperaturen', /^#[0-9A-F]{6}$/.test(v.color_hex) && v.nozzle_temp === '220' && v.bed_temp === '60', JSON.stringify(v));
  check('melding ingevuld', (await page.textContent('#editor .smdb-note')).includes('lege spool 170 g'));
  check('slicerprofiel bijgewerkt', (await page.inputValue('#editor [name=slicer_profile]')).includes('eSun PLA+ Rood'));

  // multicolor uit de database (twee kleuren)
  await page.fill('#editor [name=smdb]', '3dhojor silk black gold');
  await page.waitForSelector('#editor .smdb-results li[data-i]');
  await page.click('#editor .smdb-results li[data-i="0"]');
  check('multicolor: finish en extra kleur', (await page.inputValue('#editor [name=finish]')) === 'multicolor' &&
    (await page.locator('#editor .extra').count()) === 1 && (await page.inputValue('#editor [name=color_name]')) === 'Silk Black Gold');
  await page.fill('#editor [name=smdb]', 'esun pla+ rood');
  await page.waitForSelector('#editor .smdb-results li[data-i]');
  await page.keyboard.press('Enter');
  check('terug naar gewone kleur: geen extra kleuren', (await page.locator('#editor .extra').count()) === 0 && (await page.inputValue('#editor [name=finish]')) === '');
  await page.click('#editor button[type=submit]');
  await page.waitForSelector('#editor[open]', { state: 'detached' });
  await page.waitForTimeout(400);
  const id = await page.textContent('.hub-id');
  const f = await (await ctx.request.get(B + '/api/filaments/' + id)).json();
  check('opgeslagen', f.brand === 'eSun' && f.color_name === 'Rood' && f.nozzle_temp === 220, JSON.stringify([f.id, f.brand, f.color_name, f.nozzle_temp]));

  // + Spool: nog nooit een eSun-spool → gewicht lege spool uit de database
  await page.click('[data-sp="add"]'); await page.waitForSelector('#spool[open]');
  check('lege spool uit de database', (await page.inputValue('#spool [name=tare_weight]')) === '170', await page.inputValue('#spool [name=tare_weight]'));
  check('uitleg bij het veld', (await page.textContent('#spool')).includes('filamentdatabase'));
  await page.keyboard.press('Escape');

  // Niets gevonden
  await page.click('#new'); await page.waitForSelector('#editor[open] [name=smdb]');
  await page.fill('#editor [name=smdb]', 'qqqxyz');
  await page.waitForSelector('#editor .smdb-empty');
  check('niets gevonden: melding', (await page.textContent('#editor .smdb-empty')).includes('Niets gevonden'));
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
