const assert = require('node:assert/strict');
const fs=require('node:fs'); const vm=require('node:vm'); const ts=require('typescript');
const auth={currentUser:{uid:'owner-a',isAnonymous:false}};
const config={id:'trip-a'};
const values=new Map();
const localStorage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
const navigator={onLine:false};
const globals={localStorage,navigator,window:{dispatchEvent(){}},CustomEvent:class{}};
const deps={'react':{},'firebase/auth':{},'firebase/firestore':{},'../firebase':{auth,db:{}},'./tripConfig':{getTripConfig:()=>config}};
const code=ts.transpileModule(fs.readFileSync('src/utils/useAuthIdentity.ts','utf8').replaceAll('import.meta.env.DEV','false'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function module(){const exports={};vm.runInNewContext(code,{exports,require:id=>deps[id],console,...globals});return exports;}
let m=module();
// The previous release had just one legacy entry; preserve it on first switch.
values.set('houni_verified_trip_auth',JSON.stringify({tripId:'trip-a',uid:'owner-a',role:'owner',verifiedAt:987}));
m.recordVerifiedTripAuth('trip-b','owner-a','copilota');
assert.equal(m.getVerifiedTripAuth('trip-a')?.uid,'owner-a','Verifying B must not evict prior A verification');
assert.equal(m.getVerifiedTripAuth('trip-a')?.verifiedAt,987,'Do not invent fresh verification of legacy record');
assert.equal(m.getVerifiedTripAuth('trip-b')?.role,'copilota');
auth.currentUser={uid:'owner-b',isAnonymous:false};
assert.equal(m.getVerifiedTripAuth('trip-a'),null,'Another UID cannot reuse A authorization');
m.recordVerifiedTripAuth('trip-a','owner-b','copilota');
m.setAuthoritativeCloudRole('offline');
assert.equal(m.canMutateLocally(),true);
auth.currentUser={uid:'owner-a',isAnonymous:false};
m=module();m.setAuthoritativeCloudRole('offline');
assert.equal(m.canMutateLocally(),true,'Returning verified UID retains own offline authorization');
assert.equal(m.isCloudAuthorized(),false);
// A server-confirmed denial must survive a later network loss and app restart.
// Test the invalidation entry point used by real server result branches.
m.invalidateVerifiedTripAuth('trip-a','owner-a');
assert.equal(m.getVerifiedTripAuth('trip-a'),null);
assert.equal(m.isTripAuthRevoked('trip-a'),true);
m=module();m.setAuthoritativeCloudRole('offline');
assert.equal(m.canMutateLocally(),false);
config.id='trip-b';assert.equal(m.canMutateLocally(),true,'Revoking A must not invalidate B');
auth.currentUser={uid:'owner-b',isAnonymous:false};config.id='trip-a';
assert.equal(m.canMutateLocally(),true,'Revocation of account A does not revoke account B shared trip');
auth.currentUser={uid:'owner-a',isAnonymous:false};m.recordVerifiedTripAuth('trip-a','owner-a','owner');
assert.equal(m.isTripAuthRevoked('trip-a'),false,'Fresh verified membership repairs access');
assert.equal(m.canMutateLocally(),true);
// Legacy 0000 unbound startup must remain compatible for the honeymoon.
values.set('houni_verified_trip_auth',JSON.stringify({tripId:'0000',role:'owner',verifiedAt:1}));
// Generic record must never replace the master fallback.
m.recordVerifiedTripAuth('trip-b','owner-a','copilota');
config.id='0000';auth.currentUser=null;m=module();m.setAuthoritativeCloudRole('offline');
assert.equal(m.canMutateLocally(),true);
console.log('PASS per-UID/trip offline membership, scoped revocation across restart, fresh verification and legacy 0000 fallback');

(async()=>{
  globals.window.addEventListener=()=>{}; globals.window.removeEventListener=()=>{};
  deps.react={useState:initial=>[typeof initial==='function'?initial():initial,()=>{}],useEffect:callback=>{callback();}};
  deps['firebase/auth']={onAuthStateChanged:(_auth,callback)=>{callback(auth.currentUser);return ()=>{};}};
  let mode='missing-member', modeReads=0;
  deps['firebase/firestore']={doc:(_db,...parts)=>parts,
    getDoc:async()=>{throw Error('Generic membership must not use a cached read');},
    getDocFromServer:async(parts)=>{
      modeReads++;
      if(mode==='denied') throw Object.assign(Error('synthetic denial'),{code:'permission-denied'});
      if(mode==='transient') throw Object.assign(Error('synthetic network outage'),{code:'unavailable'});
      if(parts.length===2) return {exists:()=>true,data:()=>({ownerUid:'someone-else',ownerName:'Test'})};
      return {exists:()=>false,data:()=>null};
    }};
  const wait=()=>new Promise(resolve=>setImmediate(resolve));
  auth.currentUser={uid:'owner-a',isAnonymous:false}; config.id='trip-a';navigator.onLine=true;
  let real=module();real.recordVerifiedTripAuth('trip-a','owner-a','copilota');real.useAuthIdentity();
  await wait();assert.ok(modeReads>=2);
  assert.equal(real.getVerifiedTripAuth('trip-a'),null,'Server says membership absent: revoke actual cached proof');
  navigator.onLine=false;real.setAuthoritativeCloudRole('offline');
  assert.equal(real.canMutateLocally(),false);
  mode='denied';navigator.onLine=true;real=module();real.recordVerifiedTripAuth('trip-a','owner-a','copilota');real.useAuthIdentity();await wait();
  assert.equal(real.getVerifiedTripAuth('trip-a'),null,'Server permission-denied invalidates prior local grant');
  mode='transient';real=module();real.recordVerifiedTripAuth('trip-a','owner-a','copilota');real.useAuthIdentity();await wait();
  assert.equal(real.getVerifiedTripAuth('trip-a')?.uid,'owner-a','Network failure is not revocation');
  navigator.onLine=false;real.setAuthoritativeCloudRole('offline');assert.equal(real.canMutateLocally(),true);
  console.log('PASS actual membership hook: confirmed missing/denied access cannot return offline, temporary network loss retains verified proof');
  // An old query returning after a same-account trip re-entry must not
  // invalidate the newer verified grant.
  const configListeners=[];
  globals.window.addEventListener=(event,listener)=>{if(event==='trip_config_changed')configListeners.push(listener);};
  let settleOld;let calls=0;
  deps['firebase/firestore'].getDocFromServer=async()=>{
    calls++;
    if(calls===1)return new Promise(resolve=>{settleOld=resolve;});
    return {exists:()=>true,data:()=>({ownerUid:'owner-a'})};
  };
  navigator.onLine=true;real=module();real.recordVerifiedTripAuth('trip-a','owner-a','owner');real.useAuthIdentity();
  await wait();assert.ok(settleOld);
  config.id='trip-b';configListeners.forEach(fn=>fn());
  config.id='trip-a';configListeners.forEach(fn=>fn());real.useAuthIdentity();
  await wait();assert.equal(real.getVerifiedTripAuth('trip-a')?.uid,'owner-a');
  settleOld({exists:()=>false,data:()=>null});await wait();
  assert.equal(real.getVerifiedTripAuth('trip-a')?.uid,'owner-a','Late missing response cannot revoke a newer server-confirmed result');
  console.log('PASS stale same-trip response cannot invalidate newer verified membership');
  // An unrelated localStorage/config update for the same trip should not
  // abort the only in-flight role verification and strand the workspace.
  let settleSame;configListeners.length=0;
  deps['firebase/firestore'].getDocFromServer=async()=>new Promise(resolve=>{settleSame=resolve;});
  real=module();real.useAuthIdentity();await wait();assert.ok(settleSame);
  configListeners.forEach(fn=>fn());
  settleSame({exists:()=>true,data:()=>({ownerUid:'owner-a'})});await wait();
  assert.equal(real.getAuthoritativeCloudRole(),'owner','Same-trip metadata update must preserve the in-flight verification');
  console.log('PASS same-trip metadata refresh does not cancel verification');

  function loadFile(file,dependencies){
    const exports={};const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    vm.runInNewContext(js,{exports,require:id=>dependencies[id],console,...globals});return exports;
  }
  let backupUid='owner-a';
  const session=loadFile('src/utils/deviceSession.ts',{'../firebase':{auth},'../storage/indexedDB':{
    idbGet:async()=>({value:{tripId:'trip-a',uid:backupUid,role:'copilota',authenticated:true,updatedAt:123}}),
    idbPut:async()=>{throw Error('Recovery must not write an IndexedDB backup');},idbDelete:async()=>{throw Error('Recovery must not delete any data');}
  }});
  // Confirmed revoked member cannot use an old device backup.
  auth.currentUser={uid:'owner-a',isAnonymous:false};real.invalidateVerifiedTripAuth('trip-a','owner-a');
  assert.equal((await session.restorePersistedSessionFromIndexedDB()).isAuthenticated,false);
  // Another eligible account retains its own matching backup.
  auth.currentUser={uid:'owner-b',isAnonymous:false};backupUid='owner-b';
  assert.equal((await session.restorePersistedSessionFromIndexedDB()).isAuthenticated,true);
  const insights=loadFile('src/services/liveInsightsService.ts',{'../firebase':{auth},'./liveStorageService':{LIVE_PHOTO_ORIGIN:''}});
  assert.equal(insights.isKnownLiveTeamBrowser('trip-a'),true,'Scoped member should stay out of guest stats');
  auth.currentUser={uid:'owner-a',isAnonymous:false};
  assert.equal(insights.isKnownLiveTeamBrowser('trip-a'),false,'Revoked account is not a trusted organizer');
  console.log('PASS prior denial blocks device backup recovery; verified other account and team insights preserved');


})().catch(err=>{console.error(err);process.exitCode=1;});
