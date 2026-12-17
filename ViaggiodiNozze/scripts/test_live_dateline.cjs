const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const sandbox = {exports:{}};
vm.runInNewContext(ts.transpileModule(source('utils/liveLongitude.ts'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, sandbox);
const {shortestLongitudeDelta:d, longitudeMidpoint:m} = sandbox.exports;
const view = source('views/altro/LiveView.tsx');
assert.ok(view.includes('Math.abs(shortestLongitudeDelta(realCoords.lng, plannedCoords.lng))'));
assert.ok(view.includes('dx: Math.round(shortestLongitudeDelta(center.lng, target.lng) * n * 256 / 360)'));
assert.ok(source('hooks/useLiveMapInitialCenter.ts').includes('lng: longitudeMidpoint(real.lng, planned.lng)'));
for (const [from,to,mid,expectedX] of [[179.9,-179.9,-180,-73],[-179.9,179.9,-180,73],[174.8,175.1,174.95,-109]]) {
  const center=m(from,to);
  assert.ok(Math.abs(center-mid)<1e-8);
  assert.ok(Math.abs(d(from,to))<0.4);
  const at10 = point => Math.round(d(center,point)*2**10*256/360);
  assert.equal(at10(from),expectedX);
  assert.equal(at10(to),-expectedX);
  assert.ok(Math.abs(at10(from))<393/2);
}
console.log('PASS LIVE dateline center, zoom span and marker offsets');
