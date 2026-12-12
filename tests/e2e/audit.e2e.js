// Ontwerp-audit voor de telefoon: opent elk scherm en elke dialoog op twee breedtes (360 en 412 px) en
// twee lettergroottes (100% en 135%, zoals grote systeemletters op Android), en controleert automatisch:
//   • niets steekt buiten het scherm (horizontaal), behalve in bedoeld scrollbare rijen;
//   • invoervakken zijn breed genoeg en hun waarde wordt niet afgekapt;
//   • vakken naast elkaar in een raster staan op één lijn;
//   • knoppen en tabbladen zijn groot genoeg om aan te tikken (min. 32 px);
//   • tekst met ellips (…) of verborgen overloop wordt gemeld.
// Met AUDIT_SHOTS=1 maakt hij ook screenshots per scherm (doorgescrold) in SHOTS_DIR/audit/.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const OUT = (process.env.SHOTS_DIR || 'shots/') + 'audit/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const SHOTS = !!process.env.AUDIT_SHOTS;
const ONLY = process.env.AUDIT_ONLY; // bv. "editor,spool-add"

const AUDIT = (rootSel) => {
  const root = rootSel ? document.querySelector(rootSel) : document.body;
  if (!root) return [['geen-root', rootSel]];
  const vw = document.documentElement.clientWidth;
  const out = [];
  const desc = (el) => {
    const id = el.id ? `#${el.id}` : '';
    const name = el.getAttribute('name') ? `[name=${el.getAttribute('name')}]` : '';
    const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    const txt = (el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return `${el.tagName.toLowerCase()}${id}${name}${cls}${txt ? ` "${txt}"` : ''}`;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    if (el.closest('.visually-hidden, .sheet-grip')) return false;
    return cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden], details:not([open]) > :not(summary)');
  };
  // Binnen een bedoeld horizontaal scrollbare rij (overflow-x auto/scroll) is overloop geen fout.
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === 'auto' || o === 'scroll') return true;
    }
    return false;
  };
  const all = [...root.querySelectorAll('*')].filter(visible);
  for (const el of all) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(el)) out.push(['buiten-beeld', desc(el), `${Math.round(r.left)}..${Math.round(r.right)} (scherm ${vw})`]);
    const cs = getComputedStyle(el);
    const leaf = el.children.length === 0 || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (leaf && (cs.textOverflow === 'ellipsis' || cs.overflowX === 'hidden' || cs.overflow === 'hidden') && el.scrollWidth > el.clientWidth + 1 && !inScroller(el)) {
      out.push(['afgekapt', desc(el), `${el.scrollWidth} > ${el.clientWidth}`]);
    }
  }
  for (const el of root.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]):not([type=hidden]), select, textarea')) {
    if (!visible(el)) continue;
    if (el.clientWidth < 64) out.push(['smal-vak', desc(el), `${el.clientWidth}px`]);
    if (el.type === 'date') {
      // Ruimte voor "00-00-0000" in het lettertype van het vak, plus binnenruimte en het kalendericoon.
      const c = document.createElement('canvas').getContext('2d');
      const cs = getComputedStyle(el);
      c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const need = c.measureText('00/00/0000').width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.fontSize) * 1.6;
      if (el.clientWidth < need) out.push(['datum-te-smal', desc(el), `${el.clientWidth} < ${Math.round(need)}px`]);
    }
    // Vrije tekst (naam, winkel, notitie) mag in het vak scrollen; korte waarden (getal, datum, kleurcode) moeten passen.
    const short = el.type === 'date' || el.type === 'number' || /numeric|decimal/.test(el.inputMode) || el.name === 'color_hex' || el.name === 'id';
    if (short && el.scrollWidth > el.clientWidth + 2) out.push(['waarde-afgekapt', desc(el), `${el.scrollWidth} > ${el.clientWidth}`]);
    if (el.tagName === 'SELECT') {
      // Gekozen optie past niet: canvas-meting met het lettertype van het vak.
      const c = document.createElement('canvas').getContext('2d');
      const cs = getComputedStyle(el);
      c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const text = el.options[el.selectedIndex]?.text || '';
      const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      // Een volle breedte keuzelijst met een lange optie is normaal (de lijst toont de hele tekst); een smalle niet.
      const full = el.clientWidth >= root.getBoundingClientRect().width * 0.7;
      if (!full && c.measureText(text).width > room + 1) out.push(['keuze-afgekapt', desc(el), `"${text}" ${Math.round(c.measureText(text).width)} > ${Math.round(room)}`]);
    }
  }
  for (const g of root.querySelectorAll('.grid')) {
    if (!visible(g)) continue;
    const rows = new Map();
    for (const f of g.children) {
      if (!visible(f)) continue;
      const ctl = f.querySelector('input:not([type=checkbox]):not([type=radio]), select, .color-row, .profile-row');
      if (!ctl || !visible(ctl)) continue;
      const top = Math.round(f.getBoundingClientRect().top);
      if (!rows.has(top)) rows.set(top, []);
      rows.get(top).push([desc(ctl), Math.round(ctl.getBoundingClientRect().top), Math.round(ctl.getBoundingClientRect().height)]);
    }
    for (const list of rows.values()) {
      const tops = new Set(list.map((x) => x[1]));
      if (tops.size > 1) out.push(['niet-uitgelijnd', list.map((x) => `${x[0]}@${x[1]}`).join(' | ')]);
      const hs = new Set(list.map((x) => x[2]));
      if (hs.size > 1 && Math.max(...hs) - Math.min(...hs) > 3) out.push(['ongelijke-hoogte', list.map((x) => `${x[0]}:${x[2]}px`).join(' | ')]);
    }
  }
  for (const el of root.querySelectorAll('button, a.btn, [role=tab], summary, .chip')) {
    if (!visible(el) || inScroller(el) && el.getBoundingClientRect().right > vw) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 32 || r.width < 32) out.push(['kleine-knop', desc(el), `${Math.round(r.width)}×${Math.round(r.height)}`]);
  }
  // Knoppen en badges die elkaar overlappen in dezelfde rij.
  const boxes = [...root.querySelectorAll('button, a.btn, .badge, input, select, label.btn')].filter(visible)
    .filter((el) => !el.closest('.wheel'))
    .map((el) => [el, el.getBoundingClientRect()]);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, ra] = boxes[i]; const [b, rb] = boxes[j];
      if (a.contains(b) || b.contains(a)) continue;
      // Vaste balken (onderbalk, voetbalk van een dialoog) liggen bewust over gescrolde inhoud.
      const fixedBar = (el) => el.closest('.bottom-nav, .editor-foot, .editor-head, .topbar');
      if (!!fixedBar(a) !== !!fixedBar(b)) continue;
      const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (ox > 2 && oy > 2) out.push(['overlap', `${desc(a)} ↔ ${desc(b)}`]);
    }
  }
  if (document.documentElement.scrollWidth > vw + 1) out.push(['pagina-scrollt-horizontaal', `${document.documentElement.scrollWidth} > ${vw}`]);
  return out;
};

(async () => {
  const browser = await chromium.launch();
  const api = await (await browser.newContext()).request;
  const post = (p, data) => api.post(B + p, { data }).then((r) => r.json());
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

  // ---- testgegevens: lange namen, prijzen, printer, drogen, tag, variant ----
  const longF = await post('/api/filaments', {
    brand: 'Polymaker', material: 'PETG', color_name: 'Galaxy Dark Blue Sparkle Extra Long Name', color_hex: '#1b2a6b',
    finish: 'glitter', nozzle_temp_first: 245, nozzle_temp: 240, bed_temp: 80, flow_ratio: 0.97, pressure_advance: 0.045,
    retraction_length: 0.8, retraction_speed: 40, max_volumetric_speed: 12, calibrated_at: ago(3), dry_temp: 65, dry_hours: 6,
    notes: 'Lange notitie om te zien hoe de kaart met veel tekst omgaat. Werkt goed op 240 graden met 0,6 nozzle.',
  });
  const s1 = await post(`/api/filaments/${longF.id}/spools`, { net_weight: 1000, status: 'open', remaining: 120, opened_at: ago(120), price: 24.95, shop: 'Amazon.nl Marketplace', notes: 'Spool met heel lange notitie' });
  await post(`/api/filaments/${longF.id}/spools`, { net_weight: 750, status: 'sealed', price: 19.5, shop: '3DJake' });
  await post(`/api/filaments/${longF.id}/spools`, { net_weight: 1000, status: 'empty' });
  await post(`/api/spools/${s1.id}/load`, { printer: 'Anycubic Kobra 3 Combo', slot: 4 });
  const s2 = await post('/api/filaments/F002/spools', { net_weight: 1000, status: 'open', remaining: 800, opened_at: ago(2) });
  await post(`/api/spools/${s2.id}/load`, { printer: 'Kobra 3', slot: 1 });
  await post('/api/usage', { printer: 'Kobra 3', slot: 1, grams: 42, job: 'een_heel_lange_bestandsnaam_voor_een_print.gcode' });
  await post('/api/tags', { uid: 'AABBCCDD11223344', spool_id: s1.id });
  await api.put(B + `/api/filaments/${longF.id}/variants/0.6`, { data: { flow_ratio: 0.95, nozzle_temp: 250 } });

  const report = [];
  const configs = [
    { name: '360-135', viewport: { width: 360, height: 780 }, font: '135%' },
    { name: '412-100', viewport: { width: 412, height: 915 }, font: '' },
    { name: '412-135', viewport: { width: 412, height: 915 }, font: '135%' },
    { name: '360-100', viewport: { width: 360, height: 780 }, font: '' },
  ];
  if (SHOTS) fs.mkdirSync(OUT, { recursive: true });

  for (const cfg of configs) {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: cfg.viewport, deviceScaleFactor: 1, colorScheme: 'dark' });
    await ctx.addInitScript((font) => {
      localStorage.setItem('theme', 'dark');
      if (font) document.addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = font; });
    }, cfg.font);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('dialog', (d) => d.dismiss());

    const shoot = async (name, sel) => {
      const issues = await page.evaluate(AUDIT, sel || null);
      report.push({ cfg: cfg.name, screen: name, issues });
      if (!SHOTS || !cfg.font || cfg.viewport.width !== 360) return;
      // Doorscrollen: de scrollbare container in de dialoog (of de pagina).
      const n = await page.evaluate((s) => {
        const root = s ? document.querySelector(s) : document.scrollingElement;
        const sc = [root, ...root.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 8 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) || document.scrollingElement;
        window.__sc = sc; sc.scrollTop = 0;
        return Math.min(6, Math.ceil(sc.scrollHeight / (sc.clientHeight * 0.85)));
      }, sel || null);
      for (let i = 0; i < n; i++) {
        await page.evaluate((i) => { window.__sc.scrollTop = i * window.__sc.clientHeight * 0.85; }, i);
        await page.waitForTimeout(120);
        await page.screenshot({ path: `${OUT}${name}-${i}.png` });
      }
      await page.evaluate(() => { window.__sc.scrollTop = 0; });
    };
    const want = (name) => !ONLY || ONLY.split(',').includes(name);
    const close = async (sel) => {
      await page.keyboard.press('Escape');
      await page.waitForSelector(`${sel}[open]`, { state: 'detached', timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(150);
    };
    const openDlg = async (name, sel, how) => {
      if (!want(name)) return;
      try {
        await how();
        await page.waitForSelector(`${sel}[open]`, { timeout: 4000 });
        await page.waitForTimeout(400);
        await shoot(name, sel);
      } catch (e) {
        report.push({ cfg: cfg.name, screen: name, issues: [['niet-geopend', String(e).slice(0, 120)]] });
      }
      await close(sel);
    };

    await page.goto(`${B}/f/${longF.id}`);
    await page.waitForSelector('#wheel .seg');
    await page.waitForTimeout(500);
    if (want('home')) await shoot('home');

    // Kaart als blad: tabbladen
    for (const tab of ['settings', 'stock', 'notes']) {
      if (!want(`card-${tab}`)) continue;
      await page.click(`[data-tab="${tab}"]`).catch(() => {});
      await page.waitForTimeout(450);
      await shoot(`card-${tab}`, '#card');
    }

    await openDlg('editor', '#editor', () => page.click('#edit'));
    await openDlg('editor-new', '#editor', () => page.evaluate(() => document.querySelector('#new').click()));
    await page.click('[data-tab="stock"]').catch(() => {});
    await page.waitForTimeout(300);
    await openDlg('spool-add', '#spool', () => page.click('[data-sp="add"]'));
    await openDlg('spool-weigh', '#spool', () => page.click('[data-sp="weigh"]'));
    await openDlg('spool-use', '#spool', () => page.click('[data-sp="use"]'));
    await openDlg('spool-edit', '#spool', async () => { await page.click('.spool [data-menu]'); await page.click('[data-sp="edit"]'); });
    await openDlg('spool-load', '#spool', async () => { await page.click('.spools > .spool:nth-child(2) [data-menu]'); await page.click('.spools > .spool:nth-child(2) [data-sp="load"]'); });
    await openDlg('tag', '#tag', () => page.click('[data-tag="add"]'));
    await page.click('[data-tab="settings"]').catch(() => {});
    await page.waitForTimeout(300);
    await openDlg('variant', '#variant', () => page.click('[data-nz-act="add"]'));
    await openDlg('history', '#history', () => page.click('#history-btn'));
    await openDlg('stock', '#stock', () => page.click('[data-nav="stock"]'));
    await openDlg('match', '#match', () => page.evaluate(() => document.querySelector('#match-btn').click()));
    await openDlg('today', '#today', () => page.evaluate(() => document.querySelector('#today-btn').click()));
    await openDlg('more', '#more', () => page.click('[data-nav="more"]'));
    await openDlg('stats', '#stats', async () => { await page.click('[data-nav="more"]'); await page.click('#more [data-act="stats"]'); });
    await openDlg('log', '#history', async () => { await page.click('[data-nav="more"]'); await page.click('#more [data-act="log"]'); });
    await openDlg('transfer', '#transfer', async () => { await page.click('[data-nav="more"]'); await page.click('#more [data-act="transfer"]'); });
    await openDlg('settings', '#settings', async () => { await page.click('[data-nav="more"]'); await page.click('#more [data-act="settings"]'); await page.waitForSelector('#settings .settings-form'); });

    if (want('search')) {
      await page.click('[data-nav="search"]');
      await page.fill('#search', 'pla');
      await page.waitForTimeout(400);
      await shoot('search');
      await page.fill('#search', '');
      await page.keyboard.press('Escape');
    }
    if (want('labels')) {
      await page.goto(`${B}/labels`);
      await page.waitForTimeout(600);
      await shoot('labels');
    }
    if (errors.length) report.push({ cfg: cfg.name, screen: 'js', issues: errors.map((e) => ['js-fout', e]) });
    await ctx.close();
  }
  await browser.close();

  // ---- verslag: per scherm, gelijke meldingen samengevoegd over de configuraties ----
  const merged = new Map();
  for (const r of report) {
    for (const i of r.issues) {
      const key = `${r.screen} | ${i.join(' | ')}`;
      if (!merged.has(key)) merged.set(key, []);
      merged.get(key).push(r.cfg);
    }
  }
  const screens = [...new Set(report.map((r) => r.screen))];
  for (const s of screens) {
    const lines = [...merged.entries()].filter(([k]) => k.startsWith(s + ' |'));
    console.log(`${lines.length ? 'FAIL' : 'OK  '} audit ${s}${lines.length ? ` (${lines.length})` : ''}`);
    for (const [k, cfgs] of lines) console.log(`       ${k.slice(s.length + 3)}  [${cfgs.join(',')}]`);
  }
})().catch((e) => { console.log('FAIL crash ' + e); process.exit(1); });
