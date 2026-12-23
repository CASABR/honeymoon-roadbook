const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Pure, local date-validation and receipt tests. No browser, Firebase or live writes.
const project = path.resolve(__dirname, '..');
const loaded = new Map();
let transactionCount = 0;
const writes = new Map();
const reads = [];
let noteDocuments = [];
const row = (id, fields, hasPendingWrites=false) => ({id,data:()=>fields,metadata:{hasPendingWrites}});

const firestore = {
  doc: (_, ...parts) => parts.join('/'),
  collection: (_, ...parts) => parts.join('/'),
  query: (path,...clauses) => ({path,clauses}),
  where: (...args) => ['where',...args],
  limit: n => ['limit',n],
  getDocsFromServer: async req => { reads.push(req); const docs=req.path.endsWith('/note')?noteDocuments:[]; return {docs,size:docs.length}; },
  runTransaction: async (_, action) => {
    transactionCount++;
    return action({
      get: async ref => ({ exists: () => writes.has(ref), data: () => writes.get(ref) }),
      set: (ref, data) => writes.set(ref, data),
    });
  },
};
function load(file) {
  if (loaded.has(file)) return loaded.get(file).exports;
  const unit = { exports: {} };
  loaded.set(file, unit);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => {
    if (id === 'firebase/firestore') return firestore;
    if (id === '../firebase') return { auth: { currentUser: { uid: 'synthetic-user' } }, db: {} };
    if (id === '../utils/reliableTimeZone') return { getLocalIsoDate: () => '2026-02-28' };
    return load(path.resolve(path.dirname(file), id + '.ts'));
  }, unit, unit.exports);
  return unit.exports;
}
const mission = load(path.join(project, 'src/utils/tripMissions.ts'));
const progress = load(path.join(project, 'src/utils/tripMissionProgress.ts'));
const { sharedTripMissions } = load(path.join(project, 'src/services/tripMissionStore.ts'));

(async () => {
  // Old receipt IDs and totals are not migrated, filtered, or revalued.
  const previous = {
    '2026-02-31': { kind: 'choice', status: 'done' },
    '2026-02-01': { kind: 'pause', status: 'done' },
    '2099-12-31': { kind: 'sound', status: 'done' },
  };
  assert.equal(mission.isMissionDay('2026-02-31'), true);
  assert.equal(mission.missionPoints(previous), 30);
  assert.deepEqual(mission.asMissionReceipt(previous['2026-02-31']), previous['2026-02-31']);

  // Newly evaluated dates must be real and respect the trip boundaries.
  for (const date of ['2026-02-31', '2026-02-29', '2026-04-31', '2026-00-05', '2026-01-00', '2026-13-01']) {
    assert.equal(mission.isRealMissionDay(date), false, date);
    assert.equal(mission.isMissionWithinTrip(date, '2026-01-01', '2026-12-31'), false, date);
    assert.deepEqual(mission.earnedTripMilestones(date, '2026-01-01', '2026-12-31'), [], date);
  }
  assert.equal(mission.isRealMissionDay('2028-02-29'), true);
  assert.equal(mission.isRealMissionDay('2026-02-28'), true);
  assert.equal(mission.isMissionWithinTrip('2026-02-28', '2026-02-28', '2026-02-28'), true);
  assert.deepEqual(mission.earnedTripMilestones('2026-03-10', '2026-02-31', '2026-03-12'), []);
  assert.deepEqual(mission.earnedTripMilestones('2026-03-10', '2026-02-25', '2026-03-01'), [{ days: 2, points: 5 }, { days: 5, points: 10 }]);

  const validStops = [{ title: 'Uno', data: '2026-02-28', coordinate: {lat: 45, lng: 9}, orario: '09:00' }];
  const invalidStops = [{ title: 'Falso giorno', data: '2026-02-31', coordinate: {lat: 46, lng: 10}, orario: '12:00' }];
  assert.deepEqual(progress.stopProgress([...validStops, ...invalidStops], '2026-02-28', '2026-03-02'), { planner: 1, pins: 1, timedDay: 1 });
  const transport = {departureLocation:'A',arrivalLocation:'B',departureTime:'08:00',arrivalTime:'09:00'};
  assert.equal(progress.transferProgress([{...transport,date:'2026-02-31'}], '2026-02-28', '2026-03-02'), 0);
  assert.equal(progress.transferProgress([{...transport,date:'2026-03-01'}], '2026-02-28', '2026-03-02'), 1);

  const realNote = {recordKind:'nota',content:'Una frase dal viaggio'};
  const excluded = [{id:'metadata',recordKind:'budget_goal',content:'Budget'}, {id:'deadline',recordKind:'scadenza',content:'Scadenza'},
    {id:'deposit',recordKind:'deposit_tracker',content:'Deposito'}, {id:'copilota_2026-02-28',...realNote},
    {id:'old-daily',title:'Note Copilota di Giornata',...realNote}, {id:'deleted',...realNote,deleted:true},
    {id:'empty',recordKind:'nota',content:'  '}];
  assert.deepEqual(progress.noteProgress(excluded),{note:0,journal:0});
  assert.deepEqual(progress.noteProgress([ ...excluded,{id:'a',...realNote},{id:'a',recordKind:'nota',content:'Altro'},
    {id:'b',recordKind:'nota',content:'  UNA   FRASE dal viaggio '},{id:'c',recordKind:'nota',content:'Una scoperta'}]),{note:1,journal:2});
  noteDocuments=[row('pending',realNote,true),row('misc',{recordKind:'scadenza',content:'Non conta'}),row('a',realNote)];
  let actual=await sharedTripMissions.loadAutomatic('synthetic-trip','synthetic-user','2026-02-01','2026-03-01');
  assert.equal(actual.note,1); assert.equal(actual.journal,null,'Incomplete server read cannot assert negative or partial progress');
  assert.ok(reads.some(req=>req.path==='trips/synthetic-trip/note'&&JSON.stringify(req.clauses)==='[["where","recordKind","==","nota"],["limit",40]]'));
  assert.ok(reads.every(req=>req.path.startsWith('trips/synthetic-trip/')));
  noteDocuments=[row('a',realNote),row('b',{recordKind:'nota',content:'Una scoperta'}),row('c',{recordKind:'nota',content:'Un dettaglio'})];
  actual=await sharedTripMissions.loadAutomatic('synthetic-trip','synthetic-user','2026-02-01','2026-03-01');
  assert.equal(actual.note,1);assert.equal(actual.journal,3);
  assert.equal(transactionCount,0,'Automatic data checks must not write or award points');

  // The actual store refuses an impossible, past, or future NEW action, not merely the UI.
  for (const date of ['2026-02-31', '2026-02-27', '2026-03-01']) {
    await assert.rejects(sharedTripMissions.record('synthetic-trip','synthetic-user',date,'done'), /Giorno non valido/);
  }
  assert.equal(transactionCount, 0);
  const created = await sharedTripMissions.record('synthetic-trip','synthetic-user','2026-02-28','done');
  const repeated = await sharedTripMissions.record('synthetic-trip','synthetic-user','2026-02-28','done');
  assert.equal(created.created, true);
  assert.equal(repeated.created, false);
  assert.deepEqual(repeated.receipt, created.receipt);
  assert.equal(writes.size, 1);
  console.log('PASS real dates, legacy receipts, private note evidence, partial/pending reads and no automatic writes');
})().catch(err => { console.error(err); process.exitCode = 1; });
