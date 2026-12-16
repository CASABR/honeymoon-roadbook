const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const src = fs.readFileSync(path.join(__dirname, '../src/storage/syncService.ts'), 'utf8').replaceAll('import.meta.env', '({})');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const auth = { currentUser: { uid: 'verified-fixture', isAnonymous: false } };
let role = 'owner';
let activeTrip = '0000';
let authorize = true;
let snapshot;
let vaultRead;
let local = { id: 'fixture-hotel', name: 'Hotel fixture', cost: '145 AUD', updatedAt: 1 };
let writes = 0;
const stores = { SETTINGS:'settings', ALLOGGI:'alloggi' };
const modules = {
  '../firebase': { auth, db: {} },
  '../utils/tripConfig': { getTripConfig: () => ({ id: activeTrip }) },
  '../utils/useAuthIdentity': { isCloudAuthorized: () => authorize, getAuthoritativeCloudRole: () => role },
  'firebase/firestore': {
    collection: () => ({}), doc: () => ({}),
    onSnapshot: (_ref, onData) => { snapshot = onData; return () => {}; },
    getDoc: () => vaultRead,
  },
  './localMutationQueue': { hasPendingMutation: async () => false },
  './indexedDB': {
    STORES: stores,
    idbGet: async (store) => store === stores.ALLOGGI ? { ...local } : undefined,
    idbPut: async (_store, item) => { local = item; writes++; },
  },
  './storageService': { notifyDataChanged() {} },
  '../utils/tripDates': { normalizeTimestamp: n => Number(n) || 0 },
  '../utils/securityDataSplitter': {
    normalizeEntityType: x => x === 'alloggi' ? 'alloggio' : x, getVaultDocId: () => 'vault-fixture',
    classifyLegacyRecord: () => 'public_v2',
    splitEntitySecurityData: (_type, _trip, {cost, ...publicDoc}) => ({ publicDoc, privateCredentialsDoc: cost ? {cost} : null }),
    mergeEntitySecurityData: (record, vault) => ({ ...record, cost: vault.cost }),
    sanitizePublicDocument: ({ cost, ...publicOnly }) => publicOnly,
  },
};
const exportsObject = {};
vm.runInNewContext(js, {
  exports: exportsObject, require: id => modules[id] ?? {},
  window: { dispatchEvent() {} }, setTimeout: () => 1, clearTimeout() {},
  console: { log() {}, warn() {}, error() {} },
});

const service = Object.assign(Object.create(exportsObject.SyncService.prototype), {
  tripId: '0000', listenerRevision: 0, unsubscribes: [],
  getCollectionsToSync: () => [{ fb: 'alloggi', store: stores.ALLOGGI }],
  emitSyncStatus() {}, mapCollectionToEntity: x => x,
});
const event = {
  docChanges: () => [{
    type: 'added',
    doc: { id: local.id, metadata: { hasPendingWrites: false }, data: () => ({ name: 'Hotel fixture changed', updatedAt: 2 }) },
  }],
};
(async () => {
  let release;
  let start;
  const started = new Promise(resolve => { start = resolve; });
  vaultRead = { then(resolve) { start(); release = resolve; }, catch() { return this; } };
  service.setupCloudListeners();
  const oldSnapshot = snapshot;
  const inFlight = oldSnapshot(event);
  await Promise.race([started, require('node:timers/promises').setTimeout(2500).then(() => { throw Error('Fixture never reached the private lookup'); })]);
  role = 'checking';
  authorize = false;
  release({ exists: () => false });
  await inFlight;
  assert.equal(writes, 0, 'Reverification must not replace the local price with a public snapshot');
  assert.equal(local.cost, '145 AUD');

  service.setupCloudListeners();
  await snapshot(event);
  assert.equal(writes, 0, 'A listener started while reconnecting cannot overwrite a saved price');
  role = 'owner';
  authorize = true;
  vaultRead = Promise.resolve({ exists: () => true, data: () => ({ cost: '145 AUD' }) });
  service.setupCloudListeners();
  await oldSnapshot(event);
  assert.equal(writes, 0, 'Replaced listener callbacks do not write after a new listener attaches');
  await snapshot(event);
  assert.equal(writes, 1, 'Verified refresh still applies live changes');
  assert.equal(local.cost, '145 AUD');

  const ownSnapshot = snapshot;
  activeTrip = 'other-trip';
  await ownSnapshot(event);
  assert.equal(writes, 1, 'No write when the active trip changed');
  activeTrip = '0000';
  authorize = false;
  role = 'viewer';
  service.setupCloudListeners();
  await snapshot(event);
  assert.equal(writes, 2, 'A confirmed viewer can still receive public updates');
  assert.equal(local.cost, undefined, 'Viewer read stays sanitized');
  console.log('PASS: late snapshots preserve front prices on reconnect; stale trip writes rejected; viewer data sanitized.');
})().catch(err => { console.error(err); process.exitCode = 1; });
