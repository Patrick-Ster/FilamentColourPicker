// Browsertest QR-labels: vanaf de kaart één label, QR-code echt uitlezen, formaat kiezen en onthouden,
// afdrukken als PDF (aantal pagina's en paginaformaat), Meer-menu op de telefoon.
// Het uitlezen van de QR-code gebruikt jsqr + pngjs als die er zijn (npm i -g jsqr pngjs), anders SKIP.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
let jsQR = null, PNG = null;
try { jsQR = require('jsqr'); PNG = require('pngjs').PNG; } catch {}

const pdfPages = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
const pdfSize = (buf) => {
  const m = buf.toString('latin1').match(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/);
  return m ? [Math.round(+m[1] / 72 * 25.4), Math.round(+m[2] / 72 * 25.4)] : null; // mm
};

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2 });
  // window.print vervangen door een teller: zo is te zien of en wanneer er afgedrukt wordt
  await ctx.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
  const page = await ctx.newPage();
  const errors = [];
  const watch = (p, tag = '') => {
    p.on('pageerror', e => errors.push(tag + e));
    p.on('console', m => { if (m.type() === 'error') errors.push(tag + m.text()); });
  };
  watch(page);
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);

  // vanaf de filamentkaart: QR-knop opent een nieuw tabblad met één label
  await page.goto(B + '/f/F012'); await page.waitForSelector('#label-btn');
  const [lab] = await Promise.all([ctx.waitForEvent('page'), page.click('#label-btn')]);
  watch(lab, 'labels: ');
  await lab.waitForLoadState('load'); await lab.waitForSelector('.label');
  check('één label F012', (await lab.$$eval('.label[data-id]', (els) => els.map((e) => e.dataset.id))).join() === 'F012');
  check('tekst op het label', /F012[\s\S]*Bambu Lab PLA Basic|F012/.test(await lab.textContent('.label')), await lab.textContent('.label'));
  check('samenvatting', (await lab.textContent('#summary')).includes('1 label op 1 vel'));

  // QR-code echt uitlezen
  if (jsQR) {
    const shot = await lab.locator('.label .qrbox').screenshot();
    const png = PNG.sync.read(shot);
    const code = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    check('QR-code leesbaar en wijst naar /f/F012', code && code.data === B + '/f/F012', code ? code.data : 'niet leesbaar');
  } else console.log('SKIP QR uitlezen (jsqr/pngjs niet geïnstalleerd)');
  if (jsQR) {
    // kleinste formaat (48,5 × 25,4 mm) met een lang extern adres
    const long = 'https://filament-wiel.een-vrij-lang-domein.voorbeeld.nl';
    const small = await ctx.newPage();
    await small.goto(B + '/labels?format=a4-40&which=selected&id=F012&color=1&base=' + encodeURIComponent(long));
    const png = PNG.sync.read(await small.locator('.label .qrbox').screenshot());
    const code = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    const mm = await small.evaluate(() => document.querySelector('.qrbox').getBoundingClientRect().width / 96 * 25.4);
    check('QR leesbaar op 40-per-vel met lang adres', code && code.data === long + '/f/F012', `${code ? code.data : 'niet leesbaar'} · ${mm.toFixed(1)} mm`);
    await small.close();
  }
  await lab.screenshot({ path: OUT + 'labels-one.png' });

  // alle filamenten, A4 24 per vel: 14 actieve uit de voorbeelddata → 1 vel
  await lab.goto(B + '/labels'); await lab.waitForSelector('.label');
  const n = await lab.locator('.label[data-id]').count();
  check('alle actieve filamenten', n === 14, String(n));
  await lab.screenshot({ path: OUT + 'labels-a4.png' });
  let pdf = await lab.pdf({ preferCSSPageSize: true, printBackground: true });
  check('PDF: 1 A4-pagina', pdfPages(pdf) === 1 && JSON.stringify(pdfSize(pdf)) === '[210,297]', `${pdfPages(pdf)} ${pdfSize(pdf)}`);

  // beginnen bij label 20 → 2 vellen
  await lab.fill('[name="start"]', '20'); await lab.press('[name="start"]', 'Enter');
  await lab.waitForFunction(() => document.querySelectorAll('.sheet').length === 2);
  pdf = await lab.pdf({ preferCSSPageSize: true });
  check('PDF: start bij 20 → 2 pagina\'s', pdfPages(pdf) === 2, String(pdfPages(pdf)));

  // labelprinter 62 × 29 mm: elke label een eigen pagina van dat formaat
  await lab.selectOption('[name="format"]', 'roll');
  await lab.waitForSelector('[name="w"]:visible');
  await lab.fill('[name="w"]', '62'); await lab.fill('[name="h"]', '29'); await lab.press('[name="h"]', 'Enter');
  await lab.waitForFunction(() => document.querySelector('#summary').textContent.includes('62 × 29 mm'));
  pdf = await lab.pdf({ preferCSSPageSize: true });
  check('PDF labelprinter: 14 pagina\'s van 62 × 29 mm', pdfPages(pdf) === 14 && JSON.stringify(pdfSize(pdf)) === '[62,29]', `${pdfPages(pdf)} ${pdfSize(pdf)}`);
  await lab.screenshot({ path: OUT + 'labels-roll.png' });

  // keuzes onthouden: opnieuw vanaf de kaart (zonder formaat in de URL) → labelprinter blijft
  const [lab2] = await Promise.all([ctx.waitForEvent('page'), page.click('#label-btn')]);
  watch(lab2, 'labels2: ');
  await lab2.waitForFunction(() => document.querySelector('[name="format"]')?.value === 'roll' && document.querySelector('#summary').textContent.includes('62 × 29'), null, { timeout: 8000 }).catch(() => {});
  check('formaat onthouden', (await lab2.inputValue('[name="format"]')) === 'roll' && (await lab2.textContent('#summary')).includes('62 × 29'), await lab2.textContent('#summary'));
  check('nog steeds alleen F012', (await lab2.$$eval('.label[data-id]', (els) => els.map((e) => e.dataset.id))).join() === 'F012');

  // filamenten kiezen via vinkjes
  await lab2.selectOption('[name="format"]', 'a4-24'); await lab2.waitForSelector('[name="start"]:visible');
  await lab2.evaluate(() => { document.querySelector('details').open = true; });
  await lab2.check('input[name="id"][value="F001"]');
  await lab2.waitForFunction(() => document.querySelectorAll('.label[data-id]').length === 2);
  check('gekozen: F001 + F012', (await lab2.$$eval('.label[data-id]', (els) => els.map((e) => e.dataset.id))).join() === 'F001,F012');

  // Afdrukken met een getypte, nog niet toegepaste wijziging: eerst toepassen, dan afdrukken
  await lab2.fill('[name="start"]', '5');
  await lab2.click('#print');
  await lab2.waitForFunction(() => window.__printed === 1 && document.querySelector('[name="start"]').value === '5', null, { timeout: 8000 }).catch(() => {});
  check('afdrukken past eerst de wijziging toe', await lab2.evaluate(() => window.__printed === 1 && document.querySelectorAll('.label.skip').length === 4 && !location.search.includes('print=')));
  await lab2.click('#print');
  check('afdrukken zonder wijziging: meteen', await lab2.evaluate(() => window.__printed === 2));

  // telefoon: Meer → QR-labels, bedieningsbalk past
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const m = await phone.newPage();
  watch(m, 'mobiel: ');
  await m.goto(B + '/'); await m.waitForSelector('.seg');
  await m.click('[data-nav="more"]'); await m.waitForSelector('#more[open] .more-item');
  check('Meer: QR-labels printen', (await m.$$eval('#more .more-item', (els) => els.map((e) => e.dataset.act))).includes('labels'));
  const [ml] = await Promise.all([phone.waitForEvent('page'), m.click('#more .more-item[data-act="labels"]')]);
  await ml.waitForLoadState('load'); await ml.waitForSelector('.label');
  check('telefoon: bediening en vel passen in de breedte', await ml.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  const mpdf = await ml.pdf({ preferCSSPageSize: true });
  check('telefoon: afdruk blijft A4 op ware grootte', JSON.stringify(pdfSize(mpdf)) === '[210,297]', String(pdfSize(mpdf)));
  await ml.screenshot({ path: OUT + 'labels-mobile.png' });

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
