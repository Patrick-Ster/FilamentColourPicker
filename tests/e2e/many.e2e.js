const { chromium } = require('playwright');
// 80 filamenten (7 materialen) + touch (vegen/scrollen) op een telefoon. Verwacht een LEGE database.
const O = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
function makeCsv() {
  const mats = [['PLA', 26], ['PETG', 18], ['PLA+', 12], ['PLA silk', 9], ['ASA', 7], ['TPU', 5], ['ABS', 3]];
  const fins = ['', '', '', '', '', 'matte', 'glitter', 'transparent'];
  let n = 1, seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const hsl = (h, s, l) => {
    const f = (k) => { const a = s * Math.min(l, 1 - l); const x = (k + h * 12) % 12; return l - a * Math.max(-1, Math.min(x - 3, 9 - x, 1)); };
    return '#' + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  const rows = ['id,brand,material,color_name,color_hex,finish,nozzle_temp'];
  for (const [m, count] of mats) for (let i = 0; i < count; i++) {
    const neutral = i % 7 === 6;
    const hex = neutral ? hsl(0, 0, [0.08, 0.3, 0.55, 0.8, 0.97][i % 5]) : hsl(rnd(), 0.5 + rnd() * 0.45, 0.3 + rnd() * 0.35);
    const fin = m === 'PLA silk' ? 'silk' : fins[Math.floor(rnd() * fins.length)];
    rows.push(`F${String(n++).padStart(3, '0')},Merk${i % 5},${m},Kleur ${i},${hex},${fin},215`);
  }
  return rows.join('\n');
}
const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1200, height: 860 } })).newPage();
  const imp = await p.request.post(B + '/api/import?dry_run=false', { multipart: { file: { name: 'veel.csv', mimeType: 'text/csv', buffer: Buffer.from(makeCsv()) } } });
  check('80 filamenten geïmporteerd', (await imp.json()).counts.new === 80);
  const errors = []; p.on('pageerror', e => errors.push(String(e)));
  await p.goto(B + '/'); await p.waitForSelector('.seg');
  check('80 segmenten in ringen', (await p.locator('.seg').count()) === 80);
  await p.screenshot({ path: O + 'many-rings.png' });
  await p.click('[data-view="filter"]'); await p.waitForTimeout(200);
  await p.click('#material-filter button >> nth=0'); await p.waitForTimeout(300);
  check('Alle: 80 segmenten', (await p.locator('.seg').count()) === 80);
  await p.screenshot({ path: O + 'many-filter-alle.png' });
  // klikken op smalle segmenten (4,5°) moet nog precies werken
  let hits = 0;
  for (const k of [5, 20, 41, 63, 77]) {
    const pt = await p.evaluate((k) => {
      const g = document.querySelector('.ring'); const n = g.querySelectorAll('.seg').length;
      const rot = parseFloat(/rotate\(([-\d.]+)/.exec(g.getAttribute('transform'))[1]);
      const a = ((k + 0.5) * 360 / n + rot) * Math.PI / 180;
      const q = new DOMPoint(160 * Math.sin(a), -160 * Math.cos(a)).matrixTransform(document.querySelector('#wheel').getScreenCTM());
      return [q.x, q.y];
    }, k);
    await p.mouse.click(pt[0], pt[1]); await p.waitForTimeout(350);
    if ((await p.evaluate(() => document.querySelector('.seg.selected')?.dataset.i)) === String(k)) hits++;
  }
  check('klik op smal segment (5/5)', hits === 5, `${hits}/5`);
  await p.click('#material-filter button >> nth=1'); await p.waitForTimeout(300);
  await p.screenshot({ path: O + 'many-filter-pla.png' });
  const t0 = Date.now(); for (let i = 0; i < 10; i++) { await p.click('[data-view="rings"]'); await p.click('[data-view="filter"]'); }
  check('20 keer wisselen van weergave < 3 s', Date.now() - t0 < 3000, `${Date.now() - t0} ms`);

  // ---- touch via CDP ----
  const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const m = await ctx.newPage(); m.on('pageerror', e => errors.push('m: ' + e));
  await m.goto(B + '/f/F001'); await m.waitForSelector('.seg'); await m.waitForTimeout(300);
  const cdp = await ctx.newCDPSession(m);
  const touch = async (pts) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts[0][0], y: pts[0][1] }] });
    for (const [x, y] of pts.slice(1)) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await m.waitForTimeout(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await m.waitForTimeout(500);
  };
  const box = await m.locator('#wheel').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const before = await m.textContent('.hub-id');
  // horizontaal vegen bovenaan het wiel
  const sw = []; for (let i = 0; i <= 12; i++) sw.push([cx + 60 - i * 10, box.y + 25]);
  await touch(sw);
  const after = await m.textContent('.hub-id');
  check('touch: horizontaal vegen draait het wiel', before !== after, `${before} → ${after}`);
  check('touch: pagina niet gescrold bij horizontaal', (await m.evaluate(() => scrollY)) === 0);
  // verticaal vegen op het wiel scrolt de pagina
  const vs = []; for (let i = 0; i <= 12; i++) vs.push([cx + 40, cy + 80 - i * 15]);
  await touch(vs);
  const y = await m.evaluate(() => scrollY);
  check('touch: verticaal vegen op het wiel scrolt de pagina', y > 50, `scrollY=${y}`);
  check('touch: selectie onveranderd na verticaal', (await m.textContent('.hub-id')) === after);
  await m.evaluate(() => scrollTo(0, 0)); await m.waitForTimeout(200);
  // tik op segment
  await m.tap('.ring[data-ring="0"] .seg >> nth=2', { force: true }); await m.waitForTimeout(500);
  check('touch: tik selecteert', (await m.textContent('.hub-id')) !== after);
  check('touch: hint voor vegen zichtbaar', await m.isVisible('.hint-touch') && !(await m.isVisible('.hint-mouse')));
  // Geen fullPage: dat zet in Playwright de touch-emulatie tijdelijk uit.
  await m.screenshot({ path: O + 'many-mobile.png' });
  check('geen console-fouten', errors.length === 0, errors.join('\n'));
  await b.close();
})();
