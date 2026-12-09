const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src/services/liveGpsService.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
}).outputText;
let snapshotListener, includeMetadataChanges;
const exportsObject = {};
const firebaseSdk = {
  Timestamp: class {},
  doc: () => ({}),
  onSnapshot: (_ref, options, callback) => {
    snapshotListener = callback;
    includeMetadataChanges = options.includeMetadataChanges;
    return () => {};
  },
};
const globalContext = {
  exports: exportsObject, Date, Promise, setTimeout, clearTimeout,
  require: key => {
    if (key === 'firebase/firestore') return firebaseSdk;
    if (key.endsWith('/firebase')) return { db: {}, auth: {} };
    if (key.endsWith('/deviceSession')) return {};
    return {};
  },
};
vm.runInNewContext(code, globalContext);

const receive = [];
const now = Date.now();
const raw = { lat: 41, lng: 12, accuracy: 10, updatedAt: now, city: 'Demo',
  status: 'active', publisherDeviceId: 'demo-authorized-device', country: 'Italia' };
const fakeSnapshot = (fromCache, hasPendingWrites) => ({
  metadata: { fromCache, hasPendingWrites }, data: () => raw, exists: () => true,
});
const end = exportsObject.liveGpsService.subscribePublicLocation('no-real-trip', point => receive.push(point));
assert.equal(includeMetadataChanges, true, 'A server-confirmed metadata event must not be dropped');
snapshotListener(fakeSnapshot(true, false));
snapshotListener(fakeSnapshot(false, true));
assert.equal(receive.length, 0, 'No public cache or pending-write projection');
snapshotListener(fakeSnapshot(false, false));
assert.equal(receive.length, 1, 'Same unchanged point becomes visible after metadata confirms it');
assert.equal(receive[0].updatedAt.getTime(), now);
end();
console.log('PASS public Firestore GPS: cache and pending writes ignored, server confirmation delivered');
