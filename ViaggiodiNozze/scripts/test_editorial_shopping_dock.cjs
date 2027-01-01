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
  const server=await createServer({root:projectRoot, define:{'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-hounigo-test'),'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key')},server:{host:'127.0.0.1',port:5209,strictPort:true}});
  await server.listen();
  let browser;
  try {
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    const tripId='synth-shopping-editorial',dbName='ViaggiodiNozzeDB_'+encodeURIComponent(tripId);
    const ctx=await browser.newContext({viewport:{width:393,height:852},serviceWorkers:'block',reducedMotion:'reduce'});
    await ctx.addInitScript(({tripId})=>{
      sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
      sessionStorage.setItem('houni_dev_simulated_role','owner');
      for(const [key,value] of Object.entries({houni_authenticated:'true',houni_trip_id:tripId,houni_device_role:'guida',houni_onboarding_completed_v1:'true',walkthrough_seen:'true',ios_install_prompt_dismissed:'true',hounigo_predeparture_dismissed_v1:'true',roadbook_trip_config:JSON.stringify({id:tripId,title:'Viaggio sintetico',startDate:'2026-12-01',endDate:'2026-12-03'}),houni_verified_trip_auth:JSON.stringify({tripId,role:'owner',verifiedAt:Date.now()})}))localStorage.setItem(key,value);
    },{tripId});
    const page=await ctx.newPage();
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
    const url='http://127.0.0.1:5209/honeymoon-roadbook/';
    await page.goto(url+'manifest.webmanifest');
    await seedIndexedDB(page,dbName,{
      giorni:[{id:'day-1',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],
      shopping:[{id:'shop-1',nome:'Mercato di prova con un titolo lungo',sottocategoria:'Supermercato',scopo:'Acquisti per il viaggio',indirizzo:'Via di prova 123',data:'2026-12-01',orario:'11:00',budget:'15 €',paymentStatus:'da_saldare',attachments:[{id:'qrcode',name:'voucher.png',purpose:'document',type:'image',dataUrl:'data:image/png;base64,AAAABBBB',size:8,createdAt:'2026-12-01'}],createdAt:1,updatedAt:1}],
      attivita:[],tappe:[],ristoranti:[],alloggi:[],trasporti:[]
    });
    await page.goto(url);
    const card=page.locator('.hounigo-ds-cat-shopping').first();
    await card.waitFor();
    const icon=card.locator('.hounigo-ds-header-cat > span:first-child');
    assert.notEqual(await icon.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
    assert.equal(await card.locator('.hounigo-atmosphere-shopping').getAttribute('data-card-atmosphere'),'illustration');
    assert.equal(await card.locator('.hounigo-atmosphere-shopping img').count(),0,'Voucher never becomes a decorative photo');
    const nav=page.getByRole('navigation',{name:'Navigazione del viaggio'});
    const dock=nav.locator('.app-bottom-nav-dock');
    for(const w of [320,393]){
      await page.setViewportSize({width:w,height:852});
      for(const dark of [false,true]){
        await page.evaluate(d=>document.documentElement.classList.toggle('dark',d),dark);
        await card.scrollIntoViewIfNeeded();
        const checks=await page.evaluate(()=>{
          const c=document.querySelector('.hounigo-ds-cat-shopping'),d=document.querySelector('.app-bottom-nav-dock'),n=document.querySelector('nav.app-bottom-nav');
          const cr=c.getBoundingClientRect(),dr=d.getBoundingClientRect();
          return {cardFits:cr.left>=0&&cr.right<=innerWidth+1,dockFits:dr.left>=0&&dr.right<=innerWidth+1&&dr.bottom<=innerHeight+1&&dr.bottom>=innerHeight-80,targets:[...d.querySelectorAll('button')].map(b=>b.getBoundingClientRect().height),filter:getComputedStyle(d).backdropFilter,dockBackground:getComputedStyle(d).backgroundColor,navPosition:getComputedStyle(n).position};
        });
        assert.ok(checks.cardFits&&checks.dockFits,JSON.stringify(checks));
        assert.ok(checks.targets.every(h=>h>=44),JSON.stringify(checks));
        assert.equal(checks.filter,'none');
        assert.match(checks.dockBackground,/^rgb\(/,'Dock stays opaque in both themes');
        assert.equal(await card.getByText('Acquisti per il viaggio').isVisible(),true);
        console.log('PASS shopping/dock '+w+'px dark='+dark);
      }
    }
    await page.evaluate(()=>document.documentElement.classList.remove('dark'));
    if(process.env.EDITORIAL_SCREENSHOT) await page.screenshot({path:process.env.EDITORIAL_SCREENSHOT});
    await card.locator('h3').click();
    await page.getByRole('button',{name:'Salva modifiche',exact:true}).first().waitFor();
    await page.reload();
    await card.waitFor();
    const alt=nav.getByRole('button',{name:'Altro',exact:true});
    await alt.click();
    await page.waitForFunction(()=>document.querySelector('.app-bottom-nav-tab[aria-current="page"]')?.textContent.includes('Altro'));
    await nav.getByRole('button',{name:'Viaggio',exact:true}).click();
    await card.waitFor();
    assert.equal(await dock.count(),1);
    console.log('PASS editing and navigation');
  } finally {await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
