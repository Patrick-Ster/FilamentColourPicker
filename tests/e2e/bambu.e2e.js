// Browsertest Bambu-spooltag: lezer stuurt blokken → kaart met gegevens en suggesties → nieuw filament
// (voorgevuld) met spool en tag → andere kant van de spool wordt automatisch herkend.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const pad = (bytes) => { const b = Buffer.alloc(16); Buffer.from(bytes).copy(b); return b.toString('hex'); };
const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16LE(x, i * 2)); return b; };
const f32 = (x) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return b; };
const blocks = {
  1: pad(Buffer.from('A00-R0\0\0GFA00')),
  2: pad(Buffer.from('PLA')),
  4: pad(Buffer.from('PLA Matte')),
  5: pad(Buffer.concat([Buffer.from([0xC6, 0x28, 0x28, 0xFF]), u16(1000), Buffer.alloc(2), f32(1.75)])),
  6: pad(u16(55, 8, 1, 55, 230, 190)),
  9: pad(Buffer.from('00112233445566778899AABBCCDDEEFF', 'hex')),
  12: pad(Buffer.from('2025_01_20_08_30')),
};
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const norm = (t) => (t || '').replace(/ /g, ' ');
  const api = ctx.request;
  const scan = (uid) => api.post(B + '/api/scan', { data: { uid, source: 'test', blocks } }).then(r => r.json());
  await page.goto(B + '/'); await page.waitForSelector('#wheel .seg');
  let r;
  for (let i = 0; i < 20 && (r = await scan('11:22:33:44')).listeners < 1; i++) await page.waitForTimeout(150);
  await page.waitForSelector('#tag[open] .bambu-card', { timeout: 4000 }).catch(() => {});
  check('Bambu-kaart in koppeldialoog', await page.isVisible('#tag[open] .bambu-card'));
  const card = norm(await page.textContent('#tag .bambu-card'));
  check('gegevens van de tag', card.includes('PLA Matte') && card.includes('1.000 g') && card.includes('190–230 °C') && card.includes('2025-01-20'), card);
  check('suggestie: rood PLA uit de seed', (await page.locator('#tag [data-sugg]').count()) >= 1, await page.textContent('#tag .bambu-sugg').catch(() => ''));
  check('nieuwe-spool-optie aan', await page.isChecked('#tag [name=newspool]'));
  await page.screenshot({ path: OUT + 'bambu-link.png' });
  // ---- nieuw filament vanaf de tag ----
  await page.click('#tag [data-act="new-from-tag"]');
  await page.waitForSelector('#editor[open]');
  check('merk voorgevuld', (await page.inputValue('#editor [name=brand]')) === 'Bambu Lab');
  check('materiaal voorgevuld', (await page.inputValue('#editor [name=material]')) === 'PLA');
  check('kleur voorgevuld', (await page.inputValue('#editor [name=color_hex]')).toUpperCase() === '#C62828');
  check('nozzle voorgevuld (midden van bereik)', (await page.inputValue('#editor [name=nozzle_temp]')) === '210');
  await page.fill('#editor [name=color_name]', 'Rood mat');
  await page.click('#editor button[type=submit]');
  await page.waitForSelector('#editor[open]', { state: 'detached' });
  await page.waitForFunction(() => /aangemaakt/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check('melding', norm(await page.textContent('#toast')).includes('met spool en tag gekoppeld'), norm(await page.textContent('#toast')));
  const id = await page.textContent('.hub-id');
  const sp = await (await api.get(B + `/api/filaments/${id}/spools`)).json();
  check('spool 1000 g dicht', sp.length === 1 && sp[0].net_weight === 1000 && sp[0].status === 'sealed');
  const tag = await (await api.get(B + '/api/tags/11223344')).json();
  check('tag aan de spool', tag.spool_id === sp[0].id);
  // ---- andere kant van de spool ----
  await page.goto(B + '/f/F001'); await page.waitForSelector('#wheel .seg');
  await page.waitForTimeout(400);
  const r2 = await scan('AA:BB:CC:DD');
  check('API: automatisch gekoppeld', r2.known && r2.auto_linked && r2.spool_id === sp[0].id);
  await page.waitForFunction((x) => document.querySelector('.hub-id')?.textContent === x, id, { timeout: 5000 }).catch(() => {});
  check('wiel draait naar het nieuwe filament', (await page.textContent('.hub-id')) === id);
  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})();
