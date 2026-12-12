// Browsertest ongedaan maken: filament verwijderen (zonder bevestigingsvraag) en terugzetten,
// echt verwijderd na de wachttijd, direct verwijderd bij weggaan van de pagina, archiveren en
// spool verwijderen ongedaan maken.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  let dialogs = 0;
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => { dialogs++; d.accept(); });
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const api = ctx.request;
  const exists = async (id) => (await api.get(B + '/api/filaments/' + id)).status() === 200;
  const segs = () => page.locator('.seg').count();
  const toastBtn = '#toast:not([hidden]) .toast-act';

  await page.goto(B + '/f/F003'); await page.waitForFunction(() => /^F/.test(document.querySelector('.hub-id')?.textContent || ''));
  const before = await segs();
  // ---- verwijderen + ongedaan maken ----
  await page.click('#delete');
  await page.waitForSelector(toastBtn);
  check('geen bevestigingsvraag', dialogs === 0);
  check('meteen uit het wiel', (await segs()) === before - 1);
  check('melding met knop', (await page.textContent('#toast')).includes('F003 verwijderd'));
  await page.screenshot({ path: OUT + 'undo-toast.png' });
  check('nog niet echt verwijderd', await exists('F003'));
  await page.click(toastBtn);
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F003');
  check('ongedaan: terug in het wiel en gekozen', (await segs()) === before);
  await page.waitForTimeout(8000);
  check('na wachttijd nog steeds aanwezig', await exists('F003'));

  // ---- verwijderen en wachten ----
  await page.click('#delete');
  await page.waitForSelector(toastBtn);
  await page.waitForTimeout(8000);
  check('na wachttijd echt verwijderd', !(await exists('F003')));
  check('wiel klopt na verversen', (await segs()) === before - 1);

  // ---- verwijderen en meteen weg ----
  await page.goto(B + '/f/F004'); await page.waitForFunction(() => /^F/.test(document.querySelector('.hub-id')?.textContent || ''));
  await page.click('#delete');
  await page.waitForSelector(toastBtn);
  await page.goto(B + '/');
  await page.waitForTimeout(500);
  check('pagina verlaten: toch verwijderd (direct of bij de volgende start)', !(await exists('F004')));

  // ---- archiveren ongedaan maken ----
  await page.goto(B + '/f/F005'); await page.waitForFunction(() => /^F/.test(document.querySelector('.hub-id')?.textContent || ''));
  await page.click('#archive');
  await page.waitForFunction(() => /gearchiveerd/.test(document.querySelector('#toast')?.textContent || ''));
  check('gearchiveerd', (await (await api.get(B + '/api/filaments/F005')).json()).archived === true);
  await page.click(toastBtn);
  await page.waitForFunction(() => /weer in het wiel/.test(document.querySelector('#toast')?.textContent || ''));
  check('archiveren ongedaan', (await (await api.get(B + '/api/filaments/F005')).json()).archived === false);

  // ---- spool verwijderen ongedaan maken ----
  const sp = await (await api.post(B + '/api/filaments/F006/spools', { data: { net_weight: 1000, status: 'open', remaining: 600 } })).json();
  await page.goto(B + '/f/F006'); await page.waitForSelector('#stock-section .spool');
  await page.click('#stock-section .spool [data-menu]');
  await page.click('#stock-section .spool [role="menuitem"][data-sp="edit"]');
  await page.waitForSelector('#spool[open]');
  await page.click('#spool [data-act="delete"]');
  await page.waitForSelector(toastBtn);
  await page.waitForTimeout(400);
  check('spool meteen weg van de kaart', await page.locator('#stock-section .spool').count() === 0);
  await page.click(toastBtn);
  await page.waitForSelector('#stock-section .spool');
  await page.waitForTimeout(8000);
  const left = await (await api.get(B + '/api/filaments/F006/spools')).json();
  check('spool terug en bewaard', left.length === 1 && left[0].id === sp.id);
  check('geen bevestigingsvragen', dialogs === 0, String(dialogs));
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
