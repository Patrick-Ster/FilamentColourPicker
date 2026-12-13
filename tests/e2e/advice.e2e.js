// Browsertest printadvies: toepassing kiezen, kleur meenemen (ook vanuit Kleur zoeken), printer wijzigen in
// Instellingen, niet-geschikt-lijst, kiezen opent de kaart, telefoon (Meer → Printadvies) in het Engels,
// AI-blok zonder sleutel.
const { chromium, devices } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { localStorage.setItem('tour-done', '1'); });
  const api = ctx.request;
  for (let i = 1; i <= 15; i++) {
    const fid = `F${String(i).padStart(3, '0')}`;
    const r = await api.post(`${B}/api/filaments/${fid}/spools`, { data: { net_weight: 1000, remaining: i === 14 ? 100 : 700, price: 15 + i } });
    if (!r.ok()) throw new Error(await r.text());
  }
  await api.put(`${B}/api/settings`, { data: { printer: null } });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(B + '/'); await page.waitForSelector('#wheel .seg');
  await page.click('#advice-btn');
  await page.waitForSelector('#advice[open] .adv-chips');
  check('leeg: vraagt om een keuze', (await page.textContent('#advice .adv-result')).includes('Kies een toepassing'));
  check('printer standaard', (await page.textContent('#advice .adv-printer')).includes('zonder behuizing · nozzle tot 260 °C · bed tot 100 °C'));
  check('zonder sleutel: uitleg over AI', (await page.textContent('#advice .adv-ai')).includes('API-sleutel'));

  // Buiten: PLA valt af, PETG/ASA/TPU blijven; ASA met waarschuwing zonder behuizing.
  await page.click('#advice .adv-chip:has-text("Buiten")');
  await page.waitForSelector('#advice .adv-item');
  let ids = await page.$$eval('#advice .adv-list .adv-item', (els) => els.map((e) => e.dataset.pick));
  check('buiten: geen PLA', !ids.some((id) => Number(id.slice(1)) <= 9), JSON.stringify(ids));
  check('buiten: ASA erbij', ids.includes('F014'));
  const asa = await page.textContent('#advice [data-pick="F014"]');
  check('ASA: uitleg + waarschuwing', asa.includes('UV-bestendig') && asa.includes('zonder behuizing'), asa.replace(/\s+/g, ' '));
  check('ASA: te weinig niet gevraagd → nog 100 g', asa.includes('nog 100 g'));
  await page.click('#advice .adv-excluded summary');
  check('niet geschikt: PLA met reden', (await page.textContent('#advice .adv-excluded')).includes('PLA: wordt zacht in de zon'));
  check('tips', (await page.textContent('#advice .adv-tips')).includes('Lichte kleuren'));

  // Gram nodig: ASA heeft te weinig.
  await page.fill('#advice [name="grams"]', '250');
  await page.waitForFunction(() => document.querySelector('#advice [data-pick="F014"]')?.textContent.includes('te weinig'));
  check('gram: te weinig', true);
  await page.fill('#advice [name="grams"]', '');

  // Kleur erbij: wit bij buiten → wit/lichtgrijs bovenaan.
  await page.check('#advice [name="use_color"]');
  await page.fill('#advice [name="hex"]', '#FFFFFF');
  await page.waitForFunction(() => document.querySelector('#advice .adv-list .adv-item')?.dataset.pick === 'F014');
  check('buiten + wit: wit ASA eerst', (await page.textContent('#advice [data-pick="F014"]')).includes('kleur komt overeen'));
  await page.screenshot({ path: OUT + 'advice.png' });

  // Alleen kleur, complementair bij blauw: richtkleur + geel/oranje bovenaan.
  await page.click('#advice .adv-chip:has-text("Maakt niet uit")');
  await page.fill('#advice [name="hex"]', '#1565C0');
  await page.click('#advice .adv-relations .adv-chip:has-text("complementair")');
  await page.waitForSelector('#advice .adv-targets .adv-dot');
  const first = await page.$eval('#advice .adv-list .adv-item', (e) => e.dataset.pick);
  check('complementair bij blauw: geel/goud/oranje', ['F005', 'F008', 'F004'].includes(first), first);

  // Printer aanpassen via Wijzigen → Instellingen.
  await page.click('#advice [data-act="settings"]');
  await page.waitForSelector('#settings[open] [name="printer_max_nozzle"]');
  await page.fill('#settings [name="printer_name"]', 'Anycubic Kobra S1');
  await page.check('#settings [name="printer_enclosed"]');
  await page.fill('#settings [name="printer_max_nozzle"]', '300');
  await page.click('#settings [type="submit"]');
  await page.waitForSelector('#settings', { state: 'hidden' });
  const st = await (await api.get(`${B}/api/settings`)).json();
  check('printer opgeslagen', st.printer.name === 'Anycubic Kobra S1' && st.printer.enclosed === true && st.printer.max_nozzle === 300, JSON.stringify(st.printer));
  await page.click('#advice-btn');
  await page.waitForSelector('#advice[open] .adv-printer');
  check('printer in advies', (await page.textContent('#advice .adv-printer')).includes('Anycubic Kobra S1 · met behuizing'));
  check('keuzes onthouden', await page.isChecked('#advice [name="use_color"]'));
  await page.click('#advice .adv-chip:has-text("Buiten")');
  await page.uncheck('#advice [name="use_color"]');
  await page.waitForFunction(() => document.querySelector('#advice .adv-list .adv-item')?.dataset.pick === 'F014');
  check('met behuizing: ASA bovenaan, zonder waarschuwing', !(await page.textContent('#advice [data-pick="F014"]')).includes('behuizing'));
  // Te lage maximum: instellingen geven een fout
  await page.click('#advice [data-act="settings"]');
  await page.waitForSelector('#settings[open] [name="printer_max_nozzle"]');
  await page.fill('#settings [name="printer_max_nozzle"]', '900');
  await page.click('#settings [type="submit"]');
  await page.waitForFunction(() => document.querySelector('#settings [data-err="printer"]')?.textContent.trim() || document.querySelector('#settings .form-error')?.textContent.trim());
  check('ongeldige printerwaarde: foutmelding', true);
  await page.click('#settings [data-act="close"]');

  // Kiezen opent de kaart.
  await page.click('#advice-btn');
  await page.waitForSelector('#advice [data-pick="F014"]');
  await page.click('#advice [data-pick="F014"]');
  await page.waitForFunction(() => document.querySelector('#detail')?.textContent.includes('F014') || document.querySelector('.card')?.textContent.includes('ASA'));
  check('kiezen opent het filament', !(await page.isVisible('#advice')));

  // Vanuit Kleur zoeken met de gekozen kleur.
  await page.click('#match-btn');
  await page.waitForSelector('#match [data-act="advice"]');
  await page.fill('#match [name="hex"]', '#C62828');
  await page.click('#match [data-act="advice"]');
  await page.waitForSelector('#advice[open] .adv-color-body:not([hidden])');
  check('Kleur zoeken → printadvies met kleur', (await page.inputValue('#advice [name="hex"]')) === '#C62828');
  await page.click('#advice [data-act="close"]');

  // AI-blok met een nagebootste server (geen echte API-aanroep): vraag, antwoord, keuzes, foutmelding.
  let asked = null;
  await page.route('**/api/advice/options', async (route) => {
    const r = await route.fetch(); const j = await r.json();
    j.ai = { available: true, source: 'app', model: 'test' };
    await route.fulfill({ response: r, json: j });
  });
  await page.route('**/api/ai/advice', async (route) => {
    asked = route.request().postDataJSON();
    if (asked.question.includes('fout')) return route.fulfill({ status: 503, json: { detail: 'Geen verbinding met de AI-dienst' } });
    await route.fulfill({ json: { answer: 'Neem wit ASA: UV-bestendig en blijft koel.', model: 'test',
      picks: [{ filament_id: 'F014', reason: 'Wit en UV-bestendig', name: 'Bambu ASA Wit', color_hex: '#FAFAFA', stock: 'ok', remaining: 100 }] } });
  });
  await page.click('#advice-btn');
  await page.waitForSelector('#advice [name="question"]');
  await page.fill('#advice [name="question"]', 'Plantenbak voor op het balkon');
  await page.click('#advice .adv-ai [type="submit"]');
  await page.waitForSelector('#advice .adv-answer');
  check('AI: antwoord en keuze', (await page.textContent('#advice .adv-ai-out')).includes('Neem wit ASA') && await page.isVisible('#advice .adv-ai-out [data-pick="F014"]'));
  check('AI: vraag met toepassing en taal', asked.purpose === 'buiten' && asked.lang === 'nl' && asked.question === 'Plantenbak voor op het balkon', JSON.stringify(asked));
  await page.fill('#advice [name="question"]', 'geeft een fout');
  await page.click('#advice .adv-ai [type="submit"]');
  await page.waitForSelector('#advice .adv-ai-out .form-error');
  check('AI: foutmelding', (await page.textContent('#advice .adv-ai-out')).includes('Geen verbinding met de AI-dienst'));
  await page.screenshot({ path: OUT + 'advice-ai.png' });
  await page.unroute('**/api/advice/options'); await page.unroute('**/api/ai/advice');
  await page.click('#advice [data-act="close"]');

  // Telefoon in het Engels.
  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  await phone.addInitScript(() => { localStorage.setItem('tour-done', '1'); localStorage.setItem('lang', 'en'); });
  const p2 = await phone.newPage();
  p2.on('pageerror', (e) => errors.push(String(e)));
  await p2.goto(B + '/'); await p2.waitForSelector('#wheel .seg');
  await p2.click('[data-nav="more"]'); await p2.waitForSelector('#more [data-act="advice"]');
  check('Meer: Printadvies (Engels)', (await p2.textContent('#more [data-act="advice"]')).includes('Print advice'), await p2.textContent('#more [data-act="advice"]'));
  await p2.click('#more [data-act="advice"]');
  await p2.waitForSelector('#advice[open] .adv-chips');
  await p2.click('#advice .adv-chip:has(input[value="buiten"])');
  await p2.waitForSelector('#advice[open] .adv-item');
  const en = (await p2.textContent('#advice')).replace(/\s+/g, ' ');
  check('Engels: kop, uitleg en reden', en.includes('Print advice') && en.includes('Outdoors') && en.includes('UV resistant'), en.slice(0, 300));
  const overflow = await p2.evaluate(() => document.querySelector('#advice .editor').scrollWidth - document.querySelector('#advice .editor').clientWidth);
  check('telefoon: geen horizontale scroll', overflow <= 1, String(overflow));
  await p2.screenshot({ path: OUT + 'advice-phone-en.png', fullPage: false });
  await phone.close();

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})().catch((e) => { console.log('FAIL crash ' + e); process.exit(1); });
