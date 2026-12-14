const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'src/utils/dailyPaidTimeline.ts');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(mod, mod.exports);
const { buildDailyPaidTimeline, resolveExpenseDay } = mod.exports;

assert.equal(resolveExpenseDay('14/12/2026'), '2026-12-14');
assert.equal(resolveExpenseDay('14-12-2026'), '2026-12-14');
assert.equal(resolveExpenseDay('2026-12-14', 'day_2026-12-12'), '2026-12-14');
assert.equal(resolveExpenseDay(undefined, 'day_2026-12-14'), '2026-12-14');
assert.equal(resolveExpenseDay('31/02/2026'), undefined);
assert.equal(resolveExpenseDay(undefined, 'day_14'), undefined);
assert.equal(resolveExpenseDay(1797206400000), undefined);

const rows = Object.freeze([
  Object.freeze({ id: 'later-a', title: 'Treno', expenseDay: '2026-12-31', paidAmount: 0.1 }),
  Object.freeze({ id: 'early', title: 'Parcheggio', expenseDay: '2026-12-08', paidAmount: 1.005 }),
  Object.freeze({ id: 'undated', title: 'Deposito senza data', paidAmount: 7, categoryLabel: 'Trasporti' }),
  Object.freeze({ id: 'later-b', title: 'Pranzo', expenseDay: '2026-12-31', paidAmount: 0.2, estimated: true, originalAmountLabel: '0.40 AUD' }),
  Object.freeze({ id: 'future', title: 'Traghetto', expenseDay: '2027-01-01', paidAmount: 2.675 }),
  Object.freeze({ id: 'invalid-day', title: 'Data non valida', expenseDay: '2026-02-31', paidAmount: 0.5 }),
  Object.freeze({ id: 'old', title: 'Anno precedente', expenseDay: '2025-12-31', paidAmount: 1 }),
  Object.freeze({ id: 'ignore-zero', title: 'Previsto, non pagato', expenseDay: '2026-12-25', paidAmount: 0 }),
  Object.freeze({ id: 'ignore-negative', title: 'Importo negativo non supportato', paidAmount: -3 }),
  Object.freeze({ id: 'ignore-invalid', title: 'Valuta non risolta', paidAmount: NaN }),
  Object.freeze({ id: 'ignore-subcent', title: 'Sotto mezzo centesimo', paidAmount: 0.0004 }),
]);
const model = buildDailyPaidTimeline(rows);
assert.deepEqual(model.groups.map(group => [group.day, group.paidCents, group.cumulativeCents, group.cumulativeHasEstimated]), [
  ['2027-01-01', 268, 499, true],
  ['2026-12-31', 30, 231, true],
  ['2026-12-08', 101, 201, false],
  ['2025-12-31', 100, 100, false],
]);
assert.deepEqual(model.groups[1].rows.map(row => row.id), ['later-a', 'later-b']);
assert.equal(model.datedPaidCents, 499);
assert.deepEqual(model.undated.rows.map(row => row.id), ['undated', 'invalid-day']);
assert.equal(model.undated.paidCents, 750);
assert.deepEqual(buildDailyPaidTimeline([]), { groups: [], datedPaidCents: 0, undated: { rows: [], paidCents: 0, hasEstimated: false } });
console.log('PASS daily paid model: descending, actual dates, per-row integer cents, running earlier totals, estimates, undated and unpaid excluded.');

if (process.argv.includes('--browser')) {
  (async () => {
    const { chromium } = require('playwright');
    const { createServer } = await import(pathToFileURL(path.join(root, 'node_modules/vite/dist/node/index.js')).href);
    const react = (await import(pathToFileURL(path.join(root, 'node_modules/@vitejs/plugin-react/dist/index.js')).href)).default;
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hounigo-daily-paid-test-'));
    let server;
    let browser;
    let context;
    try {
      const entry = path.join(temp, 'entry.tsx').replaceAll('\\', '/');
      const component = path.join(root, 'src/components/budget/DailyPaidTimeline.tsx').replaceAll('\\', '/');
      const browserRows = [
        ...Array.from({ length: 12 }, (_, i) => ({ id: `today-${i}`, title: `Oggi ${i}`, expenseDay: '2027-01-02', paidAmount: 1 })),
        ...Array.from({ length: 12 }, (_, i) => ({ id: `yesterday-${i}`, title: `Ieri ${i}`, expenseDay: '2027-01-01', paidAmount: 2 })),
        { id: 'oldest', title: 'Giorno più vecchio', expenseDay: '2026-12-30', paidAmount: 42, estimated: true },
        { id: 'unknown', title: 'Da datare', paidAmount: 999, categoryLabel: 'Trasporti' },
      ];
      fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import Timeline from '/@fs/${component}';createRoot(document.getElementById('root')).render(<Timeline rows={${JSON.stringify(browserRows)}} formatMoney={x=>x.toFixed(2)+' EUR'}/>);`);
      const styles = '.sticky{position:sticky}.top-0{top:0}.z-10{z-index:10}#root{height:350px;overflow:auto;width:100%;max-width:390px} li{min-height:40px} [data-testid="daily-paid-progress"]{background:white;box-sizing:border-box;min-height:52px} [data-paid-day]{padding:8px 0} h3{margin:0}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}';
      server = await createServer({
        root,
        configFile: false,
        optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client'] },
        cacheDir: path.join(temp, '.vite'),
        resolve: { alias: { react: path.join(root, 'node_modules/react'), 'react-dom': path.join(root, 'node_modules/react-dom') } },
        server: { host: '127.0.0.1', port: 0, fs: { allow: [root, temp] } },
        plugins: [
          { name: 'daily-paid-local-fixture', configureServer(vite) { vite.middlewares.use('/__test', (_req, res) => {
            res.setHeader('Content-Type', 'text/html');
            res.end(`<!doctype html><html lang="it"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style><script type="module">import R from '/@react-refresh';R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head><body><div id="root"></div><script type="module" src="/@fs/${entry}"></script></body></html>`);
          }); } },
          react(),
        ],
      });
      await server.listen();
      browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
      context = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__test`);
      const header = page.getByTestId('daily-paid-progress');
      const amount = page.getByTestId('daily-paid-progress-amount');
      await header.waitFor();
      assert.equal(await header.getAttribute('data-day'), '2027-01-02');
      assert.match(await amount.innerText(), /78\.00 EUR/);
      const box = await header.boundingBox();
      await page.evaluate(() => { document.getElementById('root').scrollTop = 550; });
      await page.waitForFunction(() => document.querySelector('[data-testid="daily-paid-progress"]')?.getAttribute('data-day') === '2027-01-01');
      assert.match(await amount.innerText(), /66\.00 EUR/);
      assert.equal((await header.boundingBox()).y, box.y);
      await page.evaluate(() => { const scroller = document.getElementById('root'); scroller.scrollTop = scroller.scrollHeight; });
      await page.waitForFunction(() => document.querySelector('[data-testid="daily-paid-progress"]')?.getAttribute('data-day') === '2026-12-30');
      assert.match(await amount.innerText(), /42\.00 EUR/);
      assert.match(await page.getByTestId('daily-paid-undated').innerText(), /999\.00 EUR/);
      console.log('PASS mobile browser: sticky measured in existing scroller, day-progress changes, short oldest day reachable and undated separate.');
    } finally {
      if (context) await context.close();
      if (browser) await browser.close();
      if (server) await server.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
