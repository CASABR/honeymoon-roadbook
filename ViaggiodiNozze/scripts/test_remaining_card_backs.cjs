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

async function readCardFromDb(page, dbName, storeName, cardId) {
  return page.evaluate(
    ({ name, storeName, cardId }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([storeName], 'readonly');
          const getReq = tx.objectStore(storeName).get(cardId);
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result);
          };
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { name: dbName, storeName, cardId }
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
    server: { host: '127.0.0.1', port: 5227, strictPort: true },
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

    const TRIP_ID='synth-card-backs';
    const DB_NAME=`ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const date='2026-12-01';
    const common={dayId:'day_'+date,date,data:date,timeStatus:'confermato',indirizzo:'Piazza sintetica',coordinate:{lat:41.9,lng:12.5},noteCopilota:'Nota privata originale',createdAt:1,updatedAt:2};
    const attachment={id:'mock-image',name:'foto-test.png',type:'image',purpose:'photo',dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLuoAAAAASUVORK5CYII=',size:68,createdAt:1};
    const tappa={...common,id:'test-tappa',titolo:'Tappa sintetica',sottocategoria:'Punto d’interesse',orario:'09:15',openingHours:{status:'manual',accessType:'outdoor'},linkedDocumentId:'private-synthetic-doc',bookingCode:'SYNTH-01'};
    const spot={...common,id:'test-spot',titolo:'Spot sintetico',sottocategoria:'Sosta fotografica',orario:'10:15',photoSubject:'Soggetto di prova',attachments:[attachment]};
    const restaurant={...common,id:'test-restaurant',nome:'Ristorante sintetico',sottocategoria:'Pranzo',orario:'13:15',budget:'24 EUR',depositPaid:'12 EUR',originalCurrency:'NZD',originalCost:42,attachments:[attachment],telefono:'+3906123',linkPrenotazione:'https://example.com/menu'};
    const shopping={...common,id:'test-shopping',nome:'Shopping sintetico',sottocategoria:'Shopping',orario:'14:15',scopo:'Lista sintetica',budget:'50 EUR',link:'https://example.com/negozio'};
    const FIXTURES={giorni:[{id:'day_'+date,date,title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[],tappe:[tappa,spot],ristoranti:[restaurant],shopping:[shopping],alloggi:[],trasporti:[]};
    const ctx = await browser.newContext({ viewport: { width: Number(process.env.CARD_TEST_WIDTH || 393), height: 852 }, serviceWorkers: 'block' });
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
      localStorage.setItem('roadbook_trip_config', JSON.stringify({ id: tripId, title: 'Test schede viaggio', startDate: '2026-12-01', endDate: '2026-12-10' }));
      localStorage.setItem('houni_verified_trip_auth', JSON.stringify({ tripId, role: 'owner', verifiedAt: Date.now() }));
    }, { tripId: TRIP_ID });

    const page = await ctx.newPage();
    // Keep OggiView aligned with the synthetic itinerary regardless of CI execution date.
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    page.setDefaultTimeout(8000);
    await page.goto('http://127.0.0.1:5227/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await page.goto('http://127.0.0.1:5227/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);



    for(const [fixture,storeName,rootId,primaryIds,notesId,check] of [
      [tappa,'tappe','tappa-back-layout',['tappa-schedule','tappa-location'],'tappa-notes', saved=>{
        assert.deepEqual(saved.openingHours,tappa.openingHours);
        assert.equal(saved.indirizzo,tappa.indirizzo);
        assert.equal(saved.sottocategoria,tappa.sottocategoria);
        assert.equal(saved.linkedDocumentId,tappa.linkedDocumentId);
        assert.equal(saved.bookingCode,tappa.bookingCode);
      }],
      [spot,'tappe','spot-back-layout',['tappa-schedule','tappa-location','spot-photo-details'],'tappa-notes', saved=>{
        assert.equal(saved.sottocategoria,'Spot fotografico'); // Existing alias normalization.
        assert.equal(saved.photoSubject,spot.photoSubject);
        assert.deepEqual(saved.attachments,spot.attachments);
      }],
      [restaurant,'ristoranti','ristorante-back-layout',['restaurant-booking-section','restaurant-location-section','restaurant-economic-section'],'restaurant-notes-section', saved=>{
        assert.equal(saved.telefono,restaurant.telefono);
        assert.equal(saved.linkPrenotazione,restaurant.linkPrenotazione);
        assert.equal(saved.depositPaid,restaurant.depositPaid);
        assert.equal(saved.originalCurrency,restaurant.originalCurrency);
        assert.equal(saved.originalCost,restaurant.originalCost);
        assert.deepEqual(saved.attachments,restaurant.attachments);
      }],
      [shopping,'shopping','shopping-back-layout',['shopping-purpose-section','shopping-visit-section'],'shopping-notes-section', saved=>{
        assert.equal(saved.scopo,shopping.scopo);
        assert.equal(saved.link,shopping.link);
        assert.match(String(saved.budget),/50/);
      }],
    ]) {
      const title=fixture.titolo||fixture.nome;
      await page.locator('h3:visible').filter({hasText:title}).first().click();
      const form=page.getByTestId(rootId);
      await form.waitFor({state:'visible'});
      if (rootId === 'tappa-back-layout') {
        assert.equal(await form.getByRole('combobox',{name:'Categoria tappa'}).inputValue(),fixture.sottocategoria);
      }
      for(const id of primaryIds) assert.equal(await form.getByTestId(id).isVisible(),true,id);
      const overflow=await form.evaluate(el=>el.scrollWidth-el.clientWidth);
      assert.ok(overflow<=1,'horizontal overflow '+title+': '+overflow);
      const notes=form.getByTestId(notesId);
      assert.equal(await notes.getAttribute('open'),null);
      await notes.locator('summary').click();
      const note=notes.getByRole('textbox',{name:'Note Copilota'});
      await note.fill('Nota aggiornata '+rootId);
      await notes.locator('summary').click();
      await notes.locator('summary').click();
      assert.equal(await note.inputValue(),'Nota aggiornata '+rootId);
      await notes.locator('summary').click();
      await form.getByTestId('itinerary-form-save').click();
      await form.waitFor({state:'hidden',timeout:20000});
      const saved=await readCardFromDb(page,DB_NAME,storeName,fixture.id);
      assert.equal(saved.noteCopilota,'Nota aggiornata '+rootId);
      assert.equal(saved.id,fixture.id);
      check(saved);
      console.log('PASS '+rootId+' (mobile, offline fixtures and draft retention)');
    }
  }finally{if(browser)await browser.close();await server.close();}
}
run().catch(err=>{console.error(err);process.exit(1)});
