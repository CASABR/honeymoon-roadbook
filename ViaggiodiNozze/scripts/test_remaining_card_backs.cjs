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
    const spot={...common,timeStatus:'indicativo',id:'test-spot',titolo:'Spot sintetico',sottocategoria:'Sosta fotografica',orario:'10:15',photoSubject:'Soggetto di prova',attachments:[attachment]};
    const restaurant={...common,id:'test-restaurant',nome:'Ristorante sintetico',sottocategoria:'Pranzo',orario:'13:15',budget:'24 EUR',depositPaid:'12 EUR',originalCurrency:'NZD',originalCost:42,attachments:[attachment],telefono:'+3906123',linkPrenotazione:'https://example.com/menu'};
    const street={...restaurant,id:'test-street',nome:'Street Food sintetico',sottocategoria:'Street Food',orario:'12:15',timeStatus:'indicativo'};
    const shopping={...common,id:'test-shopping',nome:'Shopping sintetico',sottocategoria:'Shopping',orario:'14:15',scopo:'Lista sintetica',budget:'50 EUR',link:'https://example.com/negozio'};
    const fuel={...shopping,id:'test-fuel',nome:'Distributore sintetico',sottocategoria:'Carburante',scopo:'Rifornimento sintetico',orario:'14:45',link:'https://example.com/distributore',attachments:[attachment]};
    const legacySpot={...common,id:'legacy-test-spot',title:'Punto foto storico sintetico',sottocategoria:'Sosta fotografica',category:'natura',status:'gratuito',cost:'Gratuito',time:'16:30',location:'Piazza sintetica',notes:'Nota dello Spot storico',attachments:[attachment],linkedDocumentId:'synthetic-linked-photo-document',lightWindow:'tramonto',photoSubject:'Inquadratura storica'};
    const freeWalk={...common,id:'test-walk',title:'Sentiero sintetico',sottocategoria:'Trekking',category:'natura',status:'gratuito',cost:'Gratuito',time:'17:35',location:'Sentiero sintetico'};
    const standaloneSpese=[
      {id:'dated-fuel-expense',title:'Rifornimento pagato test',amount:12.02,status:'saldato',category:'trasporti',subcategory:'carburante',date:'2026-12-03'},
      {id:'dated-grocery-expense',title:'Spesa di ieri test',amount:30,status:'saldato',category:'shopping',date:'2026-12-02'},
      {id:'unpaid-test-expense',title:'Spesa non pagata test',amount:90,status:'da_saldare',category:'altro',date:'2026-12-03'}
    ];
    const undatedPayment={...common,id:'paid-booking-no-payment-day',title:'Prenotazione pagata test',date:'2026-12-05',dayId:'day_2026-12-05',category:'natura',status:'prenotato',paymentStatus:'saldato',cost:'24 EUR'};
    const grocery={...shopping,id:'legacy-grocery',nome:'Provviste storiche',sottocategoria:' Cambusa ',orario:'18:05',budget:'17 EUR'};
    const groceryNew={...shopping,id:'current-grocery',nome:'Supermercato di prova',sottocategoria:'Alimentari',orario:'18:20',budget:'8 EUR'};
    const FIXTURES={giorni:[{id:'day_'+date,date,title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[legacySpot,freeWalk,undatedPayment],spese:standaloneSpese,tappe:[tappa,spot],ristoranti:[restaurant,street],shopping:[shopping,fuel,grocery,groceryNew],alloggi:[],trasporti:[]};
    const ctx = await browser.newContext({ viewport: { width: Number(process.env.CARD_TEST_WIDTH || 393), height: 852 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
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



    let shoppingBackHeight=0;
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
      if (rootId === 'shopping-back-layout') shoppingBackHeight=await form.evaluate(el=>el.scrollHeight);
      if (rootId === 'spot-back-layout') {
        const photos=form.getByTestId('spot-attachments');
        const summary=photos.locator('summary');
        const chooser=photos.locator('input[type=file]');
        const collapsed=await photos.boundingBox();
        assert.equal(await photos.getAttribute('open'),null);
        assert.ok(collapsed && collapsed.height<=58,'sezione foto chiusa in una sola riga');
        assert.equal(await form.getByLabel(/Fascia di luce consigliata/).isVisible(),true);
        assert.equal(await photos.getByAltText(attachment.name).isVisible(),false);
        assert.match(await summary.innerText(),/Aggiungi foto.*1 foto/s);
        await summary.click();
        await photos.getByAltText(attachment.name).waitFor();
        assert.equal(await chooser.getAttribute('multiple'),'');
        const buffer=Buffer.from(attachment.dataUrl.split(',')[1],'base64');
        // Slow the browser's storage check so we can close the panel mid-processing.
        await page.evaluate(()=>{
          const estimate=navigator.storage.estimate.bind(navigator.storage);
          let release;
          const ready=new Promise(resolve=>{release=resolve;});
          navigator.storage.estimate=async()=>{await ready;return estimate();};
          window.releaseSpotPhotoCheck=()=>{navigator.storage.estimate=estimate;release();};
        });
        await chooser.setInputFiles(['foto-nuova-a.png','foto-nuova-b.png'].map(name=>({name,mimeType:'image/png',buffer})));
        await photos.getByRole('status').waitFor();
        await summary.click();
        assert.equal(await photos.getAttribute('open'),null);
        assert.equal(await form.getByTestId('itinerary-form-save').isDisabled(),true);
        assert.match(await summary.innerText(),/Preparazione/);
        await page.evaluate(()=>window.releaseSpotPhotoCheck());
        await summary.getByText('3 foto',{exact:true}).waitFor();
        assert.equal(await photos.getByAltText('foto-nuova-a.png').isVisible(),false);
        assert.equal(await form.getByTestId('itinerary-form-save').isEnabled(),true);
        await summary.click();
        await photos.getByAltText('foto-nuova-a.png').waitFor();
        await photos.getByRole('button',{name:'Rimuovi foto-nuova-a.png',exact:true}).click();
        assert.match(await summary.innerText(),/2 foto/);
        await photos.getByRole('button',{name:'Rimuovi foto-nuova-b.png',exact:true}).click();
        await photos.getByAltText(attachment.name).waitFor();
        await summary.click();
        assert.match(await summary.innerText(),/1 foto/);
        console.log('PASS retro Spot: luce visibile, allegati in una riga, multi-selezione e rimozione singola');
      }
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
    await page.locator('h3:visible').filter({hasText:street.nome}).first().click();
    const food=page.getByTestId('ristorante-back-layout');
    const foodPlan=food.getByTestId('restaurant-booking-section');
    const foodMoney=food.getByTestId('restaurant-economic-section');
    const foodDetails=food.getByTestId('restaurant-cost-details');
    const foodContacts=food.getByTestId('restaurant-contacts-section');
    await food.getByText('Sosta Street Food',{exact:true}).waitFor();
    assert.equal(await food.getByLabel('Giorno Street Food').inputValue(),date);
    assert.equal(await food.getByLabel('Orario Street Food').inputValue(),'12:15');
    assert.equal(await foodPlan.getByTestId('restaurant-location-section').isVisible(),true);
    assert.equal(await foodMoney.getByLabel('Quanto hai pagato').isVisible(),true);
    assert.equal(await foodDetails.getAttribute('open'),null);
    assert.equal(await foodContacts.getAttribute('open'),null);
    assert.equal(await food.getByText('Data Prenotazione *',{exact:true}).count(),0);
    assert.equal(await foodMoney.getByLabel('Costo totale / previsto (facoltativo)').isVisible(),false);
    const compactHeight=await food.evaluate(el=>el.scrollHeight);
    await food.getByRole('button',{name:'Pranzo',exact:true}).click();
    assert.equal(await food.getByText('Data Prenotazione *',{exact:true}).isVisible(),true);
    assert.equal(await foodMoney.getByLabel('Costo totale / previsto (facoltativo)').isVisible(),false);
    assert.ok(await food.evaluate(el=>el.scrollHeight)>compactHeight,'retro Street Food più corto del retro Pranzo');
    await food.getByRole('button',{name:'Street Food',exact:true}).click();
    await foodContacts.locator('summary').click();
    assert.equal(await foodContacts.locator('input[type=tel]').inputValue(),street.telefono);
    assert.equal(await foodContacts.locator('input[type=url]').inputValue(),street.linkPrenotazione);
    await foodContacts.locator('summary').click();
    await foodDetails.locator('summary').click();
    assert.equal(await foodMoney.getByLabel('Costo totale / previsto (facoltativo)').isVisible(),true);
    await foodDetails.locator('summary').click();
    assert.ok(await food.evaluate(el=>el.scrollWidth-el.clientWidth)<=1,'Street Food senza overflow orizzontale');
    await food.getByTestId('itinerary-form-save').click();
    await food.waitFor({state:'hidden',timeout:20000});
    const savedStreet=await readCardFromDb(page,DB_NAME,'ristoranti',street.id);
    for(const name of ['data','orario','timeStatus','indirizzo','sottocategoria','telefono','linkPrenotazione','budget','depositPaid','originalCurrency','originalCost','attachments']){
      assert.deepEqual(savedStreet[name],street[name],`Street Food: ${name} preservato`);
    }
    console.log('PASS Street Food: luogo/orario/spesa, dettagli chiusi e dati conservati');
    await page.locator('h3:visible').filter({hasText:fuel.nome}).first().click();
    const fuelForm=page.getByTestId('shopping-back-layout');
    const fuelMain=fuelForm.getByTestId('shopping-purpose-section');
    const fuelSchedule=fuelForm.getByTestId('shopping-visit-section');
    const fuelDetails=fuelForm.getByTestId('shopping-notes-section');
    await fuelMain.getByText('Rifornimento',{exact:true}).waitFor();
    assert.equal(await fuelMain.getByPlaceholder('es. Distributore sulla statale').inputValue(),fuel.nome);
    assert.equal(await fuelMain.getByPlaceholder('es. The Rocks, Sydney o link Google Maps').inputValue(),fuel.indirizzo);
    assert.match(await fuelMain.getByLabel('Costo previsto',{exact:true}).inputValue(),/50/);
    assert.equal(await fuelSchedule.getAttribute('open'),null);
    assert.equal(await fuelDetails.getAttribute('open'),null);
    assert.equal(await fuelForm.getByTestId('shopping-finance-section').count(),0);
    assert.ok(await fuelForm.evaluate(el=>el.scrollHeight)<shoppingBackHeight,'retro Carburante più corto del retro Shopping');
    assert.equal(await fuelDetails.locator('input[type=url]').isVisible(),false);
    await fuelSchedule.locator('summary').click();
    assert.equal(await fuelSchedule.getByLabel('Giorno del rifornimento').inputValue(),date);
    assert.equal(await fuelSchedule.getByLabel('Orario del rifornimento').inputValue(),fuel.orario);
    await fuelSchedule.locator('summary').click();
    await fuelDetails.locator('summary').click();
    assert.equal(await fuelDetails.locator('input[type=url]').inputValue(),fuel.link);
    assert.equal(await fuelDetails.getByPlaceholder('es. Souvenir, Rifornimento, Spesa...').inputValue(),fuel.scopo);
    await fuelDetails.locator('summary').click();
    assert.ok(await fuelForm.evaluate(el=>el.scrollWidth-el.clientWidth)<=1,'Carburante senza overflow orizzontale');
    await fuelForm.getByTestId('itinerary-form-save').click();
    await fuelForm.waitFor({state:'hidden',timeout:20000});
    const savedFuel=await readCardFromDb(page,DB_NAME,'shopping',fuel.id);
    for(const name of ['nome','data','orario','timeStatus','indirizzo','sottocategoria','link','scopo','attachments','noteCopilota']){
      assert.deepEqual(savedFuel[name],fuel[name],`Carburante: ${name} preservato`);
    }
    assert.match(String(savedFuel.budget),/50/);
    console.log('PASS Carburante: distributore e costo in vista, dettagli chiusi e dati conservati');
    const card = page.locator('.hounigo-ds-cat-tappa').filter({ has: page.getByRole('heading', { name: spot.titolo }) });
    const badge = card.getByTestId('confirm-card-time');
    const before = await readCardFromDb(page, DB_NAME, 'tappe', spot.id);
    // Actual touch events: a long hold with a later release must not also confirm the time.
    await badge.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    const box = await badge.boundingBox();
    assert.ok(box);
    const cdp = await ctx.newCDPSession(page);
    const touchPoint = { x: Math.round(box.x + box.width/2), y: Math.round(box.y + box.height/2) };
    await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[touchPoint] });
    const dialog = page.getByRole('dialog',{ name:'Cambia orario' });
    await dialog.waitFor();
    await page.waitForTimeout(1100);
    await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    assert.equal((await readCardFromDb(page, DB_NAME, 'tappe', spot.id)).timeStatus, 'indicativo');
    const input = dialog.getByLabel('Orario previsto');
    assert.equal(await input.inputValue(), '10:15');
    await input.fill('15:40');
    await dialog.getByRole('button',{name:'Annulla'}).click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await readCardFromDb(page, DB_NAME, 'tappe', spot.id), before);
    await badge.press('Shift+Enter');
    await input.fill('11:40');
    await ctx.setOffline(true);
    await dialog.getByRole('button',{name:'Salva orario'}).click();
    await dialog.waitFor({state:'hidden'});
    await badge.filter({hasText:'11:40'}).waitFor();
    const after = await readCardFromDb(page, DB_NAME, 'tappe', spot.id);
    const {orario,time,timeStatus,updatedAt,baseUpdatedAt,...unchanged} = after;
    assert.equal(orario,'11:40');
    assert.equal(time,'11:40');
    assert.equal(timeStatus,'indicativo');
    assert.ok(updatedAt>before.updatedAt);
    assert.equal(baseUpdatedAt,before.updatedAt);
    const original=Object.fromEntries(Object.entries(before).filter(([key])=>!['orario','time','timeStatus','updatedAt','baseUpdatedAt'].includes(key)));
    assert.deepEqual(unchanged,original);
    // A competing edit published while the picker was open must not get overwritten.
    await badge.press('Shift+Enter');
    await input.fill('13:00');
    await page.evaluate(async ({name,id})=>new Promise((resolve,reject)=>{
      const req=indexedDB.open(name,8);
      req.onsuccess=()=>{
        const db=req.result;
        const tx=db.transaction('tappe','readwrite');
        tx.oncomplete=()=>{db.close();resolve();};
        tx.onerror=()=>reject(tx.error);
        const store=tx.objectStore('tappe');
        const read=store.get(id);
        read.onsuccess=()=>store.put({...read.result,orario:'11:41',time:'11:41',updatedAt:read.result.updatedAt+1});
      };
      req.onerror=()=>reject(req.error);
    }),{name:DB_NAME,id:spot.id});
    await dialog.getByRole('button',{name:'Salva orario'}).click();
    await dialog.getByRole('alert').filter({hasText:'cambiato'}).waitFor();
    assert.equal((await readCardFromDb(page, DB_NAME, 'tappe', spot.id)).orario,'11:41');
    await dialog.getByRole('button',{name:'Annulla'}).click();
    // Fresh read (following reload) then a normal touch still confirms rather than opening the editor.
    await ctx.setOffline(false);
    await page.reload({waitUntil:'domcontentloaded'});
    await badge.filter({hasText:'11:41'}).tap();
    await card.locator('[data-time-status="confermato"]').waitFor();
    assert.equal(await dialog.count(),0);
    assert.equal(await badge.getAttribute('aria-pressed'),'true');
    assert.match(await badge.innerText(),/^Ore 11:41$/);
    assert.match(await badge.getAttribute('class'),/hounigo-ds-time-stamp-confirmed/);
    const confirmedRecord=await readCardFromDb(page, DB_NAME, 'tappe', spot.id);
    await ctx.setOffline(true);
    await badge.tap();
    await badge.filter({hasText:'Da confermare'}).waitFor();
    assert.equal(await badge.getAttribute('aria-pressed'),'false');
    const indicativeRecord=await readCardFromDb(page, DB_NAME, 'tappe', spot.id);
    assert.equal(indicativeRecord.timeStatus,'indicativo');
    for(const key of ['orario','data','noteCopilota','attachments']) {
      assert.deepEqual(indicativeRecord[key],confirmedRecord[key],`Conferma reversibile: ${key} preservato`);
    }
    assert.equal(await dialog.count(),0);
    console.log('PASS orario reversibile: semplice ora rossa da confermato; secondo tap offline senza perdere dati');
    console.log('PASS cambio orario: pressione lunga, annulla, solo ora offline, conflitto e tap di conferma');

    const categories=page.locator('.app-bottom-nav').getByRole('button',{name:'Aggiungi',exact:true});
    await categories.click();
    await page.getByRole('button',{name:'Tappe',exact:true}).click();
    const spotHeading=page.getByRole('heading',{name:legacySpot.title,exact:true});
    await spotHeading.waitFor();
    assert.equal(await spotHeading.count(),1,'only one legacy spot shown');
    assert.equal(await page.getByRole('heading',{name:freeWalk.title,exact:true}).count(),0);
    await spotHeading.click();
    const legacyForm=page.getByTestId('spot-back-layout');
    await legacyForm.waitFor();
    assert.equal(await legacyForm.getByLabel(/Fascia di luce consigliata/).inputValue(),'tramonto');
    const legacyPhotos=legacyForm.getByTestId('spot-attachments');
    await legacyPhotos.locator('summary').click();
    assert.equal(await legacyPhotos.getByAltText(attachment.name).isVisible(),true);
    const notes=legacyForm.getByTestId('tappa-notes');
    await notes.locator('summary').click();
    await notes.getByRole('textbox',{name:'Note Copilota'}).fill('Nota ritoccata da Tappe');
    await legacyForm.getByTestId('itinerary-form-save').click();
    await legacyForm.waitFor({state:'hidden',timeout:20000});
    const afterLegacy=await readCardFromDb(page,DB_NAME,'attivita',legacySpot.id);
    assert.equal(afterLegacy.id,legacySpot.id);
    assert.equal(afterLegacy.noteCopilota,'Nota ritoccata da Tappe');
    assert.equal(afterLegacy.notes,legacySpot.notes);
    assert.deepEqual(afterLegacy.attachments,legacySpot.attachments);
    assert.equal(afterLegacy.linkedDocumentId,legacySpot.linkedDocumentId);
    assert.equal(afterLegacy.photoSubject,legacySpot.photoSubject);
    assert.equal(await readCardFromDb(page,DB_NAME,'tappe',legacySpot.id),undefined);
    await categories.click();
    await page.getByRole('button',{name:'Attività',exact:true}).click();
    await page.getByRole('heading',{name:freeWalk.title,exact:true}).waitFor();
    assert.equal(await spotHeading.count(),0);
    console.log('PASS Spot storici: solo in Tappe, modifica sull’ID originale e allegati e documenti conservati');

    await ctx.setOffline(false); // Restore local dev server access for the lazily loaded Budget module.
    await page.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true}).click();
    await page.getByRole('button',{name:/Spese & Budget/}).click();
    await page.getByRole('button',{name:'Per giorno',exact:true}).click();
    const paidByDay=page.getByRole('region',{name:'Spese per giorno'});
    await paidByDay.waitFor();
    const cumulative=paidByDay.getByTestId('daily-paid-progress-amount');
    await cumulative.waitFor();
    assert.match(await cumulative.innerText(),/90,02/);
    assert.equal(await paidByDay.getByText('Rifornimento pagato test',{exact:true}).count(),1);
    assert.equal(await paidByDay.getByText('Spesa non pagata test',{exact:true}).count(),0);
    const bookingDay=paidByDay.locator('[data-paid-day="2026-12-05"]');
    assert.equal(await bookingDay.getByText('Prenotazione pagata test',{exact:true}).count(),1);
    assert.equal(await paidByDay.getByTestId('daily-paid-undated').getByText('Prenotazione pagata test',{exact:true}).count(),0);
    const restaurantDay=paidByDay.locator('[data-paid-day="2026-12-01"]');
    assert.equal(await restaurantDay.getByText('Ristorante sintetico',{exact:true}).count(),1);
    await page.getByRole('button',{name:'Riepilogo',exact:true}).click();
    await page.getByTestId('budget-summary').waitFor();
    assert.equal(await paidByDay.count(),0);
    console.log('PASS Budget per giorno: progressivo per giorno, spese delle card e riepilogo intatto');

    const manualFuel=page.locator('[data-expense-id="dated-fuel-expense"]');
    const shoppingFuel=page.locator('[data-expense-id="test-fuel"]');
    await manualFuel.waitFor();
    assert.equal(await manualFuel.count(),1,'manual fuel is counted just once');
    assert.equal(await manualFuel.getAttribute('data-expense-category'),'trasporti');
    assert.equal(await manualFuel.getAttribute('data-expense-source'),'manual');
    assert.match(await manualFuel.innerText(),/Carburante/);
    assert.equal(await shoppingFuel.getAttribute('data-expense-category'),'trasporti');
    assert.equal(await shoppingFuel.getAttribute('data-expense-source'),'shopping');
    const cardFuelBefore=await readCardFromDb(page,DB_NAME,'shopping',fuel.id);
    await manualFuel.getByRole('heading').click();
    const editChoice=manualFuel.getByRole('combobox',{name:'Categoria spesa'});
    assert.equal(await editChoice.inputValue(),'carburante');
    await editChoice.selectOption('shopping');
    await manualFuel.getByRole('button',{name:'Salva',exact:true}).click();
    await page.locator('[data-expense-id="dated-fuel-expense"][data-expense-category="shopping"]').waitFor();
    const editedManual=await readCardFromDb(page,DB_NAME,'spese','dated-fuel-expense');
    assert.equal(editedManual.category,'shopping');
    assert.equal(editedManual.subcategory,undefined);
    assert.equal(editedManual.date,'2026-12-03');
    assert.equal(editedManual.amount,12.02);
    assert.equal(await readCardFromDb(page,DB_NAME,'trasporti','dated-fuel-expense'),undefined);
    page.once('dialog', dialogue => dialogue.accept());
    await manualFuel.getByRole('button',{name:'Elimina Spesa'}).click();
    await manualFuel.waitFor({state:'hidden'});
    assert.equal(await readCardFromDb(page,DB_NAME,'spese','dated-fuel-expense'),undefined);
    assert.deepEqual(await readCardFromDb(page,DB_NAME,'shopping',fuel.id),cardFuelBefore);
    console.log('PASS spese manuali: Trasporti/Carburante, ricategorizzazione ed eliminazione nella sola origine corretta');

    await page.getByTestId('budget-category-shopping').click();
    const shoppingBudget=page.getByRole('dialog',{name:'Dettaglio Shopping'});
    await shoppingBudget.waitFor();
    const groceryGroup=shoppingBudget.getByText('🛒 Spesa alimentare',{exact:true}).first().locator('..').locator('..');
    assert.match(await groceryGroup.innerText(),/25,00/);
    assert.equal(await shoppingBudget.getByText(/cambusa/i).count(),0);
    for(const entry of [grocery,groceryNew]) {
      const row=shoppingBudget.locator(`[data-expense-id="${entry.id}"]`);
      assert.match(await row.innerText(),/Spesa alimentare/);
      const unchanged=await readCardFromDb(page,DB_NAME,'shopping',entry.id);
      assert.equal(unchanged.sottocategoria,entry.sottocategoria);
      assert.equal(unchanged.budget,entry.budget);
    }
    console.log('PASS Spesa alimentare: Cambusa e Alimentari insieme, subtotale e dati originali invariati');
  }finally{if(browser)await browser.close();await server.close();}
}
run().catch(err=>{console.error(err);process.exit(1)});
