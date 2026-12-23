const fs=require('node:fs');const ts=require('typescript');const vm=require('node:vm');const assert=require('node:assert/strict');const {webcrypto}=require('node:crypto');
const source=fs.readFileSync('src/services/pushNotificationService.ts','utf8');
const prefs={transports:true,activities:true,lodging:true,deadlines:true,collaboration:true,reminderMinutes:60};
function fixture(){
 let tripId='fixture-a', tokenHook=async()=> 'synthetic-token', collectionHook=async stores=>stores.map(()=>[]), reads=0;
 const auth={currentUser:{uid:'owner-a',isAnonymous:false,displayName:'Fixture A',getIdToken:()=>tokenHook()}};
 const data=new Map(),requests=[];const STORES=Object.fromEntries(['GIORNI','ATTIVITA','ALLOGGI','TRASPORTI','TAPPE','RISTORANTI','SHOPPING','NOTE','SETTINGS'].map(x=>[x,x.toLowerCase()]));
 const storage={getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 const change=(trip,uid)=>{tripId=trip;auth.currentUser={uid,isAnonymous:false,displayName:'Fixture',getIdToken:()=>tokenHook()};};
 const idb={STORES,getActiveTripId:()=>tripId,idbReadCollectionsForTrip:async(trip,stores)=>{reads++;assert.equal(trip,tripId);return collectionHook(stores);}};
 const getters=Object.fromEntries(['getDays','getTransports','getActivities','getAccommodations','getRistoranti','getTappe','getShopping','getScadenze'].map(k=>[k,async()=>{reads++;return [];} ]));
 const deps={'../firebase':{auth},'../utils/deviceSession':{getOrCreateDeviceId:()=> 'fixture-device'},'../utils/tripConfig':{getTripConfig:()=>({id:tripId})},'../config/freeArchitecture':{BACKGROUND_PUSH_ENABLED:true,PUSH_WORKER_URL:'https://synthetic.invalid/push'},'../utils/useAuthIdentity':{isCloudAuthorized:()=>true},'../storage/indexedDB':idb,'../storage/storageService':{storageService:getters},'../utils/pushReminders':{buildPushDayContext:()=>({dayLocationsByDate:{}}),diagnoseClientPushReminders:()=>({reminders:[],skipReason:'ok'}),collectTripPushReminderItems:c=>c.trasporti.map(x=>({entityType:'trasporti',entityId:x.id,reminders:[]}))}};
 const globals={exports:{},require:k=>deps[k]||{},localStorage:storage,sessionStorage:storage,navigator:{onLine:true,userAgent:'fixture'},console,crypto:webcrypto,TextEncoder,fetch:async(url,options)=>{requests.push({url,body:JSON.parse(options.body),token:options.headers.Authorization});return {ok:true,json:async()=>({active:true})};},setTimeout,clearTimeout};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,globals);
 const registration={uid:'owner-a',tripId:'fixture-a',subscriberId:'fixture-sub',deviceId:'fixture-device',endpointHash:'fixture-endpoint',preferences:prefs};
 globals.exports.saveStoredPushRegistration(registration);
 return {api:globals.exports,requests,data,auth,change,hook:fn=>collectionHook=fn,token:fn=>tokenHook=fn,reads:()=>reads,registration};
}
const row={id:'fixture-transport',title:'Train to town',bookingCode:'PRIVATE-PNR',price:9999,notes:'PRIVATE-NOTE',attachments:[{data:'PRIVATE-BYTES'}]};
(async()=>{
 let f=fixture();f.change('fixture-b','owner-b');await f.api.syncPushRemindersFromStorage({force:true});assert.equal(f.requests.length,0,'old registered account/trip must not sync');assert.equal(f.reads(),0,'do not read different workspace');
 f=fixture();f.hook(async(stores)=>stores.map(s=>s==='trasporti'?[row]:[]));await f.api.syncPushRemindersFromStorage({force:true});assert.equal(f.requests.length,1);assert.equal(f.requests[0].body.pruneRemoved,false,'opportunistic snapshot must not delete all missing trip jobs');assert.equal(f.requests[0].body.items[0].entityId,row.id);
 f=fixture();f.hook(async()=>{throw Error('fixture IDB failure');});await f.api.syncPushRemindersFromStorage({force:true});assert.equal(f.requests.length,0,'failed local read must not send empty reconciliation');
 f=fixture();f.hook(async(stores)=>{f.change('fixture-b','owner-b');return stores.map(()=>[]);});await f.api.syncPushRemindersFromStorage({force:true});assert.equal(f.requests.length,0,'trip switch during read must not send');
 f=fixture();let tokenCalls=0;f.token(async()=>{tokenCalls++;f.change('fixture-b','owner-b');return 'old-token';});await f.api.syncPushRemindersFromStorage({force:true});assert.equal(tokenCalls,1);assert.equal(f.requests.length,0,'trip switch during token must not send');
 f=fixture();f.hook(async(stores)=>stores.map(s=>s==='trasporti'?[row]:s==='settings'?[{id:'tombstone_trasporti_'+row.id}]:[]));await f.api.syncPushRemindersFromStorage({force:true});assert.equal(f.requests[0].body.items.length,0,'deleted records must not schedule reminders');
 f=fixture();await f.api.recordPushMutation({tripId:'fixture-a',entityType:'trasporti',action:'save',entityId:row.id,mutationId:'fixture-mutation',data:row});assert.equal(f.requests.length,1);const body=f.requests[0].body;assert.equal(body.data.title,row.title);assert.deepEqual(Object.keys(body.data),['title']);assert.doesNotMatch(JSON.stringify(body),/PRIVATE-|9999/,'full card data must never leave the device via push');
 f=fixture();f.token(async()=>{f.change('fixture-b','owner-b');return 'old-token'});await assert.rejects(f.api.recordPushMutation({tripId:'fixture-a',entityType:'trasporti',action:'save',entityId:row.id,mutationId:'fixture-mutation',data:row}));assert.equal(f.requests.length,0);
 console.log('PASS push account/trip/token races, strict snapshot, safe reconciliation and title-only collaboration payload');
})().catch(err=>{console.error(err);process.exitCode=1;});
