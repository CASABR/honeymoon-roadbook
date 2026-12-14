const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, devices } = require('playwright');

(async () => {
  const { createServer } = await import('vite');
  const app = path.resolve(__dirname, '..');
  const server = await createServer({
    root: app,
    define: {
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('demo-gps-audit'),
      'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('demo-key'),
    },
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [{
      name: 'fake-public-gps-transports',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/src/services/liveGpsService.ts')) return;
        return code + `
          const fixture = window.testGpsFeed = { requests: [] };
          liveGpsService.subscribePublicLocation = (_trip, listener) => {
            fixture.listener = listener;
            return () => { fixture.listener = null };
          };
          liveGpsService.fetchPublicLastLocation = (_trip, signal) =>
            new Promise((resolve, reject) => {
              const request = { resolve, reject, aborted: false };
              signal.addEventListener('abort', () => {
                request.aborted = true;
                reject(new DOMException('Aborted', 'AbortError'));
              }, { once: true });
              fixture.requests.push(request);
            });
        `;
      },
    }],
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ ...devices['iPhone 15'] });
    page.setDefaultTimeout(8_000);
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.clock.install();
    await page.goto(origin + '/?live=1&tripId=gps-audit-synthetic');
    await page.getByRole('button',{name:'Entra nel LIVE'}).click();
    const requests = length => page.waitForFunction(count => window.testGpsFeed?.requests.length >= count, length);
    const refresh = async length => {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.clock.fastForward(30_010);
      await requests(length);
    };
    const appear = label => page.getByTestId('live-map-summary').getByText(label,{exact:true}).waitFor();
    const hidden = () => page.getByTestId('live-map-summary').waitFor({state:'hidden'});
    const fix = (city, t) => ({ lat: 41 + (t % 100_003)/1_000_000, lng: 12, accuracy: 10, updatedAt: new Date(t), city,
      status: 'active', publisherDeviceId: 'demo-authorized-device', country: 'Italia' });
    const direct = (city, t) => page.evaluate(data => window.testGpsFeed.listener(data), fix(city,t));
    const respond = (index, location, stopped = false) => page.evaluate(
      ([index, location, stopped]) => window.testGpsFeed.requests[index].resolve({location,stopped}), [index,location,stopped]);
    const now = await page.evaluate(() => Date.now());

    await requests(1);
    await direct('Punto precedente', now - 80_000);
    await appear('Punto precedente');
    const newest = fix('Punto più recente', now - 40_000);
    await respond(0, newest);
    await appear('Punto più recente');
    await direct('Punto ritardato', now - 60_000);
    await appear('Punto più recente');

    await refresh(2);
    await respond(1, null);
    await hidden();
    await direct('Punto ritardato dopo assenza', now - 20_000);
    await hidden();
    await refresh(3);
    await respond(2, newest);
    await appear('Punto più recente');

    await refresh(4);
    await page.evaluate(() => window.testGpsFeed.requests[3].reject(new Error('Rete non disponibile')));
    await appear('Punto più recente');
    await refresh(5);
    await respond(4, null, true);
    await hidden();
    await direct('Punto ritardato dopo stop', now - 10_000);
    await hidden();
    await refresh(6);
    await respond(5, newest);
    await hidden();
    await refresh(7);
    await respond(6, fix('Punto dopo riattivazione', now));
    await appear('Punto dopo riattivazione');

    await refresh(8);
    await page.evaluate(() => {
      Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await page.evaluate(() => window.testGpsFeed.requests[7].aborted), true);
    await page.clock.fastForward(120_010);
    assert.equal(await page.evaluate(() => window.testGpsFeed.requests.length), 8, 'No hidden polls');
    await page.evaluate(() => {
      Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await requests(9);
    await page.evaluate(() => {
      for (let i=0;i<8;i++) window.dispatchEvent(new Event('online'));
    });
    assert.equal(await page.evaluate(() => window.testGpsFeed.requests.length), 9, 'No concurrent request per reconnect event');
    await page.clock.fastForward(9_010);
    assert.equal(await page.evaluate(() => window.testGpsFeed.requests[8].aborted), true, 'Request deadline aborts transport');
    await appear('Punto dopo riattivazione');
    console.log('PASS guest GPS: newest confirmed fix, no-fix versus disconnect, STOP watermark, resume, visibility, abort and single-flight');
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
