const assert=require('node:assert/strict');const path=require('node:path');const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');const fixture=await fs.mkdtemp(path.join(root,'qa-gps-scope-'));let server,browser;
 try{
  await fs.writeFile(path.join(fixture,'index.html'),'<script type="module" src="./entry.js"></script>');
  await fs.writeFile(path.join(fixture,'entry.js'),`import * as gps from '../src/services/geolocationService';window.gps=gps;`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0}});await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');await page.waitForFunction(()=>!!window.gps);
  const result=await page.evaluate(async()=>{
    const gps=window.gps, callbacks=[];
    Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition:cb=>callbacks.push(cb)}});
    const a={tripId:'fixture-a',uid:'a'}, b={tripId:'fixture-b',uid:'b'};
    localStorage.setItem('live_current_location',JSON.stringify({coords:{lat:88,lng:88}}));
    const aOld=gps.updateRealLocation(a);const same=gps.updateRealLocation(a);const bNew=gps.updateRealLocation(b);
    const sameFlight=aOld===same;
    const fake=n=>({coords:{latitude:n,longitude:n,accuracy:25},timestamp:Date.now()});
    callbacks[1](fake(2));await bNew;
    const bDuring=gps.getSavedLiveLocation(b);
    gps.clearSavedLiveLocation(a);callbacks[0](fake(1));
    const canceled=await aOld.then(()=>false,()=>true);
    return {sameFlight,canceled,bDuring,bAfter:gps.getSavedLiveLocation(b),aAfter:gps.getSavedLiveLocation(a),
      wrongUser:gps.getSavedLiveLocation({tripId:b.tripId,uid:'a'}),legacy:localStorage.getItem('live_current_location')};
  });
  assert.equal(result.sameFlight,true);assert.equal(result.canceled,true);assert.equal(result.bDuring.coords.lat,2);
  assert.equal(result.bAfter.coords.lat,2);assert.equal(result.aAfter,null);assert.equal(result.wrongUser,null);assert.ok(result.legacy.includes('88'));
  console.log('PASS real mobile viewport: two isolated requests, cancellation while geocoding, real scoped browser storage');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
