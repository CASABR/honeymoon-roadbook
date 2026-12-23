const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.resolve(__dirname, '../src/services/geolocationService.ts'), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

async function run() {
  const now = Date.parse('2026-12-09T18:45:00Z');
  // The browser is allowed to supply a cached reading within maximumAge.
  let timestamp = now - 9_000;
  let requests = 0;
  let failNext = false;
  let positionOptions;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const stored = new Map();
  const localStorage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, Date: Clock, Intl, setTimeout, clearTimeout, AbortController, console, window: {},
    localStorage,
    navigator: { geolocation: {
      getCurrentPosition(resolve, _reject, options) {
        requests++;
        positionOptions = options;
        if (failNext) { failNext = false; _reject(new Error('permission denied')); return; }
        resolve({ timestamp, coords: { latitude: -41, longitude: 174, accuracy: 80 } });
      },
    } },
    fetch: async () => ({ ok: true, json: async () => ({ address: { country_code: 'nz' } }) }),
  });
  const tap = exports.updateRealLocation();
  const foreground = exports.updateRealLocation();
  assert.equal(tap, foreground, 'A tap and a simultaneous wake share the native request');
  const fix = await tap;
  assert.equal(requests, 1);
  assert.equal(positionOptions.maximumAge, 10_000);
  failNext = true;
  await assert.rejects(exports.updateRealLocation(), /permission denied/);
  await exports.updateRealLocation();
  assert.equal(requests, 3, 'A denial does not leave acquisition locked');
  assert.equal(fix.capturedAt, timestamp, 'Cached GPS fix keeps the original browser acquisition time');
  assert.equal(Date.parse(fix.updatedAt), now, 'Legacy local receipt timestamp remains compatible');
  assert.equal(exports.getSavedLiveLocation().capturedAt, timestamp, 'Capture time survives local storage');
  assert.equal(fix.accuracy, 80, 'Accuracy is unchanged');

  for (const invalid of [undefined, null, '', String(now), 0, -1, now + 0.5, NaN, Infinity, 8_640_000_000_000_001]) {
    timestamp = invalid;
    assert.equal(exports.readBrowserGpsCapturedAt(timestamp), undefined);
    const result = await exports.updateRealLocation();
    assert.equal(Object.hasOwn(result, 'capturedAt'), false, 'Never manufacture a capture time');
    assert.equal(Object.hasOwn(exports.getSavedLiveLocation(), 'capturedAt'), false);
  }
  const legacy = { coords: { lat: 1, lng: 2 }, updatedAt: new Date(now - 10_000).toISOString() };
  stored.set('live_current_location', JSON.stringify(legacy));
  assert.equal(exports.getSavedLiveLocation().updatedAt, legacy.updatedAt);
  assert.equal(Object.hasOwn(exports.getSavedLiveLocation(), 'capturedAt'), false);

  const a = { tripId: 'trip-a', uid: 'uid-a' };
  const b = { tripId: 'trip-b', uid: 'uid-b' };
  const startA = exports.updateRealLocation(a);
  const startB = exports.updateRealLocation(b);
  assert.notEqual(startA, startB, 'Different trip/account must never share acquisition');
  await Promise.all([startA, startB]);
  assert.ok(exports.getSavedLiveLocation(a));
  assert.ok(exports.getSavedLiveLocation(b));
  assert.equal(exports.getSavedLiveLocation({ tripId: 'trip-a', uid: 'uid-b' }), null);
  assert.equal(exports.getSavedLiveLocation({ tripId: 'trip-c', uid: 'uid-a' }), null);
  const pendingStop = exports.updateRealLocation(a);
  exports.clearSavedLiveLocation(a);
  await assert.rejects(pendingStop, /interrotta/, 'Stop during lookup cannot restore old coordinates');
  assert.equal(exports.getSavedLiveLocation(a), null);
  await exports.updateRealLocation(a);
  exports.clearSavedLiveLocation(a);
  assert.equal(exports.getSavedLiveLocation(a), null);
  assert.ok(exports.getSavedLiveLocation(b));
  console.log('PASS scoped cache isolation and browser capture time, cached reading, invalid metadata, and legacy storage compatibility');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
