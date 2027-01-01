const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createServer} = require('node:http');
const {chromium,devices} = require('playwright');
const root=path.resolve(__dirname,'..');
const prefix='/honeymoon-roadbook/';
const dist=path.join(root,'dist');
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'};
const trip='local_studio-offline-qa';
const start='2026-12-01',end='2026-12-03';

async function run(){
 const sw=await fs.readFile(path.join(dist,'sw.js'),'utf8');
 assert.match(sw,/studio-world\.json\.gz/,'Static world map must be precached');
 assert.match(sw,/studio-earth\/world\.webp/,'Satellite overview must be precached');
 for(const mode of ['auto','camper','volo','traghetto'])assert.ok(sw.includes('studio-earth/vehicle-'+mode+'.webp'),'Offline 3D atlas '+mode);
 assert.match(sw,/assets\/StudioView-[\w-]+\.js/,'Studio code must be precached');
 const server=createServer(async(req,res)=>{
   const pathname=new URL(req.url,'http://127.0.0.1').pathname;
   if(pathname===prefix+'test-bootstrap'){res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Fixture</title>');return;}
   if(!pathname.startsWith(prefix)){res.writeHead(404).end();return;}
   const filename=path.resolve(dist,pathname.slice(prefix.length)||'index.html');
   if(!filename.startsWith(dist+path.sep)){res.writeHead(404).end();return;}
   try{const bytes=await fs.readFile(filename);res.writeHead(200,{'Content-Type':mime[path.extname(filename)]||'application/octet-stream'}).end(bytes);}
   catch{res.writeHead(404).end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try{
   const origin='http://127.0.0.1:'+server.address().port,base=origin+prefix;
   browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:['--no-sandbox']});
   const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'allow',acceptDownloads:true});
   const outbound=[];
   await context.route('**/*',r=>{if(new URL(r.request().url()).origin===origin)return r.continue();outbound.push(r.request().url());return r.abort()});
   await context.addInitScript(({trip,start,end})=>{
     sessionStorage.setItem('hounigo_motion_splash_seen_v1','1');
     localStorage.setItem('houni_authenticated','true');
     localStorage.setItem('houni_trip_id',trip);
     localStorage.setItem('houni_device_role','guida');
     localStorage.setItem('houni_onboarding_completed_v1','true');
     localStorage.setItem('walkthrough_seen','true');
     localStorage.setItem('ios_install_prompt_dismissed','true');
     localStorage.setItem('hounigo_predeparture_dismissed_v1','true');
     localStorage.setItem('roadbook_trip_config',JSON.stringify({id:trip,title:'Studio offline sintetico',startDate:start,endDate:end,isLocalOnly:true}));
   },{trip,start,end});
   const first=await context.newPage();first.setDefaultTimeout(20000);
   await first.clock.setFixedTime(new Date(start+'T09:00:00Z'));
   await first.goto(base+'test-bootstrap');
   await first.evaluate(({trip,start,end})=>new Promise((resolve,reject)=>{
     const req=indexedDB.open('ViaggiodiNozzeDB_'+trip,8);
     req.onupgradeneeded=()=>{
       for(const [name,indexes] of [
        ['giorni',['date']],['attivita',['dayId','status']],['alloggi',['checkIn']],['trasporti',['date']],
        ['documenti',['category']],['routes',[]],['tappe',['data']],['ristoranti',['data']],['shopping',['data']],
        ['spese',['date','category','status']],['note',['updatedAt']],['bagagli',['updatedAt']],['settings',[]]
       ]){const store=req.result.createObjectStore(name,{keyPath:'id'});for(const index of indexes)store.createIndex(index,index,{unique:false});}
     };
     req.onerror=reject;req.onsuccess=()=>{
       const db=req.result,tx=db.transaction(['giorni','alloggi','settings'],'readwrite');
       const lodging=(id,location,date,coordinate,address)=>({id,name:'Synthetic accommodation '+id,location,address,checkIn:date,checkOut:end,coordinate,arrivalTime:'20:00:00',status:'prenotato',createdAt:1,updatedAt:1});
       tx.objectStore('giorni').put({id:'day-'+start,date:start,title:'Prima giornata sintetica',createdAt:1,updatedAt:1});
       tx.objectStore('alloggi').put(lodging('one','Roma',start,{lat:41.90,lng:12.49},''));
       tx.objectStore('alloggi').put(lodging('two','Localita sintetica','2026-12-02',undefined,'1 Example Road'));
       tx.objectStore('settings').put({id:'studio_coordinate_overrides_v1',value:'2026-12-02 · 1 Example Road, Localita sintetica · 40.85, 14.26'});
       tx.oncomplete=()=>{db.close();resolve()};tx.onerror=reject;
     };
   }),{trip,start,end});
   await first.goto(base);
   await first.getByText('Prima giornata sintetica',{exact:true}).first().waitFor();
   await first.evaluate(async()=>{await navigator.serviceWorker.register('./sw.js');});
   await first.waitForFunction(()=>navigator.serviceWorker.controller!==null);
   const cached=await first.evaluate(async()=>{
     const keys=(await Promise.all((await caches.keys()).map(async name=>(await (await caches.open(name)).keys()).map(x=>x.url)))).flat();
     return {map:keys.some(x=>x.includes('studio-world.json.gz')),studio:keys.some(x=>/StudioView-[\w-]+\.js/.test(x)),earth:keys.some(x=>x.includes('studio-earth/world.webp'))};
   });
   assert.deepEqual(cached,{map:true,studio:true,earth:true});
   // The user has never opened the video editor or preview while online.
   assert.equal(await first.getByRole('heading',{name:'Video di viaggio'}).count(),0);
   await first.close();
   await context.setOffline(true);
   const page=await context.newPage();page.setDefaultTimeout(20000);
   await page.clock.setFixedTime(new Date(start+'T09:00:00Z'));
   await page.goto(base);
   assert.equal(await page.evaluate(()=>navigator.onLine),false);
   await page.locator('.app-bottom-nav').getByRole('button',{name:'Altro',exact:true}).click();
   await page.locator('[data-studio-entry]').click();
   await page.getByRole('heading',{name:'Video di viaggio'}).waitFor();
   await page.getByText('Offline · le tappe locali sono utilizzabili.',{exact:false}).waitFor();
   await page.getByRole('button',{name:'Prepara tappe'}).click();
   await page.getByText('1 posizione recuperata dal viaggio, automaticamente.',{exact:false}).waitFor();
   await page.getByText('2 tappe pronte · 2/2',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:/Completa coordinate online|Affina posizioni indicative/}).count(),0);
   await page.getByRole('button',{name:'Anteprima 360p'}).click();
   await page.locator('[data-studio-preview] canvas').waitFor();
   assert.equal(await page.getByText('Cartografia satellitare non disponibile',{exact:false}).count(),0,'Satellite map usable after offline restart');
   const exportBtn=page.getByRole('button',{name:'720p · Leggero'});
   assert.equal(await exportBtn.count(),1,'Chromium test runner supports a video export');
   await exportBtn.click({timeout:20000});
   await page.getByRole('link',{name:'Scarica video'}).waitFor({timeout:30000});
   const video=page.locator('[data-studio-preview] video');
   await video.evaluate(el=>new Promise((resolve,reject)=>{if(el.error)reject(el.error.message);else if(el.readyState>=1)resolve();else{setTimeout(()=>reject(new Error('metadata timeout')),7000);el.addEventListener('loadedmetadata',resolve,{once:true});el.addEventListener('error',()=>reject(new Error('decode failed')),{once:true});}}));
   const media=await video.evaluate(el=>({width:el.videoWidth,height:el.videoHeight,source:el.src}));
   assert.equal(media.width,720);assert.equal(media.height,1280);assert.ok(media.source.startsWith('blob:'));
   assert.ok(!outbound.some(url=>url.includes('photon.komoot.io')),'No geocoder request to render');
   const downloadPromise=page.waitForEvent('download');await page.getByRole('link',{name:'Scarica video'}).click();const file=await downloadPromise;
   assert.match(file.suggestedFilename(),/\.mp4$|\.webm$/);
   await context.close();
   console.log('PASS cold offline PWA restart without ever opening Studio online: private saved coordinates, cached map and Studio, preview and decoded 720p local export');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(e=>{console.error(e);process.exitCode=1});
