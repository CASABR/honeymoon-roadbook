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
  let timestamp = now - 29_000;
  let positionOptions;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const stored = new Map();
  const localStorage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, Date: Clock, Intl, setTimeout, clearTimeout, console, window: {},
    localStorage,
    navigator: { geolocation: {
      getCurrentPosition(resolve, _reject, options) {
        positionOptions = options;
        resolve({ timestamp, coords: { latitude: -41, longitude: 174, accuracy: 80 } });
      },
    } },
    fetch: async () => ({ ok: true, json: async () => ({ address: { country_code: 'nz' } }) }),
  });
  const options = { maximumAge: 30_000, timeout: 12_000, enableHighAccuracy: true };
  const fix = await exports.updateRealLocation(options);
  assert.equal(positionOptions.maximumAge, 30_000);
  assert.equal(fix.capturedAt, timestamp, 'Cached GPS fix keeps the original browser acquisition time');
  assert.equal(Date.parse(fix.updatedAt), now, 'Legacy local receipt timestamp remains compatible');
  assert.equal(exports.getSavedLiveLocation().capturedAt, timestamp, 'Capture time survives local storage');
  assert.equal(fix.accuracy, 80, 'Accuracy is unchanged');

  for (const invalid of [undefined, null, '', String(now), 0, -1, now + 0.5, NaN, Infinity, 8_640_000_000_000_001]) {
    timestamp = invalid;
    assert.equal(exports.readBrowserGpsCapturedAt(timestamp), undefined);
    const result = await exports.updateRealLocation(options);
    assert.equal(Object.hasOwn(result, 'capturedAt'), false, 'Never manufacture a capture time');
    assert.equal(Object.hasOwn(exports.getSavedLiveLocation(), 'capturedAt'), false);
  }
  const legacy = { coords: { lat: 1, lng: 2 }, updatedAt: new Date(now - 10_000).toISOString() };
  stored.set('live_current_location', JSON.stringify(legacy));
  assert.equal(exports.getSavedLiveLocation().updatedAt, legacy.updatedAt);
  assert.equal(Object.hasOwn(exports.getSavedLiveLocation(), 'capturedAt'), false);
  console.log('PASS browser capture time, cached reading, invalid metadata, and legacy storage compatibility');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
