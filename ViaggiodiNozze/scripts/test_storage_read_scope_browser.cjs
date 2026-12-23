const assert=require('node:assert/strict');const path=require('node:path');const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');const fixture=await fs.mkdtemp(path.join(root,'qa-cache-scope-'));let server,browser;
 try {
  await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="./entry.js"></script>');
  await fs.writeFile(path.join(fixture,'entry.js'),`import {storageService} from '../src/storage/storageService';import {saveTripConfig} from '../src/utils/tripConfig';import {idbPut,idbGetForTrip} from '../src/storage/indexedDB';import {getTripDateRange} from '../src/utils/tripDates';import {auth} from '../src/firebase';Object.assign(window,{storageService,saveTripConfig,idbPut,idbGetForTrip,getTripDateRange,auth});`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'synthetic-auth-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0qa-firebase';},load(id){if(id==='\0qa-firebase')return 'export const auth={currentUser:{uid:"owner-fixture-a",isAnonymous:false}}; export const db={}; export const storage={};';}}]});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');await page.waitForFunction(()=>!!window.storageService);
  const result=await page.evaluate(async()=>{
   const {storageService:s,saveTripConfig,idbPut,idbGetForTrip,auth,getTripDateRange}=window;
   const A={id:'fixture-cache-a',title:'Private fixture A',startDate:'2027-01-01',endDate:'2027-01-03'};
   const B={id:'fixture-cache-b',title:'Generic fixture B',startDate:'2027-02-01',endDate:'2027-02-03'};
   await idbPut('giorni',{id:'a',date:'2027-01-05'},A.id);await idbPut('giorni',{id:'b',date:'2027-02-06'},B.id);
   for(const [id,p] of [[A.id,'a'],[B.id,'b']]){
    await idbPut('trasporti',{id:p+'-transport',date:'2027-02-01',price:p==='a'?98765:12},id);
    await idbPut('documenti',{id:p+'-doc',title:p},id);await idbPut('documenti',{id:'att_chunk_fixture',dataPiece:'fixture-original'},id);
   }
   saveTripConfig(A);
   const staleDay=s.getDays(),staleTransport=s.getTransports(),staleDocs=s.getDocuments(),staleRange=getTripDateRange();
   auth.currentUser={uid:'owner-fixture-b',isAnonymous:false};saveTripConfig(B);
   const [oldDays,oldTrans,oldDocs,oldRange,newDays,newTrans,newDocs,newRange]=await Promise.all([staleDay,staleTransport,staleDocs,staleRange,s.getDays(),s.getTransports(),s.getDocuments(),getTripDateRange()]);
   const final=await s.getTransports();
   const chunk=await idbGetForTrip(B.id,'documenti','att_chunk_fixture');
   return {oldDays,oldTrans,oldDocs,oldRange,newDays,newTrans,newDocs,newRange,final,chunk};
  });
  assert.deepEqual(result.oldDays,[]);assert.deepEqual(result.oldTrans,[]);assert.deepEqual(result.oldDocs,[]);
  assert.equal(result.oldRange.minTripDate,'2027-02-01');assert.equal(result.newRange.maxTripDate,'2027-02-06');
  assert.deepEqual(result.newDays.map(x=>x.id),['b']);assert.deepEqual(result.newTrans.map(x=>x.price),[12]);assert.deepEqual(result.final.map(x=>x.price),[12]);assert.deepEqual(result.newDocs.map(x=>x.id),['b-doc']);assert.equal(result.chunk.dataPiece,'fixture-original');
  console.log('PASS real IndexedDB delayed A→B reads, financial cache and document bytes preserved, current date range only');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
