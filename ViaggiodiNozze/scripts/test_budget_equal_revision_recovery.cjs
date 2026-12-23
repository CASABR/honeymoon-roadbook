const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const compile = file => ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8').replaceAll('import.meta.env', '({})'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const splitter = {};
vm.runInNewContext(compile('utils/securityDataSplitter.ts'), { exports: splitter });
const tripId = 'synthetic-only';
const stores = Object.fromEntries(['giorni','attivita','alloggi','trasporti','documenti','tappe','ristoranti','shopping','spese','note','bagagli','settings'].map(name => [name.toUpperCase(), name]));
let local, remote, vault, collectionName, pending, validScope, writes, reads;
let revokeOnAttachment = false;
let editOnAttachment = false;
const modules = {
  '../firebase': { auth: { currentUser: { uid: 'synthetic-owner' } }, db: {} },
  '../utils/useAuthIdentity': { isCloudAuthorized: () => true },
  '../utils/tripDates': { normalizeTimestamp: n => Number(n) || 0 },
  '../utils/securityDataSplitter': splitter,
  'firebase/firestore': {
    collection: (_db, _trips, actualTrip, name) => { assert.equal(actualTrip, tripId); return name; },
    getDocs: async name => ({ docs: name === 'private_credentials'
      ? [{ id: splitter.getVaultDocId(collectionName, remote.id), data: () => vault }]
      : [{ id: remote.id, data: () => remote }] }),
  },
  './localMutationQueue': { hasPendingMutation: async () => pending },
  './indexedDB': {
    STORES: stores,
    idbGet: async store => store === collectionName ? {...local} : undefined,
    idbGetAll: async store => store === collectionName ? [{...local}] : [],
    idbPut: async (_store, item) => { assert.ok(validScope); writes++; local = item; },
    idbPutExistingAtRevision: async (actualTrip, _store, before, item, mayContinue) => {
      assert.equal(actualTrip, tripId);
      if (!mayContinue() || local.updatedAt !== before.updatedAt || local.createdAt !== before.createdAt) throw new Error('Concurrent edit');
      writes++; local = item;
    },
  },
  './attachmentChunkService': {
    downloadAttachmentFromChunks: async () => { reads++; if (revokeOnAttachment) validScope = false; if (editOnAttachment) local = {...local, updatedAt:11,cost:'123 EUR'}; return {dataUrl:'data:text/plain;base64,QQ=='}; },
  },
};
const exportsObject = {};
vm.runInNewContext(compile('storage/syncService.ts'), {
  exports: exportsObject, require: id => modules[id] ?? {},
  window: { dispatchEvent() {} }, setTimeout, clearTimeout,
  console: { log() {}, warn() {}, error() {} },
});
const svc = Object.assign(Object.create(exportsObject.SyncService.prototype), {
  tripId,
  getOperationalCollections: () => [{fb: collectionName, store: collectionName}],
  captureCloudReadFence: () => () => validScope,
  canWriteToCloud: () => false,
  mapCollectionToEntity: x => x,
});
async function check(name, full, localPatch, options = {}) {
  collectionName = name;
  const split = splitter.splitEntitySecurityData(name, tripId, full);
  remote = split.publicDoc; vault = split.privateCredentialsDoc;
  assert.ok(vault, 'Fixture must genuinely have vault data');
  local = {...remote, ...localPatch};
  pending = Boolean(options.pending);
  validScope = true; writes = 0; reads = 0;
  revokeOnAttachment = Boolean(options.revokeOnAttachment);
  editOnAttachment = Boolean(options.editOnAttachment);
  const result = await svc.syncOperationalEntities();
  assert.equal(result.failedCount, options.revokeOnAttachment || options.editOnAttachment ? 1 : 0, 'Fixture must actually reach the intended branch');
  return result;
}
(async () => {
  let result = await check('ristoranti', {id:'r', updatedAt:10, nome:'Ristorante sintetico', budget:'42 EUR', costEstimated:false}, {budget:'42 EUR'});
  assert.equal(writes, 1, 'Same-revision costEstimated:false missing from cache must be restored');
  assert.equal(local.costEstimated, false);
  assert.equal(result.pulledCount, 1);
  result = await check('attivita', {id:'a', updatedAt:10, title:'Attività sintetica', cost:'90 EUR', cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'}}, {cost:'90 EUR'});
  assert.equal(writes, 1);
  assert.equal(local.cancellation.refundStatus, 'nessun_addebito');
  await check('alloggi', {id:'h', updatedAt:10, name:'Hotel sintetico', cost:'200 EUR', amountPaid:'120 EUR'}, {cost:'200 EUR'});
  assert.equal(writes, 1);
  assert.equal(local.amountPaid, '120 EUR');
  await check('ristoranti', {id:'r', updatedAt:10, nome:'Ristorante sintetico', budget:'42 EUR',costEstimated:false}, {budget:'45 EUR'}, {pending:true});
  assert.equal(writes,0,'Pending local mutation wins even at equal revision');
  assert.equal(local.budget,'45 EUR');
  await check('ristoranti', {id:'r', updatedAt:10, nome:'Ristorante sintetico', budget:'42 EUR',costEstimated:false}, {updatedAt:11,budget:'45 EUR'});
  assert.equal(writes,0,'Older vault must not overwrite newer local row');
  assert.equal(local.budget,'45 EUR');
  await check('attivita', {id:'a', updatedAt:10, title:'Attività sintetica', cost:'90 EUR',attachments:[{id:'p',isChunked:true}]}, {}, {revokeOnAttachment:true});
  assert.equal(reads,1);
  assert.equal(writes,0,'Revoked scope cannot write a reconstructed private row after await');
  await check('attivita', {id:'a', updatedAt:10, title:'Attività sintetica', cost:'90 EUR',attachments:[{id:'p',isChunked:true}]}, {}, {editOnAttachment:true});
  assert.equal(writes,0,'Concurrent edit during attachment download must not be overwritten');
  assert.equal(local.cost,'123 EUR');
  console.log('PASS equal-revision financial vault recovery; pending/newer local preserved; revocation blocks late write.');
})().catch(err => {console.error(err); process.exitCode = 1;});
