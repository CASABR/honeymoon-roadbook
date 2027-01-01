const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'test_sync_preserves_front_prices.cjs')], { stdio: 'inherit' });
const project = path.resolve(__dirname, '..');

const fixture = {
  spese: [{ id: 'local', title: 'Spesa prova', amount: 20, status: 'saldato', date: '2026-12-14' }],
  trasporti: [
    { id: 'flight', carrier: 'Volo sintetico', type: 'volo', cost: '100 EUR', paymentStatus: 'saldato', departureIata: 'CHC', arrivalIata: 'ADL' },
  ],
  alloggi: [{ id: 'zero', name: 'Senza cauzione', cauzione: 'AUD 0 (equivalente € 0,00)' }, { id: 'hotel', name: 'Hotel sintetico', location: 'Adelaide', cost: '200 EUR', depositPaid: '50 EUR', cauzione: 'AUD 100 (stima)' }],
  attivita: [{ id: 'uncertain', title: 'Valuta test', cost: '10 AUD', currencyUncertain: true }],
  ristoranti: [],
  shopping: [{ id: 'undated', nome: 'Acquisto senza data', budget: '30 EUR' }],
  budget: null,
};

async function testBudgetSyncBoundary() {
  const ts = require('typescript');
  const vm = require('node:vm');
  const file = path.join(project, 'src/storage/syncService.ts');
  const source = fs.readFileSync(file, 'utf8').replaceAll('import.meta.env', '({})');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const stores = Object.fromEntries(['giorni','attivita','alloggi','trasporti','documenti','tappe','ristoranti','shopping','spese','note','bagagli','settings'].map(store => [store.toUpperCase(), store]));
  let fetchEmpty;
  let authorized = true;
  const modules = {
    'firebase/firestore': { collection: (_db, ...parts) => parts.at(-1), getDocs: collection => fetchEmpty(collection) },
    '../firebase': { auth: {}, db: {} },
    './indexedDB': { STORES: stores, idbGetAll: async () => [] },
    '../utils/useAuthIdentity': { isCloudAuthorized: () => authorized },
  };
  const exports = {};
  vm.runInNewContext(js, { exports, require: id => modules[id] ?? {}, console: { log() {}, warn() {} } });

  for (const failure of [null, 'note', 'private_credentials', 'viewer']) {
    authorized = failure !== 'viewer';
    const rejectBudget = failure === 'note' || failure === 'private_credentials';
    const calls = [];
    let releaseDocs;
    let reachDocs;
    const docStarted = new Promise(resolve => { reachDocs = resolve; });
    const docWait = new Promise(resolve => { releaseDocs = resolve; });
    fetchEmpty = async (collection) => {
      calls.push(collection);
      if (collection === failure) throw new Error('Financial read timed out');
      if (collection === 'documenti' || (failure === 'viewer' && collection === 'giorni')) { reachDocs(); await docWait; }
      return { docs: [] };
    };
    const service = Object.assign(Object.create(exports.SyncService.prototype), {
      tripId: 'fixture', budgetSyncRevision: 0, resetQuotaBackoff() {}, emitSyncStatus() {},
      async syncSettingsAndTombstones() { calls.push('tombstones'); return { pulledCount: 0, pushedCount: 0, deletedCount: 0 }; },
    });
    const full = service.syncBidirectional();
    const pending = service.getPendingBudgetSync('fixture');
    assert.ok(pending);
    assert.equal(service.getPendingBudgetSync('another-trip'), null);
    await docStarted;
    assert.equal(calls[0], 'tombstones');
    for (const scope of ['spese','trasporti','alloggi','attivita','ristoranti','shopping','note']) {
      if (authorized) assert.ok(calls.indexOf(scope) < calls.indexOf('documenti') && calls.includes(scope), scope);
    }
    if (rejectBudget) assert.equal(service.getPendingBudgetSync('fixture'), pending, 'Incomplete financial phase must not be certified early');
    else {
      await pending;
      assert.equal(service.getPendingBudgetSync('fixture'), null);
      assert.ok(service.getPendingFullSync('fixture'), 'The document download is deliberately still blocked');
    }
    releaseDocs();
    await full;
    await pending;
    assert.equal(service.getPendingBudgetSync('fixture'), null);
    assert.equal(service.getBudgetSyncRevision('fixture'), 1);
    assert.equal(service.isBudgetRefreshIncomplete('fixture'), rejectBudget);
    assert.equal(service.isBudgetRefreshIncomplete('another-trip'), false);
    if (!authorized) assert.ok(!calls.includes('private_credentials'), 'Viewer never attempts a private budget read');
    if (rejectBudget) {
      fetchEmpty = async () => ({ docs: [] });
      await service.syncBidirectional();
      assert.equal(service.isBudgetRefreshIncomplete('fixture'), false, 'A complete next pull restores trust');
    }
  }
}

(async () => {
  await testBudgetSyncBoundary();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hounigo-budget-integrity-'));
  let server;
  let browser;
  try {
    const { createServer } = await import(pathToFileURL(path.join(project, 'node_modules/vite/dist/node/index.js')).href);
    const react = (await import(pathToFileURL(path.join(project, 'node_modules/@vitejs/plugin-react/dist/index.js')).href)).default;
    const entry = path.join(temp, 'entry.tsx').replaceAll('\\', '/');
    const component = path.join(project, 'src/views/altro/SpeseBudgetView.tsx').replaceAll('\\', '/');
    const assetDir = path.join(project, 'dist/assets');
    const styleFile = fs.existsSync(assetDir) && fs.readdirSync(assetDir).find(name => /^index-.+\.css$/.test(name));
    const inlineCss = styleFile ? `<style>${fs.readFileSync(path.join(assetDir, styleFile), 'utf8')}</style>` : '';
    fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import Budget from '/@fs/${component}';window.budgetMock={data:${JSON.stringify(fixture)}};window.budgetMock.revision=0;window.budgetMock.fullSyncPending=true;window.budgetMock.beginBudgetSync=(fail=false)=>{window.budgetMock.revision++;window.budgetMock.waitOnSync=new Promise(resolve=>window.budgetMock.releaseSync=()=>{window.budgetMock.waitOnSync=null;window.budgetMock.incomplete=fail;resolve();});};window.budgetMock.beginBudgetSync();window.budgetMock.reads=0;window.budgetMock.deposits=[];window.budgetMock.data.spese[0].amount=5000;const root=createRoot(document.getElementById('root'));let key=0;window.remountBudget=()=>root.render(<Budget key={++key}/>);window.remountBudget();`);
    const virtual = '\0budget-test-storage';
    const sync = '\0budget-test-sync';
    const firebase = '\0budget-test-firebase';
    server = await createServer({
      root: project,
      configFile: false,
      optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'lucide-react'] },
      cacheDir: path.join(temp, '.vite'),
      resolve: { alias: { react: path.join(project, 'node_modules/react'), 'react-dom': path.join(project, 'node_modules/react-dom') } },
      server: { host: '127.0.0.1', port: 0, fs: { allow: [project, temp] } },
      plugins: [
        { name: 'budget-read-only-fixture', enforce: 'pre',
          resolveId(id) { if (id === '../../firebase') return firebase; if (id.endsWith('/storageService') || id.endsWith('/storageService.ts')) return virtual; if (id.endsWith('/syncService') || id.endsWith('/syncService.ts')) return sync; },
          load(id) {
            if (id === firebase) return "export const auth={get currentUser(){return {uid:sessionStorage.getItem('test-uid') || 'fixture-owner'};}};";
            if (id === sync) return 'const service={getPendingBudgetSync:()=>window.budgetMock.waitOnSync,getBudgetSyncRevision:()=>window.budgetMock.revision,isBudgetRefreshIncomplete:()=>Boolean(window.budgetMock.incomplete),getPendingFullSync:()=>window.budgetMock.fullSyncPending ? new Promise(()=>{}) : null};export const getActiveSyncService=()=>service;';
            if (id !== virtual) return;
            return `const fields=['spese','trasporti','alloggi','attivita','ristoranti','shopping'];export const storageService={getDeviceRole:()=>sessionStorage.getItem('test-role') || 'guida',saveSpesa:async(row)=>{const m=window.budgetMock;if(!m.allowEdit || m.rejectEdit)throw new Error('Unexpected or failed expense save');const idx=m.data.spese.findIndex(existing=>existing.id===row.id);if(idx<0)throw new Error('Must edit the original expense');m.data.spese[idx]=structuredClone(row);m.saves=(m.saves||0)+1;},getBudgetCollections:async()=>{const m=window.budgetMock;m.reads++;const snapshot=Object.fromEntries(fields.map(k=>[k,structuredClone(m.data[k])]));if(m.waitRead)await m.waitRead;if(m.fail)throw new Error('Budget read failed');return snapshot;},getTripBudget:async()=>structuredClone(window.budgetMock.data.budget),getDepositTracker:async()=>{if(window.budgetMock.failDeposits)throw new Error('Deposit read failed');return structuredClone(window.budgetMock.deposits);},saveDepositTracker:async(_trip,row,update)=>{const saved={id:row.id,bookingId:row.bookingId,category:row.category,title:row.title,rawText:row.rawText,recordKind:'deposit_tracker',...update,createdAt:Date.now(),updatedAt:Date.now()};const m=window.budgetMock;m.deposits=m.deposits.filter(d=>d.id!==saved.id).concat(saved);return structuredClone(saved);}};export function notifyDataChanged(type){if(!window.budgetMock.allowEdit || type!=='spese')throw new Error('Unexpected write in budget test');}`;

          },
          configureServer(vite) { vite.middlewares.use('/__budget-test', (_req, res) => { res.setHeader('Content-Type', 'text/html');res.end(`<html><head>${inlineCss}<meta name="viewport" content="width=device-width,initial-scale=1"><script type="module">import R from '/@react-refresh';R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head><body><div id="root"></div><script type="module" src="/@fs/${entry}"></script></body></html>`); }); },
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
    const paid = page.getByTestId('budget-paid');
    await summary.waitFor();
    await page.getByText('Elenco locale', { exact: true }).waitFor({timeout: 2000});
    assert.equal(await page.evaluate(() => window.budgetMock.reads), 1, 'Read local rows immediately without waiting for networking');
    assert.equal(await paid.innerText(), '…', 'Do not show an amount read midway through the initial sync');
    await page.evaluate(() => {
      window.budgetMock.data.spese[0].amount = 20;
      for (let i = 0; i < 10; i += 1) {
        window.dispatchEvent(new Event('roadbook_cloud_sync_idle'));
        window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { entityType: 'spese', source: 'cloud' } }));
      }
    });
    assert.equal(await page.getByText('0 registrate', { exact: true }).count(), 0, 'Initial loading must not masquerade as an empty trip');
    await page.getByText('Elenco locale', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.budgetMock.reads), 1, 'The same full pull must not restart the local read for each notification');
    assert.equal(await paid.innerText(), '…', 'Local rows are accessible without showing an unverified total');
    assert.ok(await page.getByText('Spesa prova', { exact: true }).isVisible());
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.data.spese[0].amount = 5000;
      m.beginBudgetSync(true);
      window.remountBudget();
    });
    await page.getByText('Totali in attesa di sincronizzazione.', { exact: false }).waitFor();
    await page.evaluate(() => window.budgetMock.releaseSync());
    await page.getByRole('button', { name: 'Riprova', exact: true }).waitFor();
    assert.equal(await paid.innerText(), '—', 'A cold partial pull cannot certify totals after failure');
    assert.ok(await page.getByText('Spesa prova', { exact: true }).isVisible(), 'Keep local list accessible on a cold failure');
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.data.spese[0].amount = 20;
      m.beginBudgetSync();
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { entityType: 'spese' } }));
    });
    await page.getByText('Totali in attesa di sincronizzazione.', { exact: false }).waitFor();
    await page.evaluate(() => window.budgetMock.releaseSync());
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('170,00'));
    // Same ID is legal in independent IndexedDB/Firestore collections.
    // Also cover a shared ticket where the included leg is returned first.
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.dedupBefore = structuredClone(m.data);
      m.data.attivita.push({ id: 'local', title: 'Attività ID condiviso', cost: '40 EUR', paymentStatus: 'saldato', date: '2026-12-14' });
      m.data.shopping.push({ id: 'local', nome: 'Shopping ID condiviso', budget: '25 EUR', paymentStatus: 'saldato', date: '2026-12-14' });
      m.data.trasporti.push(
        { id: 'included-leg', carrier: 'Compagnia prima tratta', type: 'volo', cost: '0 EUR', packageIncluded: true, bookingCode: 'TEST-SHARED-LEG' },
        { id: 'priced-leg', carrier: 'Biglietto pagato', type: 'volo', cost: '60 EUR', paymentStatus: 'saldato', bookingCode: 'TEST-SHARED-LEG' },
        { id: 'duplicated-priced-leg', carrier: 'Biglietto duplicato', type: 'volo', cost: '60 EUR', paymentStatus: 'saldato', bookingCode: 'TEST-SHARED-LEG' }
      );
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { entityType: 'all' } }));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('295,00'));
    assert.match(await paid.innerText(), /295,00/);
    console.log('PASS distinct cross-store IDs and shared ticket with free leg first (125 EUR retained exactly once)');
    if (process.argv.includes('--dedup-only')) return;
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.data = m.dedupBefore;
      delete m.dedupBefore;
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { entityType: 'all' } }));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('170,00'));

    assert.equal(await page.evaluate(() => window.budgetMock.fullSyncPending), true, 'Financial totals no longer wait for documents');
    const before = await summary.innerText();
    assert.match(before, /170,00/, 'Total paid equals the fixture payments');
    assert.equal(await page.getByRole('heading', { name: 'Spese & Budget', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: '+ Nuova spesa', exact: true }).count(), 1);

    await page.evaluate(() => {
      window.budgetMock.data.spese[0].amount = 5000;
      window.budgetMock.beginBudgetSync();
      window.remountBudget();
    });
    await page.getByText('ultimi totali disponibili', { exact: false }).waitFor({timeout: 2000});
    assert.match(await paid.innerText(), /170,00/, 'Return instantly to last complete totals, never flash a partial pull');
    await page.evaluate(() => { window.budgetMock.data.spese[0].amount = 20; window.budgetMock.releaseSync(); });
    await page.getByText('ultimi totali disponibili', { exact: false }).waitFor({state: 'hidden'});

    await page.evaluate(() => {
      const m = window.budgetMock;
      m.data.spese[0].amount = 5000;
      m.beginBudgetSync(true);
      window.remountBudget();
    });
    await page.getByText('ultimi totali disponibili', { exact: false }).waitFor();
    await page.evaluate(() => window.budgetMock.releaseSync());
    await page.getByRole('button', { name: 'Riprova', exact: true }).waitFor();
    assert.match(await paid.innerText(), /170,00/, 'A failed financial pull keeps the last good total, not the partial local result');
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.data.spese[0].amount = 24;
      m.beginBudgetSync();
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { entityType: 'spese' } }));
    });
    await page.getByText('ultimi totali disponibili', { exact: false }).waitFor();
    await page.evaluate(() => window.budgetMock.releaseSync());
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('174,00'));
    await page.evaluate(() => {
      window.budgetMock.data.spese[0].amount = 20;
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('170,00'));

    const initiallyRead = await page.evaluate(() => window.budgetMock.reads);
    await page.evaluate(() => window.dispatchEvent(new Event('roadbook_cloud_sync_idle')));
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.budgetMock.reads), initiallyRead, 'An idle sync must not reload the same numbers');
    await page.evaluate(() => {
      window.budgetMock.waitRead = new Promise(resolve => window.budgetMock.releaseRead = resolve);
      window.budgetMock.fail = true;
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-summary"]')?.getAttribute('aria-busy') === 'true');
    assert.match(await paid.innerText(), /170,00/, 'Refresh must keep last good total visible');
    await page.evaluate(() => { window.budgetMock.releaseRead(); window.budgetMock.waitRead = null; });
    await page.getByRole('button', { name: 'Riprova', exact: true }).waitFor();
    assert.match(await paid.innerText(), /170,00/, 'A failed store must not become a zero or partial total');
    await page.evaluate(() => { window.budgetMock.fail = false; window.budgetMock.data.spese[0].amount = 22; });
    await page.getByRole('button', { name: 'Riprova', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('172,00'));
    await page.evaluate(() => {
      window.budgetMock.data.spese[0].amount = 20;
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('170,00'));
    const readsBeforeStale = await page.evaluate(() => window.budgetMock.reads);
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.data.spese[0].amount = 5000;
      m.waitRead = new Promise(resolve => m.releaseStale = resolve);
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.waitForFunction(n => window.budgetMock.reads > n, readsBeforeStale);
    await page.evaluate(() => {
      const m = window.budgetMock;
      m.waitRead = null;
      m.data.spese[0].amount = 23;
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('173,00'));
    await page.evaluate(() => window.budgetMock.releaseStale());
    await page.waitForTimeout(100);
    assert.match(await paid.innerText(), /173,00/, 'A late €5,000 candidate cannot overwrite a newer completed read');
    await page.evaluate(() => {
      window.budgetMock.data.spese[0].amount = 20;
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('170,00'));
    if (styleFile) {
      for (const width of [320, 393]) {
        await page.setViewportSize({ width, height: 852 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const title = await page.getByRole('heading', { name: 'Spese & Budget', exact: true }).boundingBox();
        const button = await page.getByRole('button', { name: '+ Nuova spesa', exact: true }).boundingBox();
        const overview = await summary.boundingBox();
        const category = await page.getByRole('heading', { name: 'Spese per categoria', exact: true }).boundingBox();
        assert.ok(title.height < 30, `Title must fit one line at ${width}px: ${JSON.stringify(title)}`);
        assert.ok(button.height >= 43.5 && button.x + button.width <= width + 0.5, `Tap target and fit at ${width}px: ${JSON.stringify(button)}`);
        assert.ok(overview.height < 250 && category.y < 440, 'A compact overview must leave space for categories');
        assert.ok(await summary.evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.ok(await summary.evaluate(el=>{const primary=el.querySelector('[data-testid="budget-paid"]'),other=[...el.querySelectorAll('dd:not([data-testid="budget-paid"])')];return primary&&other.length===2&&other.every(n=>parseFloat(getComputedStyle(primary).fontSize)>parseFloat(getComputedStyle(n).fontSize));}),'Budget: già pagato è il dato prioritario senza spostare i totali');

      }
    }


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
    assert.equal(await newZealand.getByRole('region', { name: 'Da saldare', exact: true }).count(), 0);
    await australia.locator('summary').click();
    const australiaOutstanding = australia.getByRole('region', { name: 'Da saldare', exact: true });
    const row = australiaOutstanding.getByRole('listitem');
    assert.equal(await row.count(), 1);
    assert.match(await row.innerText(), /Hotel sintetico/);
    assert.match(await row.innerText(), /150,00/);
    assert.doesNotMatch(await row.innerText(), /200,00|cauzione/i);
    assert.match(await australia.locator('dl').innerText(), /50,00/);
    // Card payments use their existing day (including legacy dayId), not payment timestamps.
    await page.evaluate(() => {
      window.budgetMock.data.ristoranti.push(
        { id:'dinner', nome:'Cena già pagata', budget:'56,39 EUR', depositPaid:'56,39 EUR', paymentStatus:'saldato', dayId:'day_2026-12-14' },
        { id:'estimated-meal', nome:'Cena solo stimata', budget:'80 EUR', costEstimated:true, date:'2026-12-14' }
      );
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.getByRole('button', { name: 'Per giorno', exact: true }).click();
    const dated = page.locator('[data-paid-day="2026-12-14"]');
    const dinner = dated.getByRole('button',{name:'Modifica spesa: Cena già pagata',exact:true});
    await dinner.waitFor();
    assert.match(await dated.innerText(), /76,39/);
    assert.match(await dinner.innerText(), /56,39/);
    assert.equal(await page.getByText('Cena solo stimata',{exact:true}).count(),0);
    assert.equal(await page.getByTestId('daily-paid-undated').getByText('Cena già pagata',{exact:true}).count(),0);
    await page.evaluate(() => {
      window.budgetMock.data.ristoranti = [];
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await dinner.waitFor({state:'hidden'});
    assert.equal(await country.count(), 0);
    await page.getByRole('button', { name: 'Riepilogo', exact: true }).click();
    assert.match(await summary.innerText(), /170,00/);
    assert.equal(await summary.innerText(), before);
    const hotelRow = page.locator('[data-expense-id="hotel"]').first();
    await hotelRow.getByText('Da saldare:', { exact: false }).click();
    await hotelRow.getByRole('button', { name: 'Salva', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.budgetMock.data.alloggi.find(row => row.id === 'hotel').cost), '200 EUR');
    assert.match(await paid.innerText(), /170,00/, 'Tapping a status badge must not change the paid amount');
    await hotelRow.getByRole('button', { name: 'Annulla', exact: true }).click();
    await page.evaluate(() => {
      window.budgetMock.failDeposits = true;
      window.dispatchEvent(new Event('roadbook_data_mutated'));
    });
    await page.getByText('Cauzioni non aggiornate.', { exact: false }).waitFor();
    assert.match(await paid.innerText(), /170,00/, 'Tracker failure must not block base expenses');
    await page.evaluate(() => { window.budgetMock.failDeposits = false; });
    await page.getByRole('button', { name: 'Riprova cauzioni' }).click();
    await page.getByText('Cauzioni non aggiornate.', { exact: false }).waitFor({ state: 'hidden' });
    const deposits = page.locator('details').filter({ has: page.locator('summary').getByText('Cauzioni', { exact: false }) });
    // The main tab starts compact, and a €/$ 0 bond is not counted.
    const depositSummary = deposits.locator('summary').first();
    assert.match(await depositSummary.innerText(), /1 previste o da verificare/);
    await depositSummary.click();
    await deposits.getByRole('button', { name: /Hotel sintetico.*Da verificare/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Stato della cauzione').selectOption('bloccata');
    await dialog.getByLabel('Importo della cauzione').fill('100');
    await dialog.getByRole('button', { name: 'Salva cauzione' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.match(await depositSummary.innerText(), /1 aperta/);
    assert.match(await deposits.getByLabel('Totali da recuperare per valuta').innerText(), /100,00\s+AUD/);
    assert.match(await paid.innerText(), /170,00/, 'A hold must never be added to expenses');
    await deposits.getByRole('button', { name: /Hotel sintetico.*Bloccata sulla carta/ }).click();
    await dialog.getByLabel('Stato della cauzione').selectOption('trattenuta');
    await dialog.getByLabel(/Quota trattenuta/).fill('12,50');
    await dialog.getByLabel(/Addebito in euro/).fill('7,50');
    await dialog.getByRole('button', { name: 'Salva cauzione' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.match(await paid.innerText(), /177,50/);
    assert.equal(await page.locator('[data-expense-source="deposit-tracker"]').count(), 1);
    await page.getByRole('button', { name: 'Per giorno', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: /Modifica spesa: .*Cauzione/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /Modifica spesa: .*Volo sintetico/ }).count(), 1, 'Undated payments are also editable');
    await page.getByRole('button', { name: 'Riepilogo', exact: true }).click();
    await deposits.locator('summary').first().evaluate(el => { el.parentElement.open = true; });
    await deposits.getByText('Storico (1)', { exact: true }).click();
    await deposits.getByRole('button', { name: /Hotel sintetico.*Chiusa con trattenuta/ }).click();
    await dialog.getByRole('checkbox', { name: /Ho già registrato/ }).check();
    await dialog.getByRole('button', { name: 'Salva cauzione' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.match(await paid.innerText(), /170,00/, 'A previously recorded charge must not be added again');
    assert.equal(await page.locator('[data-expense-source="deposit-tracker"]').count(), 0);
    assert.equal(await page.evaluate(() => window.budgetMock.deposits.length), 1);
    await page.getByRole('button', { name: 'Per giorno', exact: true }).click();
    const expense = page.getByRole('button', { name: 'Modifica spesa: Spesa prova', exact: true });
    await page.setViewportSize({ width: 320, height: 700 });
    await expense.click();
    assert.equal(await dialog.getByRole('heading').innerText(), 'Modifica spesa');
    assert.equal(await dialog.getByRole('textbox', { name: 'Totale spesa' }).inputValue(), '20.00');
    assert.equal(await dialog.getByLabel('Stato pagamento').inputValue(), 'saldato');
    await dialog.getByRole('button', { name: 'Annulla' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.budgetMock.saves || 0), 0);

    await expense.click();
    await dialog.getByRole('textbox', { name: 'Totale spesa' }).fill('24,50');
    await dialog.getByRole('textbox', { name: 'Già pagato' }).fill('24,50');
    await dialog.getByLabel('Categoria spesa').selectOption('shopping');
    await page.evaluate(() => { window.budgetMock.allowEdit = true; window.budgetMock.rejectEdit = true; });
    await dialog.getByRole('button', { name: 'Salva', exact: true }).click();
    await dialog.getByRole('alert').getByText('Spesa non salvata. Riprova.').waitFor();
    assert.match(await expense.innerText(), /20,00/);
    await page.evaluate(() => { window.budgetMock.rejectEdit = false; });
    await dialog.getByRole('button', { name: 'Salva', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.match(await expense.innerText(), /24,50/);
    assert.match(await expense.innerText(), /Shopping/);
    assert.match(await page.getByTestId('daily-paid-progress-amount').innerText(), /24,50/);
    const saved = await page.evaluate(() => ({ rows: window.budgetMock.data.spese, saves: window.budgetMock.saves }));
    assert.equal(saved.saves, 1);
    assert.equal(saved.rows.length, 1);
    assert.equal(saved.rows[0].id, 'local');
    assert.equal(saved.rows[0].date, '2026-12-14');
    assert.equal(saved.rows[0].amount, 24.50);

    await expense.click();
    const title = dialog.getByRole('textbox', { name: 'Nome spesa' });
    assert.equal(await title.inputValue(), 'Spesa prova');
    await title.fill('   ');
    assert.equal(await dialog.getByRole('button', { name: 'Salva', exact: true }).isEnabled(), false);
    await title.fill('  Spesa rinominata  ');
    await dialog.getByRole('button', { name: 'Salva', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const renamed = page.getByRole('button', { name: 'Modifica spesa: Spesa rinominata', exact: true });
    assert.match(await renamed.innerText(), /24,50/);
    assert.match(await renamed.innerText(), /Shopping/);
    const afterRename = await page.evaluate(() => ({ rows: window.budgetMock.data.spese, saves: window.budgetMock.saves }));
    assert.equal(afterRename.saves, 2);
    assert.deepEqual(afterRename.rows, [{ ...saved.rows[0], title: 'Spesa rinominata' }], 'Changing just the name preserves every monetary and itinerary field');
    await renamed.click();
    await dialog.getByRole('textbox', { name: 'Nome spesa' }).fill('Da non salvare');
    await dialog.getByRole('button', { name: 'Annulla' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await renamed.count(), 1);

    await page.evaluate(() => {
      const mock = window.budgetMock;
      sessionStorage.setItem('test-role', 'viewer');
      sessionStorage.setItem('test-uid', 'different-profile');
      mock.beginBudgetSync();
      mock.data.spese[0].amount = 20;
      window.remountBudget();
    });
    await page.getByText('Elenco locale', { exact: true }).waitFor();
    assert.equal(await paid.innerText(), '…', 'Never reuse a private checkpoint for another role or identity');
    await page.evaluate(() => window.budgetMock.releaseSync());
    await page.waitForFunction(() => document.querySelector('[data-testid="budget-paid"]')?.textContent.includes('170,00'));
    await page.getByRole('button', { name: 'Per giorno', exact: true }).click();
    await page.getByText('Spesa rinominata', { exact: true }).waitFor();
    assert.equal(await renamed.count(), 0, 'Read-only roles must not receive edit controls');
    assert.deepEqual(errors, []);
    console.log('PASS mobile country totals, details, date-row editing and read-only roles');
  } finally {
    if (browser) await browser.close();
    if (server) { server.httpServer?.closeAllConnections?.();await server.close(); }
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error);process.exit(1); });
