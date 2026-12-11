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
  check('knoppen bovenin verborgen', !(await visible('.top-actions')));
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
  await page.mouse.wheel(0, 600); await page.waitForTimeout(400);
  await page.mouse.wheel(0, 300); await page.waitForTimeout(400);
  check('kopbalk weg bij omlaag scrollen', await page.evaluate(() => document.body.classList.contains('chrome-hidden')));
  await page.mouse.wheel(0, -200); await page.waitForTimeout(400);
  check('kopbalk terug bij omhoog scrollen', await page.evaluate(() => !document.body.classList.contains('chrome-hidden')));
  // Wiel-knop: terug naar boven
  await page.click('[data-nav="wheel"]'); await page.waitForTimeout(700);
  check('Wiel → bovenaan', await page.evaluate(() => scrollY < 5));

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

  // Desktop: geen onderbalk, knoppen bovenin
  const desk = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await desk.goto(B + '/'); await desk.waitForSelector('.seg');
  check('desktop: geen onderbalk', !(await desk.isVisible('.bottom-nav')) && await desk.isVisible('.top-actions'));

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
