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

const { chromium, webkit } = resolvePlaywright();
const useWebKit=process.env.PRICE_TEST_WEBKIT==='1';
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

async function readActivityFromDb(page, dbName, activityId, title, storeName = 'attivita') {
  return page.evaluate(
    ({ name, id, title, storeName }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([storeName], 'readonly');
          const store = tx.objectStore(storeName);
          const getReq = id ? store.get(id) : store.getAll();
          getReq.onsuccess = () => {
            db.close();
            resolve(id ? getReq.result : getReq.result.find(item => item.title === title));
          };
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { name: dbName, id: activityId, title, storeName }
  );
}

async function run() {
  const { createServer } = await import(pathToFileURL(path.join(projectRoot, 'node_modules/vite/dist/node/index.js')).href);
  const server = await createServer({
    root: projectRoot,
    define: {
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('demo-hounigo-test'),
      'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('demo-key'),
    },
    plugins: [{ name: 'price-gesture-seed-page', configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/honeymoon-roadbook/__price-fixture__') return next();
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<!doctype html><title>Synthetic price fixture</title>');
      });
    } }],
    server: { host: '127.0.0.1', port: 5239, strictPort: true },
  });
  await server.listen();

  let browser;
  try {
    browser = await (useWebKit ? webkit : chromium).launch({
      ...(!useWebKit && process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : !useWebKit && process.platform === 'win32' ? { executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' } : {}),
      headless: true,
      timeout: 15000,
      ...(useWebKit ? {} : {args:['--no-sandbox']}),
    });

    const TRIP_ID='synth-compact-activity';
    const DB_NAME=`ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const common={dayId:'day_2026-12-01',date:'2026-12-01',endDate:'2026-12-02',time:'09:00',orarioInizio:'09:00',orarioRitrovo:'08:30',timeStatus:'confermato',timeZone:'Europe/Rome',location:'Roma',address:'Roma',coordinate:{lat:41.9,lng:12.5},cost:'120 EUR',acconto:'40 EUR',depositPaid:'40 EUR',paymentStatus:'da_saldare',status:'non_bloccato',duration:'2h',noteCopilota:'Nota privata',notes:'Nota privata',mostraNoteInCard:true,completed:false,createdAt:1,updatedAt:2,legacyMetadata:{keep:'synthetic'},attachments:[{id:'synthetic-ticket',name:'test.pdf',type:'pdf',purpose:'document',dataUrl:'data:application/pdf;base64,JVBERi0xLjQK',size:9,createdAt:'2026-12-01T00:00:00Z'}]};
    const quick={...common,id:'synthetic-empty',title:'Attività da saltare',endDate:undefined,cost:'120 EUR',acconto:'',depositPaid:'',amountPaid:'',paymentStatus:'da_saldare',status:'non_bloccato',time:'09:00',orarioInizio:'09:00',orarioRitrovo:'09:00',sottocategoria:'Museo',category:'visita'};
    const paidQuick={...quick,id:'synthetic-paid-quick',title:'Attività con acconto',acconto:'40 EUR',depositPaid:'40 EUR',time:'15:00',orarioInizio:'15:00',orarioRitrovo:'15:00'};
    const money={dayId:quick.dayId,data:quick.date,date:quick.date,createdAt:1,updatedAt:2,paymentStatus:'da_saldare',status:'da_saldare'};
    const restaurant={...money,id:'restaurant-unpaid',nome:'Cena non fatta',budget:'28 EUR',costEstimated:true,orario:'19:30'};
    const shopping={...money,id:'shopping-unpaid',nome:'Acquisto non fatto',budget:'19 EUR',orario:'14:30'};
    const accommodation={...money,id:'accommodation-unpaid',name:'Hotel non utilizzato',location:'Roma',address:'Roma',checkIn:quick.date,checkOut:'2026-12-02',checkInTime:'17:00',cost:'60 EUR',status:'prenotato'};
    const transport={...money,id:'transport-unpaid',carrier:'Taxi non preso',type:'taxi',departureLocation:'Roma',arrivalLocation:'Frascati',departureTime:'11:00',arrivalTime:'11:40',cost:'16 EUR',status:'pianificato'};
    const paidRestaurant={...restaurant,id:'restaurant-paid',nome:'Cena con acconto',costEstimated:false,budget:'42 EUR',depositPaid:'12 EUR',acconto:'12 EUR'};
    const manual={...money,id:'manual-unpaid',title:'Spesa non fatta',amount:13,category:'altro'};
    const FIXTURES={giorni:[{id:'day_2026-12-01',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[quick,paidQuick],tappe:[],ristoranti:[restaurant,paidRestaurant],shopping:[shopping],alloggi:[accommodation],trasporti:[transport],spese:[manual]};
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await ctx.addInitScript(({ tripId }) => {
      const vv = new EventTarget();
      Object.defineProperty(vv,'height',{ get: () => window.testKeyboardHeight || innerHeight });
      vv.offsetTop = 0;
      Object.defineProperty(window,'visualViewport',{ configurable:true, get:() => vv });
      window.setTestKeyboard = height => { window.testKeyboardHeight=height; vv.dispatchEvent(new Event('resize')); };
      sessionStorage.setItem('hounigo_motion_splash_seen_v1', '1');
      sessionStorage.setItem('houni_dev_simulated_role', 'owner');
      localStorage.setItem('houni_authenticated', 'true');
      localStorage.setItem('houni_trip_id', tripId);
      localStorage.setItem('houni_device_role', 'guida');
      localStorage.setItem('houni_onboarding_completed_v1', 'true');
      localStorage.setItem('walkthrough_seen', 'true');
      localStorage.setItem('ios_install_prompt_dismissed', 'true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1', 'true');
      localStorage.setItem('roadbook_trip_config', JSON.stringify({ id: tripId, title: 'Test Trasporti', startDate: '2026-12-01', endDate: '2026-12-10' }));
      localStorage.setItem('houni_verified_trip_auth', JSON.stringify({ tripId, role: 'owner', verifiedAt: Date.now() }));
    }, { tripId: TRIP_ID });

    const page = await ctx.newPage();
    // Keep OggiView aligned with the synthetic itinerary regardless of CI execution date.
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    page.setDefaultTimeout(20000); // Cold development bundles can exceed the old setup deadline.
    // A same-origin HTML seed page avoids browser-specific manifest download behavior.
    await page.goto('http://127.0.0.1:5239/honeymoon-roadbook/__price-fixture__', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await page.goto('http://127.0.0.1:5239/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    await page.getByRole('button',{name:'Non ora',exact:true}).click({timeout:2200}).catch(()=>{});



    const quickFront=page.locator('.hounigo-ds-cat-attivita').filter({hasText:quick.title});
    const badge=quickFront.getByTestId('card-recorded-price');
    await badge.waitFor();
    await badge.tap();
    await page.waitForFunction(()=>[...document.querySelectorAll('.hounigo-ds-cat-attivita')].find(x=>x.textContent.includes('Attività da saltare'))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='true');
    let quickSaved=await readActivityFromDb(page,DB_NAME,quick.id);
    assert.equal(quickSaved.paymentStatus,'saldato');
    assert.equal(quickSaved.status,quick.status,'Confirmation cannot change reservation status');
    await badge.tap();
    await badge.getAttribute('aria-pressed');
    await page.waitForFunction(()=>[...document.querySelectorAll('.hounigo-ds-cat-attivita')].find(x=>x.textContent.includes('Attività da saltare'))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='false');
    quickSaved=await readActivityFromDb(page,DB_NAME,quick.id);
    assert.equal(quickSaved.paymentStatus,'da_saldare');
    assert.equal(quickSaved.depositPaid,'€0');
    // Simulate actual touch gestures through Chromium's input layer, not a direct handler invocation.
    const session=useWebKit?null:await ctx.newCDPSession(page);
    const holdBadge=async(locator,move=false,verifyBeforeRelease=false)=>{
      await locator.scrollIntoViewIfNeeded();
      const bounds=await locator.boundingBox();
      const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
      if(session) await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      else {await page.mouse.move(x,y);await page.mouse.down();}
      if(move) {if(session) await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+30}]});else await page.mouse.move(x,y+30);}
      // The gesture fires at 650 ms. Give the real IndexedDB transaction time
      // to commit while the pointer is still held (including slower WebKit CI).
      await page.waitForTimeout(verifyBeforeRelease ? 1100 : 720);
      if(verifyBeforeRelease) assert.match(await locator.getAttribute('aria-label')||'',/Spesa effettiva: zero euro/,'hold must complete before lifting the finger');
      if(session) await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});else await page.mouse.up();
    };
    await holdBadge(badge,true);
    assert.equal((await readActivityFromDb(page,DB_NAME,quick.id)).cancellation,undefined,'Scrolling cannot cancel a card');
    await holdBadge(badge,false,true);
    await quickFront.getByLabel('Spesa effettiva: zero euro').waitFor();
    quickSaved=await readActivityFromDb(page,DB_NAME,quick.id);
    assert.equal(quickSaved.cost,quick.cost);
    assert.equal(quickSaved.paymentStatus,'da_saldare','Long hold must not additionally confirm the price');
    assert.equal(quickSaved.cancellation.refundStatus,'nessun_addebito');
    await quickFront.getByRole('button',{name:/Ripristina prezzo/}).tap();
    await page.waitForFunction(()=>[...document.querySelectorAll('.hounigo-ds-cat-attivita')].find(x=>x.textContent.includes('Attività da saltare'))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='true');
    quickSaved=await readActivityFromDb(page,DB_NAME,quick.id);
    assert.equal(quickSaved.cancellation,null,'One explicit red tap restores and confirms the price');
    assert.equal(quickSaved.paymentStatus,'saldato');
    assert.equal(quickSaved.cost,quick.cost);
    assert.equal(await page.getByRole('dialog',{name:'Annullamento attività'}).count(),0);
    await badge.tap();
    await page.waitForFunction(()=>[...document.querySelectorAll('.hounigo-ds-cat-attivita')].find(x=>x.textContent.includes('Attività da saltare'))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='false');
    await holdBadge(badge,false,true);
    await quickFront.getByLabel('Spesa effettiva: zero euro').waitFor();
    const paidFront=page.locator('.hounigo-ds-cat-attivita').filter({hasText:paidQuick.title});
    await holdBadge(paidFront.getByTestId('card-recorded-price'));
    const paidDialog=page.getByRole('dialog',{name:'Annullamento attività'});
    await paidDialog.waitFor();
    assert.equal((await readActivityFromDb(page,DB_NAME,paidQuick.id)).depositPaid,'40 EUR');
    assert.equal((await readActivityFromDb(page,DB_NAME,paidQuick.id)).cancellation,undefined);
    await paidDialog.locator('.modal-sheet-footer').getByRole('button',{name:'Chiudi',exact:true}).tap();
    await paidDialog.waitFor({state:'hidden'});
    for (const [category, css, fixture, name] of [
      ['ristoranti','ristorante',restaurant,restaurant.nome], ['shopping','shopping',shopping,shopping.nome],
      ['alloggi','alloggio',accommodation,accommodation.name], ['trasporti','trasporto',transport,transport.carrier]
    ]) {
      const card=page.locator('.hounigo-ds-cat-'+css).filter({hasText:name}).first();
      const price=card.getByTestId('card-recorded-price');
      await price.waitFor();
      await holdBadge(price,true);
      assert.equal((await readActivityFromDb(page,DB_NAME,fixture.id,undefined,category)).cancellation,undefined,category+' scrolling safe');
      // Simulate shopping changed in storage while the shown card keeps its old revision.
      if(category==='shopping') await page.evaluate(({dbName,id})=>new Promise((resolve,reject)=>{
        const req=indexedDB.open(dbName);req.onerror=()=>reject(req.error);req.onsuccess=()=>{
          const db=req.result;const tx=db.transaction('shopping','readwrite');const store=tx.objectStore('shopping');
          const q=store.get(id);q.onsuccess=()=>store.put({...q.result,updatedAt:Date.now()+1000,notes:'Newer unrelated note'});
          tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);
        };
      }),{dbName:DB_NAME,id:fixture.id});
      // A regular tap is reversible; restaurant confirms its estimate rather than inventing a payment.
      await price.tap();
      await page.waitForFunction(({name,css})=>[...document.querySelectorAll('.hounigo-ds-cat-'+css)].find(n=>n.textContent.includes(name))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='true',{name,css});
      await price.tap();
      await page.waitForFunction(({name,css})=>[...document.querySelectorAll('.hounigo-ds-cat-'+css)].find(n=>n.textContent.includes(name))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='false',{name,css});
      await holdBadge(price,false,true);
      await card.getByRole('button',{name:/Spesa effettiva: zero euro/}).waitFor();
      let saved=await readActivityFromDb(page,DB_NAME,fixture.id,undefined,category);
      assert.equal(saved.cancellation.refundStatus,'nessun_addebito');
      assert.equal(saved.cost??saved.budget,fixture.cost??fixture.budget,category+' original price remains');
      assert.equal(saved.status,fixture.status,category+' reservation status remains');
      assert.equal(await page.getByRole('dialog',{name:'Annullamento prezzo'}).count(),0,'hold must not also open the restore dialog');
      await card.getByRole('button',{name:/Spesa effettiva: zero euro/}).tap();
      await page.waitForFunction(({name,css})=>[...document.querySelectorAll('.hounigo-ds-cat-'+css)].find(n=>n.textContent.includes(name))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='true',{name,css});
      assert.equal(await page.getByRole('dialog',{name:'Annullamento prezzo'}).count(),0,'No refund popup when restoring an unpaid cancellation');
      const restored=await readActivityFromDb(page,DB_NAME,fixture.id,undefined,category);
      assert.equal(restored.cancellation,null);
      assert.equal(restored.paymentStatus,'saldato');
      assert.equal(restored.cost??restored.budget,fixture.cost??fixture.budget);
      if(category==='shopping') assert.equal(restored.notes,'Newer unrelated note');
      await price.tap();
      for (let attempt=0;attempt<30;attempt++) {
        if ((await readActivityFromDb(page,DB_NAME,fixture.id,undefined,category)).paymentStatus==='da_saldare') break;
        await page.waitForTimeout(50);
      }
      assert.equal((await readActivityFromDb(page,DB_NAME,fixture.id,undefined,category)).paymentStatus,'da_saldare');
      if(category==='shopping') {
        // A cloud conflict can legitimately install an older server revision
        // after the optimistic view has already shown a newer local commit.
        await page.evaluate(({dbName,id})=>new Promise((resolve,reject)=>{
          const req=indexedDB.open(dbName);req.onerror=()=>reject(req.error);req.onsuccess=()=>{
            const db=req.result;const tx=db.transaction('shopping','readwrite');const store=tx.objectStore('shopping');
            const q=store.get(id);q.onsuccess=()=>store.put({...q.result,updatedAt:101,scopo:'Cloud update applied',paymentStatus:'saldato',depositPaid:'19 EUR',amountPaid:'19 EUR'});
            tx.oncomplete=()=>{db.close();window.dispatchEvent(new CustomEvent('roadbook_data_mutated',{detail:{entityType:'shopping',action:'save',source:'cloud'}}));resolve();};tx.onabort=()=>reject(tx.error);
          };
        }),{dbName:DB_NAME,id:fixture.id});
        await card.getByText('Cloud update applied').waitFor();
        assert.equal(await price.getAttribute('aria-pressed'),'true','Card must reflect the authoritative stored payment after reconciliation to an older cloud revision');
        await price.tap();
        await page.waitForFunction(()=>[...document.querySelectorAll('.hounigo-ds-cat-shopping')].find(n=>n.textContent.includes('Cloud update applied'))?.querySelector('[data-testid="card-recorded-price"]')?.getAttribute('aria-pressed')==='false');
      }
      await holdBadge(price,false,true);
      await card.getByRole('button',{name:/Spesa effettiva: zero euro/}).waitFor();
    }
    const paidMeal=page.locator('.hounigo-ds-cat-ristorante').filter({hasText:paidRestaurant.nome});
    await holdBadge(paidMeal.getByTestId('card-recorded-price'));
    const mealDialog=page.getByRole('dialog',{name:'Annullamento prezzo'});
    await mealDialog.waitFor();
    assert.equal((await readActivityFromDb(page,DB_NAME,paidRestaurant.id,undefined,'ristoranti')).depositPaid,'12 EUR');
    await mealDialog.getByLabel('Rimborso',{exact:true}).selectOption('ricevuto');
    await mealDialog.getByLabel('Totale accreditato (€)').fill('5');
    await mealDialog.getByRole('button',{name:'Segna come annullata'}).tap();
    await mealDialog.waitFor({state:'hidden'});
    const refunded=await readActivityFromDb(page,DB_NAME,paidRestaurant.id,undefined,'ristoranti');
    assert.equal(refunded.depositPaid,'12 EUR'); assert.equal(refunded.cancellation.refundEurCents,500);
    await paidMeal.getByTestId('card-recorded-price').tap();
    await mealDialog.waitFor();
    assert.equal((await readActivityFromDb(page,DB_NAME,paidRestaurant.id,undefined,'ristoranti')).cancellation.refundEurCents,500,'Refunded payments still require explicit restoration');
    await mealDialog.locator('.modal-sheet-footer').getByRole('button',{name:'Chiudi',exact:true}).tap();
    await mealDialog.waitFor({state:'hidden'});
    const day=page.getByTestId('itinerary-day-expenses'); await day.locator('summary').tap();
    const manualPrice=day.locator('li').filter({hasText:manual.title}).getByTestId('card-recorded-price');
    await holdBadge(manualPrice);
    await day.getByRole('button',{name:/Spesa effettiva: zero euro/}).waitFor();
    assert.equal((await readActivityFromDb(page,DB_NAME,manual.id,undefined,'spese')).amount,13);
    assert.match(await day.locator('summary').innerText(),/0,00/);
    await day.getByRole('button',{name:/Ripristina prezzo/}).tap();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-testid="itinerary-day-expenses"] [data-testid="card-recorded-price"]')).some(n=>n.getAttribute('aria-pressed')==='true'));
    assert.equal((await readActivityFromDb(page,DB_NAME,manual.id,undefined,'spese')).cancellation,null);
    assert.equal((await readActivityFromDb(page,DB_NAME,manual.id,undefined,'spese')).status,'saldato');
    await manualPrice.tap();
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-testid="itinerary-day-expenses"] [data-testid="card-recorded-price"]')).some(n=>n.getAttribute('aria-pressed')==='false'));
    await holdBadge(manualPrice,false,true);
    await day.getByRole('button',{name:/Spesa effettiva: zero euro/}).waitFor();
    await page.locator('nav').getByRole('button',{name:'Altro',exact:true}).tap();
    await page.getByRole('button',{name:/Spese & Budget/}).tap();
    const quickBudget=page.locator('[data-expense-id="synthetic-empty"]');
    await quickBudget.getByText(/Non fatta, nessun addebito/).waitFor();
    await quickBudget.getByText(/0,00/).waitFor();
    for(const id of [restaurant.id,shopping.id,accommodation.id,transport.id,manual.id]) {
      const row=page.locator(`[data-expense-id="${id}"]`).first();
      await row.getByText(/Non fatta, nessun addebito/).waitFor();
      await row.getByText(/0,00/).waitFor();
    }
    const partialBudget=page.locator(`[data-expense-id="${paidRestaurant.id}"]`).first();
    await partialBudget.getByText(/Rimborso ricevuto/).waitFor();
    await partialBudget.getByText(/7,00/).waitFor();
    console.log('PASS '+(useWebKit?'WebKit touch taps/pointer holds':'Chromium native touch')+': all categories: tap/reverse, hold, scroll suppression, cancel/restore, paid refund, manual expense, net budget on mobile');

  }finally{if(browser)await browser.close();await server.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
