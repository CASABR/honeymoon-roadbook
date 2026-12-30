const assert=require('node:assert/strict');const path=require('node:path');const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');const fixture=await fs.mkdtemp(path.join(root,'qa-cache-scope-'));let server,browser;
 try {
  await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="./entry.js"></script>');
  await fs.writeFile(path.join(fixture,'entry.js'),`import {storageService} from '../src/storage/storageService';import {saveTripConfig} from '../src/utils/tripConfig';import {idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll,idbRecoverBackupRecords,idbRestoreAfterDeleteConflict} from '../src/storage/indexedDB';import {savePendingMutation,clearPendingMutations} from '../src/storage/localMutationQueue';import {getTripDateRange} from '../src/utils/tripDates';import {auth} from '../src/firebase';Object.assign(window,{storageService,saveTripConfig,idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll,getTripDateRange,auth,idbRecoverBackupRecords,idbRestoreAfterDeleteConflict,savePendingMutation,clearPendingMutations});`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'synthetic-auth-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0qa-firebase';if(id.endsWith('/utils/useAuthIdentity'))return '\0qa-role';},load(id){if(id==='\0qa-role')return 'export function assertCanMutate(){if(!window.allowWrites)throw Error("Not authorized");} export const getAuthorizedLocalEditorRole=()=>"owner";';if(id==='\0qa-firebase')return 'export const auth={currentUser:{uid:"owner-fixture-a",isAnonymous:false}}; export const db={}; export const storage={};';}}]});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');await page.waitForFunction(()=>!!window.storageService);
  const result=await page.evaluate(async()=>{
   const {storageService:s,saveTripConfig,idbPut,idbGetForTrip,idbRestoreAfterDeleteConflict}=window;
   const A={id:'fixture-delete-a',title:'Private fixture A',startDate:'2027-01-01',endDate:'2027-01-03'};
   const B={id:'fixture-delete-b',title:'Generic fixture B',startDate:'2027-02-01',endDate:'2027-02-03'};
   const expense=(id,amount)=>({id,title:'Fixture expense',amount,category:'altro',status:'saldato',date:'2027-01-01',createdAt:1700000000000,updatedAt:1700000000001});
   const reject=async(task)=>task.then(()=>false,()=>true);
   window.allowWrites=true;saveTripConfig(A);
   const id='same';const key='tombstone_spese_'+id;
   await idbPut('spese',expense(id,55),A.id);await idbPut('spese',expense(id,99),B.id);
   const events=[];window.addEventListener('roadbook_data_mutated',e=>events.push(e.detail));
   const stale=s.deleteSpesa(id);saveTripConfig(B);const staleRejected=await reject(stale);
   const originalA=await idbGetForTrip(A.id,'spese',id),originalB=await idbGetForTrip(B.id,'spese',id);
   saveTripConfig(A);const wrongTrip=await reject(s.deleteSpesa(id,{tripId:B.id,revision:1700000000001,createdAt:1700000000000}));const wrongRevision=await reject(s.deleteSpesa(id,{tripId:A.id,revision:1700000000002,createdAt:1700000000000}));const stillA=await idbGetForTrip(A.id,'spese',id);await s.deleteSpesa(id,{tripId:A.id,revision:1700000000001,createdAt:1700000000000});
   const deletedA=await idbGetForTrip(A.id,'spese',id),marker=await idbGetForTrip(A.id,'settings',key),untouchedB=await idbGetForTrip(B.id,'spese',id);
   const deletionEvents=events.filter(e=>e.action==='delete').length,markerEvents=events.filter(e=>e.entityType==='settings').length;
   const pendingReview={...marker,value:{...marker.value,pendingReview:true}};await idbPut('settings',pendingReview,A.id);
   const rejectedRestore=await idbRestoreAfterDeleteConflict(A.id,'spese',id,marker,expense(id,77),()=>true);
   const validRestore=await idbRestoreAfterDeleteConflict(A.id,'spese',id,pendingReview,expense(id,78),()=>true);
   const restored=await idbGetForTrip(A.id,'spese',id),cleared=await idbGetForTrip(A.id,'settings',key);
   return {staleRejected,wrongTrip,wrongRevision,stillA,originalA,originalB,deletedA,marker,untouchedB,deletionEvents,markerEvents,rejectedRestore,validRestore,restored,cleared};
  });
  assert.equal(result.staleRejected,true);assert.equal(result.wrongTrip,true);assert.equal(result.wrongRevision,true);assert.equal(result.stillA.amount,55);assert.equal(result.originalA.amount,55);assert.equal(result.originalB.amount,99);
  assert.equal(result.deletedA,undefined);assert.equal(result.marker.value.baseUpdatedAt,1700000000001);assert.equal(result.marker.value.baseCreatedAt,1700000000000);assert.equal(result.marker.value.pending,true);assert.equal(result.untouchedB.amount,99);assert.equal(result.deletionEvents,1);assert.equal(result.markerEvents,0);
  assert.equal(result.rejectedRestore,false);assert.equal(result.validRestore,true);assert.equal(result.restored.amount,78);assert.equal(result.cleared,undefined);
  console.log('PASS real IndexedDB: atomic local deletion and original revision, interrupted trip switch, marker unpublished, exact conflict restore');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
