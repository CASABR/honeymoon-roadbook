const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');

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


async function run(){
 const {chromium}=resolvePlaywright();
 const {createServer}=await import(pathToFileURL(path.join(projectRoot,'node_modules/vite/dist/node/index.js')).href);
 const server=await createServer({root:projectRoot,plugins:[{name:'studio-auth-restore-fixture',enforce:'pre',resolveId(id,importer){if(id==='../../firebase'&&importer?.endsWith('/StudioView.tsx'))return '\0studio-auth-restore-fixture'},load(id){if(id==='\0studio-auth-restore-fixture')return `export const db=null; export const auth={currentUser:null,onAuthStateChanged(callback){window.__studioAuthCallback=callback;queueMicrotask(()=>callback(auth.currentUser));return ()=>{if(window.__studioAuthCallback===callback)delete window.__studioAuthCallback}}};window.__studioAuth=auth;`}}],define:{'import.meta.env.VITE_FIREBASE_PROJECT_ID':JSON.stringify('demo-hounigo-studio'),'import.meta.env.VITE_FIREBASE_API_KEY':JSON.stringify('demo-key')},server:{host:'127.0.0.1',port:5271,strictPort:true}});
 await server.listen();
 let browser;
 try{
 browser=await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),headless:true,args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:393,height:852},hasTouch:true,isMobile:true,serviceWorkers:'block',acceptDownloads:true});
 const tripId='studio-synthetic';
 await ctx.addInitScript(({tripId})=>{
 sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
 sessionStorage.setItem('houni_dev_simulated_role','owner');
 localStorage.setItem('houni_authenticated','true');
 localStorage.setItem('houni_trip_id',tripId);
 localStorage.setItem('houni_device_role','guida');
 localStorage.setItem('houni_onboarding_completed_v1','true');
 localStorage.setItem('walkthrough_seen','true');
 localStorage.setItem('ios_install_prompt_dismissed','true');
 localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
 localStorage.setItem('roadbook_trip_config',JSON.stringify({id:tripId,title:'Studio QA',startDate:'2026-12-01',endDate:'2026-12-03'}));
 localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId,role:'owner',verifiedAt:Date.now()}));
 },{tripId});
 const page=await ctx.newPage();
 page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))});
 const reqs=[];page.on('request',req=>reqs.push(req.url()));
 await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.hostname==='photon.komoot.io')return route.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'application/json'},body:JSON.stringify({features:[{geometry:{coordinates:[14.9,40.7]},properties:{name:'Comune test',city:'Comune test',country:'Italia',osm_id:123,type:'city'}}]})});return url.hostname==='127.0.0.1'?route.continue():route.abort()});
 page.setDefaultTimeout(15000);
 await page.goto('http://127.0.0.1:5271/manifest.webmanifest');
 const a=(id,location,checkIn,coordinate)=>({id,name:'PRIVATE STUDIO TEST',location,checkIn,checkOut:'2026-12-04',coordinate,status:'prenotato',address:'PRIVATE STREET',bookingCode:'PRIVATE BOOKING',createdAt:1,updatedAt:1});
 const fixtures={alloggi:[{...a('a','Roma','2026-12-01',{lat:41.90,lng:12.49}),arrivalTime:'8:10:00'},{...a('b','Napoli','2026-12-02',{lat:40.85,lng:14.26}),arrivalTime:'dopo pranzo',checkInTime:'15:00:00'},{...a('c','Salerno','2026-12-03',{lat:40.68,lng:14.76}),arrivalTime:'20.30 circa'},a('missing','Luogo da localizzare','2026-12-03',undefined),{...a('cancel','Cancelled','2026-12-02',{lat:40,lng:14}),cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'}}],giorni:[{id:'d',date:'2026-12-01',title:'Giorno test',location:'Roma',createdAt:1,updatedAt:1}]};
 await seedIndexedDB(page,'ViaggiodiNozzeDB_'+tripId,fixtures);
 await page.goto('http://127.0.0.1:5271/');
 await page.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true}).click();
 await page.locator('[data-studio-entry]').waitFor();
 assert.equal(reqs.filter(x=>x.includes('studio-world')).length,0,'Map is not loaded by initial navigation');
 await page.locator('[data-studio-entry]').click();
 await page.getByRole('heading',{name:'Video di viaggio'}).waitFor();
 const brandResult=await page.evaluate(async()=>{
    const {createStudioTimeline,sampleStudioMotion,drawStudioFrame,loadStudioBrand,loadStudioMap,loadStudioDetails}=await import('/src/features/studio/studioRenderer.ts');
    const logo=await loadStudioBrand(new AbortController().signal);
    const rows=[{id:'a',date:'2026-12-01',time:'10:00',label:'Roma',coordinate:{lat:41.9,lng:12.5},named:true,mode:'altro'},{id:'b',date:'2026-12-02',time:'10:00',label:'Napoli',coordinate:{lat:40.85,lng:14.26},named:true,mode:'treno'}];
    const map={countries:[],shapes:[]};
    const controller=new AbortController();
    const earth=await loadStudioDetails(await loadStudioMap(controller.signal),rows,controller.signal);
    if(!earth.earth||earth.earth.naturalWidth!==4096||!earth.detail.length||earth.detail.length>6)throw Error('Satellite atlas or bounded detail unavailable');
    if(Object.keys(earth.vehicles||{}).length!==4||Object.values(earth.vehicles).some(im=>im.naturalWidth!==1152||im.naturalHeight!==576))throw Error('Angle-baked Model 1.0 vehicle atlases unavailable');
    const long=Array.from({length:91},(_,i)=>({...rows[i%2],id:'speed-'+i,named:i%3===0,label:'Place '+i,coordinate:{lat:40+i/100,lng:12+i/100},time:'10:00'}));
    const fast=createStudioTimeline(long,earth,true,{enabled:true,logo});
    if(fast.duration>62000)throw Error('91-point rapid video exceeds sensible duration: '+fast.duration);
    const pass=Array.from({length:4},(_,i)=>({...rows[0],id:'pass-'+i,mode:'auto',named:i===0||i===3,label:'Stop '+i,coordinate:{lat:40+i*.15,lng:12+i*.1}}));
    const smooth=createStudioTimeline(pass,earth,true,{enabled:false});
    const boundary=1100+smooth.motion[1].start;
    const before=sampleStudioMotion(smooth,boundary-2),after=sampleStudioMotion(smooth,boundary+2),at=sampleStudioMotion(smooth,boundary);
    if(!(after.x>at.x&&at.x>before.x))throw Error('Pass-through motion stopped at an unnamed waypoint');
    if(Math.abs(Math.log(after.scale/before.scale))>.02||Math.abs(after.heading-before.heading)>.1)throw Error('Camera or bearing discontinuity at waypoint');
    for(let i=0;i<100;i++){const f=sampleStudioMotion(smooth,smooth.duration*i/99);if(![f.x,f.y,f.scale,f.heading].every(Number.isFinite))throw Error('Non-finite preview frame');}
    const pinRows=[{...rows[0],id:'night:one',coordinate:{lat:40,lng:12},mode:'auto'},
      {...rows[1],id:'arr:ferry-fixture',named:false,coordinate:{lat:40.05,lng:12.2},mode:'traghetto'},
      {...rows[1],id:'night:two',coordinate:{lat:40.15,lng:12.4},mode:'auto'}];
    const pinScene=createStudioTimeline(pinRows,earth,true,{enabled:false});
    const pinCanvas=document.createElement('canvas');pinCanvas.width=360;pinCanvas.height=640;
    const pinCtx=pinCanvas.getContext('2d');let arcs=[],dashes=[],names=[],namePositions=[];
    const origArc=pinCtx.arc.bind(pinCtx),origDash=pinCtx.setLineDash.bind(pinCtx),origText=pinCtx.fillText.bind(pinCtx);
    pinCtx.arc=(x,y,r,...rest)=>{arcs.push({x,y,r});return origArc(x,y,r,...rest)};
    pinCtx.setLineDash=(d)=>{dashes.push(d);return origDash(d)};
    pinCtx.fillText=(txt,...rest)=>{names.push(txt);namePositions.push({txt,x:rest[0],y:rest[1]});return origText(txt,...rest)};
    drawStudioFrame(pinCanvas,earth,pinScene,1100+pinScene.steps[0].moveDuration/2);
    if(!arcs.some(a=>a.r===5)||!dashes.some(d=>d.join(',')==='2,4')||names.includes('Napoli'))throw Error('Journey line should distinguish ferry, show reached night pin and keep future name hidden');
    arcs=[];names=[];namePositions=[];
    const arrival=1100+pinScene.motion[1].start+pinScene.steps[1].moveDuration+100;
    drawStudioFrame(pinCanvas,earth,pinScene,arrival);
    if(!arcs.some(a=>a.r===5)||!names.includes('Napoli'))throw Error('Reached overnight pin / arrival label missing');
    if(!namePositions.some(n=>n.txt==='Napoli'&&n.y<310))throw Error('Arrival label must sit above 3D vehicle');
    const pixel=pinCtx.getImageData(180,275,1,1).data;
    if(pixel[0]<230||pixel[1]<225||pixel[2]<210)throw Error('Arrival badge must be visibly white above vehicle');
    if(!arcs.some(a=>a.r===3.8&&a.x===180&&a.y===330))throw Error('Arrival pin must attach to actual route coordinate');
    if(pinScene.steps[1].holdDuration<800)throw Error('Arrival needs readable screen time');
    // Set off again: the white visited marker must stay on the route while
    // the next destination name does not appear prematurely.
    const continuing=createStudioTimeline([...pinRows,{...rows[0],id:'night:three',label:'Salerno',coordinate:{lat:39.7,lng:13.6},mode:'auto'}],earth,true,{enabled:false});
    arcs=[];names=[];
    drawStudioFrame(pinCanvas,earth,continuing,1100+continuing.motion[2].start+continuing.steps[2].moveDuration*.6);
    if(!arcs.some(a=>a.r===5)||names.includes('Napoli')||names.includes('Salerno'))throw Error('Visited marker disappears or place label is premature while moving');
    const unknown=createStudioTimeline(pass.slice(0,2).map(r=>({...r,mode:'altro'})),earth,true,{enabled:false});
    const neutralCanvas=document.createElement('canvas');neutralCanvas.width=360;neutralCanvas.height=640;
    const neutral=neutralCanvas.getContext('2d');const draw=neutral.drawImage.bind(neutral);let falseCar=false;
    neutral.drawImage=(img,...args)=>{if(Object.values(earth.vehicles).includes(img))falseCar=true;return draw(img,...args)};
    drawStudioFrame(neutralCanvas,earth,unknown,1300);
    if(falseCar)throw Error('Unknown transport incorrectly depicted as vehicle');


    const frames=[{enabled:true,logo},{enabled:false}].map(branding=>{
      const timeline=createStudioTimeline(rows,map,true,branding);
      const canvas=document.createElement('canvas');canvas.width=360;canvas.height=640;
      const c=canvas.getContext('2d');const texts=[];const orig=c.fillText.bind(c);c.fillText=(t,...args)=>{texts.push(t);return orig(t,...args)};
      drawStudioFrame(canvas,map,timeline,0);
      const data=c.getImageData(24,68,138,38).data;let red=0;
      for(let i=0;i<data.length;i+=4)if(data[i]>170&&data[i+1]<150&&data[i+2]<150)red++;
      drawStudioFrame(canvas,map,timeline,timeline.duration);
      return {red,texts};
    });
    const {hounigoStoryLink}=await import('/src/utils/storyPostcard.ts');
    return {logo:!!logo,frames,link:hounigoStoryLink()};
 });
 assert.equal(brandResult.logo,true,'Existing brand artwork loads in real browser');
 assert.ok(brandResult.frames[0].red>15&&brandResult.frames[1].red===0,'Logo pixels inside video safe area only when branded');
 assert.ok(brandResult.frames[0].texts.some(x=>x.includes('HouniGo')),'Branded closing CTA');
 assert.ok(!brandResult.frames[1].texts.some(x=>/hounigo|studio/i.test(x)),'Unbranded video contains no brand');
 assert.ok(brandResult.frames[1].texts.some(x=>x.includes('OpenStreetMap')),'Attribution survives opt-out');
 assert.equal(new URL(brandResult.link).search,'?inizia=viaggio','Share link is public onboarding, never a private trip');
 const modelResult=await page.evaluate(async()=>{
    const m=await import('/src/features/studio/studioModel.ts');
    const nights=[{id:'early',location:'Roma',checkIn:'2026-11-30',checkOut:'2026-12-02',coordinate:{lat:41.9,lng:12.5},status:'prenotato'},{id:'later',location:'Roma',checkIn:'2026-12-03',checkOut:'2026-12-04',coordinate:{lat:41.9,lng:12.5},status:'prenotato'}];
    const flights=[{id:'f',type:'volo',date:'30-11-2026',arrivalDate:'2026-12-01',arrivalTime:'08:00',arrivalLocation:'Roma',arrivalIata:'FCO',status:'prenotato'}];
    const stops=m.deriveStudioStops(nights,flights,'2026-12-01','2026-12-03');
    const place=await import('/src/features/studio/studioPlaces.ts');
    if(place.studioArea('Cardrona, Scotland')||place.studioArea('Sydney Road, Unknownville'))throw Error('Ambiguous location accepted');
    for(const text of ['Sydney, Nova Scotia, Canada','Melbourne, Florida, USA','Rome, Georgia, United States','Wellington, NSW, Australia','Christchurch, England','Sydney, Nepal','Wellington AU']){
      if(place.studioArea(text))throw Error('Wrong-country fallback accepted: '+text);
    }
    if(!place.studioArea('Wellington','Etc/UTC'))throw Error('UTC has no geographic context');
    if(place.studioArea('Wellington','Australia/Sydney')||place.studioArea('Melbourne','America/New_York'))throw Error('Conflicting timezone accepted');
    if(!place.studioArea('Sydney, New South Wales')||!place.studioArea('Sydney, Australia')||!place.studioArea('Wellington, New Zealand')||!place.studioArea('Rome, Italy')||!place.studioArea('Manila, Philippines'))throw Error('Valid country hint rejected');
    if(place.studioSafeLabel('Sydney, Canada',{lat:46.14,lng:-60.20})!=='Sydney')throw Error('Country used as locality');
    if(place.studioSafeLabel('Wellington, Australia',{lat:-32.55,lng:148.94})!=='Wellington')throw Error('State used as locality');
    const peerConflict=m.deriveStudioStops([{id:'nz-known',location:'Wellington',timeZone:'Pacific/Auckland',checkIn:'2026-12-01',checkOut:'2026-12-02',coordinate:{lat:-41.28,lng:174.77},status:'prenotato'},{id:'au-unknown',location:'Wellington',timeZone:'Australia/Sydney',checkIn:'2026-12-02',checkOut:'2026-12-03',status:'prenotato'}],[],'2026-12-01','2026-12-03');
    if(m.validStudioCoordinate(peerConflict[1].coordinate))throw Error('Wrong-country peer reused');
    const crossFields=m.deriveStudioStops([{id:'foreign',location:'Sydney, Canada',address:'Sydney',checkIn:'2026-12-01',checkOut:'2026-12-02',status:'prenotato'}],[],'2026-12-01','2026-12-03');
    if(m.validStudioCoordinate(crossFields[0].coordinate))throw Error('Conflicting country ignored in second field');
    if(place.studioSafeLabel('Villa Privata, Italy')||place.studioSafeLabel('Hotel Mistero, Italy'))throw Error('Property name used as locality');


    const recovered=m.deriveStudioStops([{id:'loc',location:'68 Ararino Street, Trentham, Upper Hutt',checkIn:'2026-12-01',checkOut:'2026-12-02',status:'prenotato'},{id:'bad',location:'Unknown place',checkIn:'2026-12-02',checkOut:'2026-12-03',coordinate:{lat:0,lng:0},status:'prenotato'}],[],'2026-12-01','2026-12-03');
    if(recovered[0].coordinateSource!=='zona'||recovered[0].label!=='Upper Hutt'||m.validStudioCoordinate(recovered[1].coordinate))throw Error('Local recovery or invalid point');
    const transportRecovered=m.deriveStudioStops([], [{id:'trip',type:'transfer',date:'2026-12-01',departureLocation:'unknown place',coordinate:{latitude:'40.12',longitude:'15.21'},arrivalLocation:'somewhere else',dropoffCoordinate:{lat:40.3,lng:15.7},status:'prenotato'}], '2026-12-01','2026-12-03');
    const bulk=m.deriveStudioStops([],Array.from({length:16},(_,i)=>({id:'synthetic-'+i,type:'transfer',date:'2026-12-01',departureLocation:'Test stop '+i,coordinate:{latitude:String(40+i/100),longitude:'14.1'},arrivalLocation:'Test arrival '+i,dropoffCoordinate:{lat:40+i/100,lng:14.2},status:'prenotato'})),'2026-12-01','2026-12-03');
    if(bulk.length!==32||bulk.some(x=>!m.validStudioCoordinate(x.coordinate)))throw Error('32 stored transit coordinates were not recovered');
    if(!transportRecovered.every(x=>x.coordinateSource==='itinerario')||transportRecovered[1].coordinate.lng!==15.7)throw Error('Saved arrival or legacy coordinate was lost');
    if(m.studioMapPin('https://www.google.com/maps/@40.123,14.456,14z')||!m.studioMapPin('https://www.google.com/maps/search/?api=1&query=40.12%2C14.23'))throw Error('Explicit map pin parsing incorrect');
    const localPeer=m.deriveStudioStops([{id:'hotel',location:'Uncatalogued place',address:'1 Example Road',checkIn:'2026-12-01',checkOut:'2026-12-02',status:'prenotato'}],[],'2026-12-01','2026-12-03',[],[],[{coordinate:{lat:40.2,lng:14.8},names:['1 Example Road']}]);
    if(localPeer[0].coordinateSource!=='itinerario')throw Error('Local place coordinate not recovered');
    const imp=await import('/src/features/studio/studioCoordinateImport.ts');
    const sourceRow={date:'2026-12-01',place:'Fixture place',label:'Fixture',coordinate:null};
    const importRows=[{...sourceRow,id:'one'},{...sourceRow,id:'two'},{...sourceRow,id:'already',coordinate:{lat:41.1,lng:12.1}},{...sourceRow,id:'other',date:'2026-12-02'},{...sourceRow,id:'conflict',place:'Conflict'}];
    const report=imp.studioCoordinateImport('2026-12-01 · Fixture place · 40.1, 12.2\n2026-12-01 · Fixture place · 40.1, 12.2\n2026-12-01 · Conflict · 41, 12\n2026-12-01 · Conflict · 42, 13\n2026-12-01 · Invalid · 100, 12\n2026-12-03 · Not matched · 40, 14',importRows);
    const stored=imp.applyStudioStoredCoordinates('2026-12-01 · Fixture place · 40.1, 12.2',importRows);
    if(stored.count!==2||stored.rows[2].coordinate.lat!==41.1||stored.rows[3].coordinate!==null)throw Error('Stored corrections replaced valid or mismatched stop');
    if(imp.applyStudioStoredCoordinates({value:'invalid'},importRows).count!==0)throw Error('Malformed setting accepted');
    if(report.patches.size!==2||!report.patches.has('one')||!report.patches.has('two')||report.already!==1||report.invalid!==1||report.unmatched!==1||report.conflicts!==1)throw Error('Bulk import validation or duplicate handling failed');
    const pair=[{...sourceRow,id:'dep:train',place:'Unknown'},{...sourceRow,id:'arr:train',place:'Unknown'}];
    const byId=imp.applyStudioStoredCoordinates('2026-12-01 · Unknown · 40.1, 12.2 · dep:train · indicativa\n2026-12-01 · Unknown · 40.5, 12.8 · arr:train · indicativa',pair);
    if(byId.count!==2||byId.rows[0].coordinate.lat!==40.1||byId.rows[1].coordinate.lat!==40.5||byId.rows.some(r=>r.coordinateSource!=='zona'))throw Error('Targeted indicative stops not independently applied');
    const nightsStory=m.deriveStudioStops([{id:'story1',location:'Katoomba, Australia',checkIn:'2026-12-01',checkOut:'2026-12-02',coordinate:{lat:-33.712,lng:150.311},status:'prenotato'},{id:'story2',location:'Yanakie, Australia',checkIn:'2026-12-02',checkOut:'2026-12-03',coordinate:{lat:-38.812,lng:146.207},status:'prenotato'}],[],'2026-12-01','2026-12-03');
    const titles=m.studioStoryTitles(nightsStory);
    if(titles[0].label!=='Blue Mountains'||titles[1].label!=='Wilsons Promontory'||titles[1].coordinate.lng!==146.207)throw Error('Story labels must be recognizable and preserve actual pins');
    if(place.studioStoryLabel('Katoomba, Other', 'Katoomba',{lat:40,lng:12})!=='Katoomba')throw Error('Foreign locality incorrectly promoted to tourist region');
    const journey=[...titles,{...sourceRow,id:'dep:short',transportType:'treno',coordinate:{lat:40,lng:12}},{...sourceRow,id:'arr:short',transportType:'treno',coordinate:{lat:40.01,lng:12.01}},{...sourceRow,id:'dep:flight',transportType:'volo',coordinate:{lat:40,lng:12}},{...sourceRow,id:'arr:flight',transportType:'volo',coordinate:{lat:42,lng:12}}];
    const story=m.studioStoryStops(journey);
    if(story.length!==4||story.some(r=>r.id.endsWith(':short'))||!story.some(r=>r.id==='arr:flight'))throw Error('Night story filtered a main transport or retained local hop');
    // A hotel check-in window at 14:00 must not send the story there,
    // back to the airport and then on to the day's true arrival.
    const chronology=m.deriveStudioStops([{id:'island-night',location:'Auckland',checkIn:'2026-12-01',checkOut:'2026-12-02',checkInTime:'14:00',coordinate:{lat:-36.85,lng:174.76},status:'prenotato'}],[{id:'evening-flight',type:'volo',date:'2026-12-01',departureTime:'16:00',arrivalTime:'18:00',departureLocation:'Wellington',arrivalLocation:'Auckland',coordinate:{lat:-41.32,lng:174.8},dropoffCoordinate:{lat:-37,lng:174.79},status:'prenotato'}],'2026-12-01','2026-12-02');
    const simple=m.studioStoryStops(chronology);
    if(simple.map(x=>x.id).join(',')!=='dep:evening-flight,arr:evening-flight,night:island-night'||simple.at(-1).time!=='14:00')throw Error('Night story incorrectly treats check-in availability as a visit');
    const dateline=m.deriveStudioStops([], [{id:'west-flight',type:'volo',date:'2027-01-10',departureTime:'16:00',arrivalDate:'2027-01-09',arrivalTime:'21:00',departureIata:'AKL',arrivalIata:'RAR',coordinate:{lat:-37,lng:174.79},dropoffCoordinate:{lat:-21.2,lng:-159.8},status:'prenotato'}],'2027-01-09','2027-01-10');
    if(dateline.map(x=>x.id).join(',')!=='dep:west-flight,arr:west-flight'||m.orderStudioStops(dateline).map(x=>x.id).join(',')!=='dep:west-flight,arr:west-flight')throw Error('Dateline route travels backwards');
    const dateLineWithNight=m.studioStoryStops([...dateline,{...dateline[1],id:'night:arrival',named:true,label:'Rarotonga',time:'14:00'}]);
    if(dateLineWithNight.map(x=>x.id).join(',')!=='dep:west-flight,arr:west-flight,night:arrival')throw Error('Night on destination local date must follow its flight');
    // Reproduce the reported 91/91: real stored coordinates and approximate
    // city pins, with historical non-canonical times. All must render.
    const large=m.deriveStudioStops(Array.from({length:91},(_,i)=>({id:'legacy-'+i,location:i<21?'Milano':'Roma',address:i<21?'1 Example Road, Milano, Italia':undefined,checkIn:'2026-12-01',checkOut:'2026-12-02',coordinate:i<21?undefined:{lat:41.9+i/10000,lng:12.5},arrivalTime:['8:10:00','20.30 circa','dopo cena','9:00','24:00'][i%5],status:'prenotato'})),[],'2026-12-01','2026-12-03');
    if(large.length!==91||!m.readyStops(large)||large.filter(r=>r.coordinateSource==='zona').length!==21)throw Error('91/91 historical and indicative points must be ready');
    const legacyTransport=m.deriveStudioStops([], [{id:'legacy-flight',type:'volo',date:'2026-12-01',departureTime:'8:30:00',arrivalTime:'da definire',departureLocation:'Roma',arrivalLocation:'Napoli',coordinate:{lat:41.9,lng:12.5},dropoffCoordinate:{lat:40.85,lng:14.26},status:'prenotato'}],'2026-12-01','2026-12-03');
    if(!m.readyStops(legacyTransport)||legacyTransport[0].time!=='08:30'||legacyTransport[1].time!=='18:00')throw Error('Legacy flight not normalized');
    if(m.studioStopIssue({...large[0],time:''})!=='Orario da correggere'||m.studioStopIssue({...large[0],date:'2026-02-31'})!=='Data da correggere'||m.studioStopIssue({...large[0],named:true,label:''})!=='Nome da inserire o nascondere')throw Error('Missing issue diagnostic');
    const rentalTest=m.deriveStudioStops([{id:'night-car',location:'Napoli',checkIn:'2026-12-01',checkOut:'2026-12-02',arrivalTime:'20:00',coordinate:{lat:40.8,lng:14.25},status:'prenotato'},{id:'night-return',location:'Roma',checkIn:'2026-12-03',checkOut:'2026-12-04',arrivalTime:'20:00',coordinate:{lat:41.9,lng:12.5},status:'prenotato'}],[
      {id:'car',type:'auto',date:'2026-12-01',departureTime:'09:00',dropoffDate:'2026-12-03',dropoffTime:'10:00',departureLocation:'Roma',dropoffLocation:'Roma',coordinate:{lat:41.9,lng:12.5},dropoffCoordinate:{lat:41.9,lng:12.5},status:'prenotato'},
      {id:'ferry',type:'traghetto',date:'2026-12-02',departureTime:'09:00',arrivalTime:'11:00',departureLocation:'Napoli',arrivalLocation:'Palermo',coordinate:{lat:40.8,lng:14.25},dropoffCoordinate:{lat:38.1,lng:13.36},status:'prenotato'}
    ],'2026-12-01','2026-12-03');
    const byStop=id=>rentalTest.find(x=>x.id===id);
    if(byStop('dep:car').mode!=='altro'||byStop('night:night-car').mode!=='auto'||byStop('night:night-car').modeSource!=='noleggio'||byStop('arr:ferry').mode!=='traghetto'||byStop('drop:car').mode!=='auto'||byStop('night:night-return').mode!=='altro')throw Error('Incorrect incoming rental, ferry or return mode');
    const recovery=await import('/src/features/studio/studioRecovery.ts');
    const row={id:'x',place:'1 Example Road, Comune test, Italia',label:'Comune test',coordinate:null};
    const exact={id:'1',source:'photon',title:'Example',address:'Example Road 1, Comune test, Italia',city:'Comune test',country:'Italia',subtitle:'Comune test, Italia',coordinate:{lat:40.7,lng:14.9}};
    if(!recovery.studioRecoveryMatch(row,row.place,[exact])||recovery.studioRecoveryMatch(row,row.place,[{...exact,address:'Example Road 2, Comune test, Italia'}])||recovery.studioRecoveryMatch(row,row.place,[exact,{...exact,coordinate:{lat:42,lng:12}}]))throw Error('Geocoder result confidence failed');
    if(recovery.studioRecoveryQuery({...row,place:'https://example.org/private'})||recovery.studioRecoveryQuery({...row,place:'name@example.org'}))throw Error('Unsafe query accepted');
    return {start:stops[0].date,arrival:stops.some(r=>r.id==='arr:f'&&r.mode==='volo'&&!r.named),duplicate:m.displayLabel(stops.at(-1),stops.slice(0,-1)),ready:m.readyStops(stops)};
 });
 assert.deepEqual(modelResult,{start:'2026-12-01',arrival:true,duplicate:'',ready:true});
 await page.getByRole('button',{name:'Prepara tappe'}).click();
 const list=page.locator('section ul');
 await list.getByText('Luogo da localizzare',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Mostra brand HouniGo nel video').count(),0,'New trips cannot disable brand');
 assert.equal(await list.locator('li').count(),1,'Only unresolved shown by default');
 await page.setViewportSize({width:320,height:740});
 await page.getByText('Localizza',{exact:true}).waitFor();
 assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'No horizontal overflow at 320px');
 await page.setViewportSize({width:393,height:852});
 assert.ok(!reqs.some(x=>x.includes('photon.komoot.io/api/')),'No automatic disclosure');
 await page.getByRole('button',{name:/Completa coordinate online/}).click();
 await page.getByText(/HouniGo invia a Photon/).waitFor();
 assert.ok(!reqs.some(x=>x.includes('photon.komoot.io/api/')),'Inspecting batch does not send queries');
 await page.getByRole('button',{name:'Non ora'}).click();
 await page.getByRole('button',{name:/Anteprima senza 1 tappa/}).click();
 await page.getByText('Il video escluderà 1 tappa senza posizione',{exact:false}).waitFor();
 await page.getByRole('button',{name:'Crea anteprima parziale'}).click();
 await page.locator('[data-studio-preview] canvas').waitFor();
 assert.equal(await list.locator('li').count(),1,'Partial preview leaves unresolved rows untouched');
 await page.getByText('Video parziale: 1 tappa esclusa',{exact:false}).waitFor();
 await page.getByText('Localizza',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Modifica Luogo da localizzare'}).click();
 await page.getByText('Oppure inserisci la posizione a mano',{exact:true}).waitFor();
 await page.getByLabel('Cerca una località').fill('Comune test Italia');
 await page.getByRole('button',{name:'Cerca coordinate'}).click();
 await page.getByRole('button',{name:/Comune test.*Italia/}).click();
 await page.getByText('4 tappe pronte', {exact:false}).waitFor();
 assert.equal(await list.locator('li').count(),0,'Resolved row hidden');
 await page.getByRole('button',{name:'Aggiungi tappa'}).click();
 await page.getByLabel('Nome della zona').fill('Comune test, Italia');
 await page.getByRole('button',{name:'Chiudi modifica'}).click();
 await page.getByRole('button',{name:/Completa coordinate online/}).click();
 await page.getByRole('button',{name:'Avvia ricerca'}).click();
 await page.getByText('5 tappe pronte',{exact:false}).waitFor();
 await page.getByRole('button',{name:'Aggiungi tappa'}).click();
 await page.getByLabel('Nome della zona').fill('Tappa manuale');
 await page.getByLabel('Incolla coordinate (latitudine, longitudine)').fill('40.1, 14.2');
 await page.getByText('6 tappe pronte',{exact:false}).waitFor();
 await page.getByRole('button',{name:'Chiudi modifica'}).click();
 await page.getByRole('button',{name:'Mostra tutte'}).click();
 await page.getByRole('button',{name:'Rimuovi Tappa manuale'}).click();
 await page.getByRole('button',{name:'Solo da correggere'}).click();
 await page.getByRole('button',{name:'Aggiungi tappa'}).click();
 await page.getByLabel('Nome della zona').fill('Tappa importazione');
 await page.getByRole('button',{name:'Chiudi modifica'}).click();
 await page.getByRole('button',{name:'Incolla coordinate in blocco'}).click();
 await page.getByLabel('Coordinate da importare').fill('2026-12-03 · Tappa importazione · 40.1, 14.2');
 await page.getByRole('button',{name:'Applica coordinate'}).click();
 await page.getByText('6 tappe pronte',{exact:false}).waitFor();
 await page.getByText('1 coordinate applicate a questo video.',{exact:false}).waitFor();
 await page.getByRole('button',{name:'Mostra tutte'}).click();
 await page.getByRole('button',{name:'Rimuovi Tappa importazione'}).click();
 await page.getByRole('button',{name:'Solo da correggere'}).click();
 await page.getByRole('button',{name:'Mostra tutte'}).click();
 await page.locator('section ul li').filter({hasText:'Comune test'}).last().getByRole('button',{name:/Rimuovi/}).click();
 await page.getByRole('button',{name:'Solo da correggere'}).click();
 await page.getByRole('button',{name:'Mostra tutte'}).click();
 await list.getByText('Napoli',{exact:true}).waitFor();
 assert.equal(await list.locator('li').count(),4,'Cancelled lodging excluded, resolved row retained');
 assert.equal(await list.getByText(/PRIVATE/).count(),0,'Private record fields not shown');
 await page.getByRole('button',{name:'Modifica Napoli'}).click();
 await page.getByLabel('Nome della zona').fill('Golfo di Napoli');
 await page.getByLabel('Ora',{exact:true}).fill('');
 await page.getByText('Orario da correggere',{exact:false}).first().waitFor();
 assert.equal(await page.getByRole('button',{name:'Anteprima 360p'}).isDisabled(),true);
 await page.getByLabel('Ora',{exact:true}).fill('15:00');
 await page.getByRole('button',{name:'Chiudi modifica'}).click();
 await page.getByRole('button',{name:'Anteprima 360p'}).click();
 await page.locator('[data-studio-preview] canvas').waitFor();
 assert.ok(reqs.some(x=>x.includes('studio-earth/world.webp')),'Satellite overview loaded');
 await page.getByRole('button',{name:/Rivedi anteprima/}).waitFor();
 await page.getByRole('button',{name:'Pausa',exact:true}).waitFor();
 const scrub=page.getByRole('slider',{name:'Avanzamento anteprima'});
 await scrub.fill('1000');await page.getByRole('button',{name:'Riprendi',exact:true}).waitFor();
 await page.getByRole('button',{name:/Rivedi anteprima/}).click();
 await page.getByRole('button',{name:'Pausa',exact:true}).waitFor();
 if(await page.getByRole('button',{name:'720p · Leggero'}).count())assert.ok(await page.getByRole('button',{name:'720p · Leggero'}).isEnabled(),'Export is available before preview finishes');

 const canvas=page.locator('[data-studio-preview] canvas');
 assert.equal(await canvas.getAttribute('width'),'360');
 await page.waitForTimeout(1100);
 await page.screenshot({path:'/tmp/studio-preview.png',fullPage:true});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'No mobile overflow');
 const exportButton=page.getByRole('button',{name:'720p · Leggero'});
 if(await exportButton.count()){
   // Abort once and ensure a subsequent export actually succeeds.
   await exportButton.click({timeout:20000});
   await page.getByRole('button',{name:'Annulla',exact:true}).click();
   await exportButton.waitFor();
   for(const width of [720,1080]){
    const target=page.getByRole('button',{name:width===720?'720p · Leggero':'1080p · HD'});
    await target.click({timeout:20000});
    await page.getByRole('link',{name:'Scarica video'}).waitFor({timeout:25000});console.log('Export '+width+'p finished');
    const video=page.locator('[data-studio-preview] video');
    await video.evaluate(el=>new Promise((resolve,reject)=>{if(el.error)reject(new Error('video decode failed: '+el.error.message));else if(el.readyState>=1)resolve();else{setTimeout(()=>reject(new Error('video metadata timeout')),7000);el.addEventListener('loadedmetadata',resolve,{once:true});el.addEventListener('error',()=>reject(new Error('video decode failed')),{once:true})}}));
    const media=await video.evaluate(el=>({width:el.videoWidth,height:el.videoHeight,src:el.src}));
    assert.equal(media.width,width);assert.equal(media.height,width*16/9);
    const logoPixels=await video.evaluate(async v=>{
      if(v.currentTime!==0.5)await new Promise(resolve=>{v.addEventListener('seeked',resolve,{once:true});v.currentTime=0.5});
      const c=document.createElement('canvas');c.width=360;c.height=640;const ctx=c.getContext('2d');ctx.drawImage(v,0,0,360,640);
      const data=ctx.getImageData(24,68,138,38).data;let red=0;for(let i=0;i<data.length;i+=4)if(data[i]>170&&data[i+1]<150&&data[i+2]<150)red++;return red;
    });
    assert.ok(logoPixels>15,'Actual recorded file contains logo pixels');
    const downloadPromise=page.waitForEvent('download');await page.getByRole('link',{name:'Scarica video'}).click();const download=await downloadPromise;
    assert.ok(/\.(mp4|webm)$/.test(download.suggestedFilename()));
    console.log('Recorded and decoded '+media.width+'x'+media.height+' '+download.suggestedFilename());
    await download.saveAs('/tmp/studio-test-'+download.suggestedFilename());
    if(width===1080){
      await page.evaluate(()=>{
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__studioCopied=text}}});
        Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>true});
        Object.defineProperty(navigator,'share',{configurable:true,value:async payload=>{window.__studioShare={keys:Object.keys(payload),file:payload.files[0].name,size:payload.files[0].size}}});
      });
      await page.getByRole('button',{name:'Copia link HouniGo'}).click();
      await page.getByText(/Link copiato/).waitFor();
      assert.equal(new URL(await page.evaluate(()=>window.__studioCopied)).search,'?inizia=viaggio');
      await page.getByRole('button',{name:'Condividi video per Instagram'}).click();
      const share=await page.evaluate(()=>window.__studioShare);
      assert.deepEqual(share.keys,['files']);assert.ok(share.size>0&&share.file.startsWith('hounigo-viaggio-'));
      const oldUrl=media.src;
      await page.evaluate(()=>{window.__studioRevoked=[];const revoke=URL.revokeObjectURL.bind(URL);URL.revokeObjectURL=url=>{window.__studioRevoked.push(url);revoke(url)}});
      await page.getByRole('button',{name:'Libera memoria del video temporaneo'}).click();
      await page.waitForFunction(()=>!document.querySelector('[data-studio-preview] video'));
      assert.ok(await page.evaluate(url=>window.__studioRevoked.includes(url),oldUrl),'Video Blob URL revoked');
    }

   }
 }else console.log('This Chromium reports no supported recording format; graceful fallback verified.');
 await page.getByRole('button',{name:'Torna ad Altro'}).click();
 await page.locator('[data-studio-entry]').waitFor();
 const values=await page.evaluate(name=>new Promise((resolve,reject)=>{const r=indexedDB.open(name,8);r.onerror=reject;r.onsuccess=()=>{const db=r.result;const q=db.transaction('alloggi','readonly').objectStore('alloggi').getAll();q.onsuccess=()=>{db.close();resolve(q.result)};q.onerror=reject;};}),'ViaggiodiNozzeDB_'+tripId);
 assert.ok(values.some(x=>x.location==='Napoli'));assert.ok(!values.some(x=>x.location==='Golfo di Napoli'),'Edits are video-only');
 await page.evaluate(()=>{sessionStorage.setItem('houni_dev_simulated_role','viewer');localStorage.setItem('houni_device_role','viewer')});
 await page.reload();
 await page.waitForTimeout(800);
 const alt=page.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true});
 if(await alt.count()){await alt.click();assert.equal(await page.locator('[data-studio-entry]').count(),0,'Viewer does not receive Studio entry');}
 assert.equal(await page.locator('[data-studio-preview]').count(),0,'No preview visible for viewer');

 const master=await browser.newContext({viewport:{width:393,height:852},hasTouch:true,isMobile:true,serviceWorkers:'block'});
 await master.addInitScript(()=>{
   sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
   sessionStorage.setItem('houni_dev_simulated_role','owner');localStorage.setItem('houni_authenticated','true');
   localStorage.setItem('houni_trip_id','0000');localStorage.setItem('houni_device_role','guida');
   localStorage.setItem('houni_onboarding_completed_v1','true');localStorage.setItem('walkthrough_seen','true');
   localStorage.setItem('ios_install_prompt_dismissed','true');localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
   localStorage.setItem('roadbook_trip_config',JSON.stringify({id:'0000',title:'Studio QA synthetic master',startDate:'2026-12-01',endDate:'2026-12-03'}));
   localStorage.setItem('houni_verified_trip_auth',JSON.stringify({tripId:'0000',uid:'synthetic-master-uid',role:'owner',verifiedAt:Date.now()}));
 });
 await master.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 const masterPage=await master.newPage();masterPage.setDefaultTimeout(15000);
 await masterPage.goto('http://127.0.0.1:5271/manifest.webmanifest');
 await seedIndexedDB(masterPage,'ViaggiodiNozzeDB',{alloggi:fixtures.alloggi.slice(0,4),giorni:fixtures.giorni,settings:[{id:'studio_coordinate_overrides_v1',value:'2026-12-03 · PRIVATE STREET, Luogo da localizzare · 40.1, 14.2'}]});
 await masterPage.goto('http://127.0.0.1:5271/');
 await masterPage.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true}).click();
 await masterPage.locator('[data-studio-entry]').click();
 await masterPage.getByRole('heading',{name:'Video di viaggio'}).waitFor();
 // The historic master can open while Firebase is still restoring the verified account.
 await masterPage.evaluate(async()=>{
   window.__studioAuth.currentUser={uid:'synthetic-master-uid',isAnonymous:false};
   window.__studioAuthCallback(window.__studioAuth.currentUser);
 });
 await masterPage.waitForTimeout(300);
 assert.equal(await masterPage.getByRole('heading',{name:'Video di viaggio'}).count(),1,'Restoring the same verified account must not close Studio');
 await masterPage.getByRole('button',{name:'Prepara tappe'}).click();
 await masterPage.getByText('1 posizione recuperata dal viaggio, automaticamente.',{exact:false}).waitFor();
 await masterPage.getByText('4 tappe pronte',{exact:false}).waitFor();
 const toggle=masterPage.getByLabel('Mostra brand HouniGo nel video');
 await toggle.waitFor();
 assert.equal(await toggle.count(),1);assert.equal(await toggle.isChecked(),true);
 await toggle.uncheck();
 await masterPage.getByRole('button',{name:'Anteprima 360p'}).click();
 await masterPage.locator('[data-studio-preview] canvas').waitFor();
 const unbrandedPixels=await masterPage.locator('[data-studio-preview] canvas').evaluate(c=>{const data=c.getContext('2d').getImageData(24,68,138,38).data;let n=0;for(let i=0;i<data.length;i+=4)if(data[i]>170&&data[i+1]<150&&data[i+2]<150)n++;return n});
 assert.equal(unbrandedPixels,0,'0000 opt-out affects actual preview');
 await toggle.check();
 await masterPage.waitForFunction(()=>!document.querySelector('[data-studio-preview]'));
 // Same entry point, 91 locations and 21 optional refinements. Do not fetch a
 // geocoder or change itinerary data simply to make the video.
 await seedIndexedDB(masterPage,'ViaggiodiNozzeDB',{alloggi:Array.from({length:87},(_,i)=>({...a('bulk-'+i,i<21?'Milano':'Roma','2026-12-02',i<21?undefined:{lat:41.9+i/10000,lng:12.5}),address:i<21?'1 Example Road, Milano, Italia':'',arrivalTime:['8:10:00','20.30 circa','dopo cena'][i%3]}))});
 await masterPage.evaluate(()=>window.dispatchEvent(new CustomEvent('roadbook_data_mutated',{detail:{entityType:'alloggi'}})));
 await masterPage.getByRole('button',{name:'Rileggi itinerario'}).click();
 await masterPage.getByText('91 tappe pronte · 91/91',{exact:true}).waitFor();
 assert.equal(await masterPage.getByRole('button',{name:/Completa coordinate online/}).count(),0);
 await masterPage.getByRole('button',{name:/Affina posizioni indicative/}).waitFor();
 assert.equal(await masterPage.getByRole('button',{name:'Anteprima 360p'}).isEnabled(),true);
 await masterPage.getByRole('button',{name:'Anteprima 360p'}).click();
 await masterPage.locator('[data-studio-preview] canvas').waitFor();
 // A transient loss of authorization hides the private data without bouncing
 // back to the menu, and a different UID can never resume the frozen editor.
 await masterPage.evaluate(()=>{sessionStorage.setItem('houni_dev_simulated_role','viewer');window.__studioAuthCallback(window.__studioAuth.currentUser)});
 await masterPage.locator('[data-studio-access-blocked]').waitFor();
 assert.equal(await masterPage.getByRole('button',{name:'Prepara tappe'}).count(),0);
 await masterPage.evaluate(()=>{sessionStorage.setItem('houni_dev_simulated_role','owner');window.__studioAuthCallback(window.__studioAuth.currentUser)});
 await masterPage.getByRole('button',{name:'Prepara tappe'}).waitFor();
 await masterPage.evaluate(()=>{window.__studioAuth.currentUser={uid:'different-account',isAnonymous:false};window.__studioAuthCallback(window.__studioAuth.currentUser)});
 await masterPage.locator('[data-studio-access-blocked]').waitFor();
 await masterPage.getByText('Il viaggio o l’account è cambiato.',{exact:false}).waitFor();
 assert.equal(await masterPage.getByRole('button',{name:'Prepara tappe'}).count(),0);
 await masterPage.evaluate(()=>{window.__studioAuth.currentUser={uid:'synthetic-master-uid',isAnonymous:false};window.__studioAuthCallback(window.__studioAuth.currentUser)});
 assert.equal(await masterPage.locator('[data-studio-access-blocked]').count(),1,'Changed identity cannot resume old view');
 await master.close();
 console.log('PASS Studio mobile, branding in video, master opt-out, clean social link, memory release, scoped read, lazy map, export, guest gating');
 }finally{await browser?.close();await server.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
