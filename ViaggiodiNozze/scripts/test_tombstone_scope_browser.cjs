const assert=require('node:assert/strict');const path=require('node:path');const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');const fixture=await fs.mkdtemp(path.join(root,'qa-cache-scope-'));let server,browser;
 try {
  await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="./entry.js"></script>');
  await fs.writeFile(path.join(fixture,'entry.js'),`import {storageService} from '../src/storage/storageService';import {saveTripConfig} from '../src/utils/tripConfig';import {idbPut,idbGetForTrip,idbDelete,idbCommitRemoteTombstone,idbClearTombstoneAtRevision,closeAndResetDatabases,idbClearAll} from '../src/storage/indexedDB';import {getTripDateRange} from '../src/utils/tripDates';import {auth} from '../src/firebase';Object.assign(window,{storageService,saveTripConfig,idbPut,idbGetForTrip,idbDelete,idbCommitRemoteTombstone,idbClearTombstoneAtRevision,closeAndResetDatabases,idbClearAll,getTripDateRange,auth});`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'synthetic-auth-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0qa-firebase';},load(id){if(id==='\0qa-firebase')return 'export const auth={currentUser:{uid:"owner-fixture-a",isAnonymous:false}}; export const db={}; export const storage={};';}}]});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');await page.waitForFunction(()=>!!window.storageService);
  const result=await page.evaluate(async()=>{
   const {storageService:s,saveTripConfig,idbPut,idbGetForTrip,idbDelete,idbCommitRemoteTombstone,idbClearTombstoneAtRevision,closeAndResetDatabases,idbClearAll,auth}=window;
   const A={id:'fixture-cache-a',title:'Private fixture A',startDate:'2027-01-01',endDate:'2027-01-03'};
   const B={id:'fixture-cache-b',title:'Generic fixture B',startDate:'2027-02-01',endDate:'2027-02-03'};
   const id='same-id'; const key='tombstone_trasporti_'+id;const scoped=trip=>`hounigo_tombstone_v2:${encodeURIComponent(trip)}:${key}`;
   localStorage.setItem(key,'true'); // legacy flag of unknown origin is not evidence for a new trip
   for(const trip of [A,B]) await idbPut('trasporti',{id,date:'2027-01-01',price:trip.id===A.id?55:99},trip.id);
   saveTripConfig(A);
   const legacyA=(await s.getTransports()).map(x=>x.price);
   await idbPut('settings',{id:key,value:{deletedId:id,deletedAt:100,pending:true}},A.id);
   s.clearMemoryCache();
   const deletedA=(await s.getTransports()).map(x=>x.price);
   saveTripConfig(B);
   const visibleB=(await s.getTransports()).map(x=>x.price);
   // Simulate upgrade: old global marker + existing trip settings, no scoped cache.
   localStorage.removeItem(scoped(A.id));await closeAndResetDatabases();saveTripConfig(A);s.clearMemoryCache();
   const migratedA=(await s.getTransports()).map(x=>x.price);
   const migratedFlag=localStorage.getItem(scoped(A.id));
   await idbDelete('settings',key,A.id);s.clearMemoryCache();
   const restoredA=(await s.getTransports()).map(x=>x.price);
   await idbPut('settings',{id:key,value:{deletedAt:100}},B.id);
   await idbClearAll(A.id);
   const clearedA=localStorage.getItem(scoped(A.id)), retainedB=localStorage.getItem(scoped(B.id));
   saveTripConfig(B);s.clearMemoryCache();const deletedB=(await s.getTransports()).map(x=>x.price);
   // Actual two-store atomic reconcile: a conflict stays visible across reload;
   // a stale CAS must neither delete the record nor write the marker.
   const conflictId='pending-review', conflictMarker={id:'tombstone_trasporti_'+conflictId,value:{deletedAt:Date.now(),pendingReview:true}};
   const original={id:conflictId,date:'2027-01-02',price:33,createdAt:100,updatedAt:100};
   await idbPut('trasporti',original,B.id);
   await idbPut('trasporti',{...original,price:44,updatedAt:200},B.id);
   const stale=await idbCommitRemoteTombstone(B.id,'trasporti',conflictId,original,undefined,conflictMarker,true,()=>true);
   const latest=await idbGetForTrip(B.id,'trasporti',conflictId);
   const afterStaleMarker=await idbGetForTrip(B.id,'settings',conflictMarker.id);
   const reviewed=await idbCommitRemoteTombstone(B.id,'trasporti',conflictId,latest,undefined,conflictMarker,false,()=>true);
   await closeAndResetDatabases();s.clearMemoryCache();
   const conflictVisible=(await s.getTransports()).find(x=>x.id===conflictId)?.price;
   const badClear=await idbClearTombstoneAtRevision(B.id,{...conflictMarker,value:{deletedAt:1}},()=>true);
   const exactClear=await idbClearTombstoneAtRevision(B.id,conflictMarker,()=>true);
   const removed=await idbCommitRemoteTombstone(B.id,'trasporti',conflictId,latest,undefined,{...conflictMarker,value:{deletedAt:Date.now()}},true,()=>true);
   const final=await idbGetForTrip(B.id,'trasporti',conflictId);
   saveTripConfig({id:'0000',title:'Synthetic legacy only'});const legacyProtected=s.isTombstoneActiveSync('trasporti',id);
   return {legacyA,deletedA,visibleB,migratedA,migratedFlag,restoredA,clearedA,retainedB,deletedB,legacyProtected,stale,afterStaleMarker,reviewed,conflictVisible,badClear,exactClear,removed,final};
  });
  assert.deepEqual(result.legacyA,[55],'unknown legacy flag must not hide a generic trip');
  assert.deepEqual(result.deletedA,[],'durable trip A tombstone must hide A');
  assert.deepEqual(result.visibleB,[99],'same ID in trip B must remain visible');
  assert.deepEqual(result.migratedA,[],'existing A marker must be recovered only from its own IndexedDB');assert.equal(result.migratedFlag,'true');
  assert.deepEqual(result.restoredA,[55]);assert.equal(result.clearedA,null);assert.equal(result.retainedB,'true');
  assert.deepEqual(result.deletedB,[]);assert.equal(result.legacyProtected,true,'historical 0000 guard unchanged');
  assert.equal(result.stale,false);assert.equal(result.afterStaleMarker,undefined);
  assert.equal(result.reviewed,true);assert.equal(result.conflictVisible,44);assert.equal(result.badClear,false);
  assert.equal(result.exactClear,true);assert.equal(result.removed,true);assert.equal(result.final,undefined);
  console.log('PASS real IndexedDB: scoped tombstones, legacy migration on open, recreation/clear isolation, 0000 legacy guard');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
