// Browsertest import/export. Verwacht een LEGE database.
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);

  await page.goto(B + '/');
  await page.waitForTimeout(500);
  check('lege app verwijst naar import', (await page.textContent('#card')).includes('Import/export'));

  // voorbeelddata: eerst preview
  await page.click('#transfer-btn'); await page.waitForSelector('#transfer[open]');
  await page.click('[data-act="example"]'); await page.waitForSelector('.counts');
  check('preview: 15 nieuw', (await page.textContent('.counts')).includes('Nieuw: 15'));
  check('preview: niets opgeslagen', (await (await page.request.get(B + '/api/filaments?archived=all')).json()).length === 0);
  check('knop Importeren (15 nieuw)', (await page.textContent('[data-act="apply"]')) === 'Importeren (15 nieuw)');
  await page.screenshot({ path: OUT + 'import-preview.png' });
  await page.click('[data-act="apply"]');
  await page.waitForSelector('#transfer[open]', { state: 'detached' }); await page.waitForTimeout(400);
  check('na import: wiel gevuld', (await page.locator('.seg').count()) === 14);
  check('toast', (await page.textContent('#toast')).includes('15 toegevoegd'));

  // export CSV downloaden
  await page.click('#transfer-btn'); await page.waitForSelector('#transfer[open]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('a[href="/api/export?format=csv"]')]);
  const csvPath = OUT + 'export.csv';
  await dl.saveAs(csvPath);
  check('export CSV bestandsnaam', /^filament-wiel-\d{4}-\d{2}-\d{2}\.csv$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  const [dlj] = await Promise.all([page.waitForEvent('download'), page.click('a[href="/api/export?format=json"]')]);
  await dlj.saveAs(OUT + 'export.json');
  check('export JSON 15 filamenten', JSON.parse(fs.readFileSync(OUT + 'export.json', 'utf8')).filaments.length === 15);

  // aangepaste CSV (Excel NL: puntkomma, decimale komma) met wijziging, fout en nieuw
  const xl = 'id;flow_ratio;notes\nF001;0,99;Nieuwe spoel\nF002;2,5;\n;;zonder id\n';
  fs.writeFileSync(OUT + 'wijziging.csv', xl);
  await page.setInputFiles('#transfer [name="import-file"]', OUT + 'wijziging.csv');
  await page.waitForSelector('.import-rows');
  const txt = await page.textContent('.preview');
  check('wijziging getoond (0,98 → 0,99)', txt.includes('0,98') && txt.includes('0,99'), '');
  check('fout getoond (flow 2,5)', txt.includes('flow ratio: mag maximaal 1,2 zijn'));
  check('regel zonder ID → fout (verplichte velden)', txt.includes('merk: ontbreekt'));
  check('waarschuwing ontbrekende kolommen', txt.includes('Kolommen ontbreken'));
  await page.screenshot({ path: OUT + 'import-diff.png', fullPage: false });
  await page.click('[data-act="apply"]'); await page.waitForSelector('#transfer[open]', { state: 'detached' }); await page.waitForTimeout(400);
  const f1 = await (await page.request.get(B + '/api/filaments/F001')).json();
  check('F001 bijgewerkt', f1.flow_ratio === 0.99 && f1.notes === 'Nieuwe spoel' && f1.brand === 'eSun');

  // export opnieuw importeren → niets te doen (behalve F001 die nu anders is dan de eerdere export)
  await page.click('#transfer-btn'); await page.waitForSelector('#transfer[open]');
  await page.setInputFiles('#transfer [name="import-file"]', OUT + 'export.json');
  await page.waitForSelector('.counts');
  const c = await page.textContent('.counts');
  check('oude back-up: 1 gewijzigd, 14 ongewijzigd', c.includes('Gewijzigd: 1') && c.includes('Ongewijzigd: 14'), c);
  await page.click('#transfer [data-act="close"] >> nth=0');

  // mobiel
  const m = await (await browser.newContext({ viewport: { width: 360, height: 760 }, deviceScaleFactor: 2 })).newPage();
  await m.goto(B + '/'); await m.waitForSelector('.seg');
  const top = await m.evaluate(() => document.documentElement.scrollWidth);
  check('mobiel topbar past', top <= 360, `scrollWidth=${top}`);
  await m.screenshot({ path: OUT + 'mobile-topbar.png', clip: { x: 0, y: 0, width: 360, height: 140 } });
  // op de telefoon zit import/export in het menu Meer van de onderbalk
  await m.click('[data-nav="more"]'); await m.click('#more [data-act="transfer"]'); await m.waitForSelector('#transfer[open]');
  await m.setInputFiles('#transfer [name="import-file"]', OUT + 'wijziging.csv'); await m.waitForSelector('.import-rows');
  const w = await m.evaluate(() => [document.querySelector('.editor-body').scrollWidth, document.querySelector('.editor-body').clientWidth]);
  check('mobiel import past', w[0] <= w[1], JSON.stringify(w));
  await m.screenshot({ path: OUT + 'import-mobile.png' });

  check('geen console-fouten', errors.length === 0, errors.join('\n'));
  await browser.close();
})();
