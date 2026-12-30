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
  const { chromium, devices } = resolvePlaywright();
  const { createServer } = await import(pathToFileURL(path.join(projectRoot, 'node_modules/vite/dist/node/index.js')).href);
  const server = await createServer({
    root: projectRoot,
    define: {
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('demo-hounigo-motion'),
      'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('demo-key'),
    },
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const tripId = 'synthetic-stage-trail';
  const date = '2026-12-01';
  const point = (id, titolo, orario, lat, lng, data = date) => ({
    id, titolo, orario, coordinate: {lat,lng}, data, date:data, dayId:'day_'+data,
    status:'pianificato', sottocategoria:'Panorama', createdAt:1, updatedAt:1,
  });
  const fixtures = { tappe: [
    point('a','Belvedere sintetico','09:00',-42.392,173.676),
    point('b','Sentiero sintetico','10:00',-42.411,173.728),
    point('c','Tappa senza orario','',-42.38,173.75),
    point('d','Tappa domani','09:00',-42.4,173.78,'2026-12-02'),
  ] };
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
    for (const reducedMotion of ['no-preference','reduce']) {
      const context = await browser.newContext({...devices['iPhone 15'],reducedMotion,serviceWorkers:'block'});
      const tileZoomLevels = new Set();
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname.endsWith('.tile.openstreetmap.org')) {
          tileZoomLevels.add(url.pathname.split('/')[1]);
          return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZcAAAAASUVORK5CYII=', 'base64') });
        }
        return url.origin === origin ? route.continue() : route.abort();
      });
      await context.addInitScript(({tripId,date})=>{
        sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
        sessionStorage.setItem('houni_dev_simulated_role','owner');
        localStorage.setItem('houni_authenticated','true');
        localStorage.setItem('houni_trip_id',tripId);
        localStorage.setItem('houni_device_role','guida');
        localStorage.setItem('houni_onboarding_completed_v1','true');
        localStorage.setItem('walkthrough_seen','true');
        localStorage.setItem('ios_install_prompt_dismissed','true');
        localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
        localStorage.setItem('roadbook_trip_config',JSON.stringify({id:tripId,title:'Mappa di prova',startDate:date,endDate:'2026-12-04'}));
        localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId,role:'owner',verifiedAt:Date.now()}));
      },{tripId,date});
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => { pageErrors.push(error.message); });
      page.on('console', message => { if (/Maximum update depth exceeded/.test(message.text())) pageErrors.push(message.text()); });
      await page.goto(origin+'/manifest.webmanifest',{waitUntil:'domcontentloaded'});
      await seedIndexedDB(page,'ViaggiodiNozzeDB_'+encodeURIComponent(tripId),fixtures);
      await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
      const nav = page.locator('.app-bottom-nav');
      await nav.getByRole('button',{name:'Mappa',exact:true}).click();
      await page.getByRole('heading',{name:'Mappa Interattiva'}).waitFor();
      const stage = name => page.locator('button').filter({hasText:name});
      await stage('Sentiero sintetico').waitFor();
      await page.locator('.leaflet-tile-loaded').first().waitFor();
      assert.equal(tileZoomLevels.size, 1, 'Initial map needs just one zoom level of tile images');
      const line = page.locator('.hounigo-stage-trail-guide');
      const reveal = page.locator('.hounigo-stage-trail-ink');
      assert.equal(await line.count(),0,'no trail from default selection');
      await stage('Belvedere sintetico').click();
      assert.equal(await line.count(),0,'first stage has no previous stop');
      await stage('Sentiero sintetico').click();
      await line.waitFor();
      await page.getByText('Linea indicativa',{exact:true}).waitFor();
      assert.match(await line.getAttribute('d'),/^M.+L/,'two valid projected itinerary points');
      assert.equal(await reveal.getAttribute('pathLength'),'1');
      assert.equal(await reveal.evaluate(e => getComputedStyle(e).animationName), reducedMotion === 'reduce' ? 'none' : 'hounigo-stage-trail-draw');
      assert.equal(await line.evaluate(e => getComputedStyle(e).pointerEvents), 'none');
      assert.equal(await line.evaluate(e => {
        const path=e.getBoundingClientRect(), map=e.closest('.leaflet-container').getBoundingClientRect();
        return path.left>=map.left && path.right<=map.right && path.top>=map.top && path.bottom<=map.bottom;
      }),true,'whole connection is inside the iPhone map');
      await stage('Tappa senza orario').click();
      assert.equal(await line.count(),0,'no invented stop order');
      await stage('Tappa domani').click();
      assert.equal(await line.count(),0,'no crossing into a different day');
      await stage('Sentiero sintetico').click();
      await line.waitFor();
      await page.getByRole('button',{name:/Tutti/}).click();
      assert.equal(await line.count(),0,'filter changes do not draw/replay');
      await page.locator('.leaflet-custom-poi-marker[title="Sentiero sintetico"]').click();
      await line.waitFor();
      await page.locator('.leaflet-popup').getByRole('heading',{name:'Sentiero sintetico'}).waitFor();
      await nav.getByRole('button',{name:'Viaggio',exact:true}).click();
      await page.locator('.leaflet-container').waitFor({state:'detached'});
      await page.waitForTimeout(330); // catch delayed zoom cleanup on a detached map
      await nav.getByRole('button',{name:'Mappa',exact:true}).click();
      await stage('Sentiero sintetico').waitFor();
      if (reducedMotion === 'reduce') {
        // Reproduce the multi-country screenshot with synthetic places and GPS.
        await seedIndexedDB(page, 'ViaggiodiNozzeDB_'+encodeURIComponent(tripId), { tappe: [
          ...fixtures.tappe,
          point('au','Santuario sintetico','13:00',-35.975,136.871),
        ] });
        await context.grantPermissions(['geolocation'],{origin});
        await context.setGeolocation({latitude:-35.971,longitude:136.865});
        await page.reload({waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'Mappa',exact:true}).click();
        const gps = page.getByRole('button',{name:'Torna alla mia posizione'});
        await page.locator('.leaflet-custom-poi-marker[title="Santuario sintetico"]').waitFor({state:'attached'});
        await gps.click();
        await stage('Santuario sintetico').waitFor();
        await page.locator('.leaflet-user-location-marker').waitFor();
        assert.equal(await stage('Sentiero sintetico').count(),0,'New Zealand must not be presented as related to Australia');
        assert.equal(await page.getByRole('link',{name:'Naviga ↗',exact:true}).count(),0,'GPS must not pick a destination');
        await stage('Santuario sintetico').click();
        const navigate = page.getByRole('link',{name:'Naviga ↗',exact:true});
        await navigate.waitFor();
        assert.match(await navigate.getAttribute('href'),/query=-35\.975,136\.871$/,'Navigation targets the selected pin');
        await gps.click();
        await navigate.waitFor({state:'detached'});
        await page.reload({waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'Mappa',exact:true}).click();
        await stage('Santuario sintetico').waitFor();
        assert.equal(await navigate.count(),0,'Reopening on GPS must not revive a stale destination');
        // The GPS banner must never obscure the zoom controls. Identical pins are still selectable.
        const zoom = page.locator('.leaflet-control-zoom');
        const badge = page.getByText('Posizione GPS rilevata', {exact:true});
        await badge.waitFor();
        const [zoomBox, badgeBox] = await Promise.all([zoom.boundingBox(), badge.boundingBox()]);
        assert.ok(zoomBox.x + zoomBox.width <= badgeBox.x || badgeBox.y + badgeBox.height <= zoomBox.y || zoomBox.y + zoomBox.height <= badgeBox.y, 'GPS badge does not overlap zoom controls');
        await seedIndexedDB(page, 'ViaggiodiNozzeDB_'+encodeURIComponent(tripId), { tappe: [
          point('au2','Secondo luogo sintetico','14:00',-35.975,136.871),
        ] });
        await page.reload({waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'Mappa',exact:true}).click();
        await stage('Santuario sintetico').waitFor();
        const group = page.locator('.hounigo-pin-group[title="2 luoghi vicini"]');
        await group.waitFor();
        await group.click();
        await page.locator('.leaflet-popup').getByRole('button',{name:/Secondo luogo sintetico/}).click();
        await page.locator('.leaflet-popup').getByRole('heading',{name:'Secondo luogo sintetico'}).waitFor();

      }
      assert.deepEqual(pageErrors, [], 'No asynchronous map error when leaving and reopening');
      await context.close();
    }
    console.log('PASS: selected stops only, accurate same-day fallback, fit on iPhone, and reduced motion.');
  } finally { await browser?.close(); await server.close(); }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
