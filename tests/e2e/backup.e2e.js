// Browsertest back-ups: lijst, nu maken, downloaden, terugzetten (lijst en bestand), ander venster
// herlaadt mee, waarschuwing bij Vandaag, telefoonweergave. Verwacht de voorbeelddata (15 filamenten).
const { chromium, devices } = require('playwright');
const fs = require('fs');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // 422 bij het bewust ongeldige bestand is verwacht
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('422')) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const count = async () => (await (await page.request.get(B + '/api/filaments?archived=all')).json()).length;
  const toastHas = (t) => page.waitForFunction((x) => document.querySelector('#toast')?.textContent.includes(x), t, { timeout: 6000 }).then(() => true, () => false);

  await page.goto(B + '/'); await page.waitForSelector('.seg');
  await page.click('#transfer-btn'); await page.waitForSelector('#transfer[open]');
  await page.waitForSelector('.backup-box .backup, .backup-box p');
  const first = await page.locator('.backup').count();
  check('veiligheidskopie van de seed-import staat in de lijst', first === 1 && (await page.textContent('.backup')).includes('vóór import'), String(first));
  check('uitleg automatisch om 3:00', (await page.textContent('.backup-box')).includes('elke dag om 3:00'));
  check('waarschuwing: zelfde schijf', (await page.textContent('.backup-box')).includes('dezelfde schijf'));

  await page.click('[data-act="bk-now"]');
  check('melding na nu maken', await toastHas('Back-up gemaakt'));
  await page.waitForFunction((n) => document.querySelectorAll('.backup').length === n + 1, first);
  const top = page.locator('.backup').first();
  check('nieuwste bovenaan, handmatig, 15 filamenten', /handmatig/.test(await top.textContent()) && (await top.textContent()).includes('15 filamenten') && / kB/.test(await top.textContent()), await top.textContent());
  await page.screenshot({ path: OUT + 'backup-list.png' });

  const [dl] = await Promise.all([page.waitForEvent('download'), top.locator('a[download]').click()]);
  const file = await dl.path();
  check('download is een zip', fs.readFileSync(file).subarray(0, 2).toString() === 'PK', dl.suggestedFilename());

  // tweede venster: moet herladen na terugzetten
  const other = await ctx.newPage();
  await other.goto(B + '/'); await other.waitForSelector('.seg'); await other.waitForTimeout(600);
  await other.evaluate(() => { window.__before = true; });

  // gegevens veranderen en dan terugzetten uit de lijst
  await page.request.delete(B + '/api/filaments/F001');
  await page.request.delete(B + '/api/filaments/F002');
  check('twee filamenten weg', (await count()) === 13);
  await page.locator('.backup').first().locator('[data-act="bk-restore"]').click();
  check('melding teruggezet', await toastHas('Teruggezet: 15 filamenten'));
  await page.waitForLoadState('load'); await page.waitForTimeout(1800); await page.waitForSelector('.seg');
  check('na terugzetten weer 15', (await count()) === 15);
  check('ander venster heeft herladen', await other.waitForFunction(() => !window.__before, null, { timeout: 6000 }).then(() => true, () => false));

  await page.click('#transfer-btn'); await page.waitForSelector('#transfer[open]'); await page.waitForSelector('.backup');
  check('veiligheidskopie "vóór terugzetten" bovenaan', (await page.locator('.backup').first().textContent()).includes('vóór terugzetten'));

  // terugzetten uit een bestand (de download van hierboven)
  await page.request.delete(B + '/api/filaments/F003');
  await page.setInputFiles('[name="backup-file"]', { name: 'back-up.zip', mimeType: 'application/zip', buffer: fs.readFileSync(file) });
  check('bestand teruggezet', await toastHas('Teruggezet: 15 filamenten'));
  await page.waitForTimeout(1800); await page.waitForSelector('.seg');
  check('F003 terug', (await page.request.get(B + '/api/filaments/F003')).status() === 200);

  // ongeldig bestand: nette melding, niets veranderd
  await page.click('#transfer-btn'); await page.waitForSelector('#transfer[open]'); await page.waitForSelector('.backup');
  await page.setInputFiles('[name="backup-file"]', { name: 'x.zip', mimeType: 'application/zip', buffer: Buffer.from('geen zip') });
  check('ongeldig bestand gemeld', await toastHas('Terugzetten mislukt: Geen geldig zipbestand'));
  check('niets veranderd', (await count()) === 15);

  // verwijderen
  const before = await page.locator('.backup').count();
  await page.locator('.backup').first().locator('[data-act="bk-delete"]').click();
  await page.waitForFunction((n) => document.querySelectorAll('.backup').length === n - 1, before);
  check('back-up verwijderd', true);

  // telefoon: geen horizontale scroll in het back-upblok
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const m = await phone.newPage();
  m.on('pageerror', e => errors.push('mobiel: ' + e));
  m.on('dialog', d => d.accept());
  await m.goto(B + '/'); await m.waitForSelector('.seg');
  await m.click('[data-nav="more"]'); await m.click('#more .more-item[data-act="transfer"]');
  await m.waitForSelector('#transfer[open] .backup');
  await m.locator('.backup-sec').scrollIntoViewIfNeeded();
  check('telefoon: back-upblok past', await m.evaluate(() => {
    const b = document.querySelector('#transfer .editor-body');
    return b.scrollWidth <= b.clientWidth;
  }));
  await m.screenshot({ path: OUT + 'backup-mobile.png' });

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
