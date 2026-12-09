const assert = require('node:assert/strict');
const fs = require('node:fs');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../src/services/liveGpsStopIntent.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

let now = 5_000_000;
const map = new Map();
const LocalDate = class extends Date { static now() { return now; } };
const instantiate = (storage = {
  setItem: (key, value) => map.set(key, value),
  getItem: key => map.get(key),
  removeItem: key => map.delete(key),
}) => {
  const code = { exports: {}, Date: LocalDate, localStorage: storage };
  runInNewContext(js, code);
  return code.exports;
};
const lease = { holderUid: 'holder', holderDeviceId: 'owner-synthetic-device', expiresAt: new Date(9_000_000), updatedAt: new Date(now - 3000) };
const lease2 = { ...lease, updatedAt: new Date(now + 1000) }; // same guide and expiry, explicit restart
const trip = 'trip-test-only';
const uid = 'intent-owner';

(async () => {
  let intent = instantiate();
  let events = 0;
  const unsub = intent.subscribeLiveGpsStopIntent(() => events++);
  assert.equal(intent.queueLiveGpsStopIntent(trip, uid, 'stopped', lease), true);
  assert.equal(intent.queueLiveGpsStopIntent(trip, uid, 'paused', lease), true);
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).status, 'stopped', 'do not downgrade STOP');
  assert.equal(events, 1);
  assert.equal(intent.queueLiveGpsStopIntent(trip, uid, 'stopped', {...lease, updatedAt: new Date(0)}), false);
  assert.equal(intent.readLiveGpsStopIntent(trip, 'other'), null, 'scope to requesting UID');
  assert.equal(intent.readLiveGpsStopIntent('other', uid), null, 'scope to trip');
  assert.equal(intent.hasPendingLiveGpsStopIntent(trip, uid), true);
  unsub();

  intent = instantiate(); // close and reopen while offline
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).phase, 'pending');
  await intent.flushLiveGpsStopIntent(trip, uid, async (status, expected) => {
    assert.equal(status, 'stopped');
    assert.equal(expected.holderUid, lease.holderUid);
    assert.equal(expected.holderDeviceId, lease.holderDeviceId);
    assert.equal(expected.expiresAt.getTime(), lease.expiresAt.getTime());
    assert.equal(expected.updatedAt.getTime(), lease.updatedAt.getTime(), 'pass exact generation to transactional guard');
    assert.notEqual(expected.updatedAt.getTime(), lease2.updatedAt.getTime());
    return 'superseded';
  });
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).phase, 'superseded');
  assert.equal(intent.hasPendingLiveGpsStopIntent(trip, uid), false);

  intent.queueLiveGpsStopIntent(trip, uid, 'paused', lease2);
  let attempts = 0;
  const networkFails = async () => { attempts++; throw new Error('test network outage'); };
  for (let i = 0; i < 4; i++) {
    await intent.flushLiveGpsStopIntent(trip, uid, networkFails);
    await intent.flushLiveGpsStopIntent(trip, uid, networkFails); // backoff and failed state both suppress
    now += 60_000;
  }
  assert.equal(attempts, 4);
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).phase, 'failed');
  assert.equal(intent.hasPendingLiveGpsStopIntent(trip, uid), true);
  intent.clearLiveGpsStopIntent(trip, uid); // an unconfirmed intent cannot be cleared
  assert.equal(intent.hasPendingLiveGpsStopIntent(trip, uid), true);
  intent.retryLiveGpsStopIntent(trip, uid);
  await intent.flushLiveGpsStopIntent(trip, uid, async () => 'confirmed');
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).phase, 'confirmed');
  intent.clearLiveGpsStopIntent(trip, uid);
  assert.equal(intent.readLiveGpsStopIntent(trip, uid), null);

  intent.queueLiveGpsStopIntent(trip, uid, 'paused', lease);
  let finish;
  const active = intent.flushLiveGpsStopIntent(trip, uid, () => new Promise(resolve => {finish = resolve;}));
  intent.queueLiveGpsStopIntent(trip, uid, 'stopped', lease2);
  await intent.flushLiveGpsStopIntent(trip, uid, () => { assert.fail('single flight until prior request settles'); });
  finish('confirmed');
  await active;
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).phase, 'pending', 'old response must not clear current request');
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).status, 'stopped');
  await intent.flushLiveGpsStopIntent(trip, uid, async () => 'confirmed');
  assert.equal(intent.readLiveGpsStopIntent(trip, uid).phase, 'confirmed');

  const lowStorage = instantiate({ setItem() { throw new Error('storage full'); }, getItem: () => null });
  assert.equal(lowStorage.queueLiveGpsStopIntent(trip, uid, 'stopped', lease), false);
  assert.equal(lowStorage.hasPendingLiveGpsStopIntent(trip, uid), true, 'retain in memory when disk persistence fails');
  await lowStorage.flushLiveGpsStopIntent(trip, uid, async () => 'confirmed');
  assert.equal(lowStorage.readLiveGpsStopIntent(trip, uid).phase, 'confirmed');
  assert.equal(lowStorage.hasLiveGpsStopBarrier(trip, uid), true, 'explicit stop still blocks auto-sharing after confirmation');
  assert.equal(lowStorage.hasPendingLiveGpsStopIntent(trip, uid), false, 'explicit manual restart is allowed after confirmation');
  lowStorage.clearLiveGpsStopIntent(trip, uid);
  assert.equal(lowStorage.hasLiveGpsStopBarrier(trip, uid), false);

  // Exercise the real app-wide coordinator, not only the isolated sender.
  const continuityFile = path.join(__dirname, '../src/services/liveGpsContinuity.ts');
  const continuityJs = ts.transpileModule(fs.readFileSync(continuityFile, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const co = { exports: {} };
  const doc = new EventTarget(); doc.visibilityState = 'visible';
  const win = new EventTarget(); win.setInterval = () => 1; win.clearInterval = () => {};
  const nav = { onLine: false };
  const auth = { currentUser: { uid, isAnonymous: false } };
  const cleanups = [];
  const mutations = [];
  const svc = {
    subscribeLease: () => () => {},
    pauseOrStop: async (target, status, expected) => {
      mutations.push([target, status, expected.updatedAt.getTime()]);
      return 'confirmed';
    },
    getDeviceId: () => lease.holderDeviceId,
  };
  const coordinatorIntent = instantiate();
  const st = {
    setItem: (key, value) => map.set(key, value),
    getItem: key => map.get(key),
    removeItem: key => map.delete(key),
  };
  const deps = {
    react: {
      useState: initial => [initial(), () => {}],
      useEffect: effect => cleanups.push(effect()),
    },
    '../firebase': { auth },
    './geolocationService': { getSavedLiveLocation: () => null },
    './liveGpsService': { liveGpsService: svc },
    './liveGpsStopIntent': coordinatorIntent,
  };
  runInNewContext(continuityJs, {
    exports: co.exports, require: name => deps[name] || {},
    localStorage: st, window: win, document: doc, navigator: nav, Date: LocalDate,
    setTimeout, clearTimeout, console,
  });
  const queuedTrip = 'trip-about-to-reopen';
  coordinatorIntent.queueLiveGpsStopIntent(queuedTrip, uid, 'stopped', lease);
  co.exports.useLiveGpsContinuity({ enabled: true, tripId: queuedTrip, currentUid: uid, cloudRole: 'owner' });
  assert.equal(mutations.length, 0, 'mounting offline does not submit');
  nav.onLine = true;
  doc.visibilityState = 'hidden';
  win.dispatchEvent(new Event('online'));
  assert.equal(mutations.length, 0, 'online alone does not submit while hidden');
  doc.visibilityState = 'visible';
  auth.currentUser = { uid: 'other', isAnonymous: false };
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(mutations.length, 0, 'never submit as another signed-in user');
  auth.currentUser = { uid, isAnonymous: true }; // A delegated anonymous Firebase account can be an organizer's device.
  doc.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(mutations, [[queuedTrip, 'stopped', lease.updatedAt.getTime()]]);
  assert.equal(coordinatorIntent.readLiveGpsStopIntent(queuedTrip, uid).phase, 'confirmed');
  for (const cleanup of cleanups.reverse()) cleanup?.();

  console.log('PASS scoped durable GPS stop intent, same-device generation, bounded retry, single flight and quota fallback');
  console.log('PASS real coordinator resubmits after reopening only when visible, online and the same user is signed in');
})().catch(err => { console.error(err); process.exitCode = 1; });
