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

const { chromium } = resolvePlaywright();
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

async function readAccommodationFromDb(page, dbName, transportId) {
  return page.evaluate(
    ({ name, trId }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['alloggi'], 'readonly');
          const getReq = tx.objectStore('alloggi').get(trId);
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result);
          };
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { name: dbName, trId: transportId }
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
    server: { host: '127.0.0.1', port: 5218, strictPort: true },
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

    const TRIP_ID = 'synth-compact-accommodation';
    const DB_NAME = `ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const original = {
      id:'synth-stay',name:'Alloggio sintetico',sottocategoria:'Appartamento',location:'Roma',
      address:'Via Test 1, Roma',checkIn:'2026-12-01',checkOut:'2026-12-03',checkInTime:'15:00',arrivalTime:'18:30',checkOutTime:'10:00',
      timeZone:'Europe/Rome',timeStatus:'confermato',cost:'120 EUR',acconto:'40 EUR',depositPaid:'40 EUR',
      paymentStatus:'da_saldare',status:'prenotato',completed:false,pinCode:'TEST-PIN',phone:'+390000000',
      cancellazioneGratuitaEntro:'2026-11-29',noteCopilota:'Nota sintetica',notes:'Nota sintetica',
      bookingCode:'TEST-BOOKING',bookingUrl:'https://example.com/voucher',deposit:'50 EUR',cauzione:'50 EUR',
      checkInDone:true,checkInAt:100,checkOutDone:false,mostraNoteInCard:true,coordinate:{lat:41.9,lng:12.5},
      attachments:[{id:'synthetic-voucher',name:'test.pdf',type:'pdf',purpose:'document',dataUrl:'data:application/pdf;base64,JVBERi0xLjQK',size:9,createdAt:'2026-12-01T00:00:00Z'}],
      legacyMetadata:{keep:'synthetic'},createdAt:1,updatedAt:2
    };
    const FIXTURES={giorni:[{id:'day_2026-12-01',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[],tappe:[],ristoranti:[],shopping:[],alloggi:[original],trasporti:[]};
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
    await ctx.addInitScript(({ tripId }) => {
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
    page.setDefaultTimeout(8000);
    await page.goto('http://127.0.0.1:5218/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await page.goto('http://127.0.0.1:5218/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);


    await page.locator('h3:visible').filter({hasText:'Alloggio sintetico'}).first().click();
    const form=page.getByTestId('accommodation-back-layout');
    await form.waitFor({state:'visible'});
    assert.equal(await form.getByTestId('accommodation-stay').isVisible(),true);
    const typeSelect=form.getByRole('combobox',{name:'Sottocategoria alloggio'});
    const categories=await typeSelect.locator('option').evaluateAll(options=>options.map(o=>o.value));
    for(const category of ['Hotel','B&B','Appartamento','Ostello','Resort','Motel','Guesthouse','Lodge/Cabin','Campeggio/Piazzola','Area camper','Altro'])assert.ok(categories.includes(category),category);
    await typeSelect.selectOption('Area camper');
    await typeSelect.selectOption(original.sottocategoria);
    const geometry=await form.getByTestId('accommodation-schedule').evaluate(section=>{
      const inside=section.getBoundingClientRect();
      return Array.from(section.querySelectorAll('input[type=date]')).every(input=>{
        const r=input.getBoundingClientRect(),parent=input.parentElement.getBoundingClientRect();
        return r.left>=inside.left-1&&r.right<=inside.right+1&&r.right<=parent.right+1;
      });
    });
    assert.equal(geometry,true,'date controls must remain inside their own tracks');
    const nameBox=await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').boundingBox();
    const typeBox=await typeSelect.boundingBox();
    assert.ok(nameBox.y+nameBox.height<=typeBox.y+1,'name and type must not share a narrow row');
    assert.equal(await form.getByTestId('accommodation-finance').isVisible(),true);
    assert.equal(await form.getByTestId('accommodation-access').getAttribute('open'),null);
    assert.equal(await form.getByTestId('accommodation-details').getAttribute('open'),null);
    assert.equal(await form.getByTestId('accommodation-notes').getAttribute('open'),null);
    const access=form.getByTestId('accommodation-access');
    await access.locator('summary').click();
    assert.equal(await access.getByPlaceholder('es. 1234 o #5521').inputValue(),original.pinCode);
    assert.equal(await access.getByPlaceholder('+39...').inputValue(),original.phone);
    await access.locator('summary').click();
    const notes=form.getByTestId('accommodation-notes');
    await notes.locator('summary').click();
    assert.equal(await notes.locator('textarea').inputValue(),original.noteCopilota);
    await notes.locator('textarea').fill('Nota aggiornata');
    await notes.locator('summary').click();
    await notes.locator('summary').click();
    assert.equal(await notes.locator('textarea').inputValue(),'Nota aggiornata');
    await notes.locator('summary').click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden',timeout:20000});
    const saved=await readAccommodationFromDb(page,DB_NAME,original.id);
    for(const key of ['id','name','sottocategoria','checkIn','checkOut','checkInTime','arrivalTime','checkOutTime','timeZone','timeStatus','address','pinCode','phone','cancellazioneGratuitaEntro','bookingCode','bookingUrl','deposit','cauzione','checkInDone','checkInAt','checkOutDone','mostraNoteInCard','paymentStatus','createdAt']) assert.equal(saved[key],original[key],key+' preserved');
    assert.deepEqual(saved.attachments,original.attachments);
    assert.deepEqual(saved.legacyMetadata,original.legacyMetadata);
    assert.equal(saved.noteCopilota,'Nota aggiornata');
    assert.equal(Number.parseFloat(saved.cost),120);
    assert.equal(Number.parseFloat(saved.acconto),40);
    // Transpile the real, dependency-free storage module for execution against
    // Chromium's native IndexedDB. No Vite URL, mock storage or production access.
    const ts=require('typescript');
    const storageSource=require('node:fs').readFileSync(path.join(projectRoot,'src/storage/indexedDB.ts'),'utf8');
    const compiled=ts.transpileModule(storageSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const guards=await page.evaluate(async({tripId,id,compiled})=>{
      const db={};
      new Function('exports',compiled)(db);
      const current=await db.idbGetForTrip(tripId,db.STORES.ALLOGGI,id);
      const stale={...current,updatedAt:current.updatedAt-1};
      const next={...current,name:'Non deve essere scritto'};
      let staleRejected=false,missingRejected=false,sessionRejected=false;
      try{await db.idbPutExistingAtRevision(tripId,db.STORES.ALLOGGI,stale,next,()=>true)}catch{staleRejected=true}
      try{await db.idbPutExistingAtRevision(tripId,db.STORES.ALLOGGI,{...current,id:'missing'},{...next,id:'missing'},()=>true)}catch{missingRejected=true}
      try{await db.idbPutExistingAtRevision(tripId,db.STORES.ALLOGGI,current,next,()=>false)}catch{sessionRejected=true}
      return {staleRejected,missingRejected,sessionRejected,unchanged:(await db.idbGetForTrip(tripId,db.STORES.ALLOGGI,id)).name===current.name};
    },{tripId:TRIP_ID,id:original.id,compiled});
    assert.deepEqual(guards,{staleRejected:true,missingRejected:true,sessionRejected:true,unchanged:true});
    console.log('✓ [PASS] Compact accommodation back: private fields, payment, check-in, attachments and legacy metadata preserved; stale/deleted/session-changed writes rejected');
  } finally {if(browser)await browser.close();await server.close();}
}
run().catch(err=>{console.error(err);process.exit(1)});
