const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const ts = require('typescript');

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

async function readExpenses(page, dbName) {
  return page.evaluate(
    name =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 8);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['spese'], 'readonly');
          const getReq = tx.objectStore('spese').getAll();
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result);
          };
          getReq.onerror = () => reject(getReq.error);
        };
        req.onerror = () => reject(req.error);
      }),
    dbName
  );
}

async function run() {
  const { chromium } = resolvePlaywright();
  const { createServer } = await import(pathToFileURL(path.join(projectRoot, 'node_modules/vite/dist/node/index.js')).href);
  const server = await createServer({
    root: projectRoot,
    plugins: [{
      name: 'expose-local-schedule-for-regression-test',
      transform(code, id) {
        if (id.endsWith('/src/storage/storageService.ts')) {
          return code + '\nObject.defineProperty(window, "__testScheduleStorage", { value: storageService, configurable: true });';
        }
      },
    }],
    define: {
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('demo-hounigo-test'),
      'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('demo-key'),
    },
    server: { host: '127.0.0.1', port: 5261, strictPort: true },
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

    const TRIP_ID='synth-quick-expense';
    const DB_NAME=`ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const date='2026-12-01';
    const FIXTURES={
      giorni:[{id:'day_'+date,date,title:'Giorno test',location:'Roma',createdAt:1,updatedAt:1}],
      tappe: ['02','03','04','06'].map(day => ({
        id: 'day-switch-'+day, titolo:'Tappa QA del '+day, data:'2026-12-'+day,
        orario:'19:00', categoria:'Visita', createdAt:1, updatedAt:1,
      })),
      note:[{id:'qa-deadline',recordKind:'scadenza',title:'Scadenza sintetica',content:'',color:'rose',dueDate:'2026-12-10',dateVerified:true,status:'da_fare',reminderMinutesBefore:0,createdAt:1,updatedAt:1}],
      spese:[{id:'uncertain-day-expense',title:'Importo da controllare',amount:0,originalCost:35,originalCurrency:'NZD',
        currencyUncertain:true,category:'altro',status:'da_saldare',date:'2026-12-02'}]
    };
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
    await page.goto('http://127.0.0.1:5261/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(page, DB_NAME, FIXTURES);
    await page.goto('http://127.0.0.1:5261/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);



    const tools = page.getByTestId('day-quick-tools');
    const open = tools.getByRole('button', { name: /Nuova Spesa/ });
    const docs = tools.getByRole('button', { name: 'Documenti', exact: true });
    await open.waitFor();
    await docs.waitFor();
    const sos = tools.getByRole('button', { name: 'Emergenze e assistenza' });
    await sos.waitFor();
    const [rowBox, expenseBox, docBox, sosBox] = await Promise.all([tools.boundingBox(),open.boundingBox(),docs.boundingBox(),sos.boundingBox()]);
    assert.ok(rowBox && expenseBox && docBox && sosBox && Math.abs(expenseBox.width-docBox.width)<2 &&
      expenseBox.width+docBox.width+sosBox.width >= rowBox.width-18 && [expenseBox,docBox,sosBox].every(box=>box.height>=44 && box.width>=44 && Math.abs(box.y-expenseBox.y)<2),
      'Three labelled controls share the full-width row with comfortable touch targets');
    assert.equal(await page.getByTestId('viaggio-compact-tools').getByRole('button', {name:'Emergenze e assistenza'}).count(),0);
    assert.equal(await page.getByTestId('viaggio-compact-tools').getByRole('button', {name:/Nuova Spesa|^Documenti$/}).count(),0);
    const group = page.getByTestId('viaggio-compact-tools');
    const dayAdd = group.getByRole('button',{name:'Aggiungi alla giornata'});
    await dayAdd.waitFor();
    await group.getByRole('button',{name:/Visualizza scadenze e promemoria/}).waitFor();
    const validateDayRow = async () => {
      const layout = await page.evaluate(()=>{
        const row=document.querySelector('[data-testid="day-program-heading"]');
        const group=row?.querySelector('[data-testid="viaggio-compact-tools"]');
        const rect=row?.getBoundingClientRect();
        return {height:rect?.height,right:rect?.right,oldRow:!!document.querySelector('.oggi-day-strip-intro [data-testid="viaggio-compact-tools"]'),
          items:[...(group?.querySelectorAll('button,label')||[])].map(el=>{const r=el.getBoundingClientRect();return {width:r.width,height:r.height,top:r.top,right:r.right};}),
          overflow:document.documentElement.scrollWidth>window.innerWidth+1};
      });
      assert.equal(layout.items.length,3,'Owner: three actions next to the day heading');
      assert.equal(layout.oldRow,false);
      assert.equal(layout.overflow,false);
      assert.ok(layout.height<=45 && layout.items.every(x=>x.width>=43.5 && x.height>=43.5 && Math.abs(x.top-layout.items[0].top)<1.5 && x.right<=layout.right+1),JSON.stringify(layout));
    };
    await validateDayRow();
    const originalViewport=page.viewportSize();
    await page.setViewportSize({width:320,height:originalViewport.height});
    await validateDayRow();
    await page.setViewportSize(originalViewport);
    console.log('PASS compact organizer controls: three actions in a single 44px row at 393/320 CSS px.');


    const dialog = page.getByRole('dialog', { name: /Nuova Spesa Rapida/ });
    const title = dialog.getByLabel(/Descrizione/);
    const chip = dialog.getByRole('combobox', { name: 'Categoria spesa' });
    const amount = dialog.getByLabel(/Importo/);
    const expenseDate = dialog.getByLabel(/Data della spesa/);
    const save = dialog.getByRole('button', { name: 'Aggiungi Spesa' });

    await open.click();
    await title.fill('Benzina a Nelson');
    assert.equal(await chip.inputValue(), 'carburante');
    await amount.fill('28.5');
    await expenseDate.fill('2026-12-02');
    await save.click();
    await dialog.waitFor({ state:'hidden' });
    let list=await readExpenses(page, DB_NAME);
    let expense=list.find(row=>row.title==='Benzina a Nelson');
    assert.equal(expense.category,'trasporti');
    assert.equal(expense.subcategory,'carburante');
    assert.equal(expense.amount,28.5);
    assert.equal(expense.date,'2026-12-02');

    await page.clock.setFixedTime(new Date('2026-12-01T10:00:01Z'));
    await open.click();
    assert.equal(await chip.inputValue(),'altro');
    await title.fill('Benzina e caffè');
    assert.equal(await chip.inputValue(),'altro');
    await chip.selectOption('shopping');
    await title.fill('Diesel a Nelson');
    assert.equal(await chip.inputValue(),'shopping');
    await amount.fill('10');
    await expenseDate.fill('2026-12-03');
    await save.click();
    await dialog.waitFor({ state:'hidden' });
    list=await readExpenses(page, DB_NAME);
    expense=list.find(row=>row.title==='Diesel a Nelson');
    assert.equal(expense.category,'shopping');
    assert.equal(expense.subcategory,undefined);
    assert.equal(expense.amount,10);
    assert.equal(expense.date,'2026-12-03');

    await open.click();
    assert.equal(await chip.inputValue(),'altro');
    await title.fill('Rifornimento');
    assert.equal(await chip.inputValue(),'carburante');
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:02Z'));
    await title.fill('Spesa per il 4');
    assert.equal(await chip.inputValue(),'shopping');
    await amount.fill('19.25');
    await expenseDate.fill('2026-12-04');
    await save.click();
    await dialog.waitFor({state:'hidden'});
    list=await readExpenses(page, DB_NAME);
    expense=list.find(row=>row.title==='Spesa per il 4');
    assert.equal(expense.category,'shopping');
    assert.equal(expense.amount,19.25);
    assert.equal(expense.date,'2026-12-04');
    console.log('PASS browser: suggerimento, selezione manuale, reset e salvataggio rapido per categoria, importo e data.');

    const dayExpenses=page.getByTestId('itinerary-day-expenses');
    assert.equal(await dayExpenses.count(),0,'no expenses displayed on December 1');
    const calendar=page.getByLabel('Scegli data dal calendario');
    await calendar.fill('2026-12-04');
    await dayExpenses.waitFor();
    assert.equal(await dayExpenses.getAttribute('open'),null);
    assert.match(await dayExpenses.locator('summary').innerText(),/19,25/);
    await dayExpenses.locator('summary').click();
    assert.equal(await dayExpenses.getByText('Spesa per il 4',{exact:true}).isVisible(),true);
    assert.equal(await dayExpenses.getByText('Benzina a Nelson',{exact:true}).count(),0);
    await calendar.fill('2026-12-02');
    await dayExpenses.locator('summary').filter({hasText:'28,50'}).waitFor();
    assert.equal(await dayExpenses.getAttribute('open'),null,'selecting a new day closes the details');
    await dayExpenses.locator('summary').click();
    assert.equal(await dayExpenses.getByText('Benzina a Nelson',{exact:true}).isVisible(),true);
    assert.equal(await dayExpenses.getByText('Importo da controllare',{exact:true}).isVisible(),true);
    assert.equal(await dayExpenses.getByText('Da verificare',{exact:true}).isVisible(),true);
    assert.equal(await dayExpenses.getByText('0,00 €',{exact:true}).count(),0);
    assert.match(await dayExpenses.locator('summary').innerText(),/≈.*28,50/);
    assert.equal(await dayExpenses.getByText('Spesa per il 4',{exact:true}).count(),0);
    await dayExpenses.getByRole('button',{name:'Modifica spesa Benzina a Nelson'}).click();
    const expenseEditor=page.getByRole('dialog',{name:'Modifica spesa'});
    await expenseEditor.getByLabel('Descrizione').fill('Benzina a Nelson aggiornata');
    await expenseEditor.getByRole('button',{name:'Salva spesa'}).click();
    await dayExpenses.getByRole('button',{name:'Modifica spesa Benzina a Nelson aggiornata'}).waitFor();
    assert.equal(await dayExpenses.getByRole('button',{name:'Modifica spesa Benzina a Nelson',exact:true}).count(),0);
    assert.match(await dayExpenses.locator('summary').innerText(),/≈.*28,50/);
    console.log('PASS manual day expense edits update the selected record and preserve amount.');
    // Saving locally must update the visible summary even with a slow store reread.
    await page.evaluate(() => {
      const storage = window.__testScheduleStorage;
      const original = storage.getSpese;
      const gate = new Promise(resolve => { window.releaseExpenseRead = resolve; });
      storage.getSpese = async function (...args) {
        const captured = await original.apply(this, args);
        await gate;
        return captured;
      };
      window.finishExpenseReadTest = () => {
        storage.getSpese = original;
        window.releaseExpenseRead();
      };
      window.dispatchEvent(new Event('roadbook_cloud_synced'));
    });
    try {
      await page.clock.setFixedTime(new Date('2026-12-01T10:00:04Z'));
      await open.click();
      await title.fill('Pranzo in aeroporto QA');
      await amount.fill('12');
      await expenseDate.fill('2026-12-02');
      await save.click();
      await dialog.waitFor({state:'hidden'});
      await dayExpenses.getByRole('button',{name:'Modifica spesa Pranzo in aeroporto QA'}).waitFor({timeout:1500});
      assert.match(await dayExpenses.locator('summary').innerText(),/40,50/);
    } finally {
      await page.evaluate(() => window.finishExpenseReadTest());
    }
    const quickLunch = (await readExpenses(page, DB_NAME)).find(row=>row.title==='Pranzo in aeroporto QA');
    assert.ok(quickLunch, 'fast display is backed by a committed local expense');
    const lunchRow = dayExpenses.getByRole('button',{name:'Modifica spesa Pranzo in aeroporto QA'});
    await lunchRow.click();
    page.once('dialog', dialog => dialog.dismiss());
    await expenseEditor.getByRole('button',{name:'Elimina spesa'}).click();
    assert.ok((await readExpenses(page, DB_NAME)).some(row => row.id === quickLunch.id), 'Cancelled deletion preserves the expense');
    page.once('dialog', dialog => dialog.accept());
    await expenseEditor.getByRole('button',{name:'Elimina spesa'}).click();
    await expenseEditor.waitFor({state:'hidden'});
    assert.ok(!(await readExpenses(page, DB_NAME)).some(row => row.id === quickLunch.id), 'Confirmed UI deletion removes only the chosen expense');
    await dayExpenses.getByRole('button',{name:'Modifica spesa Pranzo in aeroporto QA'}).waitFor({ state:'detached' });
    assert.match(await dayExpenses.locator('summary').innerText(),/28,50/);
    console.log('PASS quick add: day summary updates before a slow reread and does not double count.');
    // Delay one day deterministically, then switch again before it resolves.
    const card = (day) => page.locator('#timeline-card-day-switch-' + day);
    await card('02').waitFor();
    await page.evaluate(() => {
      const storageService = window.__testScheduleStorage;
      const original = storageService.getTimelineForDate.bind(storageService);
      window.daySwitchHeld = 0;
      const gate = new Promise(resolve => { window.releaseDaySwitch = resolve; });
      storageService.getTimelineForDate = async (target, source) => {
        if (target === '2026-12-06') {
          window.daySwitchHeld++;
          await gate;
        }
        return original(target, source);
      };
    });
    await calendar.fill('2026-12-06');
    await page.waitForFunction(() => window.daySwitchHeld > 0);
    assert.equal(await calendar.inputValue(), '2026-12-06');
    assert.equal(await card('02').count(), 0, 'old day must never be shown below the new date');
    await page.getByRole('status').filter({ hasText: 'Caricamento giornata' }).waitFor();
    await calendar.fill('2026-12-04');
    await card('04').waitFor();
    assert.equal(await card('02').count(), 0);
    await page.evaluate(() => window.releaseDaySwitch());
    // The test is local-only, including when a sync event races with the switch.
    await page.evaluate(() => window.dispatchEvent(new Event('roadbook_cloud_synced')));
    await card('04').waitFor();
    await page.waitForTimeout(100);
    assert.equal(await calendar.inputValue(), '2026-12-04');
    assert.equal(await card('06').count(), 0, 'delayed result cannot replace the selected day');
    await calendar.fill('2026-12-03');
    await card('03').waitFor();
    assert.equal(await card('04').count(), 0);
    console.log('PASS day switch: previous cards hidden while loading, stale response ignored, revisit works.');

    await page.evaluate(() => {
      const storage = window.__testScheduleStorage;
      const read = storage.readTripScheduleSource.bind(storage);
      window.scheduleSourceReads = 0;
      storage.readTripScheduleSource = (...args) => {
        window.scheduleSourceReads++;
        return read(...args);
      };
    });
    const swipe = direction => page.locator('.oggi-view').evaluate((root, direction) => {
      const start = direction === 'left' ? 270 : 110;
      const end = direction === 'left' ? 110 : 270;
      const startTouch = new Touch({ identifier: 42, target: root, clientX: start, clientY: 430 });
      const endTouch = new Touch({ identifier: 42, target: root, clientX: end, clientY: 430 });
      root.dispatchEvent(new TouchEvent('touchstart', { touches: [startTouch], bubbles: true }));
      root.dispatchEvent(new TouchEvent('touchmove', { touches: [endTouch], bubbles: true }));
      root.dispatchEvent(new TouchEvent('touchend', { changedTouches: [endTouch], bubbles: true }));
    }, direction);
    await swipe('left');
    await card('04').waitFor();
    assert.equal(await card('03').count(), 0);
    await swipe('right');
    await card('03').waitFor();
    assert.equal(await card('04').count(), 0);
    assert.equal(await page.evaluate(() => window.scheduleSourceReads), 0,
      'a warm swipe must not re-read and normalize the whole trip');

    await seedIndexedDB(page, DB_NAME, {
      tappe: [{ ...FIXTURES.tappe[1], titolo: 'Tappa QA del 03 aggiornata' }],
    });
    await page.evaluate(() => window.dispatchEvent(new Event('roadbook_cloud_synced')));
    await card('03').getByText('Tappa QA del 03 aggiornata', {exact: true}).first().waitFor();
    assert.equal(await page.evaluate(() => window.scheduleSourceReads), 1,
      'a sync must invalidate the snapshot and trigger one new read');
    console.log('PASS swipe: warm navigation shares the snapshot, sync refreshes the selected day.');
    // Give the adjacent-day projection a chance to warm while the current card is already visible.
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const storage = window.__testScheduleStorage;
      const read = storage.getTimelineForDate.bind(storage);
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      window.releaseWarmDay = () => { storage.getTimelineForDate = read; release(); };
      storage.getTimelineForDate = (target, source) => target === '2026-12-04' ? hold.then(() => read(target, source)) : read(target, source);
    });
    await calendar.fill('2026-12-04');
    await card('04').waitFor({timeout:1500});
    assert.equal(await page.getByRole('status').filter({hasText:'Caricamento giornata'}).count(),0,'warm day appears before the delayed read completes');
    assert.equal(await card('03').count(),0);
    await page.evaluate(()=>window.releaseWarmDay());
    // Repeated non-itinerary events never start extra whole-trip reads.
    const beforeUnrelated = await page.evaluate(()=>window.scheduleSourceReads);
    await page.evaluate(()=>{for(let i=0;i<30;i++)window.dispatchEvent(new CustomEvent('roadbook_data_mutated',{detail:{entityType:'settings',data:{id:'trip_mission_v1_auto_award_test'}}}));});
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(()=>window.scheduleSourceReads),beforeUnrelated);
    console.log('PASS warm adjacent date displays while fresh read is delayed; unrelated awards do not reload itinerary.');
    // A cold day under a continuous stream of actual itinerary changes must
    // paint its complete local snapshot rather than restarting indefinitely.
    await page.evaluate(() => {
      const storage=window.__testScheduleStorage;
      const original=storage.getTimelineForDate.bind(storage);
      let release;
      const gate=new Promise(resolve=>{release=resolve;});
      window.coldDayQueued=0;
      storage.getTimelineForDate=(target,source)=>{
        if(target==='2026-12-06'){window.coldDayQueued++;return gate.then(()=>original(target,source));}
        return original(target,source);
      };
      window.releaseColdDay=()=>{storage.getTimelineForDate=original;release();};
      window.syncStorm=setInterval(()=>window.dispatchEvent(new CustomEvent('roadbook_data_mutated',{detail:{entityType:'tappe'}})),25);
    });
    try {
      await calendar.fill('2026-12-06');
      await page.waitForFunction(()=>window.coldDayQueued>0);
      await page.waitForTimeout(300);
      assert.equal(await card('04').count(),0);
      await page.evaluate(()=>window.releaseColdDay());
      await card('06').waitFor({timeout:1500});
      console.log('PASS cold-day read is not starved by continuous itinerary mutations.');
    } finally { await page.evaluate(()=>{clearInterval(window.syncStorm);window.releaseColdDay();}); }
    await calendar.fill('2026-12-03');
    await card('03').waitFor();




    await page.clock.setFixedTime(new Date('2026-12-01T10:00:05Z'));
    await open.click();
    await title.fill('Spesa neozelandese nuova');
    await dialog.getByRole('combobox',{name:'Valuta spesa rapida'}).selectOption('NZD');
    await amount.fill('43.50');
    await expenseDate.fill('2026-12-03');
    await save.click();
    await dialog.waitFor({ state:'hidden' });
    const freshNz = (await readExpenses(page, DB_NAME)).find(row=>row.title==='Spesa neozelandese nuova');
    assert.equal(freshNz.amount,25);
    assert.equal(freshNz.originalCost,43.5);
    assert.equal(freshNz.originalCurrency,'NZD');
    assert.equal(freshNz.conversionType,'stimata');
    const oldNz={id:'spesa_quick_1796119199000',title:'Spesa neozelandese precedente',category:'altro',amount:25,notes:'43.50 NZD',status:'saldato',date:'2026-12-03'};
    await seedIndexedDB(page,DB_NAME,{spese:[oldNz]});
    await page.evaluate(()=>window.dispatchEvent(new Event('roadbook_cloud_synced')));
    await page.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true}).click();
    await page.getByRole('button',{name:/Spese & Budget/}).click();
    const oldRow=page.locator(`[data-expense-id="${oldNz.id}"]`);
    await oldRow.getByText('≈ Cambio stimato',{exact:true}).waitFor();
    assert.match(await oldRow.innerText(),/43,50 NZD/);
    await page.locator(`[data-expense-id="${freshNz.id}"]`).getByText('≈ Cambio stimato',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Per giorno',exact:true}).click();
    const paidByDay=page.getByRole('region',{name:'Spese per giorno'});
    for(const name of [oldNz.title,freshNz.title]) {
      const row = paidByDay.locator('li').filter({hasText:name});
      await row.waitFor();
      assert.match(await row.innerText(),/43,50.*NZ\$|43,50.*NZD|NZ\$.*43,50/);
      assert.match(await row.innerText(),/≈[\s\S]*25,00/);
    }
    const rawOld = (await readExpenses(page,DB_NAME)).find(row=>row.id===oldNz.id);
    assert.deepEqual(rawOld,oldNz,'viewing totals never rewrites legacy data');
    console.log('PASS NZD quick expense: historical and fresh FX estimates labeled in both Budget views; original EUR and NZD kept.');
    await paidByDay.getByRole('button',{name:'Modifica spesa: '+freshNz.title,exact:true}).click();
    const budgetExpenseEditor=page.getByRole('dialog',{name:'Modifica spesa'});
    page.once('dialog', dialog => dialog.accept());
    await budgetExpenseEditor.getByRole('button',{name:'Elimina spesa'}).click();
    await budgetExpenseEditor.waitFor({state:'hidden'});
    await paidByDay.getByText(freshNz.title,{exact:true}).waitFor({state:'detached'});
    const afterBudgetDelete=await readExpenses(page,DB_NAME);
    assert.ok(!afterBudgetDelete.some(row=>row.id===freshNz.id));
    assert.deepEqual(afterBudgetDelete.find(row=>row.id===oldNz.id),oldNz,'Budget deletion preserves other expenses');
    console.log('PASS daily budget editor: manual delete and exact row removal.');

    await page.locator('.app-bottom-nav').getByRole('button',{name:'Viaggio',exact:true}).click();
    await calendar.fill('2026-12-03');
    await dayExpenses.waitFor();

    // The moved Documents shortcut opens the same existing section.
    await docs.click();
    await page.getByText('Documenti del Viaggio',{exact:true}).waitFor();
    await page.locator('.app-bottom-nav').getByRole('button',{name:'Viaggio',exact:true}).click();
    await calendar.fill('2026-12-03');
    await dayExpenses.waitFor();
    await sos.click();
    await page.getByRole('heading',{name:/Assicurazione & SOS/}).waitFor();
    await page.locator('.app-bottom-nav').getByRole('button',{name:'Viaggio',exact:true}).click();
    await calendar.fill('2026-12-03');
    await dayExpenses.waitFor();
    console.log('PASS bottom shortcuts: selected-day expense, documents and SOS navigation preserved.');

    await page.evaluate(()=>{
      sessionStorage.setItem('houni_dev_simulated_role','viewer');
      window.dispatchEvent(new CustomEvent('houni_simulated_role_changed',{detail:{role:'viewer'}}));
    });
    await dayExpenses.waitFor({state:'hidden'});
    console.log('PASS itinerary: dated expenses for selected days only, hidden from guest even with cached records.');
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

const categoryFile = path.join(projectRoot, 'src/utils/manualExpenseCategory.ts');
const compiled = ts.transpileModule(fs.readFileSync(categoryFile, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = {exports:{}};
new Function('module', 'exports', compiled)(mod, mod.exports);
const { resolveManualExpenseCategory, manualExpenseCategoryFields, manualExpenseCategoryChoice } = mod.exports;
assert.equal(resolveManualExpenseCategory('Spesa per il 4'), 'shopping');
assert.equal(resolveManualExpenseCategory('  SPESA   del 4 dicembre  '), 'shopping');
assert.equal(resolveManualExpenseCategory('Spesa 04/12'), 'shopping');
assert.equal(resolveManualExpenseCategory('Spesa alimentare'), 'shopping');
assert.equal(resolveManualExpenseCategory('Spesa taxi'), 'altro');
assert.equal(resolveManualExpenseCategory('Spesa e benzina'), 'altro');
assert.equal(resolveManualExpenseCategory('Spesa per il 54'), 'altro');
assert.equal(resolveManualExpenseCategory('Spesa per il 4', 'altro'), 'altro');
assert.equal(resolveManualExpenseCategory('Spesa per il 4', 'ristoranti'), 'ristoranti');
for (const title of ['benzina', 'Spesa benzina', 'Diesel a Nelson', 'Carburante 30', 'Rifornimento', 'Rifornimento del camper', 'Rifornimento 50 €']){
  assert.equal(resolveManualExpenseCategory(title),'carburante',title);
}
for (const title of ['', 'Benzina e caffè', 'Spesa e carburante', 'Parcheggio distributore diesel', 'Rifornimento provviste', 'Noleggio diesel', 'benzinaio', 'Spuntino', 'Autolavaggio']){
  assert.equal(resolveManualExpenseCategory(title),'altro',title);
}
assert.equal(resolveManualExpenseCategory('diesel','altro'),'altro');
assert.equal(resolveManualExpenseCategory('benzina','shopping'),'shopping');
assert.deepEqual(manualExpenseCategoryFields('carburante'),{category:'trasporti',subcategory:'carburante'});
assert.deepEqual(manualExpenseCategoryFields('shopping'),{category:'shopping'});
assert.equal(manualExpenseCategoryChoice({category:'trasporti',subcategory:'carburante'}),'carburante');
assert.equal(manualExpenseCategoryChoice({category:'shopping',subcategory:'carburante'}),'shopping');
assert.equal(manualExpenseCategoryChoice({category:'x'}),'altro');
console.log('PASS category model: fuel suggestion, explicit override and standalone mapping.');
if (process.argv.includes('--browser')) run().catch(error=>{console.error(error);process.exitCode=1;});
