const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Pure, local date-validation and receipt tests. No browser, Firebase or live writes.
const project = path.resolve(__dirname, '..');
const loaded = new Map();
const window=new EventTarget();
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
  getDocsFromServer: async req => { reads.push(req); const docs=req.path.endsWith('/note')?noteDocuments:[]; return {docs,size:docs.length,metadata:{fromCache:false}}; },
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
  new Function('require', 'module', 'exports', 'window', code)(id => {
    if (id === 'firebase/firestore') return firestore;
    if (id === '../firebase') return { auth: { currentUser: { uid: 'synthetic-user',isAnonymous:false },onAuthStateChanged:()=>()=>{} }, db: {} };
    if(id==='../utils/tripConfig')return {getTripConfig:()=>({id:'synthetic-trip'})};
    if(id==='../utils/useAuthIdentity')return {getAuthoritativeCloudRole:()=> 'owner',isTripAuthRevoked:()=>false};
    if (id === '../utils/reliableTimeZone') return { getLocalIsoDate: () => '2026-02-28' };
    return load(path.resolve(path.dirname(file), id + '.ts'));
  }, unit, unit.exports, window);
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
  assert.equal(mission.contextualMissionPrompt('2026-02-25','2026-02-25','2026-03-01').title,'Il primo fotogramma');
  assert.equal(mission.contextualMissionPrompt('2026-03-01','2026-02-25','2026-03-01').title,'Titoli di coda');
  assert.equal(mission.contextualMissionPrompt('2026-02-25','2026-02-25','2026-02-25').title,'Un giorno, un ricordo');
  assert.ok(!progress.applicableTripMissions('2026-02-25','2026-02-25').some(x=>['planner','chronicle'].includes(x.id)));
  assert.ok(progress.applicableTripMissions('2026-02-25','2026-02-26').some(x=>x.id==='planner'));
  assert.ok(!progress.applicableTripMissions('2026-02-25','2026-02-26').some(x=>x.id==='chronicle'));
  assert.ok(progress.applicableTripMissions('2026-02-25','2026-02-27').some(x=>x.id==='chronicle'));


  const validStops = [{ title: 'Uno', data: '2026-02-28', coordinate: {lat: 45, lng: 9}, orario: '09:00' }];
  const invalidStops = [{ title: 'Falso giorno', data: '2026-02-31', coordinate: {lat: 46, lng: 10}, orario: '12:00' }];
  assert.deepEqual(progress.stopProgress([...validStops, ...invalidStops], '2026-02-28', '2026-03-02'), { planner: 1, pins: 1, timedDay: 1 });
  const tasks = [
    {title:'Check-in online',sottocategoria:'Task',date:'2026-02-28',coordinate:{lat:45,lng:9},orario:'08:00'},
    {title:'Ricordati il voucher',sottocategoria:'Task',date:'2026-02-28',coordinate:{lat:46,lng:10},orario:'10:00'},
    {title:'Consegna documenti',sottocategoria:'Task',date:'2026-03-01',coordinate:{lat:47,lng:11},orario:'12:00'},
  ];
  assert.deepEqual(progress.stopProgress(tasks,'2026-02-28','2026-03-02'),{planner:0,pins:0,timedDay:0},'Operational tasks are not geographical stop evidence');
  assert.deepEqual(progress.stopProgress([...validStops,...tasks],'2026-02-28','2026-03-02'),{planner:1,pins:1,timedDay:1});
  assert.deepEqual(progress.stopProgress([...validStops,{title:'Orario non definito',date:'2026-02-28',orario:'00:00',timeStatus:'non_specificato'}],'2026-02-28','2026-03-02'),{planner:1,pins:1,timedDay:1},'Unspecified placeholder time must not unlock timetable stamp');
  const transport = {departureLocation:'A',arrivalLocation:'B',departureTime:'08:00',arrivalTime:'09:00'};
  assert.equal(progress.transferProgress([{...transport,date:'2026-03-01',status:'prenotato',cancellation:{reason:'viaggiatore',refundStatus:'nessun_addebito'}}],'2026-02-28','2026-03-02'),0,'Cancelled transport cannot generate new automatic points');
  assert.equal(progress.transferProgress([{...transport,date:'2026-03-01',timeStatus:'non_specificato'}],'2026-02-28','2026-03-02'),0,'Unspecified departure is not a planned timetable');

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
  const dayNote=(id,date,content,extra={})=>({id,recordKind:'nota',createdAt:Date.parse(date+'T12:00:00Z'),content,...extra});
  const validDayNotes=[dayNote('n1','2026-02-25','Paesaggio'),dayNote('n2','2026-02-26','Incontro'),dayNote('n3','2026-02-27','Una sorpresa')];
  assert.equal(progress.travelNoteDayProgress([...validDayNotes,dayNote('before','2026-02-24','Pianificazione')],'2026-02-25','2026-02-27'),3);
  assert.equal(progress.travelNoteDayProgress([validDayNotes[0],dayNote('dup','2026-02-26',' PAESAGGIO '),
    dayNote('same','2026-02-25','Altro'),dayNote('pending','2026-02-28','Fuori viaggio'),{id:'unknown',...realNote},...excluded],
    '2026-02-25','2026-02-27'),1);
  noteDocuments=[row('pending',realNote,true),row('misc',{recordKind:'scadenza',content:'Non conta'}),row('a',realNote)];
  let actual=await sharedTripMissions.loadAutomatic('synthetic-trip','synthetic-user','2026-02-01','2026-03-01');
  assert.equal(actual.note,1); assert.equal(actual.chronicle,null); assert.equal(actual.journal,null,'Incomplete server read cannot assert negative or partial progress');
  assert.ok(reads.some(req=>req.path==='trips/synthetic-trip/note'&&JSON.stringify(req.clauses)==='[["where","recordKind","==","nota"],["limit",40]]'));
  assert.ok(reads.every(req=>req.path.startsWith('trips/synthetic-trip/')));
  noteDocuments=[row('a',realNote),row('b',{recordKind:'nota',content:'Una scoperta'}),row('c',{recordKind:'nota',content:'Un dettaglio'})];
  actual=await sharedTripMissions.loadAutomatic('synthetic-trip','synthetic-user','2026-02-01','2026-03-01');
  assert.equal(actual.note,1);assert.equal(actual.journal,3);
  noteDocuments=validDayNotes.map(({id,...fields})=>row(id,fields));
  actual=await sharedTripMissions.loadAutomatic('synthetic-trip','synthetic-user','2026-02-25','2026-02-27');
  assert.equal(actual.chronicle,3);
  noteDocuments=[...noteDocuments.slice(0,2),row('pending',validDayNotes[2],true)];
  actual=await sharedTripMissions.loadAutomatic('synthetic-trip','synthetic-user','2026-02-25','2026-02-27');
  assert.equal(actual.chronicle,null,'A pending local note cannot establish a confirmed incomplete or complete travel stamp');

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
  // Award mode explicitly requested by the mission board; read-only callers stay unchanged.
  assert.equal(progress.automaticTripMissions.reduce((sum,m)=>sum+m.points,0),100);
  assert.equal(progress.automaticAwardPoints({note:true,journal:true,chronicle:true,unknown:true}),35);
  assert.equal(progress.parseAutoAward(progress.autoAwardId('note'),{status:'done',version:1}),'note');
  assert.equal(progress.parseAutoAward(progress.autoAwardId('note'),{status:'done',version:2}),null);
  assert.equal(progress.parseAutoAward('trip_mission_v1_auto_award_unknown',{status:'done',version:1}),null);
  noteDocuments=validDayNotes.map(({id,...fields})=>row(id,fields));
  const awardArgs=['synthetic-trip','synthetic-user','2026-02-25','2026-02-27',undefined,{award:true}];
  await sharedTripMissions.loadAutomatic(...awardArgs);
  const receipts=[...writes.entries()].filter(([id])=>id.includes(progress.AUTO_AWARD_PREFIX));
  assert.equal(receipts.length,3,'Only completed note stamps are awarded');
  assert.ok(receipts.every(([id,value])=>id.startsWith('trips/synthetic-trip/settings/')&&value.value.version===1&&value.value.status==='done'));
  const before=JSON.stringify(receipts);
  await sharedTripMissions.loadAutomatic(...awardArgs);
  assert.equal(JSON.stringify([...writes.entries()].filter(([id])=>id.includes(progress.AUTO_AWARD_PREFIX))),before,'Retry does not modify existing awards');
  noteDocuments=[];
  await sharedTripMissions.loadAutomatic(...awardArgs);
  assert.equal(JSON.stringify([...writes.entries()].filter(([id])=>id.includes(progress.AUTO_AWARD_PREFIX))),before,'Edits do not erase received awards');
  console.log('PASS real dates, private evidence, read-only default, immutable auto receipt keys, retry, archived score and point economy');

})().catch(err => { console.error(err); process.exitCode = 1; });
