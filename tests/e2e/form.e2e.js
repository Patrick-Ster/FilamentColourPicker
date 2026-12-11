// Browsertest beheerformulier. Verwacht de voorbeelddata uit seed/example.csv.
// SAMPLE_JPG = pad naar een foto met een rood vlak in het midden en blauw eromheen.
const { chromium } = require('playwright');
const OUT = process.env.SHOTS_DIR || 'shots/';
const B = process.env.BASE_URL || 'http://localhost:8090';
const SAMPLE = process.env.SAMPLE_JPG;
(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('422') && !m.text().includes('409')) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);
  const hub = () => page.textContent('.hub-id');
  const err = (n) => page.textContent(`.err[data-for="${n}"]`);

  await page.goto(B + '/'); await page.waitForSelector('.seg');

  // ---- nieuw ----
  await page.click('#new');
  await page.waitForSelector('#editor[open]');
  check('nieuw: ID voorgesteld F016', (await page.inputValue('[name=id]')) === 'F016');
  await page.click('#editor button[type=submit]');
  check('verplichte velden', (await err('brand')) === 'Verplicht' && (await err('color_name')) === 'Verplicht');
  await page.fill('[name=brand]', 'Polymaker');
  await page.fill('[name=material]', 'PETG');
  await page.fill('[name=color_name]', 'Mintgroen');
  check('profielnaam volgt velden', (await page.inputValue('[name=slicer_profile]')) === 'F016 Polymaker PETG Mintgroen');
  await page.fill('[name=color_hex]', '3eb489');
  check('hex → kleurkiezer', (await page.inputValue('[name=color_picker]')) === '#3eb489');
  await page.fill('[name=nozzle_temp]', '400');
  await page.fill('[name=flow_ratio]', '0,97');
  await page.click('#editor button[type=submit]');
  check('grens nozzle 350', (await err('nozzle_temp')) === 'Maximaal 350');
  check('decimale komma geaccepteerd', (await err('flow_ratio')) === '');
  await page.fill('[name=nozzle_temp]', '235');
  await page.click('[data-act="today"]');
  if (SAMPLE) await page.setInputFiles('[name=photo_file]', SAMPLE);
  await page.screenshot({ path: OUT + 'form-new.png' });
  await page.click('#editor button[type=submit]');
  await page.waitForSelector('#editor[open]', { state: 'detached' });
  await page.waitForTimeout(500);
  check('opgeslagen en geselecteerd', (await hub()) === 'F016', await hub());
  check('kaart toont flow 0,97', (await page.textContent('#card')).includes('0,97'));
  if (SAMPLE) {
    const src = await page.getAttribute('#card .photo img', 'src');
    const size = await page.evaluate(async (s) => { const i = new Image(); i.src = s; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, src);
    check('foto geüpload en verkleind', size[0] === 1200 && size[1] === 800, JSON.stringify(size));
  }

  // ---- bewerken + kleur pikken ----
  await page.click('#edit');
  await page.waitForSelector('#editor[open]');
  check('bewerken: velden gevuld', (await page.inputValue('[name=color_name]')) === 'Mintgroen');
  if (SAMPLE) {
    const img = page.locator('.photo-preview');
    await img.scrollIntoViewIfNeeded();
    const box = await img.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const hex = await page.inputValue('[name=color_hex]');
    check('kleur pikken uit foto (rood)', /^#D[0-9A-F]2[0-9A-F]2[0-9A-F]$/.test(hex) || hex.startsWith('#DC'), hex);
  }
  await page.fill('[name=color_name]', 'Rood');
  check('profiel blijft automatisch', (await page.inputValue('[name=slicer_profile]')) === 'F016 Polymaker PETG Rood');
  await page.fill('[name=slicer_profile]', 'Eigen profiel');
  await page.fill('[name=color_name]', 'Roodbruin');
  check('handmatig profiel blijft staan', (await page.inputValue('[name=slicer_profile]')) === 'Eigen profiel');
  await page.click('#editor button[type=submit]'); await page.waitForSelector('#editor[open]', { state: 'detached' }); await page.waitForTimeout(400);
  check('bewerken opgeslagen', (await page.textContent('#profile-name')) === 'Eigen profiel');

  // ---- ID-conflict ----
  await page.click('#edit'); await page.waitForSelector('#editor[open]');
  await page.fill('[name=id]', 'f1');
  await page.click('#editor button[type=submit]'); await page.waitForTimeout(300);
  check('ID bestaat al → melding bij ID', (await err('id')).includes('bestaat al'), await err('id'));
  await page.click('[data-act="close"] >> nth=0');
  await page.waitForSelector('#editor[open]', { state: 'detached' });

  // ---- dupliceren ----
  await page.fill('#search', 'F010'); await page.press('#search', 'Enter'); await page.waitForTimeout(400);
  await page.click('#duplicate'); await page.waitForSelector('#editor[open]');
  check('dupliceren: nieuw ID', (await page.inputValue('[name=id]')) === 'F017');
  check('dupliceren: merk/type/temperatuur mee', (await page.inputValue('[name=brand]')) === 'eSun' && (await page.inputValue('[name=nozzle_temp]')) === '235');
  check('dupliceren: kleurnaam, flow, PA leeg', (await page.inputValue('[name=color_name]')) === '' && (await page.inputValue('[name=flow_ratio]')) === '' && (await page.inputValue('[name=pressure_advance]')) === '');
  await page.fill('[name=color_name]', 'Wit');
  await page.fill('[name=color_hex]', '#F5F5F5');
  await page.click('#editor button[type=submit]'); await page.waitForSelector('#editor[open]', { state: 'detached' }); await page.waitForTimeout(400);
  check('duplicaat opgeslagen', (await hub()) === 'F017' && (await page.textContent('#card')).includes('niet gekalibreerd'));

  // ---- multicolor ----
  await page.click('#edit'); await page.waitForSelector('#editor[open]');
  await page.selectOption('[name=finish]', 'multicolor');
  check('multicolor: extra kleur toegevoegd', (await page.locator('.extra').count()) === 1);
  await page.click('[data-act="add-color"]');
  await page.click('#editor button[type=submit]'); await page.waitForSelector('#editor[open]', { state: 'detached' }); await page.waitForTimeout(400);
  check('multicolor opgeslagen', (await page.locator('.seg.selected .seg-fill').count()) === 3);

  // ---- archiveren ----
  await page.click('#archive'); await page.waitForTimeout(500);
  check('gearchiveerd: uit het wiel', (await hub()) === '' && (await page.textContent('#card')).includes('gearchiveerd'));
  await page.click('#archive'); await page.waitForTimeout(500);
  check('terugzetten: weer in het wiel', (await hub()) === 'F017');

  // ---- annuleren met wijzigingen ----
  await page.click('#edit'); await page.waitForSelector('#editor[open]');
  await page.fill('[name=notes]', 'weggooien');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  check('Esc sluit (na bevestiging)', !(await page.isVisible('#editor[open]')));
  check('wijziging niet opgeslagen', !(await page.textContent('#card')).includes('weggooien'));

  // ---- mobiel ----
  const m = await (await browser.newContext({ viewport: { width: 360, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true })).newPage();
  await m.goto(B + '/f/F016'); await m.waitForSelector('.seg');
  await m.tap('#card .card-hero'); await m.waitForSelector('#card.full'); // onderblad openen
  await m.click('#edit'); await m.waitForSelector('#editor[open]');
  const w = await m.evaluate(() => [document.querySelector('#editor').getBoundingClientRect().width, document.querySelector('.editor-body').scrollWidth, document.querySelector('.editor-body').clientWidth]);
  check('mobiel: formulier schermvullend, geen horizontale scroll', w[0] === 360 && w[1] <= w[2], JSON.stringify(w));
  await m.screenshot({ path: OUT + 'form-mobile.png' });
  await m.locator('.editor-body').evaluate((el) => el.scrollTo(0, 99999));
  await m.screenshot({ path: OUT + 'form-mobile-bottom.png' });

  check('geen console-fouten', errors.length === 0, errors.join('\n'));
  await browser.close();
})();
