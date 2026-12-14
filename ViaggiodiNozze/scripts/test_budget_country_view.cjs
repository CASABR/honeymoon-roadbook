const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const project = path.resolve(__dirname, '..');

const fixture = {
  spese: [{ id: 'local', title: 'Spesa prova', amount: 20, status: 'saldato', date: '2026-12-14' }],
  trasporti: [
    { id: 'flight', carrier: 'Volo sintetico', type: 'volo', cost: '100 EUR', paymentStatus: 'saldato', departureIata: 'CHC', arrivalIata: 'ADL' },
  ],
  alloggi: [{ id: 'hotel', name: 'Hotel sintetico', location: 'Adelaide', cost: '200 EUR', depositPaid: '50 EUR' }],
  attivita: [{ id: 'uncertain', title: 'Valuta test', cost: '10 AUD', currencyUncertain: true }],
  ristoranti: [],
  shopping: [{ id: 'undated', nome: 'Acquisto senza data', budget: '30 EUR' }],
  budget: null,
};

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hounigo-budget-integrity-'));
  let server;
  let browser;
  try {
    const { createServer } = await import(pathToFileURL(path.join(project, 'node_modules/vite/dist/node/index.js')).href);
    const react = (await import(pathToFileURL(path.join(project, 'node_modules/@vitejs/plugin-react/dist/index.js')).href)).default;
    const entry = path.join(temp, 'entry.tsx').replaceAll('\\', '/');
    const component = path.join(project, 'src/views/altro/SpeseBudgetView.tsx').replaceAll('\\', '/');
    fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import Budget from '/@fs/${component}';window.budgetMock={data:${JSON.stringify(fixture)}};createRoot(document.getElementById('root')).render(<Budget/>);`);
    const virtual = '\0budget-test-storage';
    server = await createServer({
      root: project,
      configFile: false,
      optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react'] },
      cacheDir: path.join(temp, '.vite'),
      resolve: { alias: { react: path.join(project, 'node_modules/react'), 'react-dom': path.join(project, 'node_modules/react-dom') } },
      server: { host: '127.0.0.1', port: 0, fs: { allow: [project, temp] } },
      plugins: [
        { name: 'budget-read-only-fixture', enforce: 'pre',
          resolveId(id) { if (id.endsWith('/storageService') || id.endsWith('/storageService.ts')) return virtual; },
          load(id) {
            if (id !== virtual) return;
            return `function read(field){return Promise.resolve(structuredClone(window.budgetMock.data[field]));}export const storageService={getDeviceRole:()=> 'viewer',getSpese:()=>read('spese'),getTransports:()=>read('trasporti'),getAccommodations:()=>read('alloggi'),getActivities:()=>read('attivita'),getRistoranti:()=>read('ristoranti'),getShoppingItems:()=>read('shopping'),getTripBudget:()=>read('budget')};export function notifyDataChanged(){throw new Error('Unexpected write in read-only budget test');}`;

          },
          configureServer(vite) { vite.middlewares.use('/__budget-test', (_req, res) => { res.setHeader('Content-Type', 'text/html');res.end(`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><script type="module">import R from '/@react-refresh';R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head><body><div id="root"></div><script type="module" src="/@fs/${entry}"></script></body></html>`); }); },
        }, react(),
      ],
    });
    await server.listen();
    const port = server.httpServer.address().port;
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('roadbook_trip_config', JSON.stringify({id:'0000'})));
    await page.goto(`http://127.0.0.1:${port}/__budget-test`);
    const summary = page.getByTestId('budget-summary');
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-summary"]')?.getAttribute('aria-busy') === 'false');
    const before = await summary.innerText();
    assert.match(before, /170,00/, 'Total paid equals the fixture payments');
    await page.getByRole('button', { name: 'Per Paese', exact: true }).click();
    const country = page.getByRole('region', { name: 'Spese per Paese' });
    const newZealand = country.locator('details').filter({ hasText: 'Nuova Zelanda' });
    const australia = country.locator('details').filter({ hasText: 'Australia' });
    const international = country.locator('details').filter({ hasText: 'Trasporti internazionali' });
    assert.match(await newZealand.locator('summary').innerText(), /20,00/);
    assert.match(await australia.locator('summary').innerText(), /150,00[^\n]* da saldare/);
    assert.match(await international.locator('summary').innerText(), /100,00/);
    assert.equal(await country.getByText('Paese da verificare').count(), 1);
    assert.match(await country.innerText(), /1 voce con valuta da verificare/);
    await newZealand.locator('summary').click();
    assert.notEqual(await newZealand.getAttribute('open'), null);
    assert.match(await newZealand.locator('dl').innerText(), /20,00/);
    await page.getByRole('button', { name: 'Per giorno', exact: true }).click();
    assert.equal(await country.count(), 0);
    await page.getByRole('button', { name: 'Riepilogo', exact: true }).click();
    assert.match(await summary.innerText(), /170,00/);
    assert.equal(await summary.innerText(), before);
    assert.deepEqual(errors, []);
    console.log('PASS mobile country totals, details, tab navigation, and no mutations');
  } finally {
    if (browser) await browser.close();
    if (server) { server.httpServer?.closeAllConnections?.();await server.close(); }
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error);process.exit(1); });
