const assert = require('node:assert/strict');
const path = require('node:path');
const { jsPDF } = require('jspdf');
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

async function readActivityFromDb(page, dbName, activityId, title) {
  return page.evaluate(
    ({ name, id, title }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['attivita'], 'readonly');
          const store = tx.objectStore('attivita');
          const getReq = id ? store.get(id) : store.getAll();
          getReq.onsuccess = () => {
            db.close();
            resolve(id ? getReq.result : getReq.result.find(item => item.title === title));
          };
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { name: dbName, id: activityId, title }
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
    server: { host: '127.0.0.1', port: 5219, strictPort: true },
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

    const TRIP_ID='synth-compact-activity';
    const DB_NAME=`ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const common={dayId:'day_2026-12-01',date:'2026-12-01',endDate:'2026-12-02',time:'09:00',orarioInizio:'09:00',orarioRitrovo:'08:30',timeStatus:'confermato',timeZone:'Europe/Rome',location:'Roma',address:'Roma',coordinate:{lat:41.9,lng:12.5},cost:'120 EUR',acconto:'40 EUR',depositPaid:'40 EUR',paymentStatus:'da_saldare',status:'non_bloccato',duration:'2h',noteCopilota:'Nota privata',notes:'Nota privata',mostraNoteInCard:true,completed:false,createdAt:1,updatedAt:2,legacyMetadata:{keep:'synthetic'},attachments:[{id:'synthetic-ticket',name:'test.pdf',type:'pdf',purpose:'document',dataUrl:'data:application/pdf;base64,JVBERi0xLjQK',size:9,createdAt:'2026-12-01T00:00:00Z'}]};
    const tour={...common,id:'synthetic-tour',title:'Tour sintetico',sottocategoria:'Tour Guidato',category:'visita',platform:'GetYourGuide',link:'https://example.com/voucher',qrCode:'TEST-QR'};
    const trek={...common,id:'synthetic-trek',title:'Trekking sintetico',time:'15:00',orarioInizio:'15:00',orarioRitrovo:'14:30',sottocategoria:'Trekking',category:'natura',distanceKm:19.4,elevationGainM:765,hikingDurationMinutes:450,difficulty:'Impegnativo',routeType:'lineare',routePreview:{verified:true,coordinates:[{lat:41.9,lng:12.5},{lat:41.91,lng:12.51}],sourceLabel:'Percorso sintetico'},link:'https://example.com/route'};
    const empty={...common,id:'synthetic-empty',title:'Attività senza scorciatoie',sottocategoria:'Museo',time:'19:45',orarioInizio:'19:45',orarioRitrovo:undefined,endDate:undefined,duration:undefined,address:'',location:'',coordinate:undefined,attachments:[]};
    const FIXTURES={giorni:[{id:'day_2026-12-01',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[tour,trek,empty],tappe:[],ristoranti:[],shopping:[],alloggi:[],trasporti:[]};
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
    page.setDefaultTimeout(8000);
    await page.goto('http://127.0.0.1:5219/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await page.goto('http://127.0.0.1:5219/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);



    const open=async title=>{
      await page.locator('h3:visible').filter({hasText:title}).first().click();
      const form=page.getByTestId('activity-back-layout');
      await form.waitFor({state:'visible'});
      return form;
    };
    await page.getByRole('button',{name:'Non ora',exact:true}).click({timeout:2200}).catch(()=>{});
    const externalQrRequests=[];
    page.on('request', req => { if (new URL(req.url()).hostname.includes('qrserver')) externalQrRequests.push(req.url()); });
    const front=page.locator('.hounigo-ds-cat-attivita').filter({hasText:tour.title});
    await front.getByRole('button',{name:'Biglietti e QR',exact:true}).click();
    const ticketDialog=page.getByRole('dialog',{name:'Biglietti, Pass & QR Code'});
    await ticketDialog.getByText('test.pdf',{exact:true}).waitFor();
    await ticketDialog.locator('img[src^="data:image/png"]').waitFor();
    await page.keyboard.press('Escape');
    await ticketDialog.waitFor({state:'hidden'});
    let form=await open(tour.title);
    assert.equal(await form.getByTestId('activity-program').isVisible(),true);
    assert.equal(await form.getByTestId('activity-finance').isVisible(),true);
    const saveButton = form.getByTestId('itinerary-form-save');
    const assertSaveUsable = async (label) => {
      const result = await saveButton.evaluate(el => {
        const rect=el.getBoundingClientRect();
        const body=el.closest('.modal-sheet-body').getBoundingClientRect();
        const center=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
        return { width:rect.width, height:rect.height, top:rect.top, bottom:rect.bottom, inside:rect.top>=body.top-1 && rect.bottom<=body.bottom+1, hittable:el.contains(center) };
      });
      assert.ok(result.inside && result.hittable && result.height>=44,label+': '+JSON.stringify(result));
    };
    await assertSaveUsable('Save visible before scrolling');
    assert.equal(await form.getByTestId('activity-details').locator('summary').innerText(),'Impostazioni avanzate');
    assert.equal(await form.getByRole('button',{name:'Elimina attività',exact:true}).isVisible(),false);
    await form.getByLabel('Altre azioni').click();
    await form.getByRole('button',{name:'Elimina attività',exact:true}).click();
    const confirmation=page.locator('.app-modal-panel').filter({ hasText: 'Conferma eliminazione' });
    await confirmation.getByRole('button',{name:'Annulla',exact:true}).click();
    await confirmation.waitFor({state:'hidden'});
    assert.deepEqual(await readActivityFromDb(page,DB_NAME,tour.id),tour,'Cancel delete keeps the original data');

    for(const id of ['activity-booking','activity-attachments'])assert.equal(await form.getByTestId(id).count(),0);
    for(const id of ['activity-details','activity-notes'])assert.equal(await form.getByTestId(id).getAttribute('open'),null);
    assert.equal(await form.getByRole('button',{name:'Rimuovi orario di ritrovo'}).isVisible(),true);
    const quick=form.getByTestId('activity-quick-actions');
    assert.equal(await quick.getByRole('link',{name:'Indicazioni',exact:true}).getAttribute('href'),await front.getByRole('link',{name:'Apri su Google Maps'}).getAttribute('href'));
    assert.equal(await quick.getByRole('link',{name:'Traccia',exact:true}).count(),0);
    const quickRects=await quick.locator('button,a').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
    assert.ok(quickRects.length===2 && quickRects[0].y===quickRects[1].y,'Two actions fit in one row on iPhone');
    await quick.getByRole('button',{name:'Biglietti e QR',exact:true}).click();
    const ticketEditor=page.getByRole('dialog',{name:'Biglietti e QR',exact:true});
    await ticketEditor.getByText('test.pdf',{exact:true}).waitFor();
    assert.equal(await ticketEditor.locator('input[type="file"]').count(),1,'One file control edits only the draft');
    const attach=ticketEditor.getByLabel('Allega file');
    const rect=await attach.boundingBox();
    assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.matches('input[type=file]'),{x:rect.x+rect.width/2,y:rect.y+rect.height/2}),true);
    const [ticketFileChooser]=await Promise.all([page.waitForEvent('filechooser'),page.touchscreen.tap(rect.x+rect.width/2,rect.y+rect.height/2)]);
    // A minimal header/EOF marker is not a usable PDF. First exercise the
    // rejection, then upload a real generated ticket with xref and page.
    await ticketFileChooser.setFiles({name:'broken-ticket.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.0\n%%EOF')});
    await ticketEditor.getByText(/Il file non è leggibile/).waitFor();
    assert.equal(await ticketEditor.getByText('broken-ticket.pdf',{exact:true}).count(),0);
    assert.deepEqual(await readActivityFromDb(page,DB_NAME,tour.id),tour,'Rejected attachment cannot mutate the activity');
    const testPdf=new jsPDF();testPdf.text('Synthetic ticket',20,20);
    await ticketEditor.locator('input[type="file"]').setInputFiles({name:'new-ticket.pdf',mimeType:'application/pdf',buffer:Buffer.from(testPdf.output('arraybuffer'))});
    await ticketEditor.getByText('new-ticket.pdf',{exact:true}).waitFor();
    assert.deepEqual(await readActivityFromDb(page,DB_NAME,tour.id),tour,'File remains a draft');
    const fileRow=ticketEditor.getByText('new-ticket.pdf',{exact:true}).locator('xpath=../../..');
    await fileRow.getByRole('button',{name:/Elimina|Rimuovi/}).click();
    await ticketEditor.getByText('new-ticket.pdf',{exact:true}).waitFor({state:'hidden'});
    await ticketEditor.getByText('Dati della prenotazione',{exact:true}).click();
    await ticketEditor.getByLabel('Codice QR o PNR').fill('DRAFTQR');
    await ticketEditor.getByRole('button',{name:'Fatto',exact:true}).click();
    await ticketEditor.waitFor({state:'hidden'});
    await quick.getByRole('button',{name:'Biglietti e QR',exact:true}).click();
    await ticketEditor.getByText('Dati della prenotazione',{exact:true}).click();
    assert.equal(await ticketEditor.getByLabel('Codice QR o PNR').inputValue(),'DRAFTQR');
    await ticketEditor.getByLabel('Codice QR o PNR').fill(tour.qrCode);
    await ticketEditor.getByRole('button',{name:/Ingrandisci/}).click();
    const enlarged=page.getByRole('dialog',{name:tour.title,exact:true});
    await enlarged.locator('img[src^="data:image/png"]').waitFor();
    await page.keyboard.press('Escape');
    await enlarged.waitFor({state:'hidden'});
    assert.equal(await ticketEditor.isVisible(),true,'Dismiss enlarged QR only');
    await page.keyboard.press('Escape');
    await ticketEditor.waitFor({state:'hidden'});
    assert.equal(await form.isVisible(),true,'Dismiss ticket popup without losing form');
    assert.deepEqual(externalQrRequests,[],'QR data never leaves the device');
    assert.deepEqual(await readActivityFromDb(page,DB_NAME,tour.id),tour,'Opening the popup does not write trip data');
    const category=form.getByRole('combobox',{name:'Sottocategoria attività'});
    for(const sub of ['Museo','Adrenalina','Passeggiata','Tour Guidato']){
      await category.selectOption(sub);
      assert.equal(await form.getByTestId('activity-program').isVisible(),true);
      if(sub==='Passeggiata')assert.equal(await form.getByTestId('activity-walk').isVisible(),true);
    }
    const notes=form.getByTestId('activity-notes');
    await notes.locator('summary').click();
    await notes.locator('textarea').fill('Nota aggiornata');
    await page.evaluate(() => window.setTestKeyboard(470));
    await page.locator('[data-visual-viewport="active"]').waitFor();
    await assertSaveUsable('Save visible with keyboard');
    await page.evaluate(() => window.setTestKeyboard(0));
    await page.waitForFunction(() => !document.querySelector('[data-visual-viewport="active"]'));
    await notes.locator('summary').click();
    await notes.locator('summary').click();
    assert.equal(await notes.locator('textarea').inputValue(),'Nota aggiornata');
    await notes.locator('summary').click();
    const photoSection=form.getByTestId('activity-photos');
    await photoSection.locator('summary').click();
    await photoSection.locator('input[type="file"]').setInputFiles({
      name:'foto-sintetica.png',mimeType:'image/png',
      buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBT8AAAAASUVORK5CYII=','base64'),
    });
    await photoSection.getByRole('img',{name:'foto-sintetica.png'}).waitFor();
    assert.match(await photoSection.locator('summary').innerText(),/1 foto/);
    await photoSection.getByRole('button',{name:'Rimuovi foto-sintetica.png'}).click();
    await photoSection.locator('summary').click();
    const share=form.getByTestId('share-itinerary-card');
    await share.getByTestId('open-live-composer').click();
    const popup=page.getByTestId('live-share-popup');
    await popup.waitFor({state:'visible'});
    assert.equal(await popup.getByTestId('confirm-live-composer').count(),1);
    assert.equal(await share.getByRole('switch').count(),0);
    const pickerRow=popup.getByTestId('live-photo-picker-row');
    await pickerRow.scrollIntoViewIfNeeded();
    const pickerBounds=await pickerRow.boundingBox();
    const point={x:pickerBounds.x+25,y:pickerBounds.y+pickerBounds.height/2};
    assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.matches('input[type=file]'),point),true);
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.touchscreen.tap(point.x,point.y)]);
    assert.equal(chooser.isMultiple(),true);
    await chooser.setFiles([]);

    await popup.locator('textarea').fill('Bozza pubblica sintetica');
    await popup.getByRole('button',{name:'Annulla',exact:true}).click();
    await popup.waitFor({state:'hidden'});
    assert.equal((await form.getByTestId('itinerary-form-save').textContent()).trim(),'Salva modifiche');
    await share.getByTestId('open-live-composer').click();
    assert.equal(await popup.locator('textarea').inputValue(),'Bozza pubblica sintetica');
    await popup.getByRole('button',{name:'Annulla',exact:true}).click();
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden',timeout:20000});
    let saved=await readActivityFromDb(page,DB_NAME,tour.id);
    for(const key of ['id','title','date','endDate','orarioRitrovo','orarioInizio','timeZone','timeStatus','address','duration','qrCode','link','platform','status','mostraNoteInCard','createdAt'])assert.equal(saved[key],tour[key],key+' preserved');
    assert.deepEqual(saved.attachments,tour.attachments);
    assert.deepEqual(saved.legacyMetadata,tour.legacyMetadata);
    assert.equal(saved.noteCopilota,'Nota aggiornata');
    await page.setViewportSize({ width:320, height:640 });
    const trekFront=page.locator('[data-trekking-card]').filter({hasText:trek.title});
    const facts=trekFront.getByTestId('trekking-fast-facts');
    assert.equal(await facts.getByRole('listitem').count(),5);
    for(const entry of ['19,4 km','+765 m','Impegnativo','Lineare']){
      assert.ok((await facts.innerText()).toLowerCase().includes(entry.toLowerCase()),entry);
    }
    const factRect=await facts.evaluate(el=>({height:el.getBoundingClientRect().height, fits:el.scrollWidth<=el.clientWidth+1}));
    assert.ok(factRect.fits && factRect.height<=54, JSON.stringify(factRect));
    await trekFront.getByRole('img',{name:'Anteprima della traccia GPS verificata'}).waitFor();
    assert.equal(await trekFront.getByRole('link',{name:'Traccia GPS'}).getAttribute('href'),trek.link);
    form=await open(trek.title);
    const geometry=await form.evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth}));
    assert.ok(geometry.scrollWidth<=geometry.width+1, 'No horizontal clipping at 320px: '+JSON.stringify(geometry));
    await form.getByTestId('activity-trekking-trace').scrollIntoViewIfNeeded();
    if(process.env.UX_SCREENSHOT) await page.screenshot({path:process.env.UX_SCREENSHOT});
    await page.setViewportSize({ width:393, height:852 });
    assert.equal(await form.getByTestId('activity-quick-actions').getByRole('link',{name:'Traccia',exact:true}).getAttribute('href'),trek.link);
    assert.equal(await form.getByTestId('activity-trekking').isVisible(),true);
    assert.equal(await form.getByTestId('activity-trekking-finance').isVisible(),true);
    await form.getByRole('button',{name:'Biglietti e QR',exact:true}).click();
    await ticketEditor.getByText('test.pdf',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await ticketEditor.waitFor({state:'hidden'});
    await form.getByTestId('itinerary-form-save').click();
    await form.waitFor({state:'hidden',timeout:20000});
    saved=await readActivityFromDb(page,DB_NAME,trek.id);
    for(const key of ['id','endDate','distanceKm','elevationGainM','hikingDurationMinutes','difficulty','routeType','link','status','createdAt'])assert.equal(saved[key],trek[key],key+' preserved');
    assert.deepEqual(saved.routePreview,trek.routePreview);
    assert.deepEqual(saved.attachments,trek.attachments);
    assert.deepEqual(saved.legacyMetadata,trek.legacyMetadata);
    for (const [sub, heading, addressLabel, startLabel, defaultCategory, ghostTitle] of [
      ['Terme / Spa', 'Ingresso e fascia prenotata', 'Struttura / Ingresso', 'Inizio fascia prenotata', 'relax', 'Passeggiata alle terme'],
      ['Escursione in barca', 'Ritrovo e imbarco', 'Molo / Punto di imbarco', 'Ora di partenza', 'natura', 'Trekking e uscita in barca'],
    ]) {
      const title = ghostTitle + ' sintetica';
      await page.getByTitle('Aggiungi una tappa, attività, alloggio o trasporto a questa giornata').click();
      await page.getByRole('button', { name: /Attività.*Esperienza, tour o attività organizzata/ }).click();
      form = page.getByTestId('activity-back-layout');
      await form.waitFor({state:'visible'});
      const subtype = form.getByRole('combobox',{name:'Sottocategoria attività'});
      await subtype.selectOption(sub);
      const program = form.getByTestId('activity-program');
      assert.equal(await program.getByRole('heading', {name:heading}).isVisible(),true);
      assert.equal(await program.getByText(startLabel,{exact:true}).isVisible(),true);
      await form.getByPlaceholder('es. Museo, escursione, visita guidata...').fill(title);
      await program.getByRole('textbox',{name:addressLabel}).fill('Luogo sintetico');
      await form.getByTestId('itinerary-form-save').click();
      await form.waitFor({state:'hidden',timeout:20000});
      saved=await readActivityFromDb(page,DB_NAME,undefined,title);
      assert.equal(saved.sottocategoria,sub);
      assert.equal(saved.category,defaultCategory);
      assert.equal(saved.address,'Luogo sintetico');
      form=await open(title);
      assert.equal(await form.getByRole('combobox',{name:'Sottocategoria attività'}).inputValue(),sub);
      assert.equal(await form.getByTestId('activity-trekking').count(),0);
      assert.equal(await form.getByTestId('activity-walk').count(),0);
      const notesSection=form.getByTestId('activity-notes');
      await notesSection.locator('summary').click();
      await notesSection.locator('textarea').fill('Appunti di prova');
      await form.getByTestId('itinerary-form-save').click();
      await form.waitFor({state:'hidden',timeout:20000});
      saved=await readActivityFromDb(page,DB_NAME,saved.id);
      assert.equal(saved.sottocategoria,sub);
      assert.equal(saved.noteCopilota,'Appunti di prova');
    }
    form=await open(empty.title);
    assert.equal(await form.getByTestId('activity-quick-actions').locator('button,a').count(),1,'Only ticket editor for the empty card');
    const addMeeting=form.getByRole('button',{name:'Aggiungi orario di ritrovo'});
    await addMeeting.click();
    assert.equal(await form.getByRole('button',{name:'Rimuovi orario di ritrovo'}).isVisible(),true);
    await form.getByRole('button',{name:'Rimuovi orario di ritrovo'}).click();
    assert.equal(await addMeeting.isVisible(),true);
    await form.getByRole('button',{name:'Annulla',exact:true}).click();
    await form.waitFor({state:'hidden'});
    await page.setViewportSize({ width:320, height:640 });
    const noFrontCancellation=async()=>{
      assert.equal(await front.getByRole('button',{name:/Segna come annullata|Gestisci rimborso|Annullamento e rimborso|Altre azioni/}).count(),0,'No cancellation action or overflow menu on the front');
    };
    await noFrontCancellation();
    const beforeCancellation=await readActivityFromDb(page,DB_NAME,tour.id);
    const frontPrice=front.getByTestId('card-recorded-price');
    const originalPrice=(await frontPrice.innerText()).trim();
    assert.ok(originalPrice, 'Original price is visible on the front');
    assert.doesNotMatch(await frontPrice.getAttribute('class'), /(?:^|\s)text-red-700(?:\s|$)/);
    const openCancellation=async label=>{
      await form.getByRole('button',{name:label,exact:true}).tap();
      const dialog=page.getByRole('dialog',{name:'Annullamento attività'});
      await dialog.waitFor();
      return dialog;
    };
    form=await open(tour.title);
    const directCancel=form.getByRole('button',{name:'Segna come annullata',exact:true});
    const cancellationButtonGeometry=await directCancel.evaluate(el=>{
      const r=el.getBoundingClientRect();
      const scroll=el.closest('.modal-sheet-body');
      const body=scroll.getBoundingClientRect();
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return {withinScreen:r.left>=0 && r.right<=innerWidth && r.top>=body.top && r.bottom<=body.bottom, height:r.height, width:r.width, scrollTop:scroll.scrollTop, directlyTappable:el.contains(hit)};
    });
    assert.ok(cancellationButtonGeometry.withinScreen && cancellationButtonGeometry.height>=44 && cancellationButtonGeometry.width>=44);
    assert.equal(cancellationButtonGeometry.scrollTop,0,'Top editor action requires no scrolling');
    assert.equal(cancellationButtonGeometry.directlyTappable,true);
    const menu=form.getByLabel('Altre azioni').locator('..');
    assert.equal(await menu.getByRole('button',{name:'Segna come annullata',exact:true,includeHidden:true}).count(),0);
    assert.equal(await menu.getByRole('button',{name:'Elimina attività',exact:true,includeHidden:true}).count(),1);
    let cancellation=await openCancellation('Segna come annullata');
    assert.equal(await form.isVisible(),true,'Confirmation is scoped to the open activity editor');
    assert.deepEqual(await readActivityFromDb(page,DB_NAME,tour.id),beforeCancellation,'Opening is non-destructive');

    await cancellation.getByLabel('Chi ha annullato?').selectOption('viaggiatore');
    assert.equal(await cancellation.getByLabel('Rimborso',{exact:true}).inputValue(),'non_previsto');
    await cancellation.getByLabel('Chi ha annullato?').selectOption('organizzatore');
    assert.equal(await cancellation.getByLabel('Rimborso',{exact:true}).inputValue(),'in_attesa');
    // Replicate an unrelated sync/edit after the popup has opened.
    await seedIndexedDB(page, DB_NAME, {attivita:[{
      ...beforeCancellation, updatedAt: beforeCancellation.updatedAt + 5000,
      notes: 'Nota più recente del copilota', externalMetadata: {keep:'latest'}
    }]});
    await cancellation.getByRole('button',{name:'Segna come annullata',exact:true}).tap();
    await cancellation.waitFor({state:'hidden'});
    saved=await readActivityFromDb(page,DB_NAME,tour.id);
    assert.deepEqual(saved.cancellation,{reason:'organizzatore',refundStatus:'in_attesa'});
    for(const key of Object.keys(beforeCancellation)){
      if(!['updatedAt','baseUpdatedAt','notes'].includes(key))assert.deepEqual(saved[key],beforeCancellation[key],key+' unchanged by cancellation');
    }
    assert.equal(saved.notes,'Nota più recente del copilota');
    assert.deepEqual(saved.externalMetadata,{keep:'latest'});
    await form.getByText('Annullata · Rimborso in attesa',{exact:true}).waitFor();
    assert.equal(await form.getByTestId('open-live-composer').count(),0);
    cancellation=await openCancellation('Annullamento e rimborso');
    await cancellation.getByLabel('Rimborso',{exact:true}).selectOption('ricevuto');
    assert.equal(await cancellation.getByLabel('Totale accreditato (€)').inputValue(), '40,00', 'Selecting received prefills the verified payment');
    await cancellation.getByLabel('Totale accreditato (€)').fill('40,01');
    await cancellation.getByRole('button',{name:'Salva rimborso'}).tap();
    await cancellation.getByRole('alert').getByText(/non superiore/).waitFor();
    await cancellation.getByLabel('Totale accreditato (€)').fill('15,50');
    await cancellation.getByRole('button',{name:'Salva rimborso'}).tap();
    await cancellation.waitFor({state:'hidden'});
    saved=await readActivityFromDb(page,DB_NAME,tour.id);
    assert.equal(saved.cancellation.refundEurCents,1550);
    const amounts=await page.evaluate(async saved=>{
      const { cancellationPayment, cancelledActivityNet }=await import('/src/utils/activityCancellation.ts');
      const info=cancellationPayment(saved);
      return [
        cancelledActivityNet(info,{reason:'organizzatore',refundStatus:'in_attesa'}),
        cancelledActivityNet(info,saved.cancellation),
        cancelledActivityNet(info,{...saved.cancellation,refundEurCents:4000})
      ];
    },saved);
    assert.deepEqual(amounts,[{net:40,refund:0},{net:24.5,refund:15.5},{net:0,refund:40}]);
    const unrecorded = await page.evaluate(async () => {
      const { cancellationPayment, validateCancellation, cancelledActivityNet }=await import('/src/utils/activityCancellation.ts');
      const act = {cost:'€180',paymentStatus:'da_saldare'};
      const value = {reason:'organizzatore',refundStatus:'ricevuto',paidEurCents:15000,refundEurCents:10000};
      validateCancellation(act,value);
      let rejectsUnverified = false;
      try { validateCancellation(act,{...value,paidEurCents:undefined}); } catch { rejectsUnverified = true; }
      const info = cancellationPayment(act);
      return {paidBefore:info.paidNum,rejectsUnverified,...cancelledActivityNet(info,value)};
    });
    assert.deepEqual(unrecorded,{paidBefore:0,rejectsUnverified:true,net:50,refund:100});

    await form.getByRole('button',{name:'Annulla',exact:true}).tap();
    await form.waitFor({state:'hidden'});
    await front.getByText('Annullata · Rimborso ricevuto',{exact:true}).waitFor();
    await noFrontCancellation();
    assert.equal((await frontPrice.innerText()).trim(),originalPrice,'Keep the gross price even after a partial refund');
    assert.match(await frontPrice.getAttribute('class'), /(?:^|\s)text-red-700(?:\s|$)/);
    assert.equal(await frontPrice.getAttribute('aria-pressed'),null,'Cancellation never offers a payment toggle');
    assert.equal(await frontPrice.evaluate(el=>el.tagName),'BUTTON','Red price opens cancellation management');
    await page.evaluate(async data => {
      const [{default:React},{default:ReactDom},{default:Detail}] = await Promise.all([
        import('/node_modules/.vite/deps/react.js'), import('/node_modules/.vite/deps/react-dom_client.js'),
        import('/src/components/modals/TimelineItemDetailModal.tsx')
      ]);
      const host=document.createElement('div');
      document.body.appendChild(host);
      const root=ReactDom.createRoot(host);
      root.render(React.createElement(Detail,{
        isOpen:true, onClose:()=>{root.unmount();host.remove();}, onEdit:()=>{},
        item:{id:data.id,type:'attivita',title:data.title,location:data.location,time:data.time,originalData:data}
      }));
    },saved);
    const costDetail=page.getByRole('dialog',{name:'Dettagli Attività'});
    await costDetail.getByText('Rimborso ricevuto',{exact:true}).waitFor();
    assert.equal(await costDetail.getByText(/Da saldare/i).count(),0,'Cancelled activity has no balance due in details');
    await costDetail.locator('.modal-sheet-header').getByRole('button',{name:'Chiudi',exact:true}).click();
    await costDetail.waitFor({state:'hidden'});

    await page.locator('nav').getByRole('button',{name:'Altro',exact:true}).tap();
    await page.getByRole('button',{name:/Spese & Budget/}).tap();
    const budgetRow=page.locator('[data-expense-id="synthetic-tour"]');
    await budgetRow.getByText(/Annullata · Rimborso ricevuto 15,50/).waitFor();
    await budgetRow.getByText(/24,50/).waitFor();
    await page.locator('nav').getByRole('button',{name:'Viaggio',exact:true}).tap();
    await noFrontCancellation();
    form=await open(tour.title);
    cancellation=await openCancellation('Annullamento e rimborso');
    await cancellation.getByRole('button',{name:'Ripristina attività',exact:true}).tap();
    await cancellation.getByRole('button',{name:'Conferma ripristino',exact:true}).tap();
    await cancellation.waitFor({state:'hidden'});
    saved=await readActivityFromDb(page,DB_NAME,tour.id);
    assert.equal(saved.cancellation,null);
    assert.equal(saved.depositPaid,beforeCancellation.depositPaid);
    assert.equal(saved.status,beforeCancellation.status);
    await form.getByRole('button',{name:'Segna come annullata',exact:true}).waitFor();
    assert.equal(await form.getByText('Annullata · Rimborso ricevuto',{exact:true}).count(),0);
    cancellation=await openCancellation('Segna come annullata');
    await seedIndexedDB(page, DB_NAME, {attivita:[{
      ...saved, updatedAt: saved.updatedAt + 5000,
      cancellation: {reason:'viaggiatore',refundStatus:'non_previsto'}
    }]});
    await cancellation.getByRole('button',{name:'Segna come annullata',exact:true}).tap();
    await cancellation.getByRole('alert').getByText(/sono già cambiati/).waitFor();
    const protectedActivity=await readActivityFromDb(page,DB_NAME,tour.id);
    assert.deepEqual(protectedActivity.cancellation,{reason:'viaggiatore',refundStatus:'non_previsto'});
    await cancellation.locator('.modal-sheet-footer').getByRole('button',{name:'Chiudi',exact:true}).tap();
    await cancellation.waitFor({state:'hidden'});
    await form.getByRole('button',{name:'Annulla',exact:true}).tap();
    await form.waitFor({state:'hidden'});
    // A conflicting edit now invalidates the stale view and reloads the actual protected row.
    await page.waitForFunction(()=>[...document.querySelectorAll('.hounigo-ds-cat-attivita')].find(card=>card.textContent.includes('Tour sintetico'))?.querySelector('[data-testid="card-recorded-price"]')?.classList.contains('text-red-700'));
    assert.match(await frontPrice.getAttribute('class'), /(?:^|\s)text-red-700(?:\s|$)/);
    await page.reload();
    form=await open(tour.title);
    cancellation=await openCancellation('Annullamento e rimborso');
    await cancellation.getByLabel('Rimborso',{exact:true}).selectOption('nessun_addebito');
    await cancellation.getByRole('button',{name:'Salva rimborso'}).tap();
    await cancellation.waitFor({state:'hidden'});
    const notCharged=await readActivityFromDb(page,DB_NAME,tour.id);
    assert.deepEqual(notCharged.cancellation,{reason:'viaggiatore',refundStatus:'nessun_addebito'});
    assert.equal(notCharged.cost,beforeCancellation.cost,'Do not overwrite the original quoted amount');
    await form.getByRole('button',{name:'Annulla',exact:true}).tap();
    await front.getByLabel('Spesa effettiva: zero euro').waitFor();
    await page.locator('nav').getByRole('button',{name:'Altro',exact:true}).tap();
    await page.getByRole('button',{name:/Spese & Budget/}).tap();
    await budgetRow.getByText(/Non fatta, nessun addebito/).waitFor();
    await budgetRow.getByText(/0,00/).waitFor();
    console.log('PASS Annullamento attività, rimborso in attesa/parziale/totale e ripristino su iPhone 320px');
    console.log('PASS Terme / Spa and Escursione in barca: created and edited offline in mobile Oggi view');
    console.log('✓ [PASS] Compact activity backs and LIVE popup: tour, museum, adventure, walking and trekking; private data and offline files retained; cancel never enables publication');
  }finally{if(browser)await browser.close();await server.close();}
}
run().catch(err=>{console.error(err);process.exit(1)});
