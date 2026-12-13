// Browsertest taal in de Android-app: het verbindscherm (mobile/app/src/main/assets/setup) in het Engels en de
// taalknop daar, en de taalkeuze tussen webapp en app (android.js ↔ FilamentAndroid.lang/setLang).
const { chromium, devices } = require('playwright');
const path = require('path');
const B = process.env.BASE_URL || 'http://localhost:8090';
const SETUP = 'file://' + path.resolve(__dirname, '../../mobile/app/src/main/assets/setup/index.html');

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const check = (name, cond, extra = '') => console.log(`${cond ? 'OK  ' : 'FAIL'} ${name} ${extra}`);

  // ---- verbindscherm ----
  const setupPage = async (lang) => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'] });
    await ctx.addInitScript((lang) => {
      window.__set = [];
      window.FilamentSetup = {
        config: () => JSON.stringify({ local: '', remote: '', app: '0.4.1', useLocal: false, lang }),
        normalize: (x) => x, hasConfig: () => false, discover: (id) => setTimeout(() => window.__setupFound(id, []), 30),
        test() {}, save() {}, useLocal() {}, retry() {}, setLang: (l) => window.__set.push(l),
      };
    }, lang);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(SETUP + '?mode=form');
    await page.waitForSelector('#found .muted');
    await page.waitForFunction(() => !document.querySelector('#found-state'));
    return { ctx, page };
  };
  let { ctx, page } = await setupPage('en');
  check('verbindscherm Engels: kop', (await page.textContent('h1:not([hidden] h1)')).includes('Where are your filaments?'));
  check('verbindscherm Engels: knoppen', (await page.textContent('#use-local')) === 'Keep on this phone' && (await page.textContent('#save')) === 'Connect to server');
  check('verbindscherm Engels: niets gevonden', (await page.textContent('#found')).startsWith('Nothing found'));
  check('verbindscherm Engels: titel en versie', (await page.title()).includes('Filament wheel') && (await page.textContent('#version')).includes('Filament wheel app 0.4.1'));
  await page.click('#save');
  check('verbindscherm Engels: foutmelding', (await page.textContent('#form-error')) === 'Fill in at least one address.');
  check('taalknop toont Nederlands', (await page.textContent('#lang-switch')) === 'Nederlands');
  await page.click('#lang-switch');
  check('taalknop → setLang("nl")', JSON.stringify(await page.evaluate(() => window.__set)) === '["nl"]');
  await ctx.close();
  ({ ctx, page } = await setupPage('nl'));
  check('verbindscherm Nederlands', (await page.textContent('#save')) === 'Met server verbinden' && (await page.textContent('#lang-switch')) === 'English');
  await ctx.close();

  // ---- webapp ↔ app ----
  const appPage = async (nativeLang, stored) => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'] });
    await ctx.addInitScript(([nativeLang, stored]) => {
      if (!sessionStorage.getItem('init')) {
        sessionStorage.setItem('init', '1');
        localStorage.setItem('tour-done', '1');
        if (stored) localStorage.setItem('lang', stored);
      }
      window.__set = [];
      window.FilamentAndroid = {
        version: () => '0.4.1', nfcState: () => 'none', openNfcSettings() {}, writeUrl() {}, cancelWrite() {},
        print() {}, setDark() {}, openSettings() {},
        // Zoals de app: setLang bewaart de taal (ook na herladen), lang() geeft hem terug.
        lang: () => sessionStorage.getItem('native') ?? nativeLang,
        setLang: (l) => { window.__set.push(l); sessionStorage.setItem('native', l); sessionStorage.setItem('set', (sessionStorage.getItem('set') || '') + l); },
      };
    }, [nativeLang, stored]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(B + '/');
    await page.waitForSelector('#wheel .seg');
    return { ctx, page };
  };
  ({ ctx, page } = await appPage('en', null));
  check('app-taal Engels → webapp Engels', (await page.getAttribute('html', 'lang')) === 'en' && (await page.textContent('.bottom-nav')).includes('Stock'));
  await ctx.close();
  ({ ctx, page } = await appPage('', 'en'));
  check('keuze uit 0.4.0 (alleen webapp) gaat naar de app', JSON.stringify(await page.evaluate(() => window.__set)) === '["en"]');
  await ctx.close();
  ({ ctx, page } = await appPage('nl', 'en'));
  check('app wint van oude webapp-keuze', (await page.getAttribute('html', 'lang')) === 'nl');
  // Taal kiezen in Instellingen meldt hem aan de app.
  await page.click('[data-nav="more"]'); await page.waitForSelector('#more[open]');
  await page.click('#more [data-act="settings"]'); await page.waitForSelector('#settings [name="lang"]');
  await page.selectOption('#settings [name="lang"]', 'en');
  await Promise.all([page.waitForNavigation(), page.click('#settings [type="submit"]')]);
  await page.waitForSelector('#wheel .seg');
  check('Instellingen → setLang("en") naar de app', (await page.evaluate(() => sessionStorage.getItem('set'))) === 'en');
  check('na herladen Engels', (await page.getAttribute('html', 'lang')) === 'en');
  await ctx.close();

  check('geen JS-fouten', errors.length === 0, errors.join(' | '));
  await browser.close();
})().catch((e) => { console.log('FAIL crash ' + e); process.exit(1); });
