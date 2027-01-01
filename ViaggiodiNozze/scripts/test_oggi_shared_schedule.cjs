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
const useWebKit = process.env.OGGI_BROWSER === 'webkit';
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
    browser = await (useWebKit ? webkit : chromium).launch(useWebKit
      ? (process.env.HOUNIGO_TEST_WEBKIT_PATH ? {executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH} : {})
      : {...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {}),args:['--no-sandbox']});
    const origin='http://127.0.0.1:'+server.address().port;
    const base=origin+prefix;

    const date = '2026-12-06', tomorrow = '2026-12-07', trip = 'local_oggi-schedule-read';
    const day = value => ({ id: 'day_'+value, date:value, updatedAt:1, createdAt:1, title:'Giornata sintetica' });
    const tappa = (id, value, titolo) => ({ id, titolo, data:value, date:value, dayId:'day_'+value,
      orario:'10:30', timeStatus:'confermato', coordinate:{lat:-41.29,lng:174.78}, updatedAt:1, createdAt:1 });
    const dates = Array.from({length:10},(_,i)=>'2026-12-'+String(i+6).padStart(2,'0'));
    const fixtures = {giorni:dates.map(day), tappe:[
      tappa('today',date,'Prima tappa sintetica'),
      tappa('tomorrow',tomorrow,'Tappa di domani sintetica'),
      {...tappa('tomorrow-view',tomorrow,'Belvedere senza orario'), orario:'', sottocategoria:'Sosta panoramica'},
      {...tappa('tomorrow-logistics',tomorrow,'Sosta tecnica pomeridiana'), orario:'15:00', sottocategoria:'Sosta tecnica'},
      {...tappa('tomorrow-afternoon',tomorrow,'Passeggiata del pomeriggio'), orario:'16:00'},
      {...tappa('tomorrow-evening',tomorrow,'Tramonto sul mare'), orario:'18:00'},
      {...tappa('tomorrow-cancelled',tomorrow,'Tappa annullata da non anticipare'), orario:'09:00', status:'annullata'},
    ], attivita:[],trasporti:[],alloggi:[],ristoranti:[],shopping:[]};
    for (let i=0;i<80;i++) {
      const dt=dates[2+i%8];
      const id='extra-'+i;
      const data={id,date:dt,data:dt,dayId:'day_'+dt,updatedAt:1,createdAt:1,noteCopilota:'Una nota reale di prova. '.repeat(60)};
      fixtures.tappe.push({...tappa(id+'-t',dt,'Tappa '+i), nota:data.noteCopilota, orario:String(8+Math.floor(i/8)).padStart(2,'0')+':30'});
      fixtures.attivita.push({...data,id:id+'-a',title:'Attività '+i,category:'Natura'});
      fixtures.trasporti.push({...data,id:id+'-v',type:'traghetto',carrier:'Tratta '+i,departureTime:String(8+Math.floor(i/8)).padStart(2,'0')+':15'});
      fixtures.ristoranti.push({...data,id:id+'-r',nome:'Ristorante '+i});
      fixtures.shopping.push({...data,id:id+'-s',nome:'Spesa '+i});
      if(i<8) fixtures.alloggi.push({...data,id:id+'-h',name:'Alloggio '+i,checkIn:dt});
    }
    const audit = process.env.OGGI_AUDIT_ONLY === '1';
    const samples = audit ? Number(process.env.OGGI_AUDIT_SAMPLES || 6) : 1;
    const output = [];
    for(let i=0;i<samples;i++){
      const context=await browser.newContext({viewport:{width:393,height:852},hasTouch:true,isMobile:true,serviceWorkers:audit?'block':'allow'});
      await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
      await context.addInitScript(({trip,date})=>{
        sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
        localStorage.setItem('houni_authenticated','true');
        localStorage.setItem('houni_trip_id',trip);
        localStorage.setItem('houni_device_role','guida');
        localStorage.setItem('houni_onboarding_completed_v1','true');
        localStorage.setItem('walkthrough_seen','true');
        localStorage.setItem('ios_install_prompt_dismissed_v1','true');
        localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
        const cover = 'data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="400" fill="red"/><rect width="600" y="400" height="400" fill="blue"/></svg>');
        localStorage.setItem('roadbook_trip_config',JSON.stringify({id:trip,title:'Prova Oggi',startDate:date,endDate:'2026-12-15',headerImageUrl:cover}));
        localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId:trip,role:'owner',verifiedAt:Date.now()}));
        const count={};
        const original=IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll=function(...args){
          if (this.transaction.db.name.endsWith(encodeURIComponent(trip)) &&
              ['giorni','attivita','trasporti','tappe','ristoranti','shopping','alloggi'].includes(this.name)) {
            count[this.name]=(count[this.name]||0)+1;
          }
          return original.apply(this,args);
        };
        window.scheduleReads=count;
        window.firstStageMs=null;
        new MutationObserver(()=>{
          if(window.firstStageMs!==null) return;
          const h=Array.from(document.querySelectorAll('.hounigo-ds-cat-tappa h3')).find(el=>el.textContent==='Prima tappa sintetica');
          if(h) window.firstStageMs=performance.now();
        }).observe(document,{subtree:true,childList:true});
      },{trip,date});
      const page=await context.newPage();
      page.setDefaultTimeout(16000);
      await page.clock.setFixedTime(new Date(date+'T09:00:00Z'));
      await page.goto(base+'test-bootstrap');
      await seedIndexedDB(page,'ViaggiodiNozzeDB_'+encodeURIComponent(trip),fixtures);
      if(audit){
        const cdp=await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
        await cdp.send('Network.enable');
        if (process.env.OGGI_AUDIT_LOCAL !== '1') await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:60,downloadThroughput:500000,uploadThroughput:200000});
      }
      await page.goto(base,{waitUntil:'domcontentloaded'});
      const stage=(p,name)=>p.locator('.hounigo-ds-cat-tappa').getByRole('heading',{name,exact:true});
      await stage(page,'Prima tappa sintetica').waitFor();
      await page.getByText('Tappa di domani sintetica',{exact:true}).first().waitFor();
      const measurement=await page.evaluate(()=>({reads:window.scheduleReads,firstStageMs:Math.round(window.firstStageMs)}));
      output.push(measurement);
      if(!audit){
        await page.getByRole('button',{name:'Non ora',exact:true}).click({timeout:2000}).catch(()=>{});
        const calendar = page.locator('#oggi-calendario');
        if(!useWebKit) {
        assert.equal(await page.getByText('Prima tappa sintetica',{exact:true}).count(),1,'One rendered copy of the active stop');
        const directions = page.locator('.hounigo-ds-cat-tappa').filter({hasText:'Prima tappa sintetica'}).getByRole('link',{name:/Indicazioni/i});
        const card = page.locator('.hounigo-ds-cat-tappa').filter({hasText:'Prima tappa sintetica'});
        assert.ok(await directions.count() || await card.getByText('Indicazioni',{exact:true}).count(),'Directions stay on the original card');
        const cover = page.getByTestId('viaggio-cover');
        const coverPosition = () => cover.evaluate(el=>getComputedStyle(el).backgroundPosition);
        const initialImage = await cover.evaluate(el=>el.style.backgroundImage);
        assert.ok(initialImage.includes('data:image/svg+xml'));
        const settingsButton = cover.getByRole('button',{name:'Personalizza copertina o titolo'});
        await page.evaluate(()=>document.documentElement.style.setProperty('--app-safe-top','59px'));
        for (const width of [320,393]) {
          await page.setViewportSize({width,height:852});
          assert.ok((await cover.boundingBox()).height <= 82, 'Cover keeps the itinerary close at '+width+'px');
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);
          const layout = await cover.evaluate(el=>{
            const workspace=el.closest('.app-workspace');
            const toolbar=workspace.previousElementSibling;
            const day=document.querySelector('#oggi-calendario [aria-current="date"]');
            const geometry=()=>({
              gap:Math.round(el.getBoundingClientRect().top-toolbar.getBoundingClientRect().bottom),
              toolbar:toolbar.getBoundingClientRect().height,
              day:day.getBoundingClientRect().height,
            });
            const compact=geometry();
            workspace.style.paddingBlockStart='0.75rem';
            const original=geometry();
            workspace.style.removeProperty('padding-block-start');
            return {compact,original};
          });
          assert.equal(layout.original.gap-layout.compact.gap,10,'Remove only 10px of workspace padding');
          assert.ok(layout.compact.gap>=4&&layout.compact.gap<=8,'Keep a small visible gap');
          assert.equal(layout.compact.toolbar,layout.original.toolbar,'Keep the shared toolbar and simulated Dynamic Island inset unchanged');
          assert.ok(layout.compact.toolbar>=105,'The simulated top inset is applied');
          assert.equal(layout.compact.day,layout.original.day,'Do not shrink the day touch target');
          assert.ok(layout.compact.day>=44);
        }
        assert.equal(await coverPosition(),'50% 50%','Existing cover defaults to the original centered framing');
        // The cover's decorative image moves on scroll, while the actual
        // banner/crop and every control keep their original dimensions.
        await page.setViewportSize({width:393,height:640});
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
        const restingHeight=(await cover.boundingBox()).height;
        await page.evaluate(()=>window.scrollTo({top:35,behavior:'instant'}));
        await page.waitForFunction(()=>document.querySelector('[data-testid="viaggio-cover"]').dataset.coverParallaxActive==='true');
        const motion=await cover.evaluate(el=>({offset:parseFloat(el.style.getPropertyValue('--hounigo-cover-shift')),transform:getComputedStyle(el,'::before').transform,pointer:getComputedStyle(el,'::before').pointerEvents}));
        assert.ok(motion.offset>0&&motion.offset<=6&&motion.transform!=='none'&&motion.pointer==='none');
        assert.equal((await cover.boundingBox()).height,restingHeight);
        assert.equal(await coverPosition(),'50% 50%');
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.waitForFunction(()=>!document.querySelector('[data-testid="viaggio-cover"]').hasAttribute('data-cover-parallax-active'));
        assert.equal(await cover.evaluate(el=>getComputedStyle(el,'::before').transform),'none');
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
        await page.emulateMedia({reducedMotion:'no-preference'});
        await page.setViewportSize({width:393,height:852});

        await settingsButton.click();
        const header = page.getByRole('dialog',{name:'Personalizza header'});
        const preview = header.getByRole('img',{name:'Anteprima copertina'});
        const slider = header.getByRole('slider',{name:'Inquadratura'});
        await slider.press('Home');
        assert.equal(await preview.evaluate(el=>getComputedStyle(el).objectPosition),'50% 0%');
        assert.equal(await coverPosition(),'50% 50%','Draft does not alter the cover before saving');
        await page.keyboard.press('Escape');
        await header.waitFor({state:'hidden'});
        await settingsButton.click();
        assert.equal(await slider.inputValue(),'50','Closing discards framing changes');
        await slider.press('End');
        await header.getByRole('button',{name:'Centra'}).click();
        assert.equal(await slider.inputValue(),'50','Center button restores the existing default');
        await slider.press('Home');
        await header.getByRole('button',{name:'Salva Modifiche'}).click();
        await header.waitFor({state:'hidden'});
        assert.equal(await coverPosition(),'50% 0%','Save updates the actual cover');
        assert.equal(await cover.evaluate(el=>el.style.backgroundImage),initialImage,'Framing never rewrites the uploaded photo');
        await settingsButton.click();
        assert.equal(await slider.inputValue(),'0','Reopening starts with the saved framing');
        await slider.press('End');
        await header.getByRole('button',{name:'Salva Modifiche'}).click();
        await header.waitFor({state:'hidden'});
        assert.equal(await coverPosition(),'50% 100%','Both vertical extremes are reachable');

        const stripHeight = await calendar.evaluate(el => el.getBoundingClientRect().height);
        assert.ok(stripHeight <= 105,'Compact day strip on phone: ' + stripHeight);
        assert.equal(await page.getByRole('button',{name:'Vai alla prossima tappa',exact:true}).count(),0,'No separate shortcut row between dates and itinerary');
        assert.equal(await calendar.count(),1);
        assert.equal(await page.evaluate(()=>Boolean(document.getElementById('oggi-calendario').compareDocumentPosition(document.getElementById('oggi-programma')) & Node.DOCUMENT_POSITION_FOLLOWING)),true);
        assert.equal(await page.getByRole('button',{name:'Scegli giorno',exact:true}).count(),0,'Calendar is visible, not behind a shortcut');
        assert.equal(await page.locator('.oggi-calendar-tools').getByRole('button',{name:'Note Copilota di giornata'}).isVisible(),true);
        for (const [label, expectedGlow] of [
          ['Aggiungi alla giornata','240 105 93'],
          ['Note Copilota di giornata','130 102 200'],
          ['Nuova Spesa','42 150 113'],
          ['Documenti','61 113 151'],
          ['Emergenze e assistenza','220 86 108'],
        ]) {
          const action = page.locator('.oggi-view').getByRole('button',{name:label,exact:true});
          assert.equal(await action.count(),1,label+' remains available');
          assert.ok(await action.evaluate((el, expected)=>getComputedStyle(el).getPropertyValue('--journey-action-glow').trim()===expected && getComputedStyle(el).boxShadow!=='none' && el.getBoundingClientRect().height>=44,expectedGlow),label+' has colored elevation and touch target');
        }

        assert.equal(await calendar.getByRole('button',{name:'Note Copilota di giornata'}).count(),0,'Only day buttons are pinned');
        const beforeSelecting = await page.evaluate(()=>window.scrollY);
        await calendar.locator('button').filter({hasText:/07/}).click();
        await stage(page,'Tappa di domani sintetica').waitFor();
        assert.equal(await calendar.locator('[aria-current="date"]').innerText().then(s=>s.includes('07')),true);
        assert.equal(await page.evaluate(()=>window.scrollY),beforeSelecting,'Choosing a day does not jump down to the itinerary');
        await page.getByRole('button',{name:/Torna a Oggi/}).click();
        await stage(page,'Prima tappa sintetica').waitFor();
        await page.getByLabel('Scegli data dal calendario').fill(tomorrow);
        await stage(page,'Tappa di domani sintetica').waitFor();
        await page.getByRole('button',{name:/Torna a Oggi/}).click();
        await stage(page,'Prima tappa sintetica').waitFor();
        const nextPreview = page.getByTestId('next-day-preview');
        const rows = nextPreview.getByTestId('next-day-row');
        await nextPreview.getByText('Domani', {exact:true}).waitFor();
        await nextPreview.getByText('Belvedere senza orario', {exact:true}).waitFor();
        assert.equal(await rows.count(), 4);
        assert.match(await rows.nth(0).innerText(), /10:30.*Tappa di domani sintetica/s);
        assert.match(await rows.nth(1).innerText(), /16:00.*Passeggiata del pomeriggio/s);
        assert.match(await rows.nth(2).innerText(), /18:00.*Tramonto sul mare/s);
        assert.match(await rows.nth(3).innerText(), /Orario libero.*Belvedere senza orario/s);
        assert.equal(await nextPreview.getByText('12:00', {exact:true}).count(), 0, 'Never invent a noon appointment');
        assert.equal(await nextPreview.getByText('Sosta tecnica pomeridiana', {exact:true}).count(), 0);
        assert.equal(await nextPreview.getByText('Tappa annullata da non anticipare', {exact:true}).count(),0);
        for (const width of [320, 393]) {
          await page.setViewportSize({width,height:852});
          const size = await nextPreview.evaluate(el => ({ height: el.getBoundingClientRect().height, width: el.clientWidth, content: el.scrollWidth }));
          assert.ok(size.height < 132 && size.content <= size.width + 1, JSON.stringify({screen:width,...size}));
          const track = nextPreview.getByTestId('next-day-rows');
          assert.ok(await track.evaluate(el=>el.scrollWidth>el.clientWidth), 'Carousel must horizontally overflow, not the page');
          await track.evaluate(el=>{el.scrollLeft=el.scrollWidth});
          await page.waitForFunction(()=>document.querySelector('[data-testid=next-day-rows]').scrollLeft>0);
          assert.equal(await calendar.locator('[aria-current=date]').innerText().then(s=>s.includes('06')),true,'Scrolling the carousel cannot select tomorrow');
          await track.evaluate(el=>{el.scrollLeft=0});
        }
        assert.equal(await page.getByRole('heading',{name:'Programma di Oggi',exact:true}).count(),1);
        assert.equal(await page.getByRole('heading',{name:'Alloggio per Stanotte',exact:true}).count(),1);
        assert.equal(await page.getByRole('heading',{name:'Strumenti di bordo',exact:true}).count(),1);
        const track = nextPreview.getByTestId('next-day-rows');
        await track.evaluate(el=>{el.scrollLeft=0});
        await page.waitForFunction(()=>document.querySelector('[data-testid=next-day-rows]').scrollLeft<2);
        await track.evaluate(el=>el.scrollIntoView({block:'center', inline:'nearest',behavior:'instant'}));
        await page.waitForTimeout(200);
        const box = await track.boundingBox();
        if(!useWebKit) {
        const cdp = await context.newCDPSession(page);
        const y = Math.round(box.y+box.height/2), x = Math.round(box.x+box.width-28);
        assert.ok(await page.evaluate(({x,y})=>Boolean(document.elementFromPoint(x,y)?.closest('[data-testid=next-day-rows]')),{x,y}), 'Touch test point must be on visible carousel, not fixed navigation');
        if(process.env.OGGI_CAPTURE) await page.screenshot({path:process.env.OGGI_CAPTURE});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        for (let dx=25;dx<=175;dx+=25) { await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x-dx,y}]}); await page.waitForTimeout(25); }
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await page.waitForFunction(()=>document.querySelector('[data-testid=next-day-rows]').scrollLeft>0);
        assert.equal(await calendar.locator('[aria-current=date]').innerText().then(s=>s.includes('06')),true,'Touch swipe must scroll the preview without navigating the day');
        }
        // Native touch scrolling may still have momentum when resizing from a
        // phone to a tablet. Wait for the real track to settle, then use its
        // own previous control to get to the beginning if the resize retained
        // the end of the carousel. Do not assign scrollLeft over an active fling.
        const waitForTrackIdle = () => track.evaluate(el=>new Promise((resolve,reject)=>{
          let lastLeft=el.scrollLeft, lastWidth=el.clientWidth;
          let stableSince=performance.now();
          const started=stableSince;
          const frame=()=>{
            const now=performance.now();
            if(Math.abs(el.scrollLeft-lastLeft)>.25 || el.clientWidth!==lastWidth) {
              lastLeft=el.scrollLeft; lastWidth=el.clientWidth; stableSince=now;
            }
            if(now-stableSince>=250) return resolve();
            if(now-started>4000) return reject(new Error('Carousel never settled'));
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }));
        await waitForTrackIdle();
        await page.setViewportSize({width:680,height:852});
        await waitForTrackIdle();
        const backward = nextPreview.getByRole('button',{name:'Anteprima precedente'});
        if(await track.evaluate(el=>el.scrollLeft>=2)) {
          await backward.click();
          await page.waitForFunction(()=>document.querySelector('[data-testid=next-day-rows]').scrollLeft<2);
          await waitForTrackIdle();
        }
        assert.ok(await track.evaluate(el=>el.scrollLeft<2),'At the start after resizing or navigating back');
        const forward = nextPreview.getByRole('button',{name:'Anteprima successiva'});
        assert.equal(await forward.isEnabled(),true,'Forward is enabled at the start of an overflowing track');
        await forward.click();
        await page.waitForFunction(()=>document.querySelector('[data-testid=next-day-rows]').scrollLeft>0);
        await nextPreview.getByRole('button',{name:'Anteprima precedente'}).click();
        await page.waitForFunction(()=>document.querySelector('[data-testid=next-day-rows]').scrollLeft<2);
        await page.setViewportSize({width:393,height:852});
        await nextPreview.getByText('Belvedere senza orario', {exact:true}).click();
        await stage(page,'Tappa di domani sintetica').waitFor();
        await nextPreview.getByText('Giorno dopo', {exact:true}).waitFor();
        assert.equal(await nextPreview.getByText('Belvedere senza orario', {exact:true}).count(), 0);
        await page.getByRole('button',{name:/Torna a Oggi/}).click();
        await stage(page,'Prima tappa sintetica').waitFor();
        const reads=Object.values(measurement.reads).reduce((a,b)=>a+b,0);
        assert.ok(reads<=14,`At most two canonical reads per table through today and tomorrow: ${JSON.stringify(measurement)}`);
        }
        // The six category views have exactly the same date chip and picker
        // as Viaggio, and retain their all-items filter and count.
        const dock = page.locator('.app-bottom-nav');
        const sliding=dock.locator('.hounigo-sliding-menu');
        await sliding.locator('.hounigo-menu-indicator').waitFor({state:'visible'});
        const dockBefore=await dock.boundingBox();
        const assertAccent=async(label)=>{
          const selected=dock.getByRole('button',{name:label,exact:true});
          await page.waitForFunction(()=>{const host=document.querySelector('.app-bottom-nav .hounigo-sliding-menu');const b=host?.querySelector('[data-menu-selected="true"]');const a=host?.querySelector('.hounigo-menu-indicator');if(!a||!b)return false;const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return Math.abs(x.x-y.x)<1.5&&Math.abs(x.y-y.y)<1.5&&Math.abs(x.width-y.width)<1.5;});
          assert.equal(await selected.getAttribute('data-menu-selected'),'true');
        };
        await dock.getByRole('button',{name:'Altro',exact:true}).click();
        await assertAccent('Altro');
        assert.equal(await sliding.getAttribute('data-menu-glide'),'true','Normal navigation animates the current accent');
        assert.ok(await sliding.locator('.hounigo-menu-indicator').evaluate(el=>getComputedStyle(el).transitionDuration.split(',').every(v=>parseFloat(v)>=.18)),'Accent has a real CSS transition');
        const dockAfter=await dock.boundingBox();
        assert.ok(Math.abs(dockBefore.y-dockAfter.y)<1.5&&Math.abs(dockBefore.height-dockAfter.height)<1.5,'Menu transition must not shift fixed dock');
        await page.emulateMedia({reducedMotion:'reduce'});
        await dock.getByRole('button',{name:'Viaggio',exact:true}).click();
        await assertAccent('Viaggio');
        assert.equal(await sliding.getAttribute('data-menu-glide'),'false','Reduced motion must disable sliding accent');
        assert.equal(await page.locator('main[data-nav-reveal="running"]').count(),0,'Reduced motion must disable view fade');
        await page.emulateMedia({reducedMotion:'no-preference'});
        await calendar.waitFor();

        const categoryCalendar = page.getByTestId('category-day-calendar');
        const categoryCases = [['Tappe','Tappa'],['Attività','Attività'],['Ristoranti','Ristorante'],['Alloggi','Alloggio'],['Trasporti','Tratta'],['Shopping','Spesa']];
        for (const [category, label] of categoryCases) {
          await dock.getByRole('button',{name:'Aggiungi',exact:true}).click();
          await page.getByRole('button',{name:category,exact:true}).click();
          await categoryCalendar.waitFor();
          console.log('Checking category', category);
          const categoryHeader = page.locator('.hounigo-category-header');
          const mark = categoryHeader.locator('img.hounigo-category-mark');
          assert.equal(await mark.count(),1,category+' has one decorative category mark');
          assert.equal(await mark.getAttribute('alt'),'');
          const cta = categoryHeader.locator('button.hounigo-elevated-cta');
          assert.equal(await cta.count(),1);
          // The resting rectangle is measured after finite entrance
          // animations settle; translating a parent during animation can
          // introduce fractional floating-point noise (44.000015px).
          // The pressed-size assertion below stays equally strict.
          await cta.evaluate(async el=>{
            const finite=[];
            for(let node=el;node;node=node.parentElement){
              for(const animation of node.getAnimations()){
                if(animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime))finite.push(animation.finished);
              }
            }
            await Promise.allSettled(finite);
          });
          const resting = await cta.evaluate(el=>({shadow:getComputedStyle(el).boxShadow,height:el.getBoundingClientRect().height,width:el.getBoundingClientRect().width,layoutHeight:el.offsetHeight,scale:getComputedStyle(el).scale,animations:el.parentElement.parentElement.getAnimations().map(a=>({currentTime:a.currentTime,playState:a.playState}))}));
          console.log(category+' resting CTA '+JSON.stringify(resting));
          assert.ok(resting.shadow!=='none' && resting.height>=44 && resting.width>=44 && resting.layoutHeight>=44,category+' CTA has elevation and a usable touch area: '+JSON.stringify(resting));
          if(!useWebKit){
            await cta.scrollIntoViewIfNeeded();
            const box=await cta.boundingBox();
            await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
            await page.mouse.down();
            let pressed;
            try{
              await page.waitForTimeout(180);
              pressed=await cta.evaluate(el=>({height:el.getBoundingClientRect().height,width:el.getBoundingClientRect().width,scale:getComputedStyle(el).scale,active:el.matches(':active')}));
              console.log(category+' pressed CTA '+JSON.stringify(pressed));
            }finally{
              await page.mouse.move(1,1);await page.mouse.up();
            }
            assert.ok(pressed.active && pressed.height>=44 && pressed.width>=44,category+' CTA must retain its touch area when pressed: '+JSON.stringify(pressed));
          }


          assert.equal(await categoryCalendar.count(),1);
          assert.equal(await page.locator('#oggi-calendario').count(),0);
          await categoryCalendar.getByRole('button',{name:/08 Dic,/}).waitFor();
          const all = categoryCalendar.getByRole('button',{name:/^Tutti,/});
          if (await all.getAttribute('aria-pressed') !== 'true') await all.click();
          const picker = categoryCalendar.getByLabel('Scegli data dal calendario');
          await picker.waitFor();
          assert.equal(await picker.count(),1);
          assert.equal(await categoryCalendar.getByRole('button',{name:/^Tutti,/}).getAttribute('aria-pressed'),'true');
          assert.equal(await picker.inputValue(),'');
          await picker.fill(dates[2]);
          const selected = categoryCalendar.locator('[aria-current=date]');
          await selected.waitFor();
          assert.match(await selected.getAttribute('aria-label'), /08 Dic/);
          assert.equal(await picker.inputValue(),dates[2]);
          const first = page.getByRole('heading',{name:label+' 0',exact:true,level:3});
          const second = page.getByRole('heading',{name:label+' 1',exact:true,level:3});
          await first.waitFor();
          assert.equal(await second.count(),0,category+' filters to the chosen date');
          for(const width of [320,393]) {
            await page.setViewportSize({width,height:852});
            const geometry = await categoryCalendar.evaluate(el=>{
              const chip=el.querySelector('[data-selected-day-chip=true]');
              const btn=chip.querySelector('button').getBoundingClientRect();
              const input=chip.querySelector('input').getBoundingClientRect();
              const box=el.getBoundingClientRect();
              return {height:box.height,width:box.width,trigger:input.width,button:btn.width,btnRight:btn.right,pickerLeft:input.left};
            });
            assert.ok(geometry.height<=56 && geometry.width<=width && geometry.trigger>=44 && geometry.button>=56 && geometry.btnRight<=geometry.pickerLeft+1,JSON.stringify({category,width,...geometry}));
          }
          await categoryCalendar.getByRole('button',{name:/^Tutti,/}).click();
          await second.waitFor();
          await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
          await page.waitForFunction(()=>Boolean(document.querySelector('[data-viaggio-calendar-slot] [data-testid=category-day-calendar]')));
          assert.equal(await categoryCalendar.count(),1,category+' single sticky calendar');
          const overlaps=await page.evaluate(()=>{
            const cal=document.querySelector('[data-testid=category-day-calendar]').getBoundingClientRect();
            return [...document.querySelectorAll('[data-category-calendar-docked=true] .app-sticky-subheader')].some(el=>{
              const box=el.getBoundingClientRect(); return box.top>cal.top && box.top<cal.bottom-1 && box.bottom>cal.bottom;
            });
          });
          assert.equal(overlaps,false,category+' country header cannot overlap the calendar');
          assert.equal(await categoryCalendar.getByRole('button',{name:/^Tutti,/}).getAttribute('aria-pressed'),'true');
          assert.equal(await picker.inputValue(),'');
          if(category==='Tappe' || category==='Shopping') {
            await page.evaluate(()=>window.dispatchEvent(new CustomEvent('roadbook_data_mutated',{detail:{action:'refresh'}})));
            await page.waitForTimeout(300);
            assert.equal(await categoryCalendar.getByRole('button',{name:/^Tutti,/}).getAttribute('aria-pressed'),'true',category+' refresh does not reset filter');
          }
        }
        await dock.getByRole('button',{name:'Viaggio',exact:true}).click();
        await stage(page,'Prima tappa sintetica').waitFor();
        assert.equal(await categoryCalendar.count(),0,'Category calendar is removed when returning to Viaggio');
        assert.equal(await calendar.count(),1);
        console.log('PASS all six category calendars: native date picker, filter, counts, compact chips and single header dock');
        if(useWebKit) { await context.close(); continue; } // offline service-worker test remains mandatory on Chromium
        await page.evaluate(async()=>{ await navigator.serviceWorker.register('./sw.js'); });
        await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
        // A saved local edit must survive a cold offline opening; do not
        // simulate a privileged Firebase login in the public production build.
        await seedIndexedDB(page,'ViaggiodiNozzeDB_'+encodeURIComponent(trip),{tappe:[
          {...tappa('today',date,'Prima tappa modificata offline'),updatedAt:2},
        ]});
        await page.close();
        await context.setOffline(true);
        const offline = await context.newPage();
        await offline.clock.setFixedTime(new Date(date+'T09:00:00Z'));
        await offline.goto(base);
        assert.equal(await offline.evaluate(()=>navigator.onLine),false);
        await stage(offline,'Prima tappa modificata offline').waitFor();
        await offline.evaluate(()=>document.fonts.ready);
        assert.ok(await offline.evaluate(()=>[...document.fonts].some(font=>font.family.includes('DM Sans') && font.status==='loaded')),'Bundled font renders after offline restart');

        await offline.waitForFunction(()=>getComputedStyle(document.querySelector('[data-testid="viaggio-cover"]')).backgroundPosition==='50% 100%');
        await offline.getByRole('button',{name:/Apri programma/}).click();
        await stage(offline,'Tappa di domani sintetica').waitFor();
        await offline.close();
        const reopened = await context.newPage();
        await reopened.clock.setFixedTime(new Date(date+'T09:00:00Z'));
        await reopened.goto(base);
        await stage(reopened,'Prima tappa modificata offline').waitFor();
        assert.equal(await stage(reopened,'Prima tappa sintetica').count(),0);
      }
      await context.close();
    }
    console.log(JSON.stringify(output));
    if(!audit) console.log(useWebKit ? 'PASS WebKit: all six category calendars.' : 'PASS: compact Viaggio, original cover preserved and framing survives offline restart, both days, and sticky navigation.');
  }finally{
    await browser?.close();
    server.closeAllConnections?.();
    await new Promise(resolve=>server.close(resolve));
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
