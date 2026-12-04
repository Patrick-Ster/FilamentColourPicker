const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  const card = async () => (await page.textContent('#card .card-hero h2').catch(() => null));
  const hub = async () => page.textContent('.hub-id');
  const check = (name, cond, extra='') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);

  await page.goto(B + '/');
  await page.waitForSelector('.seg');
  check('start selecteert iets', (await hub()) !== '', await hub());
  await page.screenshot({ path: OUT + 'desktop-rings.png' });

  // zoeken op ID
  await page.fill('#search', 'f12'); await page.waitForTimeout(600);
  check('f12 → F012', (await hub()) === 'F012' && (await card()).includes('Grijs'), await card());
  check('URL /f/F012', page.url().endsWith('/f/F012'));
  check('badge niet gekalibreerd', (await page.textContent('#card')).includes('niet gekalibreerd'));
  // onbekend ID
  await page.fill('#search', 'F404'); await page.waitForTimeout(600);
  check('F404 → melding', (await page.textContent('#search-msg')) === 'Geen filament met dit ID');
  // vrije tekst
  await page.fill('#search', 'petg'); await page.waitForTimeout(400);
  const n = await page.locator('#results li').count();
  check('petg → resultatenlijst', n === 4, `(${n})`);
  await page.locator('#results li').nth(1).dispatchEvent('pointerdown');
  await page.waitForTimeout(400);
  check('klik resultaat → F011', (await hub()) === 'F011');
  // gearchiveerd vindbaar
  await page.fill('#search', 'tpu'); await page.waitForTimeout(400);
  check('gearchiveerd TPU gevonden', (await page.textContent('#results')).includes('gearchiveerd'));
  await page.press('#search', 'Enter'); await page.waitForTimeout(400);
  check('gearchiveerd → kaart, niet in wiel', (await card()).includes('TPU') && (await hub()) === '');

  // pijltjestoetsen
  await page.fill('#search', 'F001'); await page.press('#search', 'Enter'); await page.waitForTimeout(400);
  await page.locator('#wheel').focus();
  const before = await hub();
  await page.keyboard.press('ArrowRight'); await page.waitForTimeout(400);
  const after = await hub();
  check('pijl rechts verandert selectie', before !== after, `${before} → ${after}`);
  await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(400);
  check('pijl links terug', (await hub()) === before);

  // scrollwiel: één stap per klik
  const box = await page.locator('#wheel').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx + 150, cy);
  await page.mouse.wheel(0, 100); await page.waitForTimeout(400);
  check('scroll 1 klik = 1 segment', (await hub()) === after, await hub());

  // klik op segment
  const segs = page.locator('.ring[data-ring="0"] .seg');
  const target = await segs.nth(3).getAttribute('data-i');
  const pt = await page.evaluate(() => {
    const seg = document.querySelectorAll('.ring[data-ring="0"] .seg')[3];
    const g = seg.parentNode, n = g.querySelectorAll('.seg').length;
    const rot = parseFloat(/rotate\(([-\d.]+)/.exec(g.getAttribute('transform'))[1]);
    const a = ((3.5) * 360 / n + rot) * Math.PI / 180;
    const p = new DOMPoint(165 * Math.sin(a), -165 * Math.cos(a)).matrixTransform(document.querySelector('#wheel').getScreenCTM());
    return [p.x, p.y];
  });
  await page.mouse.click(pt[0], pt[1]); await page.waitForTimeout(500);
  const t = await page.evaluate(() => document.querySelector('.seg.selected')?.dataset.i);
  check('klik segment selecteert dat segment', t === target, `${t} vs ${target}`);
  const ptr = await page.evaluate(() => { const s=document.querySelector('.seg.selected path').getBoundingClientRect(); const w=document.querySelector('#wheel').getBoundingClientRect(); return [s.x+s.width/2 - (w.x+w.width/2), s.y+s.height/2 - (w.y + w.height/2)]; });
  check('geselecteerd segment staat bovenaan', Math.abs(ptr[0]) < 25 && ptr[1] < 0, JSON.stringify(ptr.map(Math.round)));

  // slepen op buitenste ring: kwart slag
  const R = box.width / 2 * (175 / 205);
  const start = await hub();
  await page.mouse.move(cx, cy - R); await page.mouse.down();
  for (let a = 0; a <= 90; a += 5) { const r = a*Math.PI/180; await page.mouse.move(cx + R*Math.sin(r), cy - R*Math.cos(r)); }
  await page.mouse.up(); await page.waitForTimeout(500);
  const snap = await page.evaluate(() => { const g=document.querySelector('.ring[data-ring="0"]'); return g.getAttribute('transform'); });
  check('slepen verandert selectie', (await hub()) !== start, `${start} → ${await hub()} ${snap}`);
  const ptr2 = await page.evaluate(() => { const s=document.querySelector('.seg.selected path').getBoundingClientRect(); const w=document.querySelector('#wheel').getBoundingClientRect(); return [s.x+s.width/2 - (w.x+w.width/2), s.y+s.height/2 - (w.y + w.height/2)]; });
  check('na loslaten gesnapt naar pijl', Math.abs(ptr2[0]) < 25 && ptr2[1] < 0, JSON.stringify(ptr2.map(Math.round)));

  // kleine beweging = klik, geen sleep
  // filterweergave + onthouden
  await page.click('[data-view="filter"]'); await page.waitForTimeout(300);
  const chips = await page.locator('#material-filter button').allTextContents();
  check('filterknoppen', chips.length >= 5, chips.join(' | '));
  await page.screenshot({ path: OUT + 'desktop-filter.png' });
  await page.reload(); await page.waitForSelector('.seg');
  check('weergave onthouden na reload', (await page.getAttribute('[data-view="filter"]', 'aria-checked')) === 'true');
  // zoeken naar ander materiaal wisselt filter
  await page.fill('#search', 'F014'); await page.press('#search', 'Enter'); await page.waitForTimeout(500);
  check('zoeken wisselt filter naar ASA', (await hub()) === 'F014' && (await page.textContent('#material-filter [aria-pressed="true"]')).startsWith('ASA'));
  await page.click('[data-view="rings"]'); await page.waitForTimeout(300);

  // deep link
  await page.goto(B + '/f/f9'); await page.waitForSelector('.seg'); await page.waitForTimeout(300);
  check('/f/f9 opent F009', (await hub()) === 'F009' && (await card()).includes('Regenboog'));
  await page.screenshot({ path: OUT + 'desktop-deeplink-multicolor.png' });

  // kopieerknop
  await page.click('#copy-profile'); await page.waitForTimeout(200);
  check('kopieer toont toast', (await page.textContent('#toast')).includes('gekopieerd'));

  // mobiel 360
  const m = await browser.newContext({ viewport: { width: 360, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const mp = await m.newPage();
  mp.on('pageerror', e => errors.push('mobile: ' + e));
  await mp.goto(B + '/f/F008'); await mp.waitForSelector('.seg'); await mp.waitForTimeout(300);
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth);
  check('360px geen horizontale scroll', overflow <= 360, `scrollWidth=${overflow}`);
  await mp.screenshot({ path: OUT + 'mobile-360.png', fullPage: true });
  const md = await browser.newContext({ viewport: { width: 360, height: 760 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  const mdp = await md.newPage(); await mdp.goto(B + '/f/F013'); await mdp.waitForSelector('.seg'); await mdp.waitForTimeout(300);
  await mdp.screenshot({ path: OUT + 'mobile-dark.png', fullPage: true });

  check('geen console-fouten', errors.length === 0, errors.join('\n'));
  await browser.close();
})();
