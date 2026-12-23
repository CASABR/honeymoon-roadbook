const assert=require('node:assert/strict');const path=require('node:path');const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');const fixture=await fs.mkdtemp(path.join(root,'qa-cache-scope-'));let server,browser;
 try {
  await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="./entry.js"></script>');
  await fs.writeFile(path.join(fixture,'entry.js'),`import {storageService} from '../src/storage/storageService';import {saveTripConfig} from '../src/utils/tripConfig';import {idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll,idbRecoverBackupRecords} from '../src/storage/indexedDB';import {savePendingMutation,clearPendingMutations} from '../src/storage/localMutationQueue';import {getTripDateRange} from '../src/utils/tripDates';import {auth} from '../src/firebase';Object.assign(window,{storageService,saveTripConfig,idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll,getTripDateRange,auth,idbRecoverBackupRecords,savePendingMutation,clearPendingMutations});`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'synthetic-auth-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0qa-firebase';if(id.endsWith('/utils/useAuthIdentity'))return '\0qa-role';},load(id){if(id==='\0qa-role')return 'export function assertCanMutate(){if(!window.allowWrites)throw Error("Not authorized");} export const getAuthorizedLocalEditorRole=()=>"owner";';if(id==='\0qa-firebase')return 'export const auth={currentUser:{uid:"owner-fixture-a",isAnonymous:false}}; export const db={}; export const storage={};';}}]});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');await page.waitForFunction(()=>!!window.storageService);
  const result=await page.evaluate(async()=>{
   const {storageService:s,saveTripConfig,idbPut,idbGetForTrip,auth,idbRecoverBackupRecords,savePendingMutation,clearPendingMutations}=window;
   const A={id:'fixture-backup-a',title:'Private fixture A',startDate:'2027-01-01',endDate:'2027-01-03'};
   const B={id:'fixture-backup-b',title:'Generic fixture B',startDate:'2027-02-01',endDate:'2027-02-03'};
   const expense=(id,amount)=>({id,title:'Fixture expense',amount,category:'altro',status:'saldato',date:'2027-01-01',createdAt:1700000000000,updatedAt:1700000000000});
   const backup=(tripId,data,live_status={})=>JSON.stringify({version:1,tripId,data,live_status});
   const reject=async(task)=>task.then(()=>false,()=>true);
   window.allowWrites=true;saveTripConfig(B);
   await idbPut('spese',expense('same',99),B.id);
   await idbPut('spese',expense('only-now',88),B.id);
   await idbPut('spese',expense('same',55),A.id);
   const crossRejected=await reject(s.importAllData(backup(A.id,{spese:[expense('foreign',66)]})));
   const malformedRejected=await reject(s.importAllData(backup(B.id,{spese:[expense('valid',20),null]})));
   const duplicateRejected=await reject(s.importAllData(backup(B.id,{spese:[expense('dup',20),expense('dup',30)]})));
   const invalidAmountRejected=await reject(s.importAllData(backup(B.id,{spese:[{...expense('bad-price',20),amount:'quasi 20'}]})));
   const malformedDateRejected=await reject(s.importAllData(backup(B.id,{giorni:[{id:'bad-day',date:123}]})));
   await savePendingMutation({tripId:B.id,entityType:'spese',action:'delete',data:{id:'pending-delete'}});
   const pendingRejected=await reject(s.importAllData(backup(B.id,{spese:[expense('pending-delete',80)]})));
   await clearPendingMutations(B.id);
   // Inject a failed low-level add after a valid one; neither may survive.
   const rollback=await reject(idbRecoverBackupRecords(B.id,new Map([['spese',[expense('first-atomic',20),{title:'missing key'}]]]),()=>true));
   const atomicFirst=await idbGetForTrip(B.id,'spese','first-atomic');
   const missingTripRejected=await reject(s.importAllData(backup(undefined,{spese:[expense('unscoped',20)]})));
   await idbPut('settings',{id:'tombstone_spese_removed',value:{deletedAt:1800000000000,pendingReview:true}},B.id);
   localStorage.setItem('app_device_role','viewer');localStorage.setItem('live_current_location','keep-existing-location');
   const recovered=await s.importAllData(backup(B.id,{spese:[expense('same',11),expense('new',22),expense('removed',33)]},{app_device_role:'guida',live_current_location:'foreign-location'}));
   const original=await idbGetForTrip(B.id,'spese','same'),onlyNow=await idbGetForTrip(B.id,'spese','only-now'),newRecord=await idbGetForTrip(B.id,'spese','new'),tombstoned=await idbGetForTrip(B.id,'spese','removed');
   const role=localStorage.getItem('app_device_role'),gps=localStorage.getItem('live_current_location');
   const stale=s.importAllData(backup(B.id,{spese:[expense('stale',100)]}));saveTripConfig(A);
   const staleRejected=await reject(stale);const a=await idbGetForTrip(A.id,'spese','same'),stray=await idbGetForTrip(A.id,'spese','stale');
   window.allowWrites=false;const denied=await reject(s.importAllData(backup(A.id,{spese:[expense('denied',10)]})));
   return {crossRejected,malformedRejected,duplicateRejected,missingTripRejected,pendingRejected,invalidAmountRejected,malformedDateRejected,rollback,atomicFirst,recovered,original,onlyNow,newRecord,tombstoned,role,gps,staleRejected,a,stray,denied};
  });
  assert.equal(result.crossRejected,true,'must reject a different trip backup');
  assert.equal(result.malformedRejected,true);assert.equal(result.duplicateRejected,true);assert.equal(result.missingTripRejected,true);
  assert.equal(result.pendingRejected,true);assert.equal(result.invalidAmountRejected,true);assert.equal(result.malformedDateRejected,true);assert.equal(result.rollback,true);assert.equal(result.atomicFirst,undefined);
  assert.equal(result.original.amount,99);assert.equal(result.onlyNow.amount,88);assert.equal(result.newRecord.amount,22);assert.equal(result.tombstoned,undefined);
  assert.equal(result.role,'viewer');assert.equal(result.gps,'keep-existing-location');
  assert.equal(result.staleRejected,true);assert.equal(result.a.amount,55);assert.equal(result.stray,undefined);assert.equal(result.denied,true);
  assert.deepEqual(result.recovered,{recovered:1,alreadyPresent:1,excluded:1});
  console.log('PASS real IndexedDB: backup rejects wrong/malformed/unscoped/duplicate/unauthorized input; preserves recent rows and tombstones, no role/GPS restore, switch aborts');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
