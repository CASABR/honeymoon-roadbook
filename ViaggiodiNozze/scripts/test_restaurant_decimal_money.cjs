const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function resolvePlaywright() {
  const candidates = [
    'playwright',
    path.resolve(__dirname, '../node_modules/playwright'),
    path.resolve(__dirname, '../../node_modules/playwright'),
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // try next
    }
  }
  throw new Error('Playwright module not found');
}

const projectRoot = path.resolve(__dirname, '..');

async function seedIndexedDB(page, dbName, fixtures) {
  await page.evaluate(
    ({ name, data }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          for (const [storeName, indexes] of [
            ['giorni', ['date']],
            ['attivita', ['dayId', 'status']],
            ['alloggi', ['checkIn']],
            ['trasporti', ['date']],
            ['documenti', ['category']],
            ['routes', []],
            ['tappe', ['data']],
            ['ristoranti', ['data']],
            ['shopping', ['data']],
            ['spese', ['date', 'category', 'status']],
            ['note', ['updatedAt']],
            ['bagagli', ['updatedAt']],
            ['settings', []],
          ]) {
            if (!db.objectStoreNames.contains(storeName)) {
              const st = db.createObjectStore(storeName, { keyPath: 'id' });
              for (const idx of indexes) st.createIndex(idx, idx, { unique: false });
            }
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const keys = Object.keys(data);
          const tx = db.transaction(keys, 'readwrite');
          for (const k of keys) {
            const store = tx.objectStore(k);
            for (const row of data[k]) store.put(row);
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { name: dbName, data: fixtures }
  );
}

async function readRestaurants(page, dbName) {
  return page.evaluate(
    name =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['ristoranti'], 'readonly');
          const getReq = tx.objectStore('ristoranti').getAll();
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result);
          };
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      }),
    dbName
  );
}

async function run() {
  const { chromium } = resolvePlaywright();
  const { createServer } = await import(pathToFileURL(path.join(projectRoot, 'node_modules/vite/dist/node/index.js')).href);
  const server = await createServer({
    root: projectRoot,
    define: {
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('demo-hounigo-test'),
      'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('demo-key'),
    },
    server: { host: '127.0.0.1', port: 5262, strictPort: true },
  });
  await server.listen();

  let browser;
  try {
    browser = await chromium.launch({
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : process.platform === 'win32' ? { executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' } : {}),
      headless: true,
      timeout: 15000,
      args: ['--no-sandbox'],
    });

    const TRIP_ID='synth-restaurant-money';
    const DB_NAME=`ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const date='2026-12-01';
        const FIXTURES={giorni:[{id:'day_'+date,date,title:'Giorno test',location:'Roma',createdAt:1,updatedAt:1}],ristoranti:[
      {id:'seed',nome:'Ristorante base sintetico',data:date,date,dayId:'day_'+date,indirizzo:'Piazza sintetica',
        coordinate:{lat:41.9,lng:12.5},budget:'33.00',status:'da_saldare',createdAt:1,updatedAt:1},
      {id:'old-cost',nome:'Ristorante importato sintetico',data:date,date,dayId:'day_'+date,costo:'19,20 EUR',
        status:'da_saldare',createdAt:1,updatedAt:1},
      {id:'currency-offline',nome:'Ristorante valuta non verificata',data:date,date,dayId:'day_'+date,budget:'21,20 AUD',
        status:'saldato',depositPaid:'21,20 AUD',originalCurrency:'AUD',originalCost:21.2,currencyUncertain:true,
        createdAt:1,updatedAt:1},
    ]};
    const ctx = await browser.newContext({ viewport: { width: Number(process.env.CARD_TEST_WIDTH || 393), height: 852 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    await ctx.addInitScript(({ tripId }) => {
      sessionStorage.setItem('hounigo_motion_splash_seen_v1', '1');
      if (!sessionStorage.getItem('houni_dev_simulated_role')) sessionStorage.setItem('houni_dev_simulated_role', 'owner');
      localStorage.setItem('houni_authenticated', 'true');
      localStorage.setItem('houni_trip_id', tripId);
      localStorage.setItem('houni_device_role', 'guida');
      localStorage.setItem('houni_onboarding_completed_v1', 'true');
      localStorage.setItem('walkthrough_seen', 'true');
      localStorage.setItem('ios_install_prompt_dismissed', 'true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1', 'true');
      localStorage.setItem('roadbook_trip_config', JSON.stringify({ id: tripId, title: 'Test schede viaggio', startDate: '2026-12-01', endDate: '2026-12-10' }));
      localStorage.setItem('houni_verified_trip_auth', JSON.stringify({ tripId, role: 'owner', verifiedAt: Date.now() }));
    }, { tripId: TRIP_ID });

    const page = await ctx.newPage();
    // Keep OggiView aligned with the synthetic itinerary regardless of CI execution date.
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    page.setDefaultTimeout(8000);
    await page.route(/https:\/\/api\.frankfurter\.(dev|app)\//, async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('to') === 'NZD') {
        await route.fulfill({ headers:{'Access-Control-Allow-Origin':'*'},json:{ base:'EUR',date:'2026-12-01',rates:{NZD:2} } });
      } else {
        await route.abort();
      }
    });
    await page.goto('http://127.0.0.1:5262/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await page.goto('http://127.0.0.1:5262/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);



    const seedCard=page.locator('.hounigo-ds-cat-ristorante').filter({hasText:'Ristorante base sintetico'});
    await seedCard.getByRole('heading').click();
    const form=page.getByTestId('ristorante-back-layout');
    const paid=form.getByLabel('Quanto hai pagato');
    assert.equal(await form.getByText('Saldato interamente',{exact:true}).count(),0);
    assert.equal(await form.getByTestId('restaurant-cost-details').getAttribute('open'),null);
    await paid.fill('');
    await paid.pressSequentially('35,50');
    assert.equal(await paid.inputValue(),'35,50','preserve a decimal comma during real key input');
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden'});
    let rows=await readRestaurants(page,DB_NAME);
    let entry=rows.find(item=>item.id==='seed');
    assert.equal(entry.budget,'35.50');
    assert.equal(entry.depositPaid,'35.50');
    assert.equal(entry.originalCost,35.5);
    assert.equal(entry.originalDepositPaid,35.5);
    assert.equal(entry.paymentStatus,'saldato');
    assert.equal(entry.costEstimated,false);
    await seedCard.getByText('€35,50',{exact:true}).waitFor();
    assert.equal(await seedCard.getByTestId('restaurant-front-payment').innerText(),'Saldato');
    const estimatedCard=page.locator('.hounigo-ds-cat-ristorante').filter({hasText:'Ristorante importato sintetico'});
    await estimatedCard.getByText('€19,20',{exact:true}).waitFor();
    const previousEstimate=(await readRestaurants(page, DB_NAME)).find(row=>row.id==='old-cost');
    await estimatedCard.getByRole('button',{name:'Conferma importo effettivo'}).tap();
    await estimatedCard.getByTestId('restaurant-front-payment').filter({hasText:/^Da saldare$/}).waitFor();
    assert.equal(await form.count(),0,'tap must not open the back');
    const confirmed=(await readRestaurants(page, DB_NAME)).find(row=>row.id==='old-cost');
    assert.equal(confirmed.costEstimated,false);
    assert.equal(confirmed.status,'da_saldare','confirming a cost must not mark it paid');
    assert.equal(confirmed.costo,previousEstimate.costo);
    assert.equal(confirmed.depositPaid,previousEstimate.depositPaid);
    await estimatedCard.getByRole('button',{name:'Torna al costo previsto'}).tap();
    await estimatedCard.getByTestId('restaurant-front-payment').filter({hasText:/^Costo previsto$/}).waitFor();
    assert.equal((await readRestaurants(page, DB_NAME)).find(row=>row.id==='old-cost').costEstimated,true);
    assert.equal(await form.count(),0);
    await estimatedCard.getByRole('button',{name:'Conferma importo effettivo'}).tap();
    await estimatedCard.getByTestId('restaurant-front-payment').filter({hasText:/^Da saldare$/}).waitFor();
    // The full edit remains available from the card; enter actual money separately.
    await estimatedCard.getByRole('heading').tap();
    await form.waitFor({state:'visible'});
    assert.equal(await paid.inputValue(),'','confirmed cost must not be filled as paid');
    await form.getByRole('button',{name:'Segna saldato',exact:true}).click();
    assert.equal(await form.getByTestId('restaurant-back-payment').innerText(),'Saldato');
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden'});
    const settled=(await readRestaurants(page, DB_NAME)).find(row=>row.id==='old-cost');
    assert.equal(settled.paymentStatus,'saldato');
    assert.equal(Number(settled.depositPaid),19.2);
    assert.equal(Number(settled.budget),19.2);

    await page.locator('.hounigo-ds-cat-ristorante').filter({hasText:'Ristorante valuta non verificata'}).getByText(/21,20 AUD/).waitFor();

    await seedCard.getByRole('heading').click();
    assert.equal(await form.getByTestId('restaurant-back-payment').innerText(),'Saldato');
    await form.getByTestId('restaurant-cost-details').locator('summary').click();
    const planned=form.getByLabel('Costo totale / previsto (facoltativo)');
    await paid.fill('');
    await paid.pressSequentially('36.75');
    assert.equal(await paid.inputValue(),'36.75');
    await planned.fill('');
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden'});
    rows=await readRestaurants(page,DB_NAME);
    entry=rows.find(item=>item.id==='seed');
    assert.equal(entry.budget,'36.75');
    assert.equal(entry.originalDepositPaid,36.75,'EUR correction must not leave the old evidence amount');
    await seedCard.getByText('€36,75',{exact:true}).waitFor();

    await page.getByTitle(/Aggiungi una tappa/).first().click();
    await page.getByRole('dialog',{name:/Aggiungi al giorno/}).getByRole('button',{name:/Ristorante/}).click();
    const newName='Ristorante nuovo sintetico';
    await form.getByPlaceholder('es. Da Mario, Pizzeria, Cafè...').fill(newName);
    await form.getByTestId('restaurant-cost-details').locator('summary').click();
    await form.getByRole('combobox',{name:'Valuta costo ristorante'}).selectOption('NZD');
    await planned.pressSequentially('44,40');
    await form.getByRole('combobox',{name:'Valuta importo pagato'}).selectOption('NZD');
    await paid.pressSequentially('11,10');
    assert.equal(await planned.inputValue(),'44,40');
    assert.equal(await paid.inputValue(),'11,10');
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden'});
    rows=await readRestaurants(page,DB_NAME);
    const created=rows.find(item=>item.nome===newName);
    assert.ok(created, 'created restaurant persisted');
    assert.equal(created.originalCurrency,'NZD');
    assert.equal(created.originalCost,44.4);
    assert.equal(created.originalDepositCurrency,'NZD');
    assert.equal(created.originalDepositPaid,11.1);
    assert.equal(created.budget,'22.20');
    assert.equal(created.depositPaid,'5.55');
    const newCard=page.locator('.hounigo-ds-cat-ristorante').filter({hasText:newName});
    await newCard.getByText(/^~?€5,55$/).waitFor();
    assert.equal(await newCard.getByTestId('restaurant-front-payment').innerText(),'Pagato in parte');
    assert.equal(await newCard.getByTestId('card-recorded-price').getAttribute('aria-pressed'),'false','partial payment remains unconfirmed');
    assert.equal(await newCard.getByText('€16,65',{exact:true}).count(),0,'front shows what was paid, not what remains');

    await page.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true}).click();
    await page.getByRole('button',{name:/Spese & Budget/}).click();
    const summary=page.getByTestId('budget-summary');
    await summary.waitFor();
    await page.waitForFunction(()=>document.querySelector('[data-testid="budget-summary"]')?.getAttribute('aria-busy')==='false');
    const budgetBody=await summary.innerText();
    assert.match(budgetBody,/78,15/,'Budget uses one price for each verified restaurant');
    assert.match(budgetBody,/61,50/,'Budget counts actual paid amount once');
    assert.match(budgetBody,/16,65/,'Budget keeps the remaining amount separate');
    await page.getByTestId('budget-exclusions').getByText(/Valuta incerta: 1 voce/).waitFor();

    await page.evaluate(()=>sessionStorage.setItem('houni_dev_simulated_role','viewer'));
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('.app-bottom-nav').getByRole('button',{name:'Viaggio',exact:true}).click();
    const viewerCard=page.locator('.hounigo-ds-cat-ristorante').filter({hasText:'Ristorante base sintetico'});
    await viewerCard.waitFor();
    assert.equal(await viewerCard.getByText('€36,75',{exact:true}).count(),0,'viewer cannot see private restaurant prices');
    assert.equal(await viewerCard.getByTestId('restaurant-front-payment').count(),0);
    console.log('PASS Restaurant mobile: comma/dot via keyboard, edit/create, exact EUR+NZD evidence, front/Budget and viewer privacy.');
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}


run().catch(error=>{console.error(error);process.exitCode=1;});
