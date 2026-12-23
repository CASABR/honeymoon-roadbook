const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function load(file, dependencies, globals) {
  const js = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8').replaceAll('import.meta.env.DEV','false'), {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  const exports = {};
  vm.runInNewContext(js,{exports,require:id=>{
    if (!(id in dependencies)) throw Error('Unexpected dependency '+id);
    return dependencies[id];
  },console,setTimeout,...globals});
  return exports;
}
const pause = () => new Promise(resolve=>setImmediate(resolve));
(async()=>{
  const keys = new Map(), writes = [], cloudWrites = [];
  const auth = { currentUser: {uid:'synthetic-A-owner', isAnonymous:false} };
  const globals = {
    localStorage:{getItem:k=>keys.get(k)||null,setItem:(k,v)=>keys.set(k,v),removeItem:k=>keys.delete(k)},
    navigator:{onLine:true},window:{dispatchEvent(){}},Event:class{},CustomEvent:class{}
  };
  const getActiveTrip=()=>JSON.parse(keys.get('roadbook_trip_config')||'{}').id||keys.get('houni_trip_id')||'0000';
  const idb = {
    idbPut: async (store,item,tripId)=>{writes.push({store,item,tripId:tripId||getActiveTrip()});},
    idbGet: async()=>undefined,idbDelete:async()=>{},closeAndResetDatabases:async()=>{}
  };
  const config=load('src/utils/tripConfig.ts',{'./withTimeout':{},'../storage/indexedDB':idb},globals);
  const firebase={auth,db:{}};
  const session=load('src/utils/deviceSession.ts',{'../storage/indexedDB':idb,'../firebase':firebase,
    'firebase/firestore':{doc:(_db,...parts)=>parts.join('/'),setDoc:async(ref,data)=>cloudWrites.push({ref,data})}},globals);
  const make=id=>({id,title:'Fixture '+id,startDate:'2027-01-01',endDate:'2027-01-03'});
  config.saveTripConfig(make('synthetic-A'));await pause();
  await session.persistDeviceSession('synthetic-B','copilota');
  assert.equal(writes.at(-1).tripId,'synthetic-B','Session backup must target B even while config still names A');
  assert.equal(writes.at(-1).item.value.tripId,'synthetic-B');
  config.saveTripConfig(make('synthetic-B'));
  config.saveTripConfig(make('synthetic-C'));
  await pause();
  for(const w of writes.filter(w=>w.item.id==='trip_config_backup')) {
    assert.equal(w.tripId,w.item.value.id,'Delayed config backup must not land in another trip');
  }
  console.log('PASS session and configuration backups pinned to their own trip');

  // Exercise the real authorization helpers without credentials or network.
  const identity=load('src/utils/useAuthIdentity.ts',{react:{},'firebase/auth':{},'firebase/firestore':{},'../firebase':firebase,
    './tripConfig':{getTripConfig:()=>({id:getActiveTrip()})}},globals);
  config.saveTripConfig(make('synthetic-A'));
  identity.setAuthoritativeCloudRole('owner');
  identity.recordVerifiedTripAuth('synthetic-A',auth.currentUser.uid,'owner');
  assert.equal(identity.canMutateLocally(),true);
  assert.equal(identity.canOpenTripWorkspace('synthetic-A'),true);
  config.saveTripConfig(make('synthetic-B'));
  assert.equal(identity.canMutateLocally(),false,'Old role for A must not permit edit in B during switch');
  assert.equal(identity.canOpenTripWorkspace('synthetic-B'),false,'Wrong trip must not mount private workspace');
  keys.set('houni_revoked_trip_synthetic-B','true');
  assert.equal(identity.isTripAuthRevoked('synthetic-B'),true,'Role for A must not erase B revocation');
  config.saveTripConfig(make('synthetic-A'));
  auth.currentUser={uid:'synthetic-other',isAnonymous:false};
  assert.equal(identity.canMutateLocally(),false,'New UID must not inherit previous account role');
  assert.equal(identity.canOpenTripWorkspace('synthetic-A'),false,'Wrong account must not mount private workspace');
  identity.setAuthoritativeCloudRole('checking');
  auth.currentUser=null;
  assert.equal(identity.canMutateLocally(),false,'Generic private trip without Firebase identity cannot be edited');
  assert.equal(identity.canOpenTripWorkspace('synthetic-A'),false,'Generic private workspace without identity must be blocked');
  auth.currentUser={uid:'synthetic-A-owner',isAnonymous:false};
  globals.navigator.onLine=true;
  assert.equal(identity.canOpenTripWorkspace('synthetic-A'),false,'Online cached role alone must wait for server verification');
  globals.navigator.onLine=false;
  identity.setAuthoritativeCloudRole('offline');
  assert.equal(identity.canMutateLocally(),true,'Same verified UID remains editable offline');
  assert.equal(identity.canOpenTripWorkspace('synthetic-A'),true,'Same verified UID can reopen offline');
  assert.equal(identity.canOpenTripWorkspace('0000'),true,'Legacy 0000 recovery unchanged');
  assert.equal(identity.isCloudAuthorized(),false,'Offline never grants cloud writes');
  console.log('PASS trip and account-local edits isolated; legitimate offline edit preserved');
})().catch(err=>{console.error(err);process.exitCode=1;});
