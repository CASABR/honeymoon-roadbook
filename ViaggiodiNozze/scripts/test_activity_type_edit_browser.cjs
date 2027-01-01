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


async function run() {
  const {createServer}=await import(pathToFileURL(path.join(projectRoot,'node_modules/vite/dist/node/index.js')).href);
  const server=await createServer({root:projectRoot, define:{'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-hounigo-test'),'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key')},server:{host:'127.0.0.1',port:5219,strictPort:true}});
  await server.listen();
  let browser;
  try {
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    const tripId='synth-activity-type',dbName='ViaggiodiNozzeDB_'+encodeURIComponent(tripId);
    const ctx=await browser.newContext({viewport:{width:393,height:852},isMobile:true,hasTouch:true,serviceWorkers:'block',reducedMotion:'reduce'});
    await ctx.addInitScript(({tripId})=>{
      sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
      sessionStorage.setItem('houni_dev_simulated_role','owner');
      for(const [key,value] of Object.entries({houni_authenticated:'true',houni_trip_id:tripId,houni_device_role:'guida',houni_onboarding_completed_v1:'true',walkthrough_seen:'true',ios_install_prompt_dismissed:'true',hounigo_predeparture_dismissed_v1:'true',roadbook_trip_config:JSON.stringify({id:tripId,title:'Viaggio sintetico',startDate:'2026-12-01',endDate:'2026-12-03'}),houni_verified_trip_auth:JSON.stringify({tripId,role:'owner',verifiedAt:Date.now()})}))localStorage.setItem(key,value);
    },{tripId});
    const page=await ctx.newPage();
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
    const url='http://127.0.0.1:5219/honeymoon-roadbook/';
    await page.goto(url+'manifest.webmanifest');
    const original={id:'act-type',title:'Attività sintetica',dayId:'day_2026-12-01',date:'2026-12-01',
      time:'11:00',timeStatus:'confermato',location:'Roma',category:'visita',sottocategoria:'Tour Guidato',
      status:'prenotato',cost:'45 EUR',paymentStatus:'da_saldare',currency:'EUR',coordinate:{lat:41.9,lng:12.5},
      notes:'Conservare note',createdAt:1700000000000,updatedAt:1700000000000};
    const ticket={id:'ticket-fixture',name:'voucher.pdf',purpose:'document',type:'pdf',dataUrl:'data:application/pdf;base64,JVBERg==',size:7,createdAt:'2026-12-01'};
    await seedIndexedDB(page,dbName,{
      giorni:[{id:'day_2026-12-01',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],
      attivita:[original], shopping:[],tappe:[],ristoranti:[],alloggi:[],trasporti:[]
    });
    await page.goto(url);
    const form=page.getByTestId('activity-back-layout');
    const open=async()=>{await page.getByRole('heading',{name:original.title,exact:true}).first().click();await form.waitFor();await form.getByLabel('Sottocategoria attività').waitFor();};
    const read=()=>page.evaluate(({dbName,id})=>new Promise((resolve,reject)=>{
      const req=indexedDB.open(dbName,8);req.onsuccess=()=>{const db=req.result;
        const get=db.transaction('attivita','readonly').objectStore('attivita').get(id);
        get.onsuccess=()=>{db.close();resolve(get.result)};get.onerror=()=>reject(get.error);
      };req.onerror=()=>reject(req.error)
    }),{dbName,id:original.id});
    const save=()=>form.getByTestId('itinerary-form-save').click();
    const select=async value=>form.getByLabel('Sottocategoria attività').selectOption(value);
    const replace=async row=>{await seedIndexedDB(page,dbName,{attivita:[row]});await page.evaluate(()=>window.dispatchEvent(new Event('roadbook_cloud_synced')));};
    await open();
    const concurrent={...original,updatedAt:1700000000001,cost:'72 EUR',paymentStatus:'saldato',attachments:[ticket],coordinate:{lat:42,lng:13}};
    await replace(concurrent);
    await select('Adrenalina'); await save();
    await form.waitFor({state:'hidden',timeout:10000});
    let saved=await read();const {updatedAt,baseUpdatedAt,...rest}=saved;
    assert.deepEqual(rest,Object.fromEntries(Object.entries({...concurrent,sottocategoria:'Adrenalina'}).filter(([k])=>k!=='updatedAt')));
    assert.ok(updatedAt>concurrent.updatedAt);assert.equal(baseUpdatedAt,concurrent.updatedAt);
    console.log('PASS type-only edit after unrelated concurrent change; price, ticket, location, notes intact');
    // The same action works from the category view too, including a fresh
    // offline record. Change back to Adrenalina for the conflict cases.
    const nav=page.getByRole('navigation',{name:'Navigazione del viaggio'});
    await nav.getByRole('button',{name:'Aggiungi',exact:true}).click();
    await page.getByRole('button',{name:'Attività',exact:true}).click();
    await open();await select('Tour Guidato');await save();await form.waitFor({state:'hidden',timeout:10000});
    assert.equal((await read()).sottocategoria,'Tour Guidato');
    await open();await select('Adrenalina');await save();await form.waitFor({state:'hidden',timeout:10000});
    saved=await read();assert.equal(saved.sottocategoria,'Adrenalina');assert.deepEqual(saved.attachments,[ticket]);assert.equal(saved.cost,'72 EUR');
    await nav.getByRole('button',{name:'Viaggio',exact:true}).click();
    console.log('PASS same edit from Activities category, no duplicate');
    await page.reload();await open();
    const otherType={...saved,sottocategoria:'Museo',updatedAt:saved.updatedAt+1};
    await replace(otherType);await select('Passeggiata');await save();
    await form.getByText(/tipologia è stata modificata/i).waitFor();
    assert.deepEqual(await read(),otherType);
    await page.keyboard.press('Escape');await form.waitFor({state:'hidden'});
    await page.reload();await open();
    const changed={...otherType,cost:'99 EUR',updatedAt:otherType.updatedAt+1};
    await replace(changed);await select('Adrenalina');
    await form.getByPlaceholder('es. Museo, escursione, visita guidata...').fill('Nome modificato');
    await save();await form.getByText(/card è stata modificata o rimossa/i).waitFor();
    assert.deepEqual(await read(),changed);
    await page.keyboard.press('Escape');await form.waitFor({state:'hidden'});
    await page.reload();await open();await select('Adrenalina');
    await page.evaluate(({dbName,id})=>new Promise((resolve,reject)=>{const req=indexedDB.open(dbName,8);req.onsuccess=()=>{const db=req.result;const tx=db.transaction('attivita','readwrite');tx.objectStore('attivita').delete(id);tx.oncomplete=()=>{db.close();resolve()};tx.onerror=reject;};req.onerror=reject;}),{dbName,id:original.id});
    await save();await form.getByText(/card non è più disponibile/i).waitFor();assert.equal(await read(),undefined);
    console.log('PASS conflicting type, additional dirty field and deletion rejected');
  } finally {await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
