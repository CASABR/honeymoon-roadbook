const assert=require('node:assert/strict');const path=require('node:path');const fs=require('node:fs/promises');
const {chromium,webkit,devices}=require('playwright');const root=path.resolve(__dirname,'..');
(async()=>{
 const {createServer}=await import('vite');const fixture=await fs.mkdtemp(path.join(root,'qa-cache-scope-'));let server,browser;
 try {
  await fs.writeFile(path.join(fixture,'index.html'),'<meta name="viewport" content="width=device-width, initial-scale=1"><script type="module" src="./entry.js"></script>');
  await fs.writeFile(path.join(fixture,'entry.js'),`import {storageService} from '../src/storage/storageService';import {saveTripConfig} from '../src/utils/tripConfig';import {idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll} from '../src/storage/indexedDB';import {getTripDateRange} from '../src/utils/tripDates';import {auth} from '../src/firebase';Object.assign(window,{storageService,saveTripConfig,idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll,getTripDateRange,auth});`);
  server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'synthetic-auth-only',enforce:'pre',resolveId(id){if(id.endsWith('/firebase'))return '\0qa-firebase';if(id.endsWith('/utils/useAuthIdentity'))return '\0qa-role';},load(id){if(id==='\0qa-role')return 'export function assertCanMutate(){if(!window.allowWrites)throw Error("Not authorized");} export const getAuthorizedLocalEditorRole=()=>"owner";';if(id==='\0qa-firebase')return 'export const auth={currentUser:{uid:"owner-fixture-a",isAnonymous:false}}; export const db={}; export const storage={};';}}]});
  await server.listen();const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=process.env.HOUNIGO_TEST_WEBKIT_PATH?await webkit.launch({executablePath:process.env.HOUNIGO_TEST_WEBKIT_PATH}):await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox']});
  const context=await browser.newContext({...devices['iPhone 15'],serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();await page.goto(origin+'/'+path.basename(fixture)+'/');await page.waitForFunction(()=>!!window.storageService);
  const result=await page.evaluate(async()=>{
   const {storageService:s,saveTripConfig,idbPut,idbGetForTrip,idbDelete,closeAndResetDatabases,idbClearAll,auth}=window;
   const A={id:'fixture-cache-a',title:'Private fixture A',startDate:'2027-01-01',endDate:'2027-01-03'};
   const B={id:'fixture-cache-b',title:'Generic fixture B',startDate:'2027-02-01',endDate:'2027-02-03'};
   const id='same-id';window.allowWrites=true;
   const events=[];window.addEventListener('roadbook_data_mutated',e=>events.push(e.detail));
   for(const trip of [A,B]) {
    await idbPut('tappe',{id,titolo:trip.id,createdAt:1700000000000,updatedAt:1700000000000,data:'2027-01-01'},trip.id);
    await idbPut('note',{id:'__hounigo_trip_budget_goal_v1',recordKind:'budget_goal',amount:trip.id===A.id?55:99,createdAt:1700000000000,updatedAt:1700000000000},trip.id);
   }
   saveTripConfig(A);
   const p=s.updateTappa(id,{titolo:'A only'}).then(()=>false,()=>true);saveTripConfig(B);const rejected=await p;
   const a=await idbGetForTrip(A.id,'tappe',id),b=await idbGetForTrip(B.id,'tappe',id);
   saveTripConfig(A);const budget=s.saveTripBudget(999).then(()=>false,()=>true);auth.currentUser={uid:'owner-fixture-b',isAnonymous:false};saveTripConfig(B);const budgetRejected=await budget;
   const budgetA=await idbGetForTrip(A.id,'note','__hounigo_trip_budget_goal_v1'),budgetB=await idbGetForTrip(B.id,'note','__hounigo_trip_budget_goal_v1');
   await closeAndResetDatabases();saveTripConfig(A);const setting=s.saveSetting('private-example','A only').then(()=>false,()=>true);saveTripConfig(B);const settingRejected=await setting;
   const settingA=await idbGetForTrip(A.id,'settings','private-example'),settingB=await idbGetForTrip(B.id,'settings','private-example');
   const staleEvents=events.filter(e=>e.data?.id===id||e.data?.id==='__hounigo_trip_budget_goal_v1'||e.data?.id==='private-example').length;
   await s.updateTappa(id,{titolo:'B legitimate'});await s.saveTripBudget(123);
   const final=await idbGetForTrip(B.id,'tappe',id),finalBudget=await idbGetForTrip(B.id,'note','__hounigo_trip_budget_goal_v1');
   localStorage.setItem('live_travel_status_message','private previous trip status');
   localStorage.setItem('live_current_location','private previous trip location');
   localStorage.setItem('live_last_photo',JSON.stringify({tripId:A.id,userId:'owner-fixture-a',dataUrl:'private previous trip photo'}));
   const exportB=JSON.parse(await s.exportAllData());
   const exportStale=s.exportAllData().then(()=>false,()=>true);saveTripConfig(A);const exportRejected=await exportStale;
   return {rejected,a,b,budgetRejected,budgetA,budgetB,settingRejected,settingA,settingB,staleEvents,final,finalBudget,exportB,exportRejected};
  });
  assert.equal(result.rejected,true);assert.equal(result.a.titolo,'fixture-cache-a');assert.equal(result.b.titolo,'fixture-cache-b');
  assert.equal(result.budgetRejected,true);assert.equal(result.budgetA.amount,55);assert.equal(result.budgetB.amount,99);
  assert.equal(result.settingRejected,true);assert.equal(result.settingA,undefined);assert.equal(result.settingB,undefined);assert.equal(result.staleEvents,0);
  assert.equal(result.final.titolo,'B legitimate');assert.equal(result.finalBudget.amount,123);
  assert.equal(result.exportB.tripId,'fixture-cache-b');assert.deepEqual(result.exportB.live_status,{});assert.equal(result.exportB.data.tappe[0].titolo,'B legitimate');assert.equal(result.exportRejected,true);
  console.log('PASS real IndexedDB: interrupted update, budget and setting never affect B or send stale event; normal save works');
 }finally{if(browser)await browser.close();if(server)await server.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
