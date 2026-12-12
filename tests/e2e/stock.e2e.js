// Browsertest voorraad: spool toevoegen, wegen, verbruik, op, filter, overzicht. Verwacht seed/example.csv.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('422')) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const hub = () => page.textContent('.hub-id');
  const stockText = () => page.textContent('#stock-section');
  const waitClosed = () => page.waitForSelector('#spool[open]', { state: 'detached' });
  const waitStock = (txt) => page.waitForFunction((t) => document.querySelector('#stock-section')?.textContent.includes(t), txt, { timeout: 3000 }).then(() => true, () => false);
  const segCount = () => page.locator('.seg').count();

  await page.goto(B + '/f/F001'); await page.waitForSelector('.seg');
  await waitStock('Nog niet bijgehouden');
  check('kaart: nog geen voorraad', (await stockText()).includes('Nog niet bijgehouden'));
  check('voorraadfilter verborgen zonder gegevens', await page.isHidden('#stock-filter'));
  const total = await segCount();

  // ---- spool toevoegen ----
  await page.click('[data-sp="add"]');
  await page.waitForSelector('#spool[open]');
  // Nog geen eigen weging: leeg, of voorgevuld uit de filamentdatabase (SpoolmanDB) met die uitleg erbij.
  const tare0 = await page.inputValue('#spool [name=tare_weight]');
  check('nieuw: lege spool onbekend of uit de database', tare0 === '' || (await page.locator('#spool').textContent()).includes('filamentdatabase'), tare0);
  check('nieuw: netto 1000', (await page.inputValue('#spool [name=net_weight]')) === '1000');
  await page.fill('#spool [name=net_weight]', 'abc');
  await page.click('#spool button[type=submit]');
  check('ongeldig gewicht gemeld', (await page.textContent('#spool .err[data-for="net_weight"]')).includes('grammen'));
  await page.fill('#spool [name=net_weight]', '1.000');
  await page.fill('#spool [name=tare_weight]', '180');
  await page.click('#spool button[type=submit]');
  await waitClosed();
  check('spool toegevoegd: 1.000 g dicht', await waitStock('1.000 g') && (await stockText()).includes('dicht'), await stockText());
  check('voorraadfilter zichtbaar', await page.isVisible('#stock-filter'));

  // ---- wegen ----
  await page.click('[data-sp="weigh"]');
  await page.waitForSelector('#spool[open]');
  check('wegen: lege spool voorgevuld', (await page.inputValue('#spool [name=tare_weight]')) === '180');
  check('wegen: focus op weegschaal', await page.evaluate(() => document.activeElement?.name === 'gross'));
  await page.keyboard.type('640');
  check('wegen: live restant', (await page.textContent('#spool .result')).includes('Restant: 460 g (46%)'), await page.textContent('#spool .result'));
  await page.keyboard.press('ArrowRight'); // mag het wiel niet draaien terwijl de dialoog open is
  check('pijltjes draaien niet tijdens dialoog', (await hub()) === 'F001');
  await page.screenshot({ path: OUT + 'stock-weigh.png' });
  await page.keyboard.press('Enter');
  await waitClosed();
  check('na wegen: 460 g open', await waitStock('460 g') && (await stockText()).includes('open'), await stockText());
  check('na wegen: geopend vandaag', (await stockText()).includes('geopend'));

  // ---- verbruik ----
  await page.click('[data-sp="use"]');
  await page.waitForSelector('#spool[open]');
  await page.fill('#spool [name=grams]', '400');
  check('verbruik: live restant', (await page.textContent('#spool .result')).includes('Restant: 60 g'));
  await page.click('#spool button[type=submit]');
  await waitClosed();
  check('bijna op na verbruik', await waitStock('bijna op'), await stockText());
  check('balk oranje', await page.locator('#stock-section .bar.low').count() === 1);
  await page.screenshot({ path: OUT + 'stock-card.png' });

  // ---- op: wegen onder het gewicht van de lege spool ----
  await page.click('[data-sp="weigh"]');
  await page.waitForSelector('#spool[open]');
  await page.fill('#spool [name=gross]', '150');
  check('melding spool wordt op', (await page.textContent('#spool .result')).includes('op gezet'));
  await page.click('#spool button[type=submit]');
  await waitClosed();
  check('alle spools op', await waitStock('Alle spools zijn op'), await stockText());
  check('segment F001 gedimd', await page.locator('.seg.out').count() === 1);
  check('lege spool ingeklapt', (await stockText()).includes('1 lege spool'));

  // ---- filter ----
  await page.selectOption('#stock-filter', 'short');
  await page.waitForTimeout(300);
  check('filter bijna op/op: 1 segment', (await segCount()) === 1, String(await segCount()));
  await page.selectOption('#stock-filter', 'in');
  await page.waitForTimeout(300);
  check('filter op voorraad: geen (alleen F001 bijgehouden)', (await segCount()) === 0);
  await page.reload(); await page.waitForSelector('#wheel');
  await page.waitForFunction(() => document.querySelector('#stock-filter').value === 'in', null, { timeout: 5000 }).catch(() => {});
  check('filter onthouden', (await page.inputValue('#stock-filter')) === 'in');
  await page.selectOption('#stock-filter', 'all');
  await page.waitForTimeout(300);
  check('filter alles: alle segmenten', (await segCount()) === total);

  // ---- tweede filament van hetzelfde merk: lege spool voorgevuld ----
  await page.fill('#search', 'F002'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F002');
  await waitStock('Nog niet bijgehouden');
  await page.click('[data-sp="add"]');
  await page.waitForSelector('#spool[open]');
  check('zelfde merk: lege spool 180 voorgevuld', (await page.inputValue('#spool [name=tare_weight]')) === '180');
  await page.selectOption('#spool [name=status]', 'open');
  await page.fill('#spool [name=remaining]', '700');
  await page.click('#spool button[type=submit]');
  await waitClosed();
  check('open spool met restant 700', await waitStock('700 g'));

  // ---- overzicht ----
  await page.click('#stock-btn');
  await page.waitForSelector('#stock[open]');
  const rows = await page.locator('.stock-list li').allTextContents();
  check('overzicht: F001 (op) eerst, dan F002', rows.length === 2 && rows[0].includes('F001') && rows[0].includes('op') && rows[1].includes('700 g'), JSON.stringify(rows));
  check('overzicht: CSV-link', (await page.getAttribute('#stock a[download]', 'href')) === '/api/stock.csv');
  await page.screenshot({ path: OUT + 'stock-overview.png' });
  await page.click('.stock-list button[data-id="F001"]');
  await page.waitForSelector('#stock[open]', { state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.hub-id')?.textContent === 'F001');
  check('overzicht → F001 gekozen', (await hub()) === 'F001');

  // ---- wijzigen en verwijderen ----
  await waitStock('lege spool');
  await page.click('.empty-spools summary');
  await page.click('.empty-spools [data-menu]');
  await page.click('.empty-spools [role="menuitem"][data-sp="edit"]');
  await page.waitForSelector('#spool[open]');
  check('bewerken: restant uit bij status op', await page.isDisabled('#spool [name=remaining]'));
  await page.click('#spool [data-act="delete"]');
  await waitClosed();
  check('spool verwijderd → weer onbekend', await waitStock('Nog niet bijgehouden'));
  // Verwijderen gebeurt na de wachttijd voor ongedaan maken (7 s); daarna is de voorraadstand bijgewerkt.
  await page.waitForFunction(() => document.querySelectorAll('.seg.out').length === 0, null, { timeout: 12000 }).catch(() => {});
  check('F001 niet meer gedimd', await page.locator('.seg.out').count() === 0);

  // ---- mobiel ----
  const m = await (await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true })).newPage();
  m.on('pageerror', e => errors.push(String(e)));
  await m.goto(B + '/f/F002'); await m.waitForSelector('.seg');
  await m.tap('#card [data-tab="stock"]'); await m.waitForSelector('#card.full'); // onderblad op Voorraad
  check('mobiel: tab Voorraad toont aantal spools', /\d/.test(await m.textContent('#card [data-tab="stock"] .tab-count').catch(() => '')));
  await m.waitForFunction(() => document.querySelector('#stock-section')?.textContent.includes('700 g'));
  await m.locator('#stock-section').scrollIntoViewIfNeeded();
  const over = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check('mobiel: geen horizontale scroll', !over);
  await m.screenshot({ path: OUT + 'stock-mobile.png' });
  await m.tap('[data-sp="weigh"]');
  await m.waitForSelector('#spool[open]');
  const box = await m.locator('#spool').boundingBox();
  check('mobiel: dialoog past en is niet schermvullend', box.x > 0 && box.x + box.width < 360 && box.height < 500, JSON.stringify(box));
  await m.screenshot({ path: OUT + 'stock-mobile-weigh.png' });

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
