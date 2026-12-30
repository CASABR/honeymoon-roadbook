const fs=require('node:fs');const ts=require('typescript');const vm=require('node:vm');const assert=require('node:assert/strict');
const source=fs.readFileSync('src/services/tripMissionStore.ts','utf8');
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const utility=(file,deps={})=>{const exports={};vm.runInNewContext(transpile(fs.readFileSync(file,'utf8')),{exports,require:k=>deps[k]||{},Date});return exports;};
const missions=utility('src/utils/tripMissions.ts');const progress=utility('src/utils/tripMissionProgress.ts',{'./tripMissions':missions,'./taskTappa':utility('src/utils/taskTappa.ts')});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
function fixture(){
 let trip='A',role='owner',revoked=false,observer,requests=[];const authObservers=new Set();const window=new EventTarget();
 const auth={currentUser:{uid:'alice',isAnonymous:false},onAuthStateChanged(fn){authObservers.add(fn);return()=>authObservers.delete(fn);}};
 const change=(next,uid=auth.currentUser.uid)=>{trip=next;auth.currentUser={uid,isAnonymous:false};window.dispatchEvent(new Event('trip_config_changed'));for(const fn of authObservers)fn();};
 const roleChange=next=>{role=next;window.dispatchEvent(new Event('houni_cloud_role_changed'));};
 const snapshots=new Map(['tappe','members','trasporti','note'].map(name=>[name,deferred()]));
 const snapshot=(rows=[],cache=false)=>({size:rows.length,metadata:{fromCache:cache},docs:rows.map((data,i)=>({id:data.id||String(i),data:()=>data,metadata:{hasPendingWrites:!!data.pending}}))});
 const ledger=new Map();let txWrites=0,txChain=Promise.resolve();
 const firebase={doc:(_,...path)=>path.join('/'),runTransaction:(_,fn)=>{const job=txChain.then(()=>fn({get:async id=>({exists:()=>ledger.has(id),data:()=>ledger.get(id)}),set:(id,value)=>{txWrites++;ledger.set(id,value);}}));txChain=job.catch(()=>{});return job;},collection:(_,...path)=>path,query:path=>path,getDocsFromServer:path=>{requests.push(path);return snapshots.get(path.at(-1)).promise;},limit:()=>{},where:()=>{},documentId:()=>{},orderBy:()=>{},startAt:()=>{},endAt:()=>{},onSnapshot:(_,opts,onValue)=>{observer=onValue;return()=>{observer=null};}};
 const deps={'firebase/firestore':firebase,'../firebase':{auth,db:{}},'../utils/tripConfig':{getTripConfig:()=>({id:trip})},'../utils/useAuthIdentity':{getAuthoritativeCloudRole:()=>role,isTripAuthRevoked:()=>revoked},'../utils/tripMissions':missions,'../utils/tripMissionProgress':progress,'../utils/withTimeout':{withTimeout:(p,ms,fallback)=>Promise.race([p.catch(()=>fallback),new Promise(resolve=>setTimeout(()=>resolve(fallback),80))])}};
 const exports={};vm.runInNewContext(transpile(source),{exports,require:k=>deps[k]||{},window,setTimeout,clearTimeout,Date,console});
 return {api:exports.sharedTripMissions,requests,change,roleChange,revoked:()=>{revoked=true},snapshots,snapshot,deliver:s=>observer(s),authObservers,ledger,writes:()=>txWrites};
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));const call=(f,cb)=>f.api.loadAutomatic('A','alice','2026-12-19','2026-12-22',cb);
(async()=>{
 let f=fixture(),seen=[];let pending=call(f,p=>seen.push(p));f.snapshots.get('note').resolve(f.snapshot([{id:'n',recordKind:'nota',content:'A memory',createdAt:Date.parse('2026-12-20T12:00Z')}],false));await tick();assert.equal(seen.length,1,'fast note query must not wait for slow unrelated collections');assert.equal(seen[0].note,1);assert.equal(seen[0].journal,1);
 f.snapshots.get('members').resolve(f.snapshot([{role:'copilota'}],true));f.snapshots.get('tappe').resolve(f.snapshot());const result=await pending;assert.equal(result.note,1);assert.equal(result.copilot,null,'cache snapshot is not server evidence');assert.equal(result.transfer,null,'timed-out source is unknown, not zero');assert.equal(result.planner,0);assert.equal(f.requests.length,4);assert.equal(f.authObservers.size,0);
 f=fixture();f.change('B');await assert.rejects(call(f,()=>{}));assert.equal(f.requests.length,0);
 f=fixture();f.roleChange('viewer');await assert.rejects(call(f,()=>{}));assert.equal(f.requests.length,0);
 f=fixture();f.revoked();await assert.rejects(call(f,()=>{}));assert.equal(f.requests.length,0);
 f=fixture();seen=[];pending=call(f,p=>seen.push(p));f.change('B');f.change('A');f.snapshots.get('note').resolve(f.snapshot([{recordKind:'nota',content:'Other scope'}]));await assert.rejects(pending,/Sessione cambiata/);assert.equal(seen.length,0);assert.equal(f.authObservers.size,0);
 f=fixture();seen=[];pending=call(f,p=>seen.push(p));f.roleChange('viewer');f.roleChange('owner');f.snapshots.get('members').resolve(f.snapshot());await assert.rejects(pending,/Sessione cambiata/);assert.equal(seen.length,0);
 f=fixture();let calls=0;let confirmed=true;const stop=f.api.subscribe('A','alice',(_,c)=>{calls++;confirmed=c},()=>{});f.deliver(f.snapshot());assert.equal(calls,1);assert.equal(confirmed,true);f.deliver(f.snapshot([{pending:true}]));assert.equal(confirmed,false,'history with a pending write must not replace a confirmed score');f.change('B');f.change('A');f.deliver(f.snapshot());assert.equal(calls,2,'old history listener cannot publish after switch away and back');stop();assert.equal(f.authObservers.size,0);
 // Even confirmed operational records are not valid travel planning evidence.
 f=fixture();const invalidEvidence=f.api.loadAutomatic('A','alice','2026-12-19','2026-12-22',undefined,{award:true});
 f.snapshots.get('tappe').resolve(f.snapshot([
   {titolo:'Check-in',sottocategoria:'Task',date:'2026-12-19',orario:'09:00',coordinate:{lat:1,lng:1}},
   {titolo:'Voucher',sottocategoria:'Task',date:'2026-12-19',orario:'10:00',coordinate:{lat:2,lng:2}},
   {titolo:'Promemoria',sottocategoria:'Task',date:'2026-12-20',orario:'09:00',coordinate:{lat:3,lng:3}}]));
 f.snapshots.get('trasporti').resolve(f.snapshot([{date:'2026-12-20',departureLocation:'A',arrivalLocation:'B',departureTime:'08:00',arrivalTime:'10:00',status:'prenotato',cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'}}]));
 f.snapshots.get('members').resolve(f.snapshot());f.snapshots.get('note').resolve(f.snapshot());
 const invalidResult=await invalidEvidence;assert.equal(invalidResult.planner,0);assert.equal(invalidResult.pins,0);assert.equal(invalidResult.timedDay,0);assert.equal(invalidResult.transfer,0);assert.equal(f.writes(),0,'No automatic awards for tasks or cancelled transport');
 // Mock serializable transaction queue: two concurrent reconciliation attempts, one award per ID.
 f=fixture();const awardCall=()=>f.api.loadAutomatic('A','alice','2026-12-19','2026-12-22',undefined,{award:true});
 const a=awardCall(),b=awardCall();
 f.snapshots.get('note').resolve(f.snapshot([{id:'n',recordKind:'nota',content:'Memory'}]));
 f.snapshots.get('members').resolve(f.snapshot([{role:'copilota'}],true));
 f.snapshots.get('tappe').resolve(f.snapshot());f.snapshots.get('trasporti').resolve(f.snapshot());
 await Promise.all([a,b]);assert.equal(f.ledger.size,1);assert.equal(f.writes(),1);
 assert.ok(f.ledger.has('trips/A/settings/'+progress.autoAwardId('note')));
 await awardCall();assert.equal(f.writes(),1,'retries never rewrite receipt');
 let seenAwards;const done=f.api.subscribe('A','alice',(_,confirmed,__,awards)=>{if(confirmed)seenAwards=awards},()=>{});
 f.deliver(f.snapshot([{id:progress.autoAwardId('note'),value:{status:'done',version:1}},{id:progress.autoAwardId('journal'),value:{status:'done',version:99}}]));
 assert.equal(seenAwards.note,true);assert.equal(seenAwards.journal,undefined);assert.equal(progress.automaticAwardPoints(seenAwards),5);
 f.deliver(f.snapshot([{id:progress.autoAwardId('chronicle'),value:{status:'done',version:1},pending:true}]));
 assert.equal(seenAwards.note,true,'pending snapshot cannot replace confirmed receipt');done();
 f=fixture();const inflight=f.api.loadAutomatic('A','alice','2026-12-19','2026-12-22',undefined,{award:true});
 f.change('B');f.change('A');f.snapshots.get('note').resolve(f.snapshot([{id:'n',recordKind:'nota',content:'Memory'}]));
 await assert.rejects(inflight,/Sessione cambiata/);assert.equal(f.writes(),0);
 console.log('PASS mission store, partial/unknown evidence, concurrent awards, scope, pending history and idempotent retry');

})().catch(err=>{console.error(err);process.exitCode=1;});
