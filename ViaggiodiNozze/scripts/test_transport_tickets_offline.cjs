const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');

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

const { jsPDF } = require('jspdf');

async function run() {
  const prefix='/honeymoon-roadbook/';
  const dist=path.resolve(projectRoot,'dist');
  const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml','.jpeg':'image/jpeg','.jpg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon'};
  const server=createServer(async (req,res)=>{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    if(pathname===prefix+'test-bootstrap'){ res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Fixture</title>'); return; }
    if(!pathname.startsWith(prefix)){res.writeHead(404).end();return;}
    const file=path.resolve(dist,pathname.slice(prefix.length)||'index.html');
    if(!file.startsWith(dist+path.sep)){res.writeHead(404).end();return;}
    try {const bytes=await fs.readFile(file);res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'}).end(bytes);}
    catch {res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = process.env.HOUNIGO_TEST_WEBKIT_PATH ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}) : await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
    const origin='http://127.0.0.1:'+server.address().port;
    const base=origin+prefix;
    const date='2026-12-06';

    const doc=new jsPDF();
    doc.text('SYNTHETIC FERRY TICKET',20,30);
    doc.addPage();
    doc.text('SYNTHETIC EMBARKATION DETAILS',20,30);
    const pdf='data:application/pdf;base64,'+Buffer.from(doc.output('arraybuffer')).toString('base64');
    const transport={
      id:'test-ferry',type:'traghetto',carrier:'Traghetto sintetico',date, data:date,dayId:'day_'+date,
      departureLocation:'Porto A',arrivalLocation:'Porto B',departureTime:'13:30',arrivalTime:'17:00',
      ticketUrl:'https://example.test/ticket-online',bookingCode:'SYNTH-PNR',status:'prenotato',createdAt:1,updatedAt:1,
      attachments:[
        {id:'test-real-pdf',name:'Biglietto fittizio.pdf',type:'pdf',purpose:'document',size:pdf.length,createdAt:date,dataUrl:pdf},
        {id:'test-no-bytes',name:'Riferimento senza file.pdf',type:'pdf',purpose:'document',size:250,createdAt:date,dataUrl:''}
      ],
    };
    const rental = { id:'test-rental',type:'auto',carrier:'Noleggio sintetico — Camper 2 posti (modello di prova)', date:'2026-12-05',data:'2026-12-05',dayId:'day_2026-12-05',departureLocation:'Deposito A indirizzo storico molto lungo e non prioritario',dropoffLocation:'Deposito B — Via Test 123',dropoffDate:date,dropoffTime:'08:15',checkInDone:true,dropoffDone:false,checkinCutoff:'Istruzioni lunghe di riconsegna: verificare accesso al deposito e condizioni prima di partire.',ticketUrl:'data:application/pdf;base64,JVBERg==',attachments:[{id:'empty-voucher',name:'Voucher mancante.pdf',type:'pdf',size:200,createdAt:date,dataUrl:'placeholder'}],status:'prenotato',createdAt:1,updatedAt:1 };
    const linkOnly = {id:'test-online',type:'taxi',carrier:'Taxi sintetico link',date,data:date,dayId:'day_'+date,departureTime:'08:35',departureLocation:'Deposito B',arrivalLocation:'Aeroporto',ticketUrl:'https://example.test/receipt-only',status:'prenotato',createdAt:1,updatedAt:1};
    const transfer={id:'test-transfer-design',type:'transfer',carrier:'Rientro notturno dopo la festa (a piedi oppure navetta locale)',date,data:date,dayId:'day_'+date,departureTime:'01:15',arrivalTime:'01:30',departureLocation:'Spiaggia centrale (zona evento e punto di incontro)',arrivalLocation:'Hotel sintetico (quartiere costiero, ingresso principale)',timeStatus:'indicativo',status:'prenotato',createdAt:1,updatedAt:1};
    const fixtures={giorni:[{id:'day_'+date,date,title:'Giorno fittizio',location:'Porto A',createdAt:1,updatedAt:1}],trasporti:[transport,rental,linkOnly,transfer],attivita:[],tappe:[],ristoranti:[],shopping:[],alloggi:[],documenti:[{id:'doc-fake',category:'altro',title:'Documento sintetico',attachments:[{id:'doc-fake-pdf',name:'Voucher fittizio.pdf',type:'pdf',purpose:'document',size:pdf.length,createdAt:date,dataUrl:pdf}],updatedAt:date}]};
    // CI's production bundle has no Firebase credentials. A local-only demo is
    // the legitimate offline editor in this isolated browser, not a forged
    // owner record for a shared trip. Test both authorized and denied paths.
    async function openFixture(ID, legacyUnboundRole=false) {
      const context=await browser.newContext({viewport:{width:393,height:852},serviceWorkers:'allow'});
      // A test-only fixed Date works on WebKit's headless port as well as Chromium.
      // No app clock or service-worker code is changed.
      await context.addInitScript(({fixed})=>{
        const RealDate=Date; const timestamp=RealDate.parse(fixed);
        window.Date=new Proxy(RealDate,{
          construct(target,args){return new target(...(args.length?args:[timestamp]));},
          apply(){return new RealDate(timestamp).toString();},
          get(target,property){return property==='now'?()=>timestamp:Reflect.get(target,property);}
        });
      },{fixed:date+'T09:00:00Z'});
    await context.addInitScript(({tripId,legacyUnboundRole})=>{
      sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
      localStorage.setItem('houni_authenticated','true');
      localStorage.setItem('houni_trip_id',tripId);
      localStorage.setItem('houni_device_role','guida');
      localStorage.setItem('houni_onboarding_completed_v1','true');
      localStorage.setItem('walkthrough_seen','true');
      localStorage.setItem('ios_install_prompt_dismissed_v1','true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
      localStorage.setItem('roadbook_trip_config',JSON.stringify({id:tripId,title:'Collaudo offline',startDate:'2026-12-05',endDate:'2026-12-08'}));
      if (legacyUnboundRole) {
        localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId,role:'owner',verifiedAt:Date.now()}));
        window.privateTripReads=0;
        for(const method of ['get','getAll']){
          const original=IDBObjectStore.prototype[method];
          IDBObjectStore.prototype[method]=function(...args){
            if(this.name!=='settings'&&this.transaction.db.name.endsWith(encodeURIComponent(tripId))) window.privateTripReads++;
            return original.apply(this,args);
          };
        }
      }
    },{tripId:ID,legacyUnboundRole});
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
    const install=await context.newPage();
    install.setDefaultTimeout(16000);
    await install.goto(base+'test-bootstrap');
    await seedIndexedDB(install,'ViaggiodiNozzeDB_'+encodeURIComponent(ID),fixtures);
    install.on('pageerror', error => console.error('app:',error.message));
    await install.goto(base);
    // This simulates the installed PWA. Use the actual emitted service worker
    // and wait for it to populate its production precache before disconnecting.
    await install.evaluate(async () => {
      await navigator.serviceWorker.register('./sw.js');
    });
    try {
      await install.waitForFunction(()=>navigator.serviceWorker.controller!==null, null, {timeout:16000});
    } catch (error) {
      console.error(await install.evaluate(async ()=>({body:document.body.innerText.slice(0,400),registrations:(await navigator.serviceWorker.getRegistrations()).map(reg=>({scope:reg.scope,active:reg.active?.state,installing:reg.installing?.state})),caches: await caches.keys()})));
      throw error;
    }
    const before = await install.evaluate(async ()=>(await caches.keys()).length);
    assert.ok(before>0,'precache installed before going offline');
    await install.close();

    const page=await context.newPage();
    page.setDefaultTimeout(16000);
    await context.setOffline(true);
    await page.goto(base);
    assert.equal(await page.evaluate(()=>navigator.onLine),false,'new page is offline');
      return {context,page};
    }
    const {context,page}=await openFixture('local_synth-offline-ferry');
    const transferCard=page.locator('[data-transport-type="transfer"]').filter({hasText:'Rientro notturno'});
    await transferCard.waitFor();
    const atmosphere=transferCard.locator('[data-card-atmosphere]');
    assert.equal(await atmosphere.getAttribute('data-card-atmosphere'),'illustration');
    assert.equal(await atmosphere.locator('img').count(),0,'never put a voucher or private photo behind a transport');
    assert.match(await atmosphere.evaluate(e=>getComputedStyle(e).backgroundImage),/transport-atmosphere|data:image/);
    assert.equal(await transferCard.getByTestId('confirm-card-time').innerText(),'Da confermare');
    assert.match(await transferCard.getByTestId('confirm-card-time').getAttribute('aria-label'),/01:15.*01:30/);
    assert.equal(await transferCard.locator('.transport-front-time').count(),2);
    const geometry=await transferCard.evaluate(card=>{
      const checks=[],route=card.querySelector('.transport-front-route'),times=route.querySelectorAll('.transport-front-time'),prior=card.style.width;
      try{for(const width of [280,300,340]) {card.style.width=width+'px';const b=card.getBoundingClientRect();
        checks.push(route.scrollWidth<=route.clientWidth+1&&Math.abs(times[0].getBoundingClientRect().top-times[1].getBoundingClientRect().top)<2&&[...route.querySelectorAll('.transport-front-endpoint,.transport-front-place')].every(n=>n.getBoundingClientRect().right<=b.right+1&&n.scrollWidth<=n.clientWidth+1));}
      }finally{card.style.width=prior;}
      return checks;
    });
    assert.ok(geometry.every(Boolean),'no clipping or misaligned times with long endpoints');
    if(process.env.HOUNIGO_TRANSFER_SCREENSHOT)await transferCard.screenshot({path:process.env.HOUNIGO_TRANSFER_SCREENSHOT});
    console.log('PASS transfer: local illustration, status-only header with full accessible time, aligned endpoints at 280/300/340px');
    const rentalCard=page.locator('[data-transport-type="auto"]').filter({hasText:'Noleggio sintetico'});
    await rentalCard.waitFor();
    if (process.env.HOUNIGO_RENTAL_SCREENSHOT) await rentalCard.screenshot({path:process.env.HOUNIGO_RENTAL_SCREENSHOT});
    const missingTicket=rentalCard.getByRole('button',{name:'Voucher',exact:true});
    assert.equal(await missingTicket.getAttribute('data-ticket-state'),'missing','nonempty placeholder and incomplete PDF are not tickets');
    assert.equal(await rentalCard.locator('.hounigo-ds-action-btn-highlight').count(),0,'missing voucher has no green highlight');
    assert.equal(await rentalCard.getByTestId('rental-primary-location').textContent(),'Deposito B — Via Test 123');
    assert.equal(await rentalCard.getByTestId('rental-operational-note').isVisible(),false,'long note is collapsed by default');
    assert.equal(await rentalCard.getByRole('button',{name:'Informazioni bagagli'}).count(),0,'no empty bag action on rental');
    assert.ok(!(await rentalCard.innerText()).includes('IMBARCO ENTRO'),'rentals never say boarding');
    assert.ok((await rentalCard.innerText()).includes('Da riconsegnare'),'dropoff stays independent from pickup');
    await rentalCard.getByTestId('rental-details-toggle').click();
    assert.equal(await rentalCard.getByTestId('rental-operational-note').isVisible(),true);
    assert.equal(await rentalCard.getByText('Deposito A indirizzo storico molto lungo e non prioritario',{exact:false}).isVisible(),true);
    await rentalCard.getByTestId('rental-details-toggle').click();
    await missingTicket.click();
    assert.equal(await page.getByTestId('transport-empty-tickets').isVisible(),true);
    await page.getByRole('button',{name:'Chiudi',exact:true}).last().click();
    const linkCard=page.locator('[data-transport-type="taxi"]').filter({hasText:'Taxi sintetico link'});
    assert.equal(await linkCard.getByRole('button',{name:'Ricevuta',exact:true}).getAttribute('data-ticket-state'),'online');
    assert.equal(await linkCard.locator('.hounigo-ds-action-btn-highlight').count(),0);
    const ferryTicket=page.getByRole('button',{name:'Biglietto / QR',exact:true});
    assert.equal(await ferryTicket.getAttribute('data-ticket-state'),'offline');
    console.log('PASS ticket states missing/online/offline, compact rental and expandable original instructions.');
    await ferryTicket.click();
    assert.equal(await page.getByRole('button',{name:'Codice PNR',exact:true}).count(),0,'No copy shortcut on the mobile front');
    await page.getByRole('button',{name:'Copia codice prenotazione',exact:true}).waitFor();
    await page.getByText('SYNTH-PNR',{exact:true}).waitFor();
    assert.equal(await page.getByTestId('transport-offline-ticket-count').textContent(),'1 file salvato offline');
    assert.equal(await page.getByText('Riferimento senza file.pdf',{exact:true}).isVisible(),true);
    assert.equal(await page.getByText('Non salvato qui',{exact:true}).isVisible(),true);
    assert.equal(await page.getByText('Richiede Internet: ora sei offline.',{exact:true}).isVisible(),true);
    assert.equal(await page.getByRole('link',{name:'Biglietto sul sito del fornitore'}).count(),0);
    await page.getByText('Biglietto fittizio.pdf',{exact:true}).click();
    await page.locator('[data-testid="offline-pdf-canvas"][data-rendered-page="1"]').waitFor();
    assert.ok(await page.getByTestId('offline-pdf-canvas').evaluate(canvas=>canvas.width>300));
    await page.getByRole('button',{name:'Pagina successiva',exact:true}).click();
    await page.locator('[data-testid="offline-pdf-canvas"][data-rendered-page="2"]').waitFor();
    assert.equal(await page.getByRole('link',{name:'Scarica',exact:true}).getAttribute('download'),'Biglietto fittizio.pdf');
    await page.getByRole('button',{name:'Chiudi',exact:true}).last().click();
    await page.getByTestId('offline-pdf-canvas').waitFor({state:'hidden'});
    const ticketModalTitle = page.getByText('Biglietti, Pass & QR Code',{exact:true});
    if (await ticketModalTitle.isVisible()) await page.getByRole('button',{name:'Chiudi',exact:true}).last().click();
    await page.getByRole('button',{name:'Altro',exact:true}).click();
    await page.getByText('Documenti & Drive',{exact:true}).click();
    await page.getByText('Voucher fittizio.pdf',{exact:true}).click();
    await page.locator('[data-testid="offline-pdf-canvas"][data-rendered-page="1"]').waitFor();
    console.log('PASS ferry and Documents PDFs rendered after offline PWA restart; links and missing bytes clearly marked.');
    await context.close();

    const denied=await openFixture('synthetic-unverified-ferry',true);
    await denied.page.getByTestId('private-workspace-locked').waitFor();
    assert.equal(await denied.page.getByText('Traghetto sintetico',{exact:true}).count(),0,'Private itinerary must not mount for an unverified shared session');
    assert.equal(await denied.page.getByText('Collaudo offline',{exact:true}).count(),0,'Do not show private trip title before recovery');
    assert.equal(await denied.page.getByRole('button',{name:'Biglietto / QR',exact:true}).count(),0,'An unbound owner record must not expose ticket entry or stored PDF');
    assert.equal(await denied.page.getByText('SYNTH-PNR',{exact:true}).count(),0);
    assert.equal(await denied.page.getByText('Biglietto fittizio.pdf',{exact:true}).count(),0);
    assert.equal(await denied.page.evaluate(()=>window.privateTripReads),0,'Unauthorized startup must not read cached private operational stores');
    await denied.context.close();
    console.log('PASS unverified shared trip with cached private tickets cannot expose PNR or attachments offline.');
  } finally { if(browser) await browser.close(); await new Promise(resolve=>server.close(resolve)); }
}

run().catch(error=>{console.error(error);process.exit(1)});
