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
    server: { host: '127.0.0.1', port: 5235, strictPort: true },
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

    const TRIP_ID = 'synth-mobile-editor-a';
    const B_ID='synth-mobile-editor-b';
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
    const stop={id:'synth-stop',titolo:'Tappa sintetica',data:'2026-12-01',orario:'10:30',sottocategoria:'Tappa',indirizzo:'Roma',coordinate:{lat:41.9,lng:12.5},createdAt:1,updatedAt:2};
    const FIXTURES={giorni:[{id:'day_2026-12-01',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[],tappe:[stop],ristoranti:[],shopping:[],alloggi:[original],trasporti:[]};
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
    await page.goto('http://127.0.0.1:5235/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await seedIndexedDB(page,`ViaggiodiNozzeDB_${encodeURIComponent(B_ID)}`,{...FIXTURES,alloggi:[{...original,name:"B fixture hotel",cost:"300 EUR",pinCode:"B PIN"}]});
    await page.goto('http://127.0.0.1:5235/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);


    await page.locator('h3:visible').filter({hasText:'Alloggio sintetico'}).first().click();
    const form=page.getByTestId('accommodation-back-layout');
    await form.waitFor({state:'visible'});
    await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Private A stale fixture');
    await page.evaluate(({id})=>{localStorage.setItem('houni_trip_id',id);localStorage.setItem('roadbook_trip_config',JSON.stringify({id,title:'B',startDate:'2026-12-01',endDate:'2026-12-10'}));window.dispatchEvent(new Event('trip_config_changed'));},{id:B_ID});
    await page.waitForTimeout(500);
    await form.waitFor({state:'hidden'});
    assert.equal((await readAccommodationFromDb(page,`ViaggiodiNozzeDB_${encodeURIComponent(B_ID)}`,original.id)).name,'B fixture hotel');
    const switchTrip=async id=>page.evaluate(({id})=>{localStorage.setItem('houni_trip_id',id);localStorage.setItem('roadbook_trip_config',JSON.stringify({id,title:'Fixture '+id,startDate:'2026-12-01',endDate:'2026-12-10'}));window.dispatchEvent(new Event('trip_config_changed'));},{id});
    const hotel=name=>page.locator('h3:visible').filter({hasText:name}).first();
    const aRow=()=>readAccommodationFromDb(page,DB_NAME,original.id);
    const bRow=()=>readAccommodationFromDb(page,`ViaggiodiNozzeDB_${encodeURIComponent(B_ID)}`,original.id);
    await hotel('B fixture hotel').waitFor();assert.equal(await hotel('Alloggio sintetico').count(),0);
    // Same authority / ordinary cloud notification must not discard a draft.
    await hotel('B fixture hotel').click();
    await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('B draft');
    await page.evaluate(()=>window.dispatchEvent(new Event('houni_cloud_role_changed')));
    assert.equal(await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').inputValue(),'B draft');
    // A real form save held before reaching storage must not cross trips.
    let release;await page.route(/nominatim.*search/,r=>new Promise(resolve=>{release=async()=>{await r.fulfill({json:[]});resolve()}}));
    await form.getByTestId('itinerary-form-save').click();
    for(let i=0;i<100&&!release;i++)await page.waitForTimeout(30);assert.ok(release,'Synthetic geocoder is pending');
    await switchTrip(TRIP_ID);await hotel('Alloggio sintetico').waitFor();
    await release();await page.waitForTimeout(250);
    assert.equal((await aRow()).name,'Alloggio sintetico');assert.equal((await bRow()).name,'B fixture hotel');
    await page.unroute(/nominatim.*search/);
    // A→B→A between renders must also discard the old editor.
    await hotel('Alloggio sintetico').click();await form.waitFor();
    await page.evaluate(({a,b})=>{for(const id of [b,a]){localStorage.setItem('houni_trip_id',id);localStorage.setItem('roadbook_trip_config',JSON.stringify({id,title:'Fixture '+id,startDate:'2026-12-01',endDate:'2026-12-10'}));window.dispatchEvent(new Event('trip_config_changed'));}},{a:TRIP_ID,b:B_ID});
    await form.waitFor({state:'hidden'});await hotel('Alloggio sintetico').waitFor();
    // Same-trip modal close also invalidates an older request.
    await hotel('Alloggio sintetico').click();await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Closed A draft');
    release=null;await page.route(/nominatim.*search/,r=>new Promise(resolve=>{release=async()=>{await r.fulfill({json:[]});resolve()}}));
    await form.getByTestId('itinerary-form-save').click();for(let i=0;i<100&&!release;i++)await page.waitForTimeout(30);assert.ok(release);
    await page.keyboard.press('Escape');await form.waitFor({state:'hidden'});
    await hotel('Alloggio sintetico').click();await form.waitFor();
    await release();await page.waitForTimeout(250);assert.equal((await aRow()).name,'Alloggio sintetico');
    assert.equal(await form.isVisible(),true,'Reopened editor is not closed by stale completion');
    await page.unroute(/nominatim.*search/);
    // A normal save still works and preserves original booking metadata.
    await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Valid A hotel');
    await form.getByTestId('itinerary-form-save').click();await form.waitFor({state:'hidden',timeout:20000});
    const valid=await aRow();assert.equal(valid.name,'Valid A hotel');assert.equal(valid.bookingCode,original.bookingCode);assert.deepEqual(valid.attachments,original.attachments);
    assert.equal((await bRow()).name,'B fixture hotel');assert.equal((await bRow()).cost,'300 EUR');
    // Simulate a same-trip sync arriving while the old form is open.
    await hotel('Valid A hotel').click();await form.waitFor();
    await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Old form rename');
    const concurrent={...valid,cost:'155 EUR',updatedAt:valid.updatedAt+1};
    await seedIndexedDB(page,DB_NAME,{alloggi:[concurrent]});
    await page.evaluate(()=>window.dispatchEvent(new Event('roadbook_cloud_synced')));
    await form.getByTestId('itinerary-form-save').click();
    await form.getByText(/card è stata modificata o rimossa/i).waitFor({timeout:10000});
    const afterConcurrent=await aRow();console.log('Same trip concurrent save:',{name:afterConcurrent.name,cost:afterConcurrent.cost,formVisible:await form.isVisible()});
    assert.equal(afterConcurrent.cost,'155 EUR');
    assert.equal(afterConcurrent.name,'Valid A hotel');
    assert.equal(await form.isVisible(),true);
    await page.keyboard.press('Escape');await form.waitFor({state:'hidden'});
    // The same boundary protects category views without altering their filters.
    const dock=page.locator('.app-bottom-nav');await dock.getByRole('button',{name:'Aggiungi',exact:true}).click();await page.getByRole('button',{name:'Alloggi',exact:true}).click();
    await hotel('Valid A hotel').click();await form.waitFor();
    await switchTrip(B_ID);await form.waitFor({state:'hidden'});await hotel('B fixture hotel').waitFor();
    assert.equal(await hotel('Valid A hotel').count(),0);
    // Same-trip conflict also requires reopening the category editor; keep sync data.
    await hotel('B fixture hotel').click();await form.waitFor();
    const currentB=await bRow();
    const newAttachment={...original.attachments[0],id:'concurrent-document'};
    await seedIndexedDB(page,`ViaggiodiNozzeDB_${encodeURIComponent(B_ID)}`,{alloggi:[{...currentB,attachments:[newAttachment],updatedAt:currentB.updatedAt+1}]});
    await page.evaluate(()=>window.dispatchEvent(new Event('roadbook_cloud_synced')));
    await form.getByPlaceholder('es. Grand Hotel, Hilton, Airbnb...').fill('Stale B category');
    await form.getByTestId('itinerary-form-save').click();
    await form.getByText(/card è stata modificata o rimossa/i).waitFor({timeout:10000});
    assert.equal((await bRow()).name,'B fixture hotel');
    assert.deepEqual((await bRow()).attachments,[newAttachment]);
    await page.keyboard.press('Escape');await form.waitFor({state:'hidden'});

    // The desktop category duplicate must create a new record, not check the original revision.
    await page.setViewportSize({width:1280,height:900});
    await page.locator('.app-desktop-navigation [data-guide-target=tappe]').click();
    await page.getByRole('heading',{name:stop.titolo,exact:true}).waitFor();
    await page.getByRole('button',{name:'Duplica questa tappa',exact:true}).click();
    const stopForm=page.getByTestId('tappa-back-layout');await stopForm.waitFor();
    await stopForm.getByTestId('itinerary-form-save').click();
    await stopForm.waitFor({state:'hidden',timeout:20000});
    const stops=await page.evaluate(dbName=>new Promise((resolve,reject)=>{
      const req=indexedDB.open(dbName,8);req.onsuccess=()=>{
        const db=req.result;const r=db.transaction('tappe','readonly').objectStore('tappe').getAll();
        r.onsuccess=()=>{db.close();resolve(r.result)};r.onerror=()=>reject(r.error);
      };req.onerror=()=>reject(req.error);
    }),`ViaggiodiNozzeDB_${encodeURIComponent(B_ID)}`);
    const originalStop=stops.find(x=>x.id===stop.id),duplicateStop=stops.find(x=>x.id!==stop.id);
    assert.equal(originalStop.titolo,stop.titolo);assert.equal(originalStop.updatedAt,stop.updatedAt);
    assert.equal(duplicateStop?.titolo,'Copia di '+stop.titolo);assert.notEqual(duplicateStop?.id,stop.id);
    console.log('PASS mobile Oggi and Alloggi boundaries, concurrent price and attachment conflicts, valid saves and independent Tappa duplicate');
  } finally {if(browser)await browser.close();await server.close();}
}
run().catch(err=>{console.error(err);process.exit(1)});
