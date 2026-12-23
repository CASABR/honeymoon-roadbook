const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const src = fs.readFileSync(path.resolve(__dirname, '../src/services/liveGpsContinuity.ts'), 'utf8');
const code = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const stored = new Map(), cleanups = [], listeners = new Map(), pending = [], watches = [], published = [];
let lastWatchId = 0;
const auth = { currentUser: { uid: 'a' } };
const document = new EventTarget(); document.visibilityState = 'visible';
const window = new EventTarget(); window.setInterval = () => 1; window.clearInterval = () => {};
const localStorage = { getItem: k => stored.get(k) || null, setItem: (k,v) => stored.set(k,v), removeItem: k => stored.delete(k) };
const navigator = { onLine: true, permissions: { query: async () => ({state:'granted'}) },
  geolocation: { watchPosition: (cb, err) => { watches.push({cb,err}); return ++lastWatchId; }, clearWatch(){} } };
const fix = n => ({ coords:{lat:n,lng:n}, accuracy:20, city:'Test '+n, updatedAt:new Date().toISOString(), capturedAt:Date.now(), isLiveGps:true });
const svc = { getDeviceId: () => 'dev', subscribeLease: (trip, cb) => { listeners.set(trip,cb); return ()=>{}; },
  publishLocation: async (trip,data,opts) => { if (!opts?.mayPublish || opts.mayPublish()) published.push([trip,data.lat]); return true; },
  assignGuide: async()=>{ throw Error('unexpected lease assignment'); } };
const deps = { react:{useState:init=>[init(),()=>{}],useEffect:fn=>cleanups.push(fn())}, '../firebase':{auth},
  './liveGpsService':{liveGpsService:svc,describeLiveGpsStartError:e=>e.message},
  './geolocationService':{getSavedLiveLocation: scope=>scope ? fix(scope.uid==='a'?1:2):fix(99),
    updateRealLocation: scope=>new Promise(resolve=>pending.push({scope,resolve})), readBrowserGpsCapturedAt:x=>x,
    clearSavedLiveLocation:()=>{}},
  './liveGpsStopIntent':{subscribeLiveGpsStopIntent:()=>()=>{},hasLiveGpsStopBarrier:()=>false,readLiveGpsStopIntent:()=>null}};
const exportsObj={};
vm.runInNewContext(code,{exports:exportsObj,require:n=>deps[n]||{},localStorage,window,document,navigator,Date,console,clearTimeout,setTimeout});
const tick=()=>new Promise(r=>setImmediate(r));
const mount=(trip,uid)=>exportsObj.useLiveGpsContinuity({enabled:true,tripId:trip,currentUid:uid,cloudRole:'owner'});
const lease=uid=>({holderUid:uid,holderDeviceId:'dev',status:'active',updatedAt:new Date(),expiresAt:new Date(Date.now()+360000)});
(async()=>{
  mount('trip-a','a'); exportsObj.markSharingOptedIn('trip-a');
  listeners.get('trip-a')(lease('a')); await tick();
  assert.equal(pending.length,1); assert.equal(pending[0].scope?.tripId,'trip-a');
  const lateLease=listeners.get('trip-a'); const lateWatch=watches[0];
  auth.currentUser={uid:'b'}; mount('trip-b','b');
  assert.equal(exportsObj.getLiveGpsContinuitySnapshot().liveGpsState?.coords.lat,2,'no previous trip fix in new coordinator');
  assert.equal(exportsObj.readSharingFlags('trip-a').sharingEnabled,false,'another account may not inherit consent');
  exportsObj.markSharingOptedIn('trip-b'); listeners.get('trip-b')(lease('b')); await tick();
  assert.equal(pending.length,2,'new scope can acquire without waiting on old permission/geocoder');
  pending[0].resolve(fix(1)); await tick();
  lateLease(lease('a')); lateWatch.cb({coords:{latitude:1,longitude:1,accuracy:10},timestamp:Date.now()}); await tick();
  assert.equal(exportsObj.getLiveGpsContinuitySnapshot().tripId,'trip-b');
  assert.equal(published.length,0,'late A cannot publish or restore an old lease');
  pending[1].resolve(fix(2)); await tick();
  assert.deepEqual(published,[['trip-b',2]]);
  assert.equal(exportsObj.getLiveGpsContinuitySnapshot().liveGpsState.coords.lat,2);
  for(const cleanup of cleanups.reverse()) cleanup?.();
  console.log('PASS actual coordinator: delayed GPS, old watcher/lease callbacks and consent isolated across accounts/trips');
})().catch(err=>{console.error(err);process.exitCode=1});
