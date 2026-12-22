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
    server: { host: '127.0.0.1', port: 5239, strictPort: true },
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
    const quick={...common,id:'synthetic-empty',title:'Attività da saltare',endDate:undefined,cost:'120 EUR',acconto:'',depositPaid:'',amountPaid:'',paymentStatus:'da_saldare',status:'non_bloccato',time:'09:00',orarioInizio:'09:00',orarioRitrovo:'09:00',sottocategoria:'Museo',category:'visita'};
    const paidQuick={...quick,id:'synthetic-paid-quick',title:'Attività con acconto',acconto:'40 EUR',depositPaid:'40 EUR',time:'15:00',orarioInizio:'15:00',orarioRitrovo:'15:00'};
    const FIXTURES={giorni:[{id:'day_2026-12-01',date:'2026-12-01',title:'Giorno 1',location:'Roma',createdAt:1,updatedAt:1}],attivita:[quick,paidQuick],tappe:[],ristoranti:[],shopping:[],alloggi:[],trasporti:[]};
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
    await page.goto('http://127.0.0.1:5239/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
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
    assert.equal(quickSaved.depositPaid,'');
    // Simulate actual touch gestures through Chromium's input layer, not a direct handler invocation.
    const session=await ctx.newCDPSession(page);
    const holdBadge=async(locator,move=false)=>{
      await locator.scrollIntoViewIfNeeded();
      const bounds=await locator.boundingBox();
      const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
      await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      if(move) await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+30}]});
      await page.waitForTimeout(720);
      await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    };
    await holdBadge(badge,true);
    assert.equal((await readActivityFromDb(page,DB_NAME,quick.id)).cancellation,undefined,'Scrolling cannot cancel a card');
    await holdBadge(badge);
    await quickFront.getByLabel('Spesa effettiva: zero euro').waitFor();
    quickSaved=await readActivityFromDb(page,DB_NAME,quick.id);
    assert.equal(quickSaved.cost,quick.cost);
    assert.equal(quickSaved.paymentStatus,'da_saldare','Long hold must not additionally confirm the price');
    assert.equal(quickSaved.cancellation.refundStatus,'nessun_addebito');
    const paidFront=page.locator('.hounigo-ds-cat-attivita').filter({hasText:paidQuick.title});
    await holdBadge(paidFront.getByTestId('card-recorded-price'));
    const paidDialog=page.getByRole('dialog',{name:'Annullamento attività'});
    await paidDialog.waitFor();
    assert.equal((await readActivityFromDb(page,DB_NAME,paidQuick.id)).depositPaid,'40 EUR');
    assert.equal((await readActivityFromDb(page,DB_NAME,paidQuick.id)).cancellation,undefined);
    await paidDialog.locator('.modal-sheet-footer').getByRole('button',{name:'Chiudi',exact:true}).tap();
    await paidDialog.waitFor({state:'hidden'});
    await page.locator('nav').getByRole('button',{name:'Altro',exact:true}).tap();
    await page.getByRole('button',{name:/Spese & Budget/}).tap();
    const quickBudget=page.locator('[data-expense-id="synthetic-empty"]');
    await quickBudget.getByText(/Non fatta, nessun addebito/).waitFor();
    await quickBudget.getByText(/0,00/).waitFor();
    console.log('PASS tap/reverse, long hold, scroll suppression, paid guard and zero budget on mobile');

  }finally{if(browser)await browser.close();await server.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
