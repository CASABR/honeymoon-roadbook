const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');
const { chromium, webkit, devices } = require('playwright');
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
    browser = process.env.HOUNIGO_TEST_WEBKIT_PATH
      ? await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH})
      : await chromium.launch({...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
    const origin='http://127.0.0.1:'+server.address().port;
    const base=origin+prefix;
    const id='local_fixture-offline-config'; // Explicit local-only synthetic test; no Firebase credentials.
    const dbName='ViaggiodiNozzeDB_'+id;
    const configKey='roadbook_trip_config';
    const config={
      id,title:'Viaggio offline da conservare',startDate:'2026-12-14',endDate:'2026-12-16',
      totalDays:3,headerImageUrl:'data:image/png;base64,test',budgetConfig:{target:123},
      infoAltro:{noteViaggio:'Nota di prova'}
    };
    const key='trip_config_backup';
    const backup={id:key,value:config};
    const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'allow'});
    await context.route('**/*', r => new URL(r.request().url()).origin===origin ? r.continue() : r.abort());
    const install=await context.newPage();
    await install.goto(base+'test-bootstrap');
    await install.evaluate(({config,configKey})=>{
      localStorage.setItem('houni_authenticated','true');
      localStorage.setItem('houni_trip_id',config.id);
      localStorage.setItem('houni_onboarding_completed_v1','true');
      localStorage.setItem('walkthrough_seen','true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
      localStorage.setItem(configKey,JSON.stringify(config));
    },{config,configKey});
    await seedIndexedDB(install,dbName,{settings:[backup,{id:'device_role_backup',value:'copilota'}]});
    await install.goto(base);
    await install.getByRole('button',{name:'Ricerca globale nel viaggio'}).waitFor();
    await install.evaluate(()=>navigator.serviceWorker.register('./sw.js'));
    await install.waitForFunction(()=>navigator.serviceWorker.controller!==null);
    // Wipe only the quick trip config, as can happen under partial storage loss.
    await install.evaluate(key=>localStorage.removeItem(key),configKey);
    await install.close();
    await context.setOffline(true);

    const page=await context.newPage();
    await page.goto(base);
    assert.equal(await page.evaluate(()=>navigator.onLine),false,'The app really starts offline');
    await page.getByRole('button',{name:'Ricerca globale nel viaggio'}).waitFor();
    const inspect=()=>page.evaluate(async ({dbName,key,configKey})=>{
      const backup=await new Promise((resolve,reject)=>{
        const open=indexedDB.open(dbName,8);
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
          const db=open.result;
          const read=db.transaction('settings','readonly').objectStore('settings').get(key);
          read.onsuccess=()=>{db.close();resolve(read.result);};
          read.onerror=()=>{db.close();reject(read.error);};
        };
      });
      return { backup,quick:JSON.parse(localStorage.getItem(configKey)),role:localStorage.getItem('houni_device_role') };
    },{dbName,key,configKey});
    assert.deepEqual(await inspect(),{backup,quick:config,role:'copilota'});

    // Never accept an IndexedDB backup for another trip or create a placeholder.
    const other={id:key,value:{...config,id:'different-synthetic-trip',title:'Da non mostrare'}};
    await seedIndexedDB(page,dbName,{settings:[other]});
    await page.evaluate(configKey=>localStorage.setItem(configKey,JSON.stringify({
      id:'stale-local-trip',title:'Vecchio viaggio',startDate:'2026-01-01',endDate:'2026-01-02'
    })),configKey);
    await page.reload();
    await page.getByRole('button',{name:'Riprova',exact:true}).waitFor();
    assert.deepEqual((await inspect()).backup,other);
    assert.equal((await inspect()).quick.id,'stale-local-trip');
    assert.equal(await page.getByRole('button',{name:'Ricerca globale nel viaggio'}).count(),0);

    // With no quick config, a failed restore leaves it absent; an in-place retry works.
    await page.evaluate(key=>localStorage.removeItem(key),configKey);
    await page.getByRole('button',{name:'Riprova',exact:true}).click();
    await page.getByRole('button',{name:'Riprova',exact:true}).waitFor();
    assert.equal((await inspect()).quick,null);
    assert.deepEqual((await inspect()).backup,other);
    await seedIndexedDB(page,dbName,{settings:[backup]});
    await page.getByRole('button',{name:'Riprova',exact:true}).click();
    await page.getByRole('button',{name:'Ricerca globale nel viaggio'}).waitFor();
    assert.deepEqual((await inspect()).quick,config);

    // An explicit logout may not restore an authenticated trip from the backup.
    await page.evaluate(key=>{
      localStorage.setItem('houni_explicit_logout','true');
      localStorage.removeItem(key);
    },configKey);
    await page.reload();
    await page.getByRole('button',{name:/Crea il tuo viaggio/}).waitFor();
    assert.equal((await inspect()).quick,null);
    assert.deepEqual((await inspect()).backup,backup);
    await seedIndexedDB(page,dbName,{settings:[other]});
    await page.evaluate(({configKey,other})=>{
      localStorage.removeItem('houni_explicit_logout');
      localStorage.setItem(configKey,JSON.stringify(other.value));
    },{configKey,other});
    await page.reload();
    await page.getByRole('button',{name:'Accedi al tuo viaggio',exact:true}).click();
    await page.getByRole('heading',{name:'Accedi al tuo Account',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Continua il viaggio',exact:true}).count(),0);
    assert.deepEqual((await inspect()).backup,other);

    await context.close();
    console.log('PASS: offline reopen, intact backup and role, cross-trip rejection, in-place retry, logout and account recovery.');
  } finally {
    await browser?.close();
    server.closeAllConnections?.();
    await new Promise(resolve=>server.close(resolve));
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
