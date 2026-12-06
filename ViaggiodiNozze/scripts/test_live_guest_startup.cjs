const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, devices } = require('playwright');

const root = path.resolve(__dirname, '..');
const variants = [
  '?live=1&trip=guest-startup-test',
  '?live=true&tripId=guest-startup-test',
  '?view=live&tripId=guest-startup-test',
  '?tripId=guest-startup-test#LIVE',
];
const deferred = /\/(?:MappaView|AltroView|OnboardingView|PrenotazioniWorkspaceView|GlobalSearchModal|SmartInsertModal|WalkthroughModal)-[^/]+\.js(?:$|\?)/;

async function isolatedContext(browser, origin) {
  const context = await browser.newContext({ ...devices['iPhone 15'], serviceWorkers: 'block' });
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await context.addInitScript(() => {
    window.startupSawLogo = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="hounigo-app-splash"]')) window.startupSawLogo = true;
    }).observe(document, { childList: true, subtree: true });
  });
  return context;
}

(async () => {
  const { preview } = await import('vite');
  const server = await preview({
    root, configFile: false, base: '/honeymoon-roadbook/',
    preview: { host: '127.0.0.1', port: 0 },
  });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const home = origin + '/honeymoon-roadbook/';
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
    for (const suffix of variants) {
      const guest = await isolatedContext(browser, origin);
      const page = await guest.newPage();
      const requests = [];
      page.on('request', request => requests.push(request.url()));
      await page.goto(home + suffix, { waitUntil: 'domcontentloaded' });
      const map = page.getByTestId('live-tab-mappa');
      await map.waitFor({ timeout: 15000 });
      assert.equal(await map.getAttribute('aria-selected'), 'true', 'Map stays the opening tab');
      assert.equal(await page.evaluate(() => window.startupSawLogo), false, 'Guest never sees an intro');
      assert.equal(requests.filter(url => deferred.test(url)).length, 0, 'No private tools on the guest entry path');
      await page.getByTestId('live-tab-diario').click();
      await page.getByTestId('live-section-diary').waitFor();
      await map.click();
      await page.getByTestId('live-section-position').waitFor();
      await guest.close();
    }

    const normal = await isolatedContext(browser, origin);
    const fresh = await normal.newPage();
    await fresh.goto(home, { waitUntil: 'domcontentloaded' });
    await fresh.waitForFunction(() => window.startupSawLogo);
    await fresh.getByTestId('hounigo-app-splash').waitFor({ state: 'hidden' });
    await fresh.getByRole('button', { name: /Crea il tuo viaggio/ }).waitFor();
    await normal.close();

    const owner = await isolatedContext(browser, origin);
    await owner.addInitScript(() => {
      const tripId = 'owner-startup-test';
      localStorage.setItem('houni_authenticated', 'true');
      localStorage.setItem('houni_trip_id', tripId);
      localStorage.setItem('houni_device_role', 'guida');
      localStorage.setItem('walkthrough_seen', 'true');
      localStorage.setItem('ios_install_prompt_dismissed', 'true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1', 'true');
      localStorage.setItem('roadbook_trip_config', JSON.stringify({
        id: tripId, title: 'Viaggio di prova', startDate: '2026-12-01', endDate: '2026-12-10',
      }));
      localStorage.setItem('houni_verified_trip_auth', JSON.stringify({ tripId, role: 'owner', verifiedAt: Date.now() }));
    });
    const ownerPage = await owner.newPage();
    const ownerRequests = [];
    ownerPage.on('request', request => ownerRequests.push(request.url()));
    await ownerPage.goto(home, { waitUntil: 'domcontentloaded' });
    await ownerPage.waitForFunction(() => window.startupSawLogo);
    await ownerPage.getByTestId('hounigo-app-splash').waitFor({ state: 'hidden' });
    assert.ok(!ownerRequests.some(url => /\/GlobalSearchModal-/.test(url)), 'Search waits for a tap');
    await ownerPage.getByRole('button', { name: 'Ricerca globale nel viaggio' }).click();
    await ownerPage.getByRole('dialog', { name: 'Ricerca globale nel viaggio' }).waitFor();
    await ownerPage.keyboard.press('Escape');
    await ownerPage.getByRole('dialog', { name: 'Ricerca globale nel viaggio' }).waitFor({ state: 'hidden' });
    await owner.close();

    const sw = await fs.readFile(path.join(root, 'dist', 'sw.js'), 'utf8');
    for (const section of ['AltroView','OnboardingView','PrenotazioniWorkspaceView','GlobalSearchModal','SmartInsertModal','WalkthroughModal']) {
      assert.match(sw, new RegExp(`assets/${section}-[^"]+\\.js`), `${section} must still be precached for offline use`);
    }
    console.log('PASS: all guest link formats go directly to Map; ordinary intro and on-demand search still work; tools remain precached.');
  } finally {
    await browser?.close();
    server.httpServer.closeAllConnections?.();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
