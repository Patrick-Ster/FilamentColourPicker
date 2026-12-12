// Browsertest Instellingen: openen (desktop + Meer op de telefoon), droogtermijn en "bijna op"
// wijzigen en het effect zien, foutmelding bij een verkeerd QR-adres, alles terug naar standaard.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const ago = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('dialog', d => d.accept());
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const api = ctx.request;
  // F010 = PETG (standaard 30 dagen): 20 dagen open → nog niet drogen. 300 g over: niet bijna op (standaard 150).
  await api.post(B + '/api/filaments/F010/spools', { data: { net_weight: 1000, status: 'open', remaining: 300, opened_at: ago(20) } });

  await page.goto(B + '/f/F010'); await page.waitForSelector('#stock-section .spool');
  check('vooraf: geen droogbadge', await page.locator('#stock-section .dry-badge').count() === 0);
  await page.click('#settings-btn');
  await page.waitForSelector('#settings[open] .settings-form');
  check('dialoog open met standaardwaarden', await page.inputValue('#settings [name=low_stock]') === '150');
  const petg = page.locator('#settings .dry-row', { has: page.locator('.dry-mat[data-mat="PETG"]') }).locator('[name=dry-days]');
  check('PETG-termijn 30', await petg.inputValue() === '30');
  await page.screenshot({ path: OUT + 'settings.png' });

  // Fout: QR-adres zonder http
  await page.fill('#settings [name=public_url]', 'filament.thuis');
  await page.click('#settings [type=submit]');
  await page.waitForSelector('#settings [data-err=public_url]:not(:empty)');
  check('foutmelding bij het veld', (await page.textContent('#settings [data-err=public_url]')).includes('http'));
  check('dialoog blijft open', await page.isVisible('#settings[open]'));
  await page.fill('#settings [name=public_url]', '');

  // PETG 14 dagen, bijna op onder 400 g, eigen materiaal PPS
  await petg.fill('14');
  await page.fill('#settings [name=low_stock]', '400');
  await page.click('#settings [data-act=dry-add]');
  await page.locator('#settings .dry-row.custom [name=dry-mat]').fill('pps');
  await page.locator('#settings .dry-row.custom [name=dry-days]').fill('3');
  await page.click('#settings [type=submit]');
  await page.waitForSelector('#settings[open]', { state: 'detached' }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#settings[open]'));
  await page.waitForSelector('#stock-section .dry-badge', { timeout: 5000 }).catch(() => {});
  check('na opslaan: moet drogen (20 > 14 dagen)', await page.locator('#stock-section .dry-badge').count() === 1);
  const s = await (await api.get(B + '/api/settings')).json();
  check('API: opgeslagen', s.low_stock === 400 && s.dry_days.PETG === 14 && s.dry_days.PPS === 3, JSON.stringify(s.changed));
  check('API: alleen gewijzigde velden', JSON.stringify(s.changed) === '["dry_days","low_stock"]', JSON.stringify(s.changed));
  const f = await (await api.get(B + '/api/filaments/F010')).json();
  check('voorraadstatus volgt de nieuwe grens', f.stock.state === 'low', f.stock.state);

  // Telefoon: Meer → Instellingen, alles terug naar standaard
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const m = await phone.newPage();
  m.on('pageerror', e => errors.push(String(e)));
  m.on('dialog', d => d.accept());
  await m.goto(B + '/'); await m.waitForSelector('.seg');
  await m.click('[data-nav="more"]');
  await m.click('#more [data-act="settings"]');
  await m.waitForSelector('#settings[open] .settings-form');
  check('telefoon: via Meer', await m.isVisible('#settings [name=low_stock]'));
  const fits = await m.evaluate(() => {
    const dlg = document.querySelector('#settings').getBoundingClientRect();
    return [...document.querySelectorAll('#settings input, #settings button')].every((e) => {
      const r = e.getBoundingClientRect(); return r.width === 0 || (r.left >= dlg.left - 1 && r.right <= dlg.right + 1);
    });
  });
  check('telefoon: alles past in de breedte', fits);
  await m.screenshot({ path: OUT + 'settings-phone.png', fullPage: false });
  await m.click('#settings [data-act=reset]');
  await m.waitForFunction(() => !document.querySelector('#settings [data-act=reset]'));
  const r = await (await api.get(B + '/api/settings')).json();
  check('terug naar standaard', r.changed.length === 0 && r.low_stock === 150 && r.dry_days.PETG === 30 && !('PPS' in r.dry_days));

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
