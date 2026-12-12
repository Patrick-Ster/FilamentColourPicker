// Browsertest telefoon + installeerbare app: onderbalk, menu "Meer", thema, kopbalk wegschuiven,
// service worker (127.0.0.1 is een veilige context), offline-weergave uit de cache, snelkoppelingen.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const visible = (sel) => page.isVisible(sel);

  await page.goto(B + '/'); await page.waitForSelector('.seg');
  check('onderbalk zichtbaar', await visible('.bottom-nav'));
  const topButtons = await page.$$eval('.top-actions > *', (els) => els.filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.id));
  check('bovenin alleen Nieuw', topButtons.join(',') === 'new', topButtons.join(','));
  check('Nieuw met tekst', (await page.innerText('#new')).trim() === 'Nieuw');
  const searchW = await page.evaluate(() => document.querySelector('.topbar .search').getBoundingClientRect().width);
  check('zoekveld breed genoeg naast Nieuw', searchW > 180, `${Math.round(searchW)}px`);
  await page.click('#new');
  await page.waitForSelector('#editor[open]');
  check('Nieuw opent het formulier', await visible('#editor[open]'));
  // Grote systeemletters (Android): labels lopen over twee regels, invoervakken blijven op één lijn.
  await page.evaluate(() => { document.documentElement.style.fontSize = '135%'; });
  // Naast elkaar op één lijn, of (als twee kolommen niet passen) netjes onder elkaar op dezelfde breedte.
  const boxes = await page.evaluate(() => ['retraction_length', 'retraction_speed', 'dry_temp', 'dry_hours']
    .map((n) => { const r = document.querySelector(`#editor [name=${n}]`).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width)]; }));
  const pairOk = (a, b) => a[0] === b[0] || (a[1] === b[1] && a[2] === b[2] && b[0] > a[0]);
  check('formulier: vakken naast elkaar op één lijn of onder elkaar', pairOk(boxes[0], boxes[1]) && pairOk(boxes[2], boxes[3]), JSON.stringify(boxes));
  const cal = await page.evaluate(() => {
    const i = document.querySelector('#editor [name=calibrated_at]').getBoundingClientRect();
    const b = document.querySelector('#editor [data-act=today]').getBoundingClientRect();
    return { input: Math.round(i.width), fits: b.right <= document.querySelector('#editor').getBoundingClientRect().right };
  });
  check('formulier: datum niet afgekapt', cal.input >= 160 && cal.fits, JSON.stringify(cal));
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.keyboard.press('Escape');
  await page.waitForSelector('#editor[open]', { state: 'detached' }).catch(() => {});
  const topH = await page.evaluate(() => document.querySelector('.topbar').getBoundingClientRect().height);
  check('kopbalk één rij (< 70px)', topH < 70, `${Math.round(topH)}px`);
  // Zonder Web NFC: Kleur in de balk, Scan niet.
  check('Kleur in onderbalk zonder NFC', await visible('[data-nav="match"]') && !(await visible('[data-nav="scan"]')));
  await page.screenshot({ path: OUT + 'mobile-home.png' });

  // Voorraad via de onderbalk
  await page.click('[data-nav="stock"]');
  await page.waitForSelector('#stock[open]');
  check('Voorraad opent', await visible('#stock[open]'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('#stock[open]', { state: 'detached' }).catch(() => {});

  // Zoeken focust het zoekveld
  await page.click('[data-nav="search"]');
  check('Zoeken focust zoekveld', await page.evaluate(() => document.activeElement?.id === 'search'));
  await page.evaluate(() => document.activeElement.blur());

  // Meer-menu
  await page.click('[data-nav="more"]');
  await page.waitForSelector('#more[open] .more-item');
  const items = await page.$$eval('#more .more-item', (els) => els.map((e) => e.dataset.act));
  check('Meer bevat nieuw/statistieken/logboek/import', ['newFilament', 'stats', 'log', 'transfer'].every((a) => items.includes(a)), items.join(','));
  check('versie in Meer', (await page.textContent('#more .more-version')).includes('Filament-wiel v'));
  await page.screenshot({ path: OUT + 'mobile-more.png' });
  await page.click('#more [data-theme="dark"]');
  check('thema donker', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));
  check('knop ingedrukt', (await page.getAttribute('#more [data-theme="dark"]', 'aria-pressed')) === 'true');
  await page.screenshot({ path: OUT + 'mobile-more-dark.png' });
  await page.click('#more [data-act="stats"]');
  await page.waitForSelector('#stats[open]');
  check('Statistieken vanuit Meer', await visible('#stats[open]'));
  await page.keyboard.press('Escape');
  await page.click('#more [data-theme="auto"]').catch(() => {});
  await page.evaluate(() => window.setTheme('auto'));

  // Kopbalk schuift weg bij omlaag scrollen, komt terug bij omhoog
  // Met het onderblad past alles meestal op één scherm; voor deze test de pagina langer maken.
  const scrollH = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  check('telefoon: wiel past (bijna) zonder scrollen', scrollH < 120, `${scrollH}px te scrollen`);
  await page.evaluate(() => { document.querySelector('.layout').style.minHeight = '2000px'; });
  await page.evaluate(() => scrollTo(0, 60)); await page.waitForTimeout(150);
  await page.evaluate(() => scrollTo(0, 200)); await page.waitForTimeout(400);
  check('kopbalk weg bij omlaag scrollen', await page.evaluate(() => document.body.classList.contains('chrome-hidden')));
  await page.evaluate(() => scrollTo(0, 120)); await page.waitForTimeout(400);
  check('kopbalk terug bij omhoog scrollen', await page.evaluate(() => !document.body.classList.contains('chrome-hidden')));
  // Wiel-knop: terug naar boven
  await page.click('[data-nav="wheel"]'); await page.waitForTimeout(700);
  check('Wiel → bovenaan', await page.evaluate(() => scrollY < 5));
  await page.evaluate(() => { document.querySelector('.layout').style.minHeight = ''; });

  // Service worker
  const sw = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'geen';
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 8000))]);
    return reg ? reg.active?.scriptURL || 'geen actieve' : 'timeout';
  });
  check('service worker actief', String(sw).endsWith('/sw.js'), sw);
  // Wachten tot hij de pagina beheert (clients.claim), dan nog een keer laden om de cache te vullen.
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 }).catch(() => {});
  await page.reload(); await page.waitForSelector('.seg');
  const cached = await page.evaluate(async () => (await caches.keys()).join(','));
  check('caches aangemaakt', cached.includes('fw-shell-') && cached.includes('fw-data'), cached);

  // Offline: pagina en gegevens uit de cache, offline-balk zichtbaar
  await ctx.setOffline(true);
  await page.reload(); await page.waitForSelector('.seg', { timeout: 8000 }).catch(() => {});
  check('offline: wiel laadt uit cache', (await page.$$('.seg')).length > 0);
  await page.waitForSelector('#offline-bar:not([hidden])', { timeout: 3000 }).catch(() => {});
  check('offline-balk zichtbaar', await visible('#offline-bar'));
  await page.screenshot({ path: OUT + 'mobile-offline.png' });
  // Wijziging offline: nette melding
  const msg = await page.evaluate(async () => {
    try { await fetch('/api/filaments/F001', { method: 'DELETE' }); return 'geen fout'; } catch (e) { return 'netwerkfout'; }
  });
  check('offline wijziging gaat niet door', msg === 'netwerkfout', msg);
  await ctx.setOffline(false);
  await page.reload(); await page.waitForSelector('.seg');
  await page.waitForTimeout(300);
  check('online: offline-balk weg', !(await visible('#offline-bar')));

  // Snelkoppeling uit het manifest
  await page.goto(B + '/?open=stock'); await page.waitForSelector('#stock[open]', { timeout: 5000 }).catch(() => {});
  check('?open=stock opent voorraad', await visible('#stock[open]'));
  check('?open= uit adres gehaald', !page.url().includes('open='), page.url());

  // ---- Kaart als onderblad ----
  await page.goto(B + '/f/F003'); await page.waitForSelector('.seg'); await page.waitForTimeout(500);
  const peek = await page.evaluate(() => {
    const c = document.querySelector('#card').getBoundingClientRect();
    const nav = document.querySelector('.bottom-nav').getBoundingClientRect();
    return { h: c.height, gap: Math.abs(c.bottom - nav.top), full: document.querySelector('#card').classList.contains('full') };
  });
  check('blad dicht: alleen de kop (< 200px) boven de onderbalk', peek.h < 200 && peek.gap < 2 && !peek.full, JSON.stringify(peek));
  check('kop toont filament', (await page.textContent('#card .card-hero')).includes('F003'));
  check('inhoud verborgen in peek', !(await page.isVisible('#copy-profile')) && !(await page.isVisible('#edit')));
  // Wiel draaien laat het blad dicht en volgt het wiel
  await page.click('[data-nav="wheel"]'); await page.waitForTimeout(300);
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(700);
  check('wiel draaien: kaart volgt, blad blijft dicht', (await page.textContent('#card .id-chip')) !== 'F003' && !(await page.evaluate(() => document.querySelector('#card').classList.contains('full'))));
  // Tik op kop → open
  await page.tap('#card .card-hero'); await page.waitForTimeout(450);
  check('tik op kop → blad open', await page.evaluate(() => document.querySelector('#card').classList.contains('full')));
  check('achtergrond gedimd', await visible('#sheet-backdrop'));
  check('instellingen zichtbaar', await visible('#copy-profile'));
  check('voorraad verborgen op tab Instellingen', !(await visible('#stock-section')));
  await page.screenshot({ path: OUT + 'mobile-sheet.png' });
  // Tab Voorraad
  await page.tap('#card [data-tab="stock"]'); await page.waitForTimeout(250);
  check('tab Voorraad', await visible('#stock-section') && !(await visible('#copy-profile')));
  check('aria-selected', (await page.getAttribute('#card [data-tab="stock"]', 'aria-selected')) === 'true');
  // Terugknop sluit het blad, pagina blijft
  const before = page.url();
  await page.goBack(); await page.waitForTimeout(450);
  check('terugknop → blad dicht', !(await page.evaluate(() => document.querySelector('#card').classList.contains('full'))) && page.url() === before, page.url());
  // Tab blijft onthouden; tik op tab in peek opent het blad op die tab
  await page.tap('#card [data-tab="settings"]'); await page.waitForTimeout(450);
  check('tab in peek → blad open op die tab', await page.evaluate(() => document.querySelector('#card').classList.contains('full')) && await visible('#copy-profile'));
  // Slepen (echte touch-events via CDP; muisemulatie stuurt in touchmodus geen bewegingen)
  const cdp = await ctx.newCDPSession(page);
  const swipe = async (y0, y1) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: y0 }] });
    for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: y0 + (y1 - y0) * i / 10 }] }); await page.waitForTimeout(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
  };
  const isFull = () => page.evaluate(() => document.querySelector('#card').classList.contains('full'));
  let g = await page.locator('#card .sheet-grip').boundingBox();
  await swipe(g.y + 8, g.y + 500);
  check('omlaag slepen → blad dicht', !(await isFull()));
  g = await page.locator('#card .sheet-grip').boundingBox();
  await swipe(g.y + 8, g.y - 450);
  check('omhoog slepen → blad open', await isFull());
  // Klein stukje slepen en terug: blijft open
  g = await page.locator('#card .sheet-grip').boundingBox();
  await swipe(g.y + 8, g.y + 40);
  check('kort slepen → blijft open', await isFull());
  // Tik op achtergrond → dicht
  await page.mouse.click(200, 30); await page.waitForTimeout(450);
  check('tik buiten blad → dicht', !(await page.evaluate(() => document.querySelector('#card').classList.contains('full'))));
  // Zoeken + Enter opent de kaart
  await page.click('[data-nav="search"]');
  await page.fill('#search', 'f6'); await page.keyboard.press('Enter'); await page.waitForTimeout(600);
  check('zoeken op ID + Enter → blad open met F006', await page.evaluate(() => document.querySelector('#card').classList.contains('full')) && (await page.textContent('#card .id-chip')) === 'F006');
  // Notities-tab alleen als er notities of een foto zijn
  const notes = await page.$$eval('#card [data-tab]', (b) => b.map((x) => x.dataset.tab));
  check('tabbladen aanwezig', notes.includes('settings') && notes.includes('stock'), notes.join(','));
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  check('Escape → blad dicht', !(await page.evaluate(() => document.querySelector('#card').classList.contains('full'))));
  // Donker thema
  await page.evaluate(() => window.setTheme('dark'));
  await page.tap('#card .card-hero'); await page.waitForTimeout(450);
  await page.screenshot({ path: OUT + 'mobile-sheet-dark.png' });
  await page.evaluate(() => window.setTheme('auto'));

  // Desktop: geen onderbalk, knoppen bovenin
  const desk = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await desk.goto(B + '/'); await desk.waitForSelector('.seg');
  check('desktop: geen onderbalk', !(await desk.isVisible('.bottom-nav')) && await desk.isVisible('.top-actions'));
  check('desktop: kaart naast wiel, geen tabbladen, alles zichtbaar', !(await desk.isVisible('.card-tabs')) && await desk.isVisible('#copy-profile') && await desk.isVisible('#stock-section'));

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
