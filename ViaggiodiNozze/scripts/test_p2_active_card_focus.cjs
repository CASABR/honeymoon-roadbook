const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const projectRoot = path.resolve(__dirname, '..');
const ts = require(path.join(projectRoot, 'node_modules/typescript'));

function resolvePlaywright() {
  for (const candidate of [
    'playwright',
    path.resolve(projectRoot, 'node_modules/playwright'),
    path.resolve(projectRoot, '../node_modules/playwright'),
  ]) {
    try {
      return require(candidate);
    } catch {
      // try next candidate
    }
  }
  return null;
}

function loadTsGraph(entryRelPath, mocks = {}) {
  const cache = new Map();
  function loadFile(absPath) {
    const normalized = path.normalize(absPath);
    if (cache.has(normalized)) return cache.get(normalized).exports;
    const mod = { exports: {} };
    cache.set(normalized, mod);
    const src = fs.readFileSync(normalized, 'utf8');
    const transpiled = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    });
    const fn = new Function('require', 'module', 'exports', transpiled.outputText);
    fn((id) => {
      if (mocks[id]) return mocks[id];
      if (id.startsWith('.')) {
        const base = path.resolve(path.dirname(normalized), id);
        for (const ext of ['', '.ts', '.tsx', '.js']) {
          if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) {
            return loadFile(base + ext);
          }
        }
      }
      return require(id);
    }, mod, mod.exports);
    return mod.exports;
  }
  return loadFile(path.join(projectRoot, entryRelPath));
}

function runUnitTests() {
  const focus = loadTsGraph('src/utils/dayFocusPriority.ts');
  let passed = 0;
  const check = (name, fn) => { fn(); passed += 1; console.log(`[PASS ${passed}] ${name}`); };

  check('Elapsed departure uses scheduled origin timezone, not browser clock; unknown is neutral', () => {
    const status = loadTsGraph('src/utils/transportDepartureStatus.ts');
    const flight = {type:'volo',date:'2026-12-29',departureTime:'08:50',departureLocation:'Ninoy Aquino (NAIA Terminal 3)',departureIata:'MNL',checkInDone:false};
    const snapshot = JSON.stringify(flight);
    assert.equal(status.hasScheduledDepartureElapsed(flight,Date.parse('2026-12-29T08:49:59+08:00')),false);
    assert.equal(status.hasScheduledDepartureElapsed(flight,Date.parse('2026-12-29T17:11:00+08:00')),true);
    assert.equal(status.hasScheduledDepartureElapsed({...flight, departureLocation:'Unknown',departureIata:undefined},Date.parse('2026-12-30T00:00:00Z')),false);
    assert.equal(status.hasScheduledDepartureElapsed({...flight,type:'auto'},Date.parse('2026-12-30T00:00:00Z')),false);
    assert.equal(JSON.stringify(flight), snapshot);
  });
  check('Sequential routes: same terminal variants suppressed; distinct terminals and real legs retained', () => {
    const {getSequentialRouteEndpoints: route} = loadTsGraph('src/utils/sequentialRouteEndpoints.ts');
    const walk={id:'walk',type:'tappa',location:'Da Hotel (150 Newport Blvd, Pasay, Metro Manila) a NAIA Terminal 3 via Runway Manila',coordinate:{lat:14.8,lng:121},originalData:{}};
    const flight={id:'flight',type:'trasporto',location:'Ninoy Aquino (NAIA Terminal 3)',departurePoint:'Ninoy Aquino (NAIA Terminal 3)',arrivalPoint:'Caticlan Airport',coordinate:{lat:14.5,lng:121},originalData:{type:'volo',departureIata:'MNL',arrivalIata:'MPH',coordinate:{lat:14.5,lng:121}}};
    assert.equal(route(walk,flight).samePlace,true);
    assert.equal(route(walk,{...flight, departurePoint:'Ninoy Aquino (NAIA Terminal 2)'}).samePlace,false);
    assert.equal(route({...walk,location:'Hotel near Manila'},flight).samePlace,false);
    assert.equal(route(flight,{...walk,location:'Boracay hotel'}).samePlace,false);
    assert.notDeepEqual(route(flight,{...walk,location:'Boracay hotel'}).from.coordinate,flight.coordinate);
    assert.equal(route({...walk, location:'Da Hotel a NAIA Terminal 3'}, {...flight,departurePoint:'MNL T3'}).samePlace,true);
  });
  check('LIVE: scheduled flight is highlighted only within 60 minutes, across midnight and time zones', () => {
    const { findImminentFlight } = loadTsGraph('src/utils/liveFlightHighlight.ts');
    const departure = Date.parse('2026-12-01T01:00:00+08:00');
    const flight = { id: 'flight', type: 'volo', departureUtcMs: departure };
    const train = { id: 'train', type: 'treno', departureUtcMs: departure - 120000 };
    const later = { id: 'later', type: 'volo', departureUtcMs: departure + 600000 };
    assert.equal(findImminentFlight([flight], departure - 3600001), null);
    assert.equal(findImminentFlight([train, later, flight], departure - 3600000)?.id, 'flight');
    assert.equal(findImminentFlight([flight], departure - 1)?.id, 'flight');
    assert.equal(findImminentFlight([flight], departure), null);
    assert.equal(findImminentFlight([train], departure - 600000), null);
    assert.equal(findImminentFlight([{ ...flight, departureUtcMs: NaN }], departure - 600000), null);
    assert.equal(findImminentFlight([flight], NaN), null);
  });

  check('1. Prima dell inizio viaggio: nessun salto ne evidenziazione', () => {
    const res = focus.resolveTripActiveCard(
      [{ id: 'a1', type: 'attivita', time: '09:00', timeStatus: 'confermato', title: 'Test', location: 'MXP', categoryOrType: 'visita' }],
      '2026-11-28',
      {
        now: new Date(Date.UTC(2026, 10, 20, 11, 0, 0)),
        tripStartDate: '2026-11-28',
        tripEndDate: '2027-01-10',
        activeTimeZone: 'Europe/Rome',
      },
    );
    assert.equal(res.isBeforeTrip, true);
    assert.equal(res.isDuringTrip, false);
    assert.equal(res.defaultSelectedDate, '2026-11-28');
    assert.equal(res.activeItemId, null);
    assert.equal(res.scrollItemId, null);
    assert.equal(res.reason, 'before_trip');
  });

  check('2. Durante il viaggio: seleziona giorno locale corretto e evidenzia card in corso su fuso Pechino', () => {
    const res = focus.resolveTripActiveCard(
      [
        {
          id: 'trn_ca950', type: 'trasporto', time: '05:30', title: 'Arrivo PEK', location: 'PEK', categoryOrType: 'volo',
          originalData: { id: 'trn_ca950', type: 'volo', departureLocation: 'Pechino PEK', departureTimeZone: 'Asia/Shanghai', status: 'prenotato' },
        },
        {
          id: 'att_mutianyu', type: 'attivita', time: '08:30', timeStatus: 'confermato', title: 'Mutianyu', location: 'Mutianyu', categoryOrType: 'natura',
          originalData: { id: 'att_mutianyu', duration: '4h', timeStatus: 'confermato', coordinate: { lat: 40.4319, lng: 116.5704 } },
        },
        {
          id: 'tappa_pm', type: 'tappa', time: '14:00', timeStatus: 'indicativo', title: 'Piazza', location: 'Pechino', categoryOrType: 'Tappa',
          originalData: { id: 'tappa_pm', timeStatus: 'indicativo', indirizzo: 'Pechino' },
        },
      ],
      '2026-11-30',
      {
        now: new Date(Date.UTC(2026, 10, 30, 1, 30, 0)),
        tripStartDate: '2026-11-28',
        tripEndDate: '2027-01-10',
        activeTimeZone: 'Asia/Shanghai',
      },
    );
    assert.equal(res.isDuringTrip, true);
    assert.equal(res.localTodayStr, '2026-11-30');
    assert.equal(res.activeItemId, 'att_mutianyu');
    assert.equal(res.scrollItemId, 'att_mutianyu');
    assert.equal(res.reason, 'ongoing_or_imminent');
  });

  check('3. Giorno con cambio fuso (PEK -> AKL): rispetta fuso di ciascuna card e preferisce orari confermati', () => {
    const res = focus.resolveTripActiveCard(
      [
        {
          id: 'trn_pek_akl', type: 'trasporto', time: '01:05', title: 'Volo CA783', location: 'PEK -> AKL', categoryOrType: 'volo',
          originalData: { id: 'trn_pek_akl', type: 'volo', departureIata: 'PEK', departureLocation: 'Pechino PEK', status: 'prenotato' },
        },
        {
          id: 'tap_ind', type: 'tappa', time: '18:20', timeStatus: 'indicativo', title: 'Passeggiata indicativa', location: 'Auckland', categoryOrType: 'Tappa',
          originalData: { id: 'tap_ind', timeStatus: 'indicativo', indirizzo: 'Auckland' },
        },
        {
          id: 'act_conf', type: 'attivita', time: '18:35', timeStatus: 'confermato', title: 'Cena Sky Tower', location: 'Auckland', categoryOrType: 'cibo',
          originalData: { id: 'act_conf', timeStatus: 'confermato', coordinate: { lat: -36.8485, lng: 174.7633 } },
        },
      ],
      '2026-12-01',
      {
        now: new Date(Date.UTC(2026, 11, 1, 5, 0, 0)),
        tripStartDate: '2026-11-28',
        tripEndDate: '2027-01-10',
        activeTimeZone: 'Pacific/Auckland',
      },
    );
    assert.equal(res.activeItemId, 'act_conf', 'Deve ignorare CA783 gia partito e preferire card confermata entro 25m');
    assert.equal(res.reason, 'upcoming');
  });

  check('4. Navigazione su altro giorno durante il viaggio: non evidenzia ne forza scroll', () => {
    const res = focus.resolveTripActiveCard(
      [{ id: 'x1', type: 'attivita', time: '10:00', timeStatus: 'confermato', title: 'X', location: 'Auckland', categoryOrType: 'visita' }],
      '2026-12-05',
      {
        now: new Date(Date.UTC(2026, 11, 1, 5, 0, 0)),
        tripStartDate: '2026-11-28',
        tripEndDate: '2027-01-10',
        activeTimeZone: 'Pacific/Auckland',
      },
    );
    assert.equal(res.isDuringTrip, true);
    assert.equal(res.isCurrentDay, false);
    assert.equal(res.activeItemId, null);
    assert.equal(res.scrollItemId, null);
    assert.equal(res.reason, 'other_day');
  });

  check('5. Cambio giorno locale: segue oggi, rispetta navigazione manuale e limiti viaggio', () => {
    const follow = (selected, previous, current, manual = false) =>
      focus.resolveFollowingTimelineDate(selected, previous, current, '2026-11-28', '2027-01-10', manual);
    assert.equal(follow('2026-12-03', '2026-12-03', '2026-12-04'), '2026-12-04');
    assert.equal(follow('2026-11-28', '2026-11-27', '2026-11-28'), null);
    assert.equal(follow('2026-11-28', '2026-11-27', '2026-11-29'), '2026-11-29');
    assert.equal(follow('2026-12-03', '2026-12-03', '2026-12-04', true), null);
    assert.equal(follow('2026-12-06', '2026-12-03', '2026-12-04'), null);
    assert.equal(follow('2027-01-10', '2027-01-10', '2027-01-11'), null);
    assert.equal(follow('2026-12-03', '2026-12-03', '2026-12-03'), null);
  });

  check('6. A dinner five hours ahead is not an active card', () => {
    const options = { now: new Date('2026-11-28T14:21:00+01:00'), tripStartDate: '2026-11-28', tripEndDate: '2027-01-10', activeTimeZone: 'Europe/Rome' };
    const dinner = { id: 'dinner', type: 'ristorante', time: '19:30', timeStatus: 'confermato', title: 'Cena', location: 'Milano' };
    const far = focus.resolveTripActiveCard([dinner], '2026-11-28', options);
    assert.equal(far.activeItemId, null);
    assert.equal(far.scrollItemId, null);
    const near = focus.resolveTripActiveCard([dinner], '2026-11-28', { ...options, now: new Date('2026-11-28T18:30:00+01:00') });
    assert.equal(near.activeItemId, 'dinner');
    assert.equal(near.reason, 'upcoming');
  });

  check('7. Scheduled transport stays active until arrival, next stop is the only focus afterward', () => {
    const date = '2026-12-29';
    const options = {tripStartDate:date,tripEndDate:'2026-12-30',activeTimeZone:'Asia/Manila',dayLocation:'Boracay'};
    const transfer = {id:'transfer',type:'trasporto',time:'10:30',categoryOrType:'transfer',originalData:{type:'transfer',status:'prenotato',departureTimeZone:'Asia/Manila',arrivalTime:'12:00',arrivalLocation:'Boracay'}};
    const stop = {id:'next',type:'tappa',time:'12:30',timeStatus:'confermato',location:'Boracay',categoryOrType:'passeggiata'};
    const at = time => focus.resolveTripActiveCard([transfer,stop],date,{...options,now:new Date(date+'T'+time+':00+08:00')});
    assert.equal(at('11:55').activeItemId,'transfer');
    assert.equal(at('12:02').scrollItemId,'next');
    assert.equal(at('12:02').reason,'upcoming');
    assert.equal(at('12:30').reason,'ongoing_or_imminent');
  });
  return passed;
}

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
            const st = tx.objectStore(k);
            st.clear();
            for (const item of data[k]) st.put(item);
          }
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { name: dbName, data: fixtures },
  );
}

async function runBrowserTests() {
  const pw = resolvePlaywright();
  const distIndex = path.join(projectRoot, 'dist/index.html');
  if (!pw || !fs.existsSync(distIndex)) {
    throw new Error('Playwright o dist mancante per verifica E2E P2');
  }
  const useWebKit = process.env.P2_BROWSER === 'webkit';
  const engine = useWebKit ? pw.webkit : pw.chromium;
  const { preview } = await import(pathToFileURL(path.join(projectRoot, 'node_modules/vite/dist/node/index.js')).href);
  const server = await preview({
    root: projectRoot,
    configFile: false,
    base: '/honeymoon-roadbook/',
    preview: { host: '127.0.0.1', port: 5202, strictPort: true },
  });

  let browser;
  try {
    browser = await engine.launch({
      ...(!useWebKit ? {
        executablePath: process.env.CHROME_PATH || undefined,
        args: ['--no-sandbox'],
      } : process.env.HOUNIGO_TEST_WEBKIT_PATH ? {executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH} : {}),
      headless: true,
      timeout: 15000,
    });

    const TRIP_ID = 'local_synth-p2-active-trip';
    const DB_NAME = `ViaggiodiNozzeDB_${encodeURIComponent(TRIP_ID)}`;
    const FIXTURES = {
      giorni: [
        { id: 'd1', date: '2026-11-28', title: 'Partenza Milano', location: 'Milano', createdAt: 1, updatedAt: 1 },
        { id: 'd6', date: '2026-12-03', title: 'Hobbiton & Rotorua', location: 'Rotorua', createdAt: 1, updatedAt: 1 },
        { id: 'd7', date: '2026-12-04', title: 'Wai-O-Tapu', location: 'Rotorua', createdAt: 1, updatedAt: 1 },
      ],
      attivita: [
        { id: 'pre_a1', dayId: 'day_2026-11-28', date: '2026-11-28', title: 'Colazione', time: '08:00', timeStatus: 'confermato', location: 'Milano', category: 'cibo', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'pre_a2', dayId: 'day_2026-11-28', date: '2026-11-28', title: 'Navetta Malpensa', time: '10:00', timeStatus: 'confermato', location: 'Malpensa', category: 'altro', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'pre_a3', dayId: 'day_2026-11-28', date: '2026-11-28', title: 'Check-in banco', time: '12:00', timeStatus: 'confermato', location: 'Malpensa', category: 'altro', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'pre_a4', dayId: 'day_2026-11-28', date: '2026-11-28', title: 'Imbarco gate', time: '15:00', timeStatus: 'confermato', location: 'Malpensa', category: 'altro', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'd6_01', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Colazione Rotorua', time: '08:00', timeStatus: 'confermato', location: 'Rotorua', category: 'cibo', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'd6_02', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Trasferimento Matamata', time: '09:30', timeStatus: 'confermato', location: 'Matamata', category: 'visita', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'd6_03', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Passeggiata lago', time: '11:00', timeStatus: 'indicativo', location: 'Rotorua', category: 'natura', status: 'libero', createdAt: 1, updatedAt: 1 },
        { id: 'd6_04', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Pranzo veloce', time: '12:30', timeStatus: 'indicativo', location: 'Matamata', category: 'cibo', status: 'libero', createdAt: 1, updatedAt: 1 },
        { id: 'd6_ind_1400', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Sosta foto indicativa', time: '14:00', timeStatus: 'indicativo', location: 'Hobbiton', category: 'visita', status: 'libero', createdAt: 1, updatedAt: 1 },
        { id: 'act_target_1425', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Tour Confermato Hobbiton', time: '14:25', orarioInizio: '14:25', timeStatus: 'confermato', timeZone: 'Pacific/Auckland', duration: '2h', location: 'Hobbiton Movie Set', category: 'visita', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'd6_07', dayId: 'day_2026-12-03', date: '2026-12-03', title: 'Te Pa Tu Serale', time: '18:30', timeStatus: 'confermato', timeZone: 'Pacific/Auckland', location: 'Rotorua', category: 'cultura', status: 'prenotato', createdAt: 1, updatedAt: 1 },
        { id: 'd7_01', dayId: 'day_2026-12-04', date: '2026-12-04', title: 'Parco Geotermico', time: '09:00', timeStatus: 'confermato', timeZone: 'Pacific/Auckland', location: 'Rotorua', category: 'natura', status: 'prenotato', createdAt: 1, updatedAt: 1 },
      ],
      tappe: [],
      note: [{id:'qa-deadline',recordKind:'scadenza',title:'Scadenza sintetica',content:'',color:'rose',dueDate:'2026-12-10',dateVerified:true,status:'da_fare',reminderMinutesBefore:0,createdAt:1,updatedAt:1}],
      ristoranti: [],
      shopping: [],
      alloggi: [],
      trasporti: [],
    };

    const initAppStorage = ({ tripId }) => {
      sessionStorage.setItem('hounigo_motion_splash_seen_v1', '1');
      localStorage.setItem('houni_authenticated', 'true');
      localStorage.setItem('houni_trip_id', tripId);
      // Read-only timing fixture: no Firebase identity or edit permission.
      localStorage.setItem('houni_device_role', 'viewer');
      localStorage.setItem('houni_onboarding_completed_v1', 'true');
      localStorage.setItem('walkthrough_seen', 'true');
      localStorage.setItem('ios_install_prompt_dismissed', 'true');
      localStorage.setItem('hounigo_predeparture_dismissed_v1', 'true');
      localStorage.setItem('roadbook_trip_config', JSON.stringify({ id: tripId, title: 'Test P2 Viaggio', startDate: '2026-11-28', endDate: '2026-12-10' }));
    };

    // Caso E2E A: Prima dell'inizio del viaggio -> nessun salto né evidenziazione
    {
      const ctxPre = await browser.newContext({ viewport: { width: 393, height: 852 }, timezoneId: 'Europe/Rome', serviceWorkers: 'block' });
      await ctxPre.clock.install({ time: new Date('2026-11-20T12:00:00+01:00') });
      await ctxPre.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
      await ctxPre.addInitScript(initAppStorage, { tripId: TRIP_ID });
      const page = await ctxPre.newPage();
      const pageErrors = [];
      page.on('pageerror', err => pageErrors.push(err.message));

      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
      await seedIndexedDB(page, DB_NAME, FIXTURES);
      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#timeline-card-pre_a1', { timeout: 8000 });
      await page.waitForTimeout(600);

      const preState = await page.evaluate(() => {
        const mainEl = document.querySelector('[data-main-scroll-container]');
        const dateInput = document.querySelector('input[type="date"][aria-label="Scegli data dal calendario"]');
        return {
          scrollY: Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, mainEl?.scrollTop || 0),
          activeCount: document.querySelectorAll('[data-active-card="true"]').length,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          selectedDateVal: dateInput ? dateInput.value : '',
          body: document.body.innerText,
        };
      });
      assert.equal(pageErrors.length, 0, `Pre-trip pageErrors: ${pageErrors.join(' | ')}`);
      assert.equal(preState.scrollY, 0, 'Pre-viaggio NON deve scorrere automaticamente');
      assert.equal(preState.activeCount, 0, 'Pre-viaggio NON deve evidenziare nessuna card come attiva adesso');
      assert.equal(preState.overflow, false, 'Pre-viaggio senza overflow');
      assert.equal(preState.selectedDateVal, '2026-11-28', 'Pre-viaggio deve restare su giorno 1 (2026-11-28)');
      await Promise.race([ctxPre.close().catch(() => {}), new Promise(r => setTimeout(r, 1000))]);
      console.log('[PASS E2E A] Pre-viaggio: nessun salto automatico e nessuna falsa card attiva.');
    }

    // Caso E2E B: Durante il viaggio (2026-12-03 14:18 NZDT) -> seleziona giorno locale 3 Dic, scorre UNA volta a Hobbiton Confermato (14:25), evidenzia, non blocca navigazione manuale o modali
    {
      const ctxTrip = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, timezoneId: 'Pacific/Auckland', serviceWorkers: 'block' });
      await ctxTrip.clock.install({ time: new Date('2026-12-03T14:18:00+13:00') });
      await ctxTrip.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
      await ctxTrip.addInitScript(initAppStorage, { tripId: TRIP_ID });
      await ctxTrip.addInitScript(() => {
        window.__dayMotionCalls = [];
        const originalAnimate = Element.prototype.animate;
        if (!originalAnimate) return;
        Element.prototype.animate = function(frames, options) {
          if (this.getAttribute('data-testid') === 'day-motion-surface') {
            window.__dayMotionCalls.push({ frames, options, date: document.querySelector('input[aria-label="Scegli data dal calendario"]')?.value });
          }
          return originalAnimate.call(this, frames, options);
        };
      });
      await ctxTrip.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.setProperty('--app-safe-top', '47px');
      }, { once: true }));
      const page = await ctxTrip.newPage();
      const pageErrors = [];
      page.on('pageerror', err => pageErrors.push(err.message));

      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/manifest.webmanifest', { waitUntil: 'domcontentloaded' });
      await seedIndexedDB(page, DB_NAME, FIXTURES);
      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#timeline-card-act_target_1425', { timeout: 8000 });
      await page.waitForTimeout(800);

      const tripState = await page.evaluate(() => {
        const card = document.getElementById('timeline-card-act_target_1425');
        const rect = card ? card.getBoundingClientRect() : null;
        const mainEl = document.querySelector('[data-main-scroll-container]');
        const dateInput = document.querySelector('input[type="date"][aria-label="Scegli data dal calendario"]');
        return {
          scrollY: Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, mainEl?.scrollTop || 0),
          activeAttr: card?.getAttribute('data-active-card'),
          activeTotal: document.querySelectorAll('[data-active-card="true"]').length,
          selectedDateVal: dateInput ? dateInput.value : '',
          cardTop: rect?.top ?? -1,
          cardBottom: rect?.bottom ?? -1,
          viewportHeight: window.innerHeight,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          body: document.body.innerText,
        };
      });

      assert.equal(pageErrors.length, 0, `Trip pageErrors: ${pageErrors.join(' | ')}`);
      assert.equal(tripState.selectedDateVal, '2026-12-03', 'Deve selezionare il giorno locale corrente 2026-12-03');
      assert.equal(await page.evaluate(() => window.__dayMotionCalls.length), 0, 'No day animation on first entry');
      assert.equal(await page.locator('#timeline-card-act_target_1425').evaluate(el => getComputedStyle(el).animationName), 'none',
        'Timeline is immediately readable without staggered entry');
      assert.ok(tripState.body.includes('OGGI IN CORSO'), 'Deve mostrare badge OGGI IN CORSO');
      assert.equal(tripState.activeTotal, 1, 'Una sola card deve essere evidenziata');
      assert.equal(tripState.activeAttr, 'true', 'Deve evidenziare act_target_1425 confermata e non d6_ind_1400 indicativa');
      assert.ok(tripState.scrollY > 50, `Deve scorrere una volta alla card attiva (scrollY=${tripState.scrollY})`);
      assert.ok(tripState.cardTop >= -40 && tripState.cardBottom <= tripState.viewportHeight + 80, 'La card attiva deve essere centrata nella viewport');
      assert.equal(tripState.overflow, false, 'Nessun overflow orizzontale su 393px con card attiva');

      const ongoing = page.locator('#timeline-card-act_target_1425');
      assert.equal(await ongoing.locator('.hounigo-card-active-now').count(), 1, 'Only the imminent confirmed activity gets a frame');
      assert.equal(await ongoing.locator('.hounigo-card-active-label').textContent(), 'Attiva adesso');

      // Cold loads with a fixed local clock prove the labels are presentation,
      // not a second active card or a change to the scroll target.
      await page.clock.setSystemTime(new Date('2026-12-03T15:10:00+13:00'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ongoing.locator('.hounigo-card-active-label').waitFor();
      const nextStop = page.locator('#timeline-card-d6_07');
      await nextStop.getByText('Prossimo impegno', {exact:true}).waitFor();
      const focusBox=await nextStop.getByTestId('timeline-focus-tools').boundingBox();
      if (focusBox) assert.ok(focusBox.height < 30, 'Upcoming label is a small badge, not a second toolbar');
      assert.equal(await page.locator('.hounigo-card-active-now').count(), 1);
      assert.equal(await nextStop.locator('.hounigo-card-active-now').count(), 0);
      assert.equal(await nextStop.locator('.hounigo-card-upcoming-label').count(), 1);

      await page.clock.setSystemTime(new Date('2026-12-03T13:30:00+13:00'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.hounigo-card-upcoming-label').getByText('Tra poco', {exact:true}).waitFor();
      assert.equal(await page.locator('.hounigo-card-active-now').count(), 0);
      assert.equal(await page.locator('.hounigo-card-focus-next').count(), 1, 'The upcoming reference alone has a distinct frame');
      assert.equal(await ongoing.getAttribute('data-reference-card'), 'true');
      await page.waitForTimeout(350);
      const nextGeometry = await ongoing.evaluate(card => {
        const header = document.querySelector('.app-mobile-header')?.getBoundingClientRect();
        const calendar = document.querySelector('#oggi-calendario')?.getBoundingClientRect();
        return {top:card.getBoundingClientRect().top, safeTop:Math.max(header?.bottom || 0,calendar?.bottom || 0), gradient:getComputedStyle(card.querySelector('.hounigo-ds-card-body')).backgroundImage};
      });
      assert.ok(nextGeometry.top >= nextGeometry.safeTop - 3, JSON.stringify(nextGeometry));
      assert.ok(nextGeometry.top <= nextGeometry.safeTop + 70, 'The selected card starts below the pinned calendar, not at the bottom of the screen');
      assert.ok(nextGeometry.gradient.includes('linear-gradient'), 'Editorial category tint is visible in the body');
      const quietFocus = await ongoing.evaluate(card => {
        const wrap = card.querySelector('.hounigo-card-focus-next');
        const body = wrap.querySelector('.hounigo-ds-card');
        const time = body.querySelector('.hounigo-ds-time-stamp');
        return {
          background: getComputedStyle(wrap).backgroundColor,
          padding: getComputedStyle(wrap).paddingTop,
          border: getComputedStyle(body).borderLeftWidth,
          timeFont: getComputedStyle(time).fontFamily,
          bodyFont: getComputedStyle(body).fontFamily,
        };
      });
      assert.equal(quietFocus.background, 'rgba(0, 0, 0, 0)', 'No saturated outer reference shell');
      assert.equal(quietFocus.padding, '0px', 'No additional frame thickness');
      assert.equal(quietFocus.border, '1px', 'Reference uses one fine border');
      assert.equal(quietFocus.timeFont, quietFocus.bodyFont, 'Time uses the card typography');


      await page.clock.setSystemTime(new Date('2026-12-03T14:18:00+13:00'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ongoing.locator('.hounigo-card-active-label').waitFor();

      assert.equal(await page.getByText('Spunto di oggi · facoltativo',{exact:true}).count(),0);
      assert.equal(await page.getByTestId('viaggio-compact-tools').getByTestId('day-quick-tools').count(),0);
      assert.equal(await page.getByTestId('day-quick-tools').count(),1);
      assert.equal(await page.getByTestId('viaggio-compact-tools').getByRole('button',{name:'Emergenze e assistenza'}).count(),0);
      assert.equal(await page.getByTestId('day-quick-tools').getByRole('button',{name:'Emergenze e assistenza'}).count(),1);
      const deadlineButton=page.getByRole('button',{name:'Visualizza scadenze e promemoria: 1 scadenze'});
      await deadlineButton.waitFor();
      assert.equal(await deadlineButton.locator('svg.lucide-list-checks').count(),1);
      assert.equal(await deadlineButton.innerText(),'1','Scadenze retains its count');
      const assertCompactProgramTools = async () => {
        const layout = await page.evaluate(() => {
          const heading = document.querySelector('[data-testid="day-program-heading"]');
          const controls = heading?.querySelector('[data-testid="viaggio-compact-tools"]');
          const items = [...(controls?.querySelectorAll('button,label') || [])].map(el=>{
            const r=el.getBoundingClientRect();return {top:r.top,bottom:r.bottom,width:r.width,height:r.height,right:r.right};
          });
          const row = heading?.getBoundingClientRect();
          return {count:items.length, items, row:row&&{top:row.top,bottom:row.bottom,height:row.height,right:row.right},
            overflow:document.documentElement.scrollWidth>window.innerWidth+1,
            oldRow:!!document.querySelector('.oggi-day-strip-intro [data-testid="viaggio-compact-tools"]')};
        });
        assert.equal(layout.count,2,'Read-only fixture: Scadenze and note share a row; add remains hidden');
        assert.equal(layout.oldRow,false,'No separate tool row below the cover');
        assert.equal(layout.overflow,false,'No horizontal overflow');
        assert.ok(layout.row.height<=45 && layout.items.every(x=>x.height>=43.5 && x.width>=43.5 && Math.abs(x.top-layout.items[0].top)<1.5 && x.right<=layout.row.right+1), 'Compact single-row layout: '+JSON.stringify(layout));
      };
      await assertCompactProgramTools();
      const assertIntegratedCalendar = async () => {
        const layout = await page.evaluate(() => {
          const selected = document.querySelector('[data-selected-day-chip="true"]');
          const input = document.querySelector('input[type="date"][aria-label="Scegli data dal calendario"]');
          const day = selected?.querySelector('button[aria-current="date"]');
          const d = day?.getBoundingClientRect();
          const c = input?.getBoundingClientRect();
          return { count:document.querySelectorAll('input[aria-label="Scegli data dal calendario"]').length,
            inside:!!selected?.contains(input), strip:!!selected?.closest('#oggi-calendario'),
            day:d&&{left:d.left,right:d.right,top:d.top,height:d.height,width:d.width},
            calendar:c&&{left:c.left,right:c.right,top:c.top,height:c.height,width:c.width} };
        });
        assert.ok(layout.count===1 && layout.inside && layout.strip && layout.day && layout.calendar &&
          layout.day.width>=44 && layout.calendar.width>=43.5 && layout.calendar.height>=43.5 &&
          layout.calendar.left>=layout.day.right-.5 && Math.abs(layout.calendar.top-layout.day.top)<1.5, JSON.stringify(layout));
      };
      await assertIntegratedCalendar();
      const originalWidth=page.viewportSize();
      await page.setViewportSize({width:320,height:originalWidth.height});
      await page.waitForTimeout(100);
      await assertCompactProgramTools();
      await assertIntegratedCalendar();
      const versionControl = page.locator('header.app-mobile-header [data-testid="app-version-button"]');
      const versionGeometry = await versionControl.evaluate(el => {
        const r=el.getBoundingClientRect();
        return {x:r.x,right:r.right,width:r.width,viewport:innerWidth};
      });
      assert.ok(versionGeometry.x>=0 && versionGeometry.right<=versionGeometry.viewport && versionGeometry.width>=43.5,'Version control must fit at 320px: '+JSON.stringify(versionGeometry));
      await versionControl.click();
      const versionDialog=page.getByRole('dialog',{name:'Informazioni su HOUNIGO'});
      await versionDialog.waitFor({state:'visible'});
      assert.ok((await versionDialog.innerText()).includes('HOUNIGO v'+require(path.join(projectRoot,'package.json')).version));
      await page.keyboard.press('Escape');
      await versionDialog.waitFor({state:'hidden'});
      await page.setViewportSize(originalWidth);
      await page.waitForTimeout(100);
      console.log('[PASS E2E compact tools] Read-only day tools in one 44px row at 393 and 320px.');

      assert.equal(await page.locator('#oggi-programma').getByRole('button',{name:'Vai alla card di riferimento'}).count(),0);
      assert.equal(await page.locator('#oggi-programma').getByRole('button',{name:'Apri tutte le tappe'}).count(),0);
      assert.ok(await page.evaluate(() => Boolean(document.getElementById('oggi-programma').compareDocumentPosition(document.querySelector('[data-testid="day-quick-tools"]')) & Node.DOCUMENT_POSITION_FOLLOWING)),
        'Daily tools are below the itinerary, not above the first card');
      const strip = page.getByRole('region', {name:'Giorni del viaggio'});
      await page.waitForFunction(() => {
        const strip = document.getElementById('oggi-calendario');
        const shell = document.querySelector('.app-mobile-header');
        return window.scrollY > 50 && Math.abs(strip.getBoundingClientRect().top - shell.getBoundingClientRect().bottom) <= 1;
      }, undefined, {timeout: 5000}).catch(async error => {
        const diagnostics = await page.evaluate(() => Array.from(document.querySelectorAll('.app-mobile-header, #oggi-calendario, .oggi-calendar-tools, #timeline-card-act_target_1425, [data-main-scroll-container], .oggi-view')).map(el=>({
          label:el.id||el.className, top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom,
          cssTop:getComputedStyle(el).top, position:getComputedStyle(el).position, overflow:getComputedStyle(el).overflow, scroll:el.scrollTop, pageY:window.scrollY
        })));
        throw new Error(error.message + '\n' + JSON.stringify(diagnostics));
      });
      await page.waitForTimeout(500);
      const pinned = await page.evaluate(() => {
        const rect = el => ({top: el.getBoundingClientRect().top, bottom:el.getBoundingClientRect().bottom});
        const strip = document.getElementById('oggi-calendario');
        const shell = document.querySelector('.app-mobile-header');
        const tools = document.querySelector('.oggi-calendar-tools');
        const scroller = strip.firstElementChild;
        return {strip: rect(strip), shell: rect(shell), tools:rect(tools),
          focus:rect(document.getElementById('timeline-card-act_target_1425')),
          overflow:scroller.scrollWidth > scroller.clientWidth, scrollLeft:scroller.scrollLeft,
          strips:document.querySelectorAll('#oggi-calendario').length};
      });
      assert.equal(pinned.strips, 1, 'Do not render a duplicate calendar when it is pinned');
      assert.ok(pinned.shell.bottom >= 100, 'Simulate the native top inset');
      assert.ok(Math.abs(pinned.strip.top - pinned.shell.bottom) <= 1, 'The same strip pins right below the safe-area-aware app header: ' + JSON.stringify(pinned));
      assert.ok(pinned.tools.bottom < pinned.strip.top, 'Calendar tools and editorial header scroll away');
      assert.ok(pinned.strip.bottom <= pinned.focus.top + 1, 'Auto-focused card is not covered by the pinned strip: ' + JSON.stringify(pinned));
      assert.ok(pinned.overflow, 'The pinned row still has horizontal overflow for more days');
      // Regression: the real iPhone PWA intermittently left a safe-area-sized
      // gap between two independent sticky layers. The visible calendar must
      // physically belong to the same header when pinned, with its inline slot
      // reserved, even when the safe area or visual viewport changes.
      const assertCalendarDock = () => page.waitForFunction(() => {
        const header = document.querySelector('.app-mobile-header');
        const strip = document.getElementById('oggi-calendario');
        const slot = header?.querySelector('[data-viaggio-calendar-slot]');
        const anchor = document.querySelector('.oggi-day-strip-anchor');
        if (!header || !slot || !strip || !anchor || !slot.contains(strip)) return false;
        return document.querySelectorAll('#oggi-calendario').length === 1 &&
          Math.abs(strip.getBoundingClientRect().top - header.getBoundingClientRect().bottom) <= 1.5 &&
          Math.abs(anchor.getBoundingClientRect().height - strip.getBoundingClientRect().height) <= 1.5;
      }, undefined, {timeout:5000});
      await assertCalendarDock();
      await page.evaluate(() => {
        window.__originalCalendar = document.getElementById('oggi-calendario');
        document.documentElement.style.setProperty('--app-safe-top','64px');
        window.dispatchEvent(new Event('resize'));
        window.visualViewport?.dispatchEvent(new Event('resize'));
      });
      await assertCalendarDock();
      await page.evaluate(() => document.documentElement.style.setProperty('--app-safe-top','47px'));
      await assertCalendarDock();
      assert.equal(await page.evaluate(()=>window.__originalCalendar===document.getElementById('oggi-calendario')), true,
        'A viewport/safe-area change keeps the same calendar DOM');
      console.log('[PASS E2E calendar] One header anchor through safe-area/viewport changes, with no floating gap.');

      if (useWebKit) {
        // WebKit exposes a real horizontal scroll surface but no CDP touch injection.
        await strip.evaluate(el => el.firstElementChild.scrollBy({left:145,behavior:'instant'}));
      } else {
        const stripeBounds = await strip.boundingBox();
        const session = await ctxTrip.newCDPSession(page);
        const touchY = Math.round(stripeBounds.y + stripeBounds.height / 2);
        const fromX = Math.floor(stripeBounds.x + stripeBounds.width * 0.87);
        const points = [fromX, fromX-35, fromX-70, fromX-110, fromX-145];
        await session.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:points[0],y:touchY}]});
        for (const x of points.slice(1)) {
          await session.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x,y:touchY}]});
          await page.waitForTimeout(20);
        }
        await session.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
        await page.waitForTimeout(400);
      }
      assert.ok(await strip.evaluate(el => el.firstElementChild.scrollLeft) > pinned.scrollLeft, 'A touch swipe scrolls the horizontal row while pinned');
      assert.equal(await strip.locator('[aria-current="date"]').innerText().then(s=>s.includes('03')), true, 'Horizontal touch swipe scrolls chips rather than changing the day');
      // Selection in the following block should start from the original visible days.
      await strip.evaluate(el => el.firstElementChild.scrollTo({left:0,behavior:'instant'}));

      // Apertura modifica non deve essere interrotta né generare errori
      await page.locator('#timeline-card-act_target_1425').click();
      await page.waitForSelector('text=Dettagli Attività', { timeout: 5000 });
      const dialogMotion = await page.locator('[data-hounigo-modal="true"]').filter({hasText:'Dettagli Attività'}).evaluate(el => ({
        animation:getComputedStyle(el).animationName,transform:getComputedStyle(el).transform
      }));
      assert.equal(dialogMotion.animation,'hounigoSheetReveal','Modal has a lightweight reveal');
      assert.equal(dialogMotion.transform,'none','Modal position and keyboard geometry remain stable');
      await page.locator('button[aria-label="Chiudi"]').first().click().catch(async () => {
        await page.keyboard.press('Escape');
      });
      await page.waitForTimeout(200);

      // Navigazione manuale verso 4 Dic -> non deve tornare indietro ne evidenziare card
      const day4Btn = strip.locator('button').filter({ hasText: /Ven\s*04\s*Dic/i });
      assert.ok(await page.evaluate(() => window.scrollY) > 50, 'Start below the day heading');
      await day4Btn.tap();
      await page.waitForSelector('#timeline-card-d7_01', { timeout: 6000 });
      assert.equal(await page.evaluate(() => window.scrollY), 0, 'A different day starts at the top');
      await page.waitForFunction(() => window.__dayMotionCalls.length === 1);
      const reveal = await page.evaluate(() => window.__dayMotionCalls[0]);
      assert.equal(reveal.date,'2026-12-04');
      assert.equal(reveal.options.duration,170);
      assert.ok(reveal.frames[0].opacity>=.8 && reveal.frames[1].opacity===1 &&
        reveal.frames.every(frame=>!('transform' in frame)), 'Only a subtle opacity reveal, no position changes');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('roadbook_data_mutated')));
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => window.__dayMotionCalls.length),1,'A same-day refresh does not replay the animation');
      await page.waitForFunction(() => {
        const strip = document.getElementById('oggi-calendario');
        return document.querySelector('.oggi-day-strip-anchor')?.contains(strip) &&
          strip === window.__originalCalendar &&
          !document.querySelector('[data-viaggio-calendar-slot]')?.children.length;
      }, undefined, {timeout:5000});

      await page.waitForTimeout(450);
      assert.equal(await page.locator('[data-active-card="true"]').count(), 0, 'Altro giorno non deve mostrare evidenziazione attiva');
      const firstStop = page.locator('#timeline-card-d7_01');
      await firstStop.getByText('Prima tappa', {exact:true}).waitFor();
      assert.equal(await page.getByText('Prima tappa', {exact:true}).count(), 1, 'No duplicate first-stop announcement');
      const firstStopActions = firstStop.getByTestId('first-stop-actions');
      if (await firstStopActions.count()) {
        assert.equal(await firstStopActions.getByRole('button',{name:'Aggiungi',exact:true}).count(),1);
      }
      assert.equal(await firstStop.locator('.hounigo-card-upcoming-label').count(), 1);
      assert.equal(await firstStop.locator('.hounigo-card-active-now').count(), 0);

      // Returning explicitly to today reveals its relevant card once, then leaves manual scroll alone.
      const day3Btn = page.locator('button').filter({ hasText: /Gio\s*03\s*Dic/i }).first();
      await page.emulateMedia({reducedMotion:'reduce'});
      await day3Btn.click();
      await page.waitForSelector('#timeline-card-act_target_1425', { timeout: 6000 });
      assert.equal(await page.evaluate(() => window.__dayMotionCalls.length),1,'Reduced motion prevents day transition animation');
      await page.locator('#timeline-card-act_target_1425').click();
      await page.waitForSelector('text=Dettagli Attività', {timeout:5000});
      assert.equal(await page.locator('[data-hounigo-modal="true"]').filter({hasText:'Dettagli Attività'}).evaluate(el=>getComputedStyle(el).animationName),'none',
        'Reduced motion disables sheet reveal');
      await page.locator('button[aria-label="Chiudi"]').first().click().catch(async()=>page.keyboard.press('Escape'));
      await page.emulateMedia({reducedMotion:'no-preference'});
      console.log('[PASS E2E motion] One intentional reveal, no initial or sync replay, reduced motion and stable sheets.');
      await page.waitForFunction(() => {
        const target = document.getElementById('timeline-card-act_target_1425');
        const strip = document.getElementById('oggi-calendario');
        const top = target?.getBoundingClientRect().top;
        return window.scrollY > 50 && top >= strip?.getBoundingClientRect().bottom - 2 && top < innerHeight;
      }, undefined, { timeout: 6000 });
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        const mainEl = document.querySelector('[data-main-scroll-container]');
        if (mainEl) mainEl.scrollTop = 0;
      });
      await page.waitForTimeout(500);
      const scrollAfterReturn = await page.evaluate(() => {
        const mainEl = document.querySelector('[data-main-scroll-container]');
        return Math.max(window.scrollY || 0, document.documentElement.scrollTop || 0, mainEl?.scrollTop || 0);
      });
      assert.equal(scrollAfterReturn, 0, 'Non riscorre durante la navigazione manuale della stessa visita');

      // Outside the highlight window the same "Prossimo impegno" card is revealed,
      // both on a section re-entry and on a real visibility lifecycle.
      await page.clock.setSystemTime(new Date('2026-12-03T16:45:00+13:00'));
      const dock = page.getByRole('navigation', {name:'Navigazione del viaggio'});
      const assertNextInView = () => page.waitForFunction(() => {
        const card = document.getElementById('timeline-card-d6_07');
        const dock = document.querySelector('.app-bottom-nav-dock');
        const strip = document.getElementById('oggi-calendario');
        if (!card || !dock || !strip) return false;
        const top = card.getBoundingClientRect().top;
        return window.scrollY > 50 && top >= strip.getBoundingClientRect().bottom - 2 && top + 44 < dock.getBoundingClientRect().top;
      }, undefined, {timeout:8000});
      await dock.getByRole('button', {name:'Altro',exact:true}).tap();
      await page.locator('#timeline-card-d6_07').waitFor({state:'detached'});
      await dock.getByRole('button', {name:'Viaggio',exact:true}).tap();
      await assertNextInView();
      await nextStop.getByText('Prossimo impegno', {exact:true}).waitFor();
      await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      await strip.locator('[aria-current="date"]').tap();
      await assertNextInView();
      assert.equal(await nextStop.getAttribute('data-active-card'), null, 'A distant stop is not presented as ongoing');

      await strip.locator('button').filter({ hasText: /Ven\s*04\s*Dic/i }).tap();
      await page.locator('#timeline-card-d7_01').waitFor();
      await page.evaluate(() => {
        const setVisibility = value => {
          Object.defineProperty(document,'visibilityState',{configurable:true,value});
          document.dispatchEvent(new Event('visibilitychange'));
        };
        setVisibility('hidden');
        setVisibility('visible');
        delete document.visibilityState;
      });
      await assertNextInView();
      await page.reload({waitUntil:'domcontentloaded'});
      await assertNextInView();
      const assertDockAtBottom = () => page.waitForFunction(() => {
        const anchor = document.querySelector('[data-testid="mobile-nav-anchor"]');
        const nav = anchor?.querySelector('nav.app-bottom-nav');
        if (!anchor || !nav) return false;
        const outer = anchor.getBoundingClientRect();
        const inner = nav.getBoundingClientRect();
        const viewport = window.visualViewport;
        const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
        return getComputedStyle(anchor).position === 'fixed' &&
          getComputedStyle(anchor).transform === 'none' &&
          getComputedStyle(nav).position === 'relative' &&
          getComputedStyle(nav).transform === 'none' &&
          outer.height > 40 && Math.abs(outer.bottom - bottom) < 3 &&
          Math.abs(inner.bottom - outer.bottom) < 2;
      }, undefined, {timeout:8000});
      await assertDockAtBottom();
      await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
      await assertDockAtBottom();
      const originalViewport=page.viewportSize();
      await page.setViewportSize({width:originalViewport.width,height:Math.round(originalViewport.height*0.68)});
      await assertDockAtBottom();
      await page.setViewportSize(originalViewport);
      await assertDockAtBottom();
      await dock.getByRole('button',{name:'Altro',exact:true}).tap();
      await assertDockAtBottom();
      await dock.getByRole('button',{name:'Viaggio',exact:true}).tap();
      await assertDockAtBottom();
      console.log('[PASS E2E dock] Single fixed viewport anchor through scroll, resize, restoration and section changes.');
      console.log('[PASS E2E B2] Prossimo impegno lontana, ritorno da Altro, riapertura app e ricarica.');
      // Cold opening late in a multi-day trip: the active chip must be visible
      // immediately, not the first days of November far off the chosen date.
      await page.clock.setSystemTime(new Date('2026-12-09T08:00:00+13:00'));
      await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>{
        const strip=document.getElementById('oggi-calendario');
        const chip=strip?.querySelector('[aria-current="date"]');
        if(!strip||!chip||!chip.textContent.includes('09')) return false;
        const c=chip.getBoundingClientRect(),r=strip.firstElementChild.getBoundingClientRect();
        return c.left>=r.left-1 && c.right<=r.right+1 && strip.firstElementChild.scrollLeft>100;
      },undefined,{timeout:5000});
      console.log('[PASS E2E calendar] Current day remains visible on a cold opening late in the trip.');


      await Promise.race([ctxTrip.close().catch(() => {}), new Promise(r => setTimeout(r, 1000))]);
      console.log('[PASS E2E B] Durante il viaggio: giorno locale corretto, evidenziazione discreta, scroll singolo non invasivo.');
    }

    // Reproduce the screenshot on a synthetic itinerary without touching a real trip.
    {
      const ctx = await browser.newContext({viewport:{width:393,height:852},isMobile:true,hasTouch:true,timezoneId:'Asia/Manila',serviceWorkers:'block'});
      await ctx.clock.install({time:new Date('2026-12-03T17:11:00+08:00')});
      await ctx.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
      await ctx.addInitScript(initAppStorage,{tripId:TRIP_ID});
      const page=await ctx.newPage();
      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/manifest.webmanifest',{waitUntil:'domcontentloaded'});
      const date='2026-12-03', base={createdAt:1,updatedAt:1,date};
      await seedIndexedDB(page,DB_NAME,{...FIXTURES,
        giorni:[{...base,id:'test-day',title:'Synthetic day',location:'Manila'}],
        tappe:[{...base,id:'terminal-walk',data:date,titolo:'Passeggiata verso aeroporto',orario:'06:45',timeStatus:'confermato',indirizzo:'Da Hotel a NAIA Terminal 3 via Runway Manila'}],
        attivita:[{...base,id:'afternoon-test',dayId:'day_2026-12-03',title:'Visita serale',time:'17:15',timeStatus:'confermato',location:'Manila',category:'visita',status:'prenotato'}],
        trasporti:[{...base,id:'flight-elapsed',type:'volo',departureLocation:'Ninoy Aquino (NAIA Terminal 3)',departureIata:'MNL',departureTime:'08:50',arrivalLocation:'Caticlan Airport',arrivalIata:'MPH',arrivalTime:'10:00',arrivalDate:date,carrier:'Synthetic Airlines',checkinCutoff:'08:05',status:'prenotato',checkInDone:false}],
        alloggi:[{id:'hotel-test',name:'Synthetic Hotel',checkIn:date,checkOut:'2026-12-04',arrivalTime:'12:00',address:'Manila',createdAt:1,updatedAt:1}]
      });
      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/',{waitUntil:'domcontentloaded'});
      const flight=page.locator('[data-transport-type="volo"]').first();
      await flight.waitFor({timeout:10000});
      assert.equal(await flight.getByText('Partenza trascorsa',{exact:true}).count(),1);
      assert.equal(await flight.getByText('Check-in da fare',{exact:true}).count(),0);
      assert.equal(await flight.getByText('Chiusura check-in',{exact:true}).count(),0);
      await page.locator('#timeline-card-afternoon-test[data-reference-card="true"]').waitFor({timeout:10000});
      const walk=page.locator('#timeline-card-terminal-walk');
      await walk.waitFor({timeout:10000});
      assert.equal(await walk.getByText('Apri rotta',{exact:true}).count(),0);
      const hotel=page.locator('[data-testid="day-lodging-section"]');
      await hotel.getByText('Synthetic Hotel',{exact:true}).waitFor();
      assert.equal(await hotel.getByText('Arrivo previsto',{exact:true}).count(),0);
      assert.equal(await hotel.getByText('Arrivo ore 12:00',{exact:true}).count(),1);
      await ctx.close();
      console.log('[PASS E2E itinerary] Late flight neutral, real reference, no phantom terminal route or duplicated arrival.');
    }

    // The desktop itinerary scrolls inside its own main pane instead of the document.
    {
      const ctxDesktop = await browser.newContext({ viewport: {width:1280,height:720}, timezoneId:'Pacific/Auckland', serviceWorkers:'block' });
      await ctxDesktop.clock.install({ time:new Date('2026-12-03T14:18:00+13:00') });
      await ctxDesktop.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
      await ctxDesktop.addInitScript(initAppStorage, {tripId:TRIP_ID});
      const page = await ctxDesktop.newPage();
      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/manifest.webmanifest', {waitUntil:'domcontentloaded'});
      await seedIndexedDB(page, DB_NAME, FIXTURES);
      await page.goto('http://127.0.0.1:5202/honeymoon-roadbook/', {waitUntil:'domcontentloaded'});
      await page.getByRole('button',{name:'Itinerario Giornaliero'}).click();
      await page.locator('#timeline-card-act_target_1425').waitFor({timeout:8000});
      const pane = page.locator('[data-main-scroll-container]');
      await pane.evaluate(el=>{el.scrollTop = 500;});
      await page.waitForFunction(() => {
        const pane = document.querySelector('[data-main-scroll-container]');
        const strip = document.getElementById('oggi-calendario');
        return pane.scrollTop > 300 && Math.abs(strip.getBoundingClientRect().top - pane.getBoundingClientRect().top) <= 1;
      }, undefined, {timeout: 5000});
      assert.equal(await page.getByRole('complementary').count() > 0, true, 'Kept the regular desktop layout');
      const strip = page.getByRole('region',{name:'Giorni del viaggio'});
      await strip.locator('button').filter({hasText:/Ven\s*04\s*Dic/i}).click();
      await page.locator('#timeline-card-d7_01').waitFor();
      assert.equal(await strip.locator('[aria-current="date"]').innerText().then(s=>s.includes('04')),true);
      assert.equal(await pane.evaluate(el => el.scrollTop), 0, 'A different day resets the desktop pane');
      await ctxDesktop.close();
      console.log('[PASS E2E C] Desktop: sticky day selector inside scroll pane and tappable dates.');
    }
  } finally {
    if (browser) await Promise.race([browser.close().catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
    server.httpServer.closeAllConnections?.();
    await Promise.race([
      typeof server.close === 'function' ? server.close().catch(() => {}) : Promise.resolve(),
      new Promise((resolve) => {
        server.httpServer.close(() => resolve());
        setTimeout(resolve, 1000);
      }),
    ]);
  }
}

(async () => {
  const killer = setTimeout(() => {
    console.error('TIMEOUT: test_p2_active_card_focus exceeded 100s');
    process.exit(2);
  }, 100000);
  killer.unref();

  const unitCount = runUnitTests();
  console.log(`\n=== TEST P2 UNITARI: ${unitCount}/${unitCount} PASS ===`);

  if (!process.argv.includes('--unit-only') && (process.argv.includes('--require-browser') || fs.existsSync(path.join(projectRoot, 'dist/index.html')))) {
    await runBrowserTests();
  }

  clearTimeout(killer);
  if (process.argv.includes('--require-browser')) {
    require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'test_task_atmosphere.cjs')], {stdio:'inherit',timeout:45000});
  }
  console.log('\n=== TEST P2 COMPLETI: SUPERATI ===');
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
