const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../node_modules/typescript');
const mod = { exports: {} };
const file = path.resolve(__dirname, '../src/storage/indexedDB.ts');
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(mod, mod.exports);
const { idbReadCollectionsForTrip } = mod.exports;
let mode = 'open-failure', opened = [], transactions = [];
const db = {
  close() {},
  transaction(names, type) {
    transactions.push({ names, type });
    const tx = {
      objectStore: name => ({ getAll: () => ({ result: [{ id: name }] }) }),
    };
    queueMicrotask(() => {
      if ((mode === 'abort' && Array.isArray(names)) || (mode === 'hydrate-abort' && names === 'settings')) {
        tx.error = new Error('partial read rejected');
        tx.onabort();
      } else tx.oncomplete();
    });
    return tx;
  },
};
globalThis.window = { indexedDB: { open(name) {
  opened.push(name);
  const request = { result: db, error: new Error('temporary database unavailable') };
  queueMicrotask(() => mode === 'open-failure' ? request.onerror() : request.onsuccess());
  return request;
} } };
(async () => {
  const names = ['spese', 'trasporti', 'alloggi', 'attivita', 'ristoranti', 'shopping'];
  await assert.rejects(idbReadCollectionsForTrip('strict-fixture', names), /temporary database unavailable/);
  mode = 'hydrate-abort';
  await assert.rejects(idbReadCollectionsForTrip('strict-fixture', names), /partial read rejected/);
  mode = 'abort';
  await assert.rejects(idbReadCollectionsForTrip('strict-fixture', names), /partial read rejected/);
  mode = 'success';
  assert.deepEqual(await idbReadCollectionsForTrip('strict-fixture', names), names.map(id => [{ id }]));
  assert.deepEqual(opened, ['ViaggiodiNozzeDB_strict-fixture', 'ViaggiodiNozzeDB_strict-fixture', 'ViaggiodiNozzeDB_strict-fixture']);
  assert.deepEqual(transactions, [{names:'settings',type:'readonly'},{names:'settings',type:'readonly'}, ...[1,2].map(() => ({ names, type:'readonly' }))]);
  console.log('PASS strict transactional Budget snapshot, rejection and retry without permanent cache poisoning');
})().catch(err => { console.error(err); process.exitCode = 1; });
