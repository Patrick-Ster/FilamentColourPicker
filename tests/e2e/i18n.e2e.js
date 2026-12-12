// Browsertest taal en rondleiding: rondleiding bij de eerste start (desktop en telefoon), taal kiezen in de
// rondleiding en bij Instellingen, en de Engelse versie van de belangrijkste schermen. Teksten die nog
// Nederlands zijn, worden gemeld (LEFT) zodat de vertaallijst bijgewerkt kan worden.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const DUTCH = /\b(de|het|een|niet|geen|wordt|naar|voor|met|nog|bij|van|op over|toevoegen|verwijderen|opslaan|bewerken|voorraad|annuleren|sluiten|kies|zoek)\b/i;

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const ctxFor = async (opts, init) => {
    const ctx = await browser.newContext(opts);
    await ctx.addInitScript(init);
    return ctx;
  };

  // ---- rondleiding, desktop ----
  let ctx = await ctxFor({ viewport: { width: 1200, height: 850 } }, () => {
    if (!sessionStorage.getItem('init')) { sessionStorage.setItem('init', '1'); localStorage.setItem('tour-force', '1'); }
  });
  let page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(B + '/');
  await page.waitForSelector('#tour[open]', { timeout: 5000 }).catch(() => {});
  check('rondleiding start vanzelf', await page.isVisible('#tour[open]'));
  check('stap 1: welkom, midden', (await page.textContent('#tour')).includes('Welkom') && await page.isHidden('.tour-spot'));
  await page.screenshot({ path: OUT + 'tour-1.png' });
  await page.click('#tour [data-act="next"]');
  const spot = await page.locator('.tour-spot').boundingBox();
  const wheel = await page.locator('#wheel').boundingBox();
  check('stap 2: spotlight op het wiel', spot && Math.abs(spot.x + 6 - wheel.x) < 2 && Math.abs(spot.width - 12 - wheel.width) < 2);
  const card = await page.locator('.tour-card').boundingBox();
  check('uitlegkaart binnen beeld', card.x >= 0 && card.y >= 0 && card.x + card.width <= 1200 && card.y + card.height <= 850);
  const overlap = !(card.x >= spot.x + spot.width || card.x + card.width <= spot.x || card.y >= spot.y + spot.height || card.y + card.height <= spot.y);
  check('uitlegkaart niet over het wiel', !overlap, JSON.stringify(card));
  await page.screenshot({ path: OUT + 'tour-2.png' });
  await page.click('#tour [data-act="next"]'); await page.click('#tour [data-act="next"]');
  const nb = await page.locator('#new').boundingBox();
  const sp = await page.locator('.tour-spot').boundingBox();
  check('stap 4: spotlight op Nieuw', Math.abs(sp.x + 6 - nb.x) < 2);
  await page.click('#tour [data-act="prev"]');
  check('vorige', (await page.textContent('.tour-step')).includes('Stap 3'));
  await page.keyboard.press('Escape');
  check('Escape sluit', await page.isHidden('#tour[open]'));
  await page.reload(); await page.waitForSelector('.seg');
  await page.waitForTimeout(400);
  check('tweede start: geen rondleiding', await page.isHidden('#tour[open]'));
  // Opnieuw via Instellingen.
  await page.click('#settings-btn'); await page.waitForSelector('#settings [data-act="tour"]');
  await page.click('#settings [data-act="tour"]');
  check('opnieuw via Instellingen', await page.isVisible('#tour[open]') && await page.isHidden('#settings[open]'));
  for (let i = 0; i < 5; i++) await page.click('#tour [data-act="next"]');
  check('laatste stap: Beginnen', await page.isVisible('#tour [data-act="done"]'));
  await page.click('#tour [data-act="done"]');
  check('Beginnen sluit', await page.isHidden('#tour[open]'));
  await ctx.close();

  // ---- rondleiding, telefoon + Engels kiezen ----
  ctx = await ctxFor({ ...devices['Pixel 7'] }, () => {
    if (!sessionStorage.getItem('init')) { sessionStorage.setItem('init', '1'); localStorage.setItem('tour-force', '1'); }
  });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(B + '/');
  await page.waitForSelector('#tour[open]');
  await page.click('#tour [data-lang="en"]');
  await page.waitForFunction(() => document.querySelector('#tour h2')?.textContent.includes('Welcome'), null, { timeout: 4000 }).catch(() => {});
  check('Engels gekozen in de rondleiding, zonder herladen', (await page.textContent('#tour h2')).includes('Welcome'), await page.textContent('#tour h2'));
  check('knoppen Engels', (await page.textContent('#tour [data-act="next"]')).trim() === 'Next');
  check('html lang=en', (await page.getAttribute('html', 'lang')) === 'en');
  await page.click('#tour [data-act="next"]'); await page.click('#tour [data-act="next"]');
  const sb = await page.locator('.search').boundingBox();
  const sp2 = await page.locator('.tour-spot').boundingBox();
  check('telefoon: spotlight op het zoekveld', Math.abs(sp2.x + 6 - sb.x) < 2 && Math.abs(sp2.y + 6 - sb.y) < 2, JSON.stringify(sp2));
  await page.click('#tour [data-act="next"]'); await page.click('#tour [data-act="next"]');
  const mb = await page.locator('[data-nav="more"]').boundingBox();
  const sp3 = await page.locator('.tour-spot').boundingBox();
  check('telefoon: spotlight op Meer', Math.abs(sp3.x + 6 - mb.x) < 2);
  const c3 = await page.locator('.tour-card').boundingBox();
  check('telefoon: kaart boven de onderbalk', c3.y + c3.height <= sp3.y + 1);
  await page.screenshot({ path: OUT + 'tour-phone.png' });
  await page.click('#tour [data-act="skip"]');
  await page.reload(); await page.waitForSelector('.seg');
  check('Engels blijft na herladen', (await page.getAttribute('html', 'lang')) === 'en' && (await page.textContent('.bottom-nav')).includes('Stock'));
  await ctx.close();

  // ---- Engelse schermen (desktop) ----
  ctx = await ctxFor({ viewport: { width: 1200, height: 900 } }, () => {
    if (!sessionStorage.getItem('init')) { sessionStorage.setItem('init', '1'); localStorage.setItem('lang', 'en'); localStorage.setItem('tour-done', '1'); }
  });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  const asked = [];
  page.on('dialog', (d) => { asked.push(d.message()); d.dismiss(); });
  await page.goto(B + '/f/F003'); await page.waitForSelector('.seg');
  await page.waitForFunction(() => document.querySelector('#stock-section')?.textContent.length > 5);
  check('zoekveld Engels', (await page.getAttribute('#search', 'placeholder')).startsWith('Search by'));
  check('knoppen Engels', (await page.textContent('.top-actions')).includes('Today') && (await page.textContent('.top-actions')).includes('Stock'));
  check('titel Engels', (await page.title()).includes('Filament wheel'));
  check('getoond filament ongewijzigd (eigen namen)', (await page.textContent('#card')).includes('Rood'));
  const left = new Set();
  const scan = async (what) => {
    const lines = await page.evaluate(() => {
      const out = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const el = n.parentElement;
        if (!el || !el.getClientRects().length || el.closest('[data-no-i18n],script,style,code,pre')) continue;
        const t = n.nodeValue.replace(/\s+/g, ' ').trim();
        if (t) out.push(t);
      }
      for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) for (const a of ['placeholder', 'title', 'aria-label']) if (el.getAttribute(a)) out.push(el.getAttribute(a));
      return out;
    });
    for (const t of lines) if (DUTCH.test(t)) left.add(`${what}: ${t}`);
  };
  await scan('kaart');
  await page.screenshot({ path: OUT + 'en-card.png' });
  for (const [btn, dlg] of [['#today-btn', '#today'], ['#stock-btn', '#stock'], ['#transfer-btn', '#transfer'], ['#settings-btn', '#settings'], ['#match-btn', '#match'], ['#new', '#editor']]) {
    await page.click(btn); await page.waitForSelector(`${dlg}[open]`);
    await page.waitForTimeout(700);
    await scan(dlg);
    await page.screenshot({ path: OUT + `en-${dlg.slice(1)}.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  // Statistieken via Voorraad.
  await page.click('#stock-btn'); await page.waitForSelector('#stock[open]');
  const statsBtn = page.locator('#stock [data-act="stats"]');
  if (await statsBtn.count()) { await statsBtn.click(); await page.waitForSelector('#stats[open]'); await page.waitForTimeout(500); await scan('#stats'); await page.keyboard.press('Escape'); }
  else await page.keyboard.press('Escape');
  // Bevestigingsvraag vertaald.
  await page.click('#settings-btn'); await page.waitForSelector('#settings [name="lang"]');
  await page.fill('#settings [name="low_stock"]', '160');
  await page.click('#settings [type="submit"]');
  await page.waitForTimeout(400);
  await page.click('#settings-btn'); await page.waitForSelector('#settings [data-act="reset"]');
  await page.click('#settings [data-act="reset"]');
  await page.waitForTimeout(300);
  check('bevestiging vertaald', asked.some((m) => m.startsWith('Reset all settings')), JSON.stringify(asked));
  // Terug naar Nederlands via Instellingen.
  await page.selectOption('#settings [name="lang"]', 'nl');
  await Promise.all([page.waitForNavigation(), page.click('#settings [type="submit"]')]);
  await page.waitForSelector('.seg');
  check('terug naar Nederlands', (await page.getAttribute('html', 'lang')) === 'nl' && (await page.textContent('.top-actions')).includes('Vandaag'));
  for (const l of [...left].sort()) console.log('LEFT', l);
  check('weinig Nederlandse resten', left.size <= 12, String(left.size));
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
