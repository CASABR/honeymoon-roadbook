const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

function createD1Shim(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS live_photo_requests (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS live_photo_objects (id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, owner_hash TEXT NOT NULL, bytes INTEGER NOT NULL, status TEXT NOT NULL, post_id TEXT, created_at INTEGER NOT NULL);
  `);
  return {
    withSession() { return this; },
    prepare(sql) {
      return {
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() { return db.prepare(sql).get(...this.args) || null; },
        async all() { return { results: db.prepare(sql).all(...this.args) }; },
        async run() { return db.prepare(sql).run(...this.args); },
      };
    },
  };
}

async function run() {
  const root = path.resolve(__dirname, '..');

  // 1. LiveIntelligence tests (compiled TS via esbuild/vite or direct dynamic import? Use tsx/vite or check)
  // Actually let's test the Worker OPTIONS + 200/201 POST + persistence + second session read first,
  // and test LiveIntelligence via Vite/Playwright or esbuild transform!
  const { createServer } = await import(pathToFileURL(path.join(root, 'node_modules/vite/dist/node/index.js')).href);
  const vite = await createServer({
    root,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  let deriveLiveIntelligence;
  let groupLiveThreads;
  try {
    ({ deriveLiveIntelligence } = await vite.ssrLoadModule('/src/utils/liveIntelligenceHelper.ts'));
    ({ groupLiveThreads } = await vite.ssrLoadModule('/src/utils/liveThreads.ts'));

    const { recoverGuestModuleFailure } = await vite.ssrLoadModule('/src/utils/guestModuleRecovery.ts');
    const originalGlobals = Object.fromEntries(['window','navigator','sessionStorage'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis,k)]));
    try {
      const storage = new Map();
      const reloads = [];
      const location = { href: 'https://casabr.github.io/honeymoon-roadbook/?live=true&tripId=test', replace: url => reloads.push(url) };
      Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
      Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key,value) } });
      const safariError = new Error('Importing a module script failed.');
      assert.equal(recoverGuestModuleFailure(new Error('Unrelated failure')), false);
      assert.equal(recoverGuestModuleFailure(safariError), true);
      assert.equal(new URL(reloads[0]).searchParams.get('tripId'), 'test');
      assert.ok(new URL(reloads[0]).searchParams.get('_liveRefresh'));
      assert.equal(recoverGuestModuleFailure(safariError), false, 'No reload loop');
      storage.clear();
      location.href = 'https://casabr.github.io/honeymoon-roadbook/';
      assert.equal(recoverGuestModuleFailure(safariError), false, 'Owner editor never auto-reloads');
      location.href += '?live=true&tripId=test';
      globalThis.navigator.onLine = false;
      assert.equal(recoverGuestModuleFailure(safariError), false, 'Offline view never auto-reloads');
      assert.equal(reloads.length, 1);
      console.log('✓ [PASS] Safari guest module recovery preserves link and prevents loops, owner reloads and offline reloads');
    } finally {
      for (const [key, descriptor] of Object.entries(originalGlobals)) {
        if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key];
      }
    }
    const { findPossibleTimelineDuplicates } = await vite.ssrLoadModule('/src/utils/timelineDuplicateReview.ts');
    const sample = { type: 'attivita', title: 'Passeggiata', location: 'Auckland', time: '09:00', effectiveDate: '2026-12-02' };
    const dupes = findPossibleTimelineDuplicates([
      {...sample,id:'a'}, {...sample,id:'b',title:' passeggiata '},
      {...sample,id:'a'}, {...sample,id:'c',time:'10:00'},
      {...sample,id:'d',type:'trasporto'}, {...sample,id:'e',timeIsDefault:true},
      {...sample,id:'f',effectiveDate:'2026-12-03'}, {...sample,id:'g',time:''},
    ]);
    assert.deepEqual(dupes.map(group => group.map(item => item.id)), [['a','b']]);
    console.log('✓ [PASS] Duplicate review flags only distinct matching day cards without modifying records');
    const { confirmCardTime } = await vite.ssrLoadModule('/src/utils/cardTimeConfirmation.ts');
    const beforeTime = {id:'a',time:'09:30',timeStatus:'indicativo',updatedAt:10,notes:'old'};
    const latestTime = {...beforeTime,notes:'newer',cost:'42 EUR'};
    let timeWrite;
    const timeResult = await confirmCardTime(beforeTime,async()=>[latestTime],async item=>{timeWrite=item;},item=>item.time,item=>item.time);
    assert.equal(timeResult.timeStatus,'confermato');
    assert.equal(timeWrite.time,'09:30');
    assert.equal(timeWrite.notes,'newer');
    assert.equal(timeWrite.cost,'42 EUR');
    await assert.rejects(()=>confirmCardTime(beforeTime,async()=>[{...latestTime,time:'10:00'}],async()=>{throw new Error('unexpected write')},item=>item.time,item=>item.time),/Orario cambiato/);
    await assert.rejects(()=>confirmCardTime(beforeTime,async()=>[],async()=>{throw new Error('unexpected write')},item=>item.time,item=>item.time),/Orario cambiato/);
    const reversed = await confirmCardTime(timeResult,async()=>[{...timeResult,notes:'edited again'}],async item=>{timeWrite=item;},item=>item.time,item=>item.time,'indicativo');
    assert.equal(reversed.timeStatus,'indicativo');
    assert.equal(timeWrite.notes,'edited again');
    assert.equal(timeWrite.time,'09:30');
    await confirmCardTime(timeResult,async()=>[reversed],async()=>assert.fail('Retry would repeat the write'),item=>item.time,item=>item.time,'indicativo');
    console.log('✓ [PASS] Confirm and reverse displayed card time without overwriting latest data or recreating a removed card');
    const { isSharedItineraryCard, isExplicitSharedCard, sharedCardText, sharedCardCaption, sharedCardDate, upcomingSharedCards, unifiedDiaryUpdates, unifiedDiaryEntries, sharedItineraryPostId, nextSharedCardPostId, resolveSharedCardChain, matchesLegacySharedCard, MAX_SHARED_CARD_CAPTION, livePhotoCaptionText, explicitLivePhotoCaption, sharedCardPhotoText, MAX_LIVE_PHOTO_CAPTION } = await vite.ssrLoadModule('/src/utils/liveSharedCards.ts');
    const oldShare = {id:'museum',title:'Iniziata attività: Museo del 900',text:'Aggiornamento dal diario di viaggio'};
    const futureShare = {id:'future',title:'Escursione',text:sharedCardText('2026-12-03')};
    const diaryPost = {id:'note',title:'Ricordo',text:'Una bella giornata'};
    assert.equal(isSharedItineraryCard(oldShare),true);
    assert.equal(isSharedItineraryCard(diaryPost),false);
    assert.equal(isSharedItineraryCard({...futureShare,photoUrl:'https://example.test/a.jpg'}),true);
    assert.equal(isSharedItineraryCard({...diaryPost,photoUrl:'https://example.test/a.jpg'}),false);
    assert.deepEqual(upcomingSharedCards([oldShare,futureShare,diaryPost],'2026-12-02').map(x=>x.id),['future']);
    assert.deepEqual(upcomingSharedCards([futureShare],'2026-12-04'),[]);
    assert.deepEqual(upcomingSharedCards([futureShare]),[]);
    const captioned = {...futureShare, text:sharedCardText('2026-12-03','Un ricordo\nsu due righe'),photoUrl:'https://example.test/a.jpg'};
    assert.equal(isExplicitSharedCard(captioned),true);
    assert.equal(isSharedItineraryCard(captioned),true);
    assert.equal(sharedCardDate(captioned),'2026-12-03');
    assert.equal(sharedCardCaption(captioned),'Un ricordo\nsu due righe');
    assert.equal(sharedCardCaption(futureShare),'');
    const stableCard = await sharedItineraryPostId('trip','attivita','123');
    assert.match(stableCard,/^card_[a-f0-9]{64}$/);
    assert.equal(await sharedItineraryPostId('trip','attivita','123'),stableCard);
    assert.notEqual(await sharedItineraryPostId('trip','ristorante','123'),stableCard);
    assert.notEqual(await sharedItineraryPostId('other','attivita','123'),stableCard);
    const generation2=await nextSharedCardPostId(stableCard,1000);
    assert.notEqual(generation2,stableCard);
    assert.equal(await nextSharedCardPostId(stableCard,1000),generation2);
    const cardRecords=new Map();
    const readCard=async id=>cardRecords.get(id)||null;
    assert.equal(await resolveSharedCardChain(stableCard,readCard),null);
    cardRecords.set(stableCard,{deleted:false,timestamp:50});
    assert.equal((await resolveSharedCardChain(stableCard,readCard)).id,stableCard);
    cardRecords.set(stableCard,{deleted:true,deletedAt:1000,timestamp:50});
    assert.equal((await resolveSharedCardChain(stableCard,readCard)).nextId,generation2);
    cardRecords.set(generation2,{deleted:false,timestamp:2000});
    assert.equal((await resolveSharedCardChain(stableCard,readCard)).id,generation2);
    cardRecords.set(generation2,{deleted:true,deletedAt:3000,timestamp:2000});
    const generation3=await nextSharedCardPostId(generation2,3000);
    assert.equal((await resolveSharedCardChain(stableCard,readCard)).nextId,generation3);
    cardRecords.set(generation3,{deleted:false,timestamp:4000});
    assert.equal((await resolveSharedCardChain(stableCard,readCard)).id,generation3);
    assert.equal(cardRecords.get(stableCard).deleted,true);
    assert.equal(cardRecords.get(generation2).deleted,true);
    console.log('✓ [PASS] LIVE explicit republish generations preserve old tombstones and stable retry identity');
    const {executeLiveFormSave}=await vite.ssrLoadModule('/src/utils/liveFormSave.ts');
    const flow=[],errors=[];
    const data={title:'Synthetic public title',date:'2030-01-02',privateNote:'Never publish'};
    const fieldsOf=x=>({title:x.title,date:x.date});
    const intent={enabled:true,ready:true,label:'Salva e pubblica nel LIVE',run:async fields=>{
      assert.deepEqual(fields,{title:data.title,date:data.date});
      flow.push('publish');return true;
    }};
    const save=async(x,gate)=>{flow.push('save');if(gate){assert.equal(await gate(),true);assert.equal(await gate(),true);}flow.push('close');};
    assert.equal(await executeLiveFormSave(data,save,intent,fieldsOf,e=>errors.push(e)),true);
    assert.deepEqual(flow,['save','publish','close']);
    flow.length=0;
    assert.equal(await executeLiveFormSave(data,save,{...intent,enabled:false},fieldsOf,e=>errors.push(e)),true);
    assert.deepEqual(flow,['save','close']);
    flow.length=0;
    assert.equal(await executeLiveFormSave(data,async()=>{flow.push('save');throw Error('private save failed');},intent,fieldsOf,e=>errors.push(e)),false);
    assert.deepEqual(flow,['save']);
    flow.length=0;
    assert.equal(await executeLiveFormSave(data,async(x,gate)=>{flow.push('save');if(gate&&await gate())flow.push('close');},{...intent,run:async()=>{flow.push('publish');return false;}},fieldsOf,e=>errors.push(e)),false);
    assert.deepEqual(flow,['save','publish']);
    flow.length=0;
    assert.equal(await executeLiveFormSave(data,save,{...intent,ready:false},fieldsOf,e=>errors.push(e)),false);
    assert.deepEqual(flow,[]);
    // Guard stale form before save and before any publication after commit;
    // normal close after a committed save must still return success.
    let current=true;
    flow.length=0;
    assert.equal(await executeLiveFormSave(data,save,intent,fieldsOf,e=>errors.push(e),()=>false),false);
    assert.deepEqual(flow,[]);
    assert.equal(await executeLiveFormSave(data,async(x,gate)=>{flow.push('save');current=false;assert.equal(await gate(),false);},intent,fieldsOf,e=>errors.push(e),()=>current),false);
    assert.deepEqual(flow,['save']);flow.length=0;current=true;
    assert.equal(await executeLiveFormSave(data,async(x,gate)=>{flow.push('save');assert.equal(await gate(),true);current=false;flow.push('close');},intent,fieldsOf,e=>errors.push(e),()=>current,()=>true),true);
    assert.deepEqual(flow,['save','publish','close']);current=true;flow.length=0;
    assert.equal(await executeLiveFormSave(data,async()=>{flow.push('save');current=false;flow.push('close');},null,fieldsOf,e=>errors.push(e),()=>current),true);
    assert.deepEqual(flow,['save','close']);
    const footer=fs.readFileSync(path.join(root,'src/components/forms/FormActionButtons.tsx'),'utf8');
    assert.match(footer,/<ShareItineraryCard/);
    assert.doesNotMatch(footer,/onFormIntent|requestSubmit|liveBlocked/);
    assert.match(footer,/disabled=\{isSubmitting\}/);
    for(const name of ['Attivita','Alloggio','Ristorante','Tappa','Trasporto','Shopping']){
      const form=fs.readFileSync(path.join(root,'src/components/forms/'+name+'Form.tsx'),'utf8');
      assert.match(form,/useLiveFormSubmission\(onSave/);
      assert.match(form,/liveSubmissionRef=\{liveSubmissionRef\}/);
    }
    console.log('✓ [PASS] LIVE composer separated from private submission in all six categories');


    const mixedDiary = [
      {id:'hobbiton',title:'Hobbiton',text:sharedCardText('2026-12-03'),timestamp:Date.parse('2026-12-03T02:00:00Z')},
      {id:'waitomo',title:'Waitomo',text:sharedCardText('2026-12-02'),timestamp:Date.parse('2026-12-03T04:00:00Z')},
      {id:'note-between',title:'Ricordo',text:'Messaggio',timestamp:Date.parse('2026-12-03T03:00:00Z')},
      {id:'note-nz',title:'Diario',text:'Ricordo',timestamp:Date.parse('2026-12-01T22:00:00Z')},
    ];
    assert.deepEqual(unifiedDiaryUpdates(mixedDiary).map(x=>x.id), ['waitomo','note-between','hobbiton','note-nz']);
    assert.deepEqual(unifiedDiaryUpdates(mixedDiary,'oldest').map(x=>x.id), ['note-nz','hobbiton','note-between','waitomo']);
    const status = {message:'Siamo partiti!',timestamp:Date.parse('2026-11-29T06:09:00Z')};
    const newest = unifiedDiaryEntries(mixedDiary,'newest',status);
    const oldest = unifiedDiaryEntries(mixedDiary,'oldest',status);
    assert.deepEqual(newest.map(x=>x.key), ['update:waitomo','update:note-between','update:hobbiton','update:note-nz','status']);
    assert.deepEqual(oldest.map(x=>x.key), ['status','update:note-nz','update:hobbiton','update:note-between','update:waitomo']);
    assert.equal(unifiedDiaryEntries(mixedDiary,'newest',{message:'Nuovo stato',timestamp:Date.parse('2026-12-03T03:30:00Z')})[1].kind,'status');
    assert.equal(newest.slice(0,2).some(x=>x.kind==='status'),false);
    assert.equal(matchesLegacySharedCard(futureShare,'Escursione','2026-12-03'),true);
    assert.equal(matchesLegacySharedCard({...futureShare,id:stableCard},'Escursione','2026-12-03'),false);
    assert.equal(matchesLegacySharedCard(futureShare,'Escursione','2026-12-04'),false);
    assert.equal(matchesLegacySharedCard({...futureShare,deleted:true},'Escursione','2026-12-03'),false);
    assert.equal(isExplicitSharedCard(oldShare),false);
    assert.equal(sharedCardText(sharedCardDate(captioned),''),futureShare.text);
    assert.equal(sharedCardCaption({text:sharedCardText(undefined,'a'.repeat(1500))}).length,MAX_SHARED_CARD_CAPTION);
    assert.ok(sharedCardText('2026-12-03','a'.repeat(1500)).length <= 1000);
    assert.deepEqual(upcomingSharedCards([captioned],'2026-12-02').map(x=>x.id),['future']);
    assert.deepEqual(unifiedDiaryUpdates([{...futureShare,timestamp:2},{...diaryPost,timestamp:3},{...captioned,id:'photoCard',timestamp:4},{...diaryPost,id:'galleryOnly',timestamp:5,photoUrl:'https://example.test/a.jpg'}]).map(x=>x.id),['photoCard','note','future']);
    const photoId = 'photo_' + 'a'.repeat(64);
    const photoBase = {id:photoId,title:'Foto dal viaggio',photoUrl:'https://example.test/ak.jpg',timestamp:6};
    const legacy = {...photoBase,title:'Il nostro ricordo ad Auckland',timestamp:7};
    const modern = {...photoBase,id:'photo_'+'b'.repeat(64),title:'Ricordo fotografico',text:livePhotoCaptionText('Auckland\nUna giornata bellissima'),timestamp:8};
    const attachment = {...photoBase,id:'photo_'+'c'.repeat(64),title:'Hobbiton',text:sharedCardPhotoText(stableCard),timestamp:9};
    assert.deepEqual(unifiedDiaryUpdates([photoBase,legacy,modern,attachment]).map(x=>x.id),[modern.id,legacy.id]);
    assert.deepEqual(unifiedDiaryUpdates([photoBase,legacy,modern,attachment],'oldest').map(x=>x.id),[legacy.id,modern.id]);
    assert.equal(explicitLivePhotoCaption(modern.text),'Auckland\nUna giornata bellissima');
    assert.equal(explicitLivePhotoCaption(livePhotoCaptionText('x'.repeat(1500))).length,MAX_LIVE_PHOTO_CAPTION);
    assert.equal(livePhotoCaptionText('  '),'');
    const {publicPhotoCaption} = await vite.ssrLoadModule('/src/utils/livePhotoOrigin.ts');
    assert.equal(publicPhotoCaption(modern,'fallback'),'Auckland\nUna giornata bellissima');
    console.log('✓ [PASS] LIVE captioned photos join the chronological diary; plain photos and attachments stay separate');
    const { derivePublicDayPlan, splitLongLiveText } = await vite.ssrLoadModule('/src/utils/liveDayPlan.ts');
    const beforeFirst = Date.parse('2026-12-01T18:20:00Z');
    const basePlanItem = { id:'1',type:'attivita',title:'Visita al museo',time:'09:00',effectiveDate:'2026-12-02',physicalLocation:true,originalData:{noteCopilota:'PRIVATE'} };
    const plan = derivePublicDayPlan([basePlanItem,{...basePlanItem,id:'2',time:'06:00'},{...basePlanItem,id:'3',type:'tappa',originalData:{sottocategoria:'Task'},title:'PRIVATE TASK'},{...basePlanItem,id:'4',type:'ristorante',title:'PRIVATE RESTAURANT',time:'12:00'}],beforeFirst,'Pacific/Auckland');
    assert.equal(plan.date,'2026-12-02');
    assert.equal(plan.items[0].title,'Visita al museo');
    assert.equal(plan.items[0].time,'09:00');
    assert.equal(plan.items[1].title,'Pausa per mangiare');
    assert.doesNotMatch(JSON.stringify(plan),/PRIVATE/);
    assert.equal(splitLongLiveText('ciao',120).truncated,false);
    assert.equal(splitLongLiveText('a'.repeat(250),120).preview.length,120);
    assert.equal(splitLongLiveText('a\nb\nc\nd\ne',120).truncated,true);
    console.log('✓ [PASS] Next local day plan and expandable text; no private card metadata');
    const { readGuestName, rememberGuestName } = await vite.ssrLoadModule('/src/utils/liveGuestIdentity.ts');
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis,'window');
    try {
      const storage = new Map([['hounigo_guest_author_name','Nome già salvato']]);
      const session = new Map();
      const makeStore = map => ({getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)});
      Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:makeStore(storage),sessionStorage:makeStore(session)}});
      assert.equal(readGuestName(),'Nome già salvato');
      assert.equal(rememberGuestName(' <b>Anna</b> '),'Anna');
      assert.equal(readGuestName(),'Anna');
      Object.defineProperty(globalThis,'window',{configurable:true,value:{get localStorage(){throw new Error('blocked');},sessionStorage:makeStore(session)}});
      assert.equal(readGuestName(),'Anna');
      assert.equal(rememberGuestName('Marco'),'Marco');
      assert.equal(readGuestName(),'Marco');
      Object.defineProperty(globalThis,'window',{configurable:true,value:{get localStorage(){throw new Error('blocked');},get sessionStorage(){throw new Error('blocked');}}});
      assert.equal(readGuestName(),'Marco');
      assert.equal(rememberGuestName(''),'');
      assert.equal(readGuestName(),'');
    } finally { if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else delete globalThis.window; }
    console.log('✓ [PASS] Guest name reused locally, migrated and editable with restricted browser storage');
    const { reactionFeedback, clearPendingReaction } = await vite.ssrLoadModule('/src/utils/liveReactionFeedback.ts');
    const confirmed={post1:'❤️',post2:'👋'};
    const pending={post1:'😂'};
    assert.deepEqual(reactionFeedback(confirmed,pending,'post1','😂'),{selected:true,pending:true,sending:true});
    assert.deepEqual(reactionFeedback(confirmed,pending,'post1','❤️'),{selected:false,pending:true,sending:false});
    assert.deepEqual(reactionFeedback(confirmed,pending,'post2','👋'),{selected:true,pending:false,sending:false});
    assert.deepEqual(reactionFeedback(confirmed,clearPendingReaction(pending,'post1'),'post1','❤️'),{selected:true,pending:false,sending:false});
    assert.deepEqual(reactionFeedback({...confirmed,post1:'😂'},clearPendingReaction(pending,'post1'),'post1','😂'),{selected:true,pending:false,sending:false});
    console.log('✓ [PASS] Reaction feedback immediate, isolated by post, confirmed or reverted without changing totals');
    const { canRetryForegroundGps } = await vite.ssrLoadModule('/src/utils/liveGpsForegroundRetry.ts');
    const gpsFlags = {sharingEnabled:true,sharingPaused:false,sharingStopped:false,browserGeoGranted:true,browserGeoDeniedExplicitly:false};
    assert.equal(canRetryForegroundGps('granted',gpsFlags,false),true);
    assert.equal(canRetryForegroundGps('unsupported',gpsFlags,false),true);
    assert.equal(canRetryForegroundGps('unsupported',gpsFlags,true),false);
    assert.equal(canRetryForegroundGps('prompt',gpsFlags,false),false);
    assert.equal(canRetryForegroundGps('denied',gpsFlags,false),false);
    assert.equal(canRetryForegroundGps('unsupported',{...gpsFlags,browserGeoGranted:false},false),false);
    assert.equal(canRetryForegroundGps('unsupported',{...gpsFlags,browserGeoDeniedExplicitly:true},false),false);
    for(const flags of [{...gpsFlags,sharingStopped:true},{...gpsFlags,sharingPaused:true},{...gpsFlags,sharingEnabled:false}]) assert.equal(canRetryForegroundGps('granted',flags,false),false);
    console.log('✓ [PASS] Foreground GPS retry respects WebKit permission uncertainty, consent, stop and pause');
    const { updateRealLocation } = await vite.ssrLoadModule('/src/services/geolocationService.ts');
    const savedFetch = globalThis.fetch;
    const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
        geolocation: { getCurrentPosition: (success) => success({ coords: { latitude: -36.85, longitude: 174.76, accuracy: 12 } }) }
      } });
      globalThis.fetch = () => new Promise(() => {});
      const startedAt = Date.now();
      const fix = await updateRealLocation();
      assert.deepEqual(fix.coords, { lat: -36.85, lng: 174.76 });
      assert.equal(fix.timeZone, 'Pacific/Auckland');
      assert.ok(Date.now() - startedAt < 5000, 'GPS must not wait indefinitely for geocoding');
      globalThis.fetch = async () => new Response(JSON.stringify({ address: { city: 'Auckland', country: 'New Zealand', country_code: 'nz' } }));
      assert.equal((await updateRealLocation()).city, 'Auckland');
      console.log('GPS acquisition survives stalled reverse geocoding and retains normal city lookup');
    } finally {
      globalThis.fetch = savedFetch;
      if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
      else delete globalThis.navigator;
    }
  } finally {
    await vite.close();
  }

  const messages = [
    { id: 'reply2', replyToId: 'root', createdAt: 5 },
    { id: 'other', createdAt: 3 },
    { id: 'nested', replyToId: 'reply1', createdAt: 4 },
    { id: 'root', createdAt: 1 },
    { id: 'reply1', replyToId: 'root', createdAt: 2 },
    { id: 'deleted', createdAt: 6, deleted: true },
  ];
  assert.deepEqual(groupLiveThreads(messages).map(g => g.map(r => [r.item.id, r.depth])),
    [[['other', 0]], [['root', 0], ['reply1', 1], ['nested', 2], ['reply2', 1]]]);
  assert.deepEqual(groupLiveThreads(messages.filter(m => m.id !== 'root'), false).flat().map(r => r.item.id).sort(),
    ['nested', 'other', 'reply1', 'reply2']);
  assert.equal(groupLiveThreads([{id:'a',replyToId:'b',createdAt:1},{id:'b',replyToId:'a',createdAt:2}]).flat().length, 2);
  console.log('✓ [PASS] Compact LIVE threads, orphan replies, cycle safety and chronological children');

  const nov25 = new Date('2026-11-25T10:30:00+01:00');
  const preTripInternal = deriveLiveIntelligence({
    giorni: [],
    attivita: [],
    tappe: [],
    alloggi: [],
    trasporti: [],
    currentDateTime: nov25,
    tripStartDate: '2026-11-28',
    tripEndDate: '2027-01-10',
    realGpsCoords: { lat: 40.7, lng: 14.7 },
    isExternalGuest: false,
    timeZone: 'Europe/Rome',
  });
  assert.equal(preTripInternal.tripStatus, 'pre_trip', '25/11 con inizio 28/11 deve essere pre_trip anche con GPS attivo');

  const preTripGuest = deriveLiveIntelligence({
    giorni: [{ id: 'g1', date: '2026-11-28', title: 'Partenza', location: 'Roma' }],
    attivita: [{ id: 'a1', date: '2026-11-28', title: 'Segreto' }],
    tappe: [],
    alloggi: [],
    trasporti: [],
    currentDateTime: nov25,
    tripStartDate: '2026-11-28',
    tripEndDate: '2027-01-10',
    realGpsCoords: { lat: 40.7, lng: 14.7 },
    isExternalGuest: true,
    timeZone: 'Europe/Rome',
  });
  assert.equal(preTripGuest.tripStatus, 'pre_trip', 'Ospite esterno pre-partenza deve risultare pre_trip');
  assert.equal(preTripGuest.currentEvent, null, 'Ospite esterno non deve vedere eventi privati');
  assert.equal(preTripGuest.plannedLocation, null, 'Ospite esterno non deve vedere tappe private');

  const missingDatesInternal = deriveLiveIntelligence({
    giorni: [],
    attivita: [],
    tappe: [],
    alloggi: [],
    trasporti: [],
    currentDateTime: nov25,
    isExternalGuest: false,
    timeZone: 'Europe/Rome',
  });
  assert.equal(missingDatesInternal.tripStatus, 'unknown', 'Senza date attendibili non deve mai fare fallback a in_trip');

  const missingDatesGuest = deriveLiveIntelligence({
    giorni: [],
    attivita: [],
    tappe: [],
    alloggi: [],
    trasporti: [],
    currentDateTime: nov25,
    isExternalGuest: true,
    timeZone: 'Europe/Rome',
  });
  assert.equal(missingDatesGuest.tripStatus, 'unknown', 'Ospite esterno senza date deve risultare unknown');

  const inTrip = deriveLiveIntelligence({
    giorni: [],
    attivita: [],
    tappe: [],
    alloggi: [],
    trasporti: [],
    currentDateTime: new Date('2026-12-01T12:00:00+01:00'),
    tripStartDate: '2026-11-28',
    tripEndDate: '2027-01-10',
    isExternalGuest: true,
    timeZone: 'Europe/Rome',
  });
  assert.equal(inTrip.tripStatus, 'in_trip');

  const chronology = deriveLiveIntelligence({
    giorni: [], attivita: [], alloggi: [], trasporti: [],
    tappe: [
      { id: 'evening', titolo: 'Tappa serale', data: '2026-11-28', orario: '19:00', coordinate: { lat: 45.45, lng: 9.17 } },
      { id: 'morning', titolo: 'Tappa mattutina', data: '2026-11-28', orario: '09:00', coordinate: { lat: 45.46, lng: 9.19 } },
      { id: 'noon', titolo: 'Tappa successiva', data: '2026-11-28', orario: '12:00', coordinate: { lat: 45.48, lng: 9.2 } }
    ],
    currentDateTime: new Date('2026-11-28T10:00:00+01:00'),
    tripStartDate: '2026-11-28', tripEndDate: '2027-01-10', timeZone: 'Europe/Rome'
  });
  assert.equal(chronology.plannedLocation.title, 'Tappa mattutina');
  assert.equal(chronology.nextEvent.title, 'Tappa successiva');
  console.log('✓ [PASS] Planned location follows local time, not database order');

  const missingStopCoords = {
    giorni: [{ id: 'milano', date: '2026-11-28', location: 'Milano' }],
    tappe: [{ id: 'metro', titolo: 'Metro senza coordinate', data: '2026-11-28', orario: '13:00' }],
    attivita: [], alloggi: [], trasporti: [],
    currentDateTime: new Date('2026-11-28T14:21:00+01:00'),
    tripStartDate: '2026-11-28', tripEndDate: '2027-01-10', timeZone: 'Europe/Rome'
  };
  const cityFallback = deriveLiveIntelligence(missingStopCoords);
  assert.equal(cityFallback.plannedLocation.confidence, 'approximate');
  assert.equal(cityFallback.plannedLocation.title, 'Milano');
  assert.ok(cityFallback.plannedLocation.coords);
  assert.equal(deriveLiveIntelligence({ ...missingStopCoords, isExternalGuest: true }).plannedLocation, null);
  const duringTransport = deriveLiveIntelligence({ ...missingStopCoords, trasporti: [
    { type: 'treno', date: '2026-11-28', departureTime: '13:00', arrivalTime: '15:00', departureLocation: 'Roma', arrivalLocation: 'Milano' }
  ] });
  assert.equal(duringTransport.plannedLocation.coords, undefined);

  const postTrip = deriveLiveIntelligence({
    giorni: [],
    attivita: [],
    tappe: [],
    alloggi: [],
    trasporti: [],
    currentDateTime: new Date('2027-01-15T12:00:00+01:00'),
    tripStartDate: '2026-11-28',
    tripEndDate: '2027-01-10',
    isExternalGuest: true,
    timeZone: 'Europe/Rome',
  });
  assert.equal(postTrip.tripStatus, 'post_trip');
  console.log('✓ [PASS] LiveIntelligence: pre_trip su 25/11 con GPS attivo, isExternalGuest e fallback unknown verificati');

  // 2. Worker CORS preflight OPTIONS + 200/201 POST + persistence + second session read
  const workerPath = path.join(root, 'cloudflare/houniai-worker/src/index.js');
  const { handleRequest } = await import(pathToFileURL(workerPath).href);

  // In-memory Firestore REST store
  const fsStore = new Map([
    ['live_feeds/synth_trip', {
      fields: { status: { stringValue: 'in_corso' }, deleted: { booleanValue: false } }
    }],
    ['live_feeds/synth_trip/updates/upd_1', {
      fields: {
        title: { stringValue: 'Foto test' },
        photoUrl: { stringValue: 'https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/' + 'a'.repeat(48) },
        publicSchemaVersion: { integerValue: '2' },
        deleted: { booleanValue: false },
        reactionCounts: { mapValue: { fields: {} } },
      }
    }],
  ]);

  const { privateKey } = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  let simulateDenied = false;
  let denialDetails = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'sa-test-token', expires_in: 3600 }), { status: 200 });
    }
    const prefix = 'https://firestore.googleapis.com/v1/projects/test-proj/databases/(default)/documents/';
    if (u.startsWith(prefix)) {
      const [docPath, query] = u.slice(prefix.length).split('?');
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'GET') {
        if (docPath.endsWith('/reactions')) return new Response(JSON.stringify({documents:[...fsStore.entries()].filter(([k])=>k.startsWith(docPath+'/')).map(([name,value])=>({name,...value}))}),{status:200});
        const doc = fsStore.get(docPath);
        return doc ? new Response(JSON.stringify({ name: docPath, ...doc }), { status: 200 }) : new Response('{}', { status: 404 });
      }
      if (method === 'PATCH') {
        if (simulateDenied && docPath.includes('/reactions/')) {
          return new Response(JSON.stringify({ error: {
            status: 'PERMISSION_DENIED',
            message: denialDetails ? 'Permission datastore.entities.create denied on private/path/email@example.com SECRET' : 'Synthetic denial only',
            details: denialDetails ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'IAM_PERMISSION_DENIED', metadata: { permission: 'datastore.entities.create' } }] : []
          } }), { status: 403 });
        }
        const body = JSON.parse(init.body);
        const existing = fsStore.get(docPath) || { fields: {} };
        if (query && query.includes('updateMask.fieldPaths=reactionCounts')) {
          existing.fields.reactionCounts = body.fields.reactionCounts;
        } else {
          existing.fields = { ...existing.fields, ...body.fields };
        }
        fsStore.set(docPath, existing);
        return new Response(JSON.stringify({ name: docPath, ...existing }), { status: 200 });
      }
      if (method === 'POST') {
        if (simulateDenied && docPath.endsWith('/comments')) {
          return new Response(JSON.stringify({ error: {
            status: 'PERMISSION_DENIED',
            message: denialDetails
              ? 'Permission datastore.entities.create denied on private/path/email@example.com SECRET'
              : 'Synthetic denial only',
            details: denialDetails ? [{
              '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
              reason: 'IAM_PERMISSION_DENIED',
              metadata: {
                permission: 'datastore.entities.create',
                resource: '//firestore.googleapis.com/projects/private/path',
              }
            }] : []
          } }), { status: 403 });
        }
        const body = JSON.parse(init.body);
        const newId = `doc_${fsStore.size + 1}`;
        const fullPath = `${docPath}/${newId}`;
        fsStore.set(fullPath, { fields: body.fields });
        return new Response(JSON.stringify({ name: `projects/test-proj/databases/(default)/documents/${fullPath}`, fields: body.fields }), { status: 200 });
      }
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  try {
    const db = new DatabaseSync(':memory:');
    db.exec(fs.readFileSync(path.join(root, 'cloudflare/houniai-worker/migrations/0005_live_guest_messages.sql'), 'utf8'));
    const env = {
      ALLOWED_ORIGIN: 'https://casabr.github.io',
      FIREBASE_PROJECT_ID: 'test-proj',
      FIREBASE_SERVICE_ACCOUNT_EMAIL: 'test@test-proj.iam.gserviceaccount.com',
      FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: pem,
      LIVE_PHOTOS_ENABLED: 'true',
      LIVE_PHOTOS_FREE_PLAN_CONFIRMED: 'true',
      LIVE_PHOTOS: { get: async () => null, put: async () => {}, delete: async () => {} },
      RATE_LIMITS: createD1Shim(db),
    };

    const origin = 'https://casabr.github.io';

    // Exercise the new endpoint directly with a synthetic verified editor identity.
    const { handleLivePhotoRequest } = await import(pathToFileURL(path.join(root,'cloudflare/houniai-worker/src/livePhotos.js')).href);
    const planNow = Date.now();
    const owner = 'synthetic-owner';
    const jwtFor = uid => 'x.'+Buffer.from(JSON.stringify({sub:uid,aud:'test-proj',iss:'https://securetoken.google.com/test-proj',firebase:{sign_in_provider:'password'}})).toString('base64url')+'.x';
    const testSecurity = {
      verifyFirebaseIdentity: async token => JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString()).sub,
      assertEditor: async () => true,
      getServiceAccountToken: async () => 'synthetic-token',
      getFirestoreDocument: async path => path.startsWith('trips/') ? {fields:{ownerUid:{stringValue:owner}}} : {fields:{status:{stringValue:'in_corso'}}},
    };
    const planUrl='https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/0000/next-plan';
    const planPayload={date:new Date(planNow).toISOString().slice(0,10),expiresAt:planNow+3600000,items:[
      {title:'Tappa già iniziata',kind:'Tappa',time:'07:00',startAt:planNow-1000,approximate:true},
      {title:'Prossima visita',kind:'Attività',time:'09:00',startAt:planNow+60000,approximate:false},
      {title:'Seconda visita',kind:'Attività',time:'10:00',startAt:planNow+120000,approximate:false}
    ]};
    const postPlan=(payload,uid=owner,url=planUrl)=>handleLivePhotoRequest(new Request(url,{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+jwtFor(uid),'Content-Type':'application/json','CF-Connecting-IP':'10.0.0.1'},body:JSON.stringify(payload)}),env,testSecurity);
    assert.equal((await postPlan(planPayload,'synthetic-copilot')).status,403);
    assert.equal((await postPlan({...planPayload,privateNote:'secret'})).status,400);
    assert.equal((await postPlan(planPayload,owner,planUrl.replace('/0000/','/synth_trip/'))).status,403);
    assert.equal((await postPlan(planPayload)).status,200);
    const readPlan=await handleLivePhotoRequest(new Request(planUrl,{headers:{Origin:origin,'CF-Connecting-IP':'10.0.0.2'}}),env,testSecurity);
    const publicPlan=await readPlan.json();
    assert.equal(publicPlan.next.title,'Prossima visita');
    assert.equal(publicPlan.items,undefined);
    assert.doesNotMatch(JSON.stringify(publicPlan),/Seconda visita|Tappa già iniziata/);
    console.log('✓ [PASS] Next-plan endpoint owner-only, master-trip-only, whitelisted, returns only next appointment');

    for (const ep of ['reactions', 'guest-messages', 'comments']) {
      const optRes = await handleRequest(new Request(`https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/${ep}`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type',
        },
      }), env);
      assert.equal(optRes.status, 204, `OPTIONS /${ep} deve restituire 204, ricevuto ${optRes.status}`);
      assert.equal(optRes.headers.get('Access-Control-Allow-Origin'), origin);
    }
    console.log('✓ [PASS] Preflight CORS OPTIONS -> 204 su reactions, guest-messages e comments');

    // New anonymous reactions are rejected before writes to either backend.
    const rejected = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/reactions', {
      method:'POST', headers:{Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'1.2.3.4'},
      body:JSON.stringify({updateId:'upd_1',type:'❤️',visitorId:'vis_no_name',authorName:'<b> </b>'})
    }),env);
    assert.equal(rejected.status,400);
    assert.equal(fsStore.has('live_feeds/synth_trip/updates/upd_1/reactions/vis_no_name'),false);
    // POST reaction (session 1 + session 2)
    const r1 = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/reactions', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({ updateId: 'upd_1', type: '❤️', visitorId: 'vis_session_1', authorName: 'Maria' }),
    }), env);
    assert.equal(r1.status, 200);
    const r1Body = await r1.json();
    assert.equal(r1Body.reactionCounts['❤️'], 1);
    assert.equal(fsStore.get('live_feeds/synth_trip/updates/upd_1/reactions/vis_session_1').fields.authorName.stringValue,'Maria');
    // Simulate a genuinely historical record, without rewriting real production data.
    delete fsStore.get('live_feeds/synth_trip/updates/upd_1/reactions/vis_session_1').fields.authorName;

    const r2 = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/reactions', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
      body: JSON.stringify({ updateId: 'upd_1', type: '❤️', visitorId: 'vis_session_2', authorName: 'Paolo' }),
    }), env);
    assert.equal(r2.status, 200);
    const r2Body = await r2.json();
    assert.equal(r2Body.reactionCounts['❤️'], 2);
    assert.equal(fsStore.get('live_feeds/synth_trip/updates/upd_1/reactions/vis_session_2').fields.authorName.stringValue,'Paolo');
    const detailsUrl='https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/reaction-details';
    const makeDetails=(uid)=>new Request(detailsUrl,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(uid?{Authorization:'Bearer '+jwtFor(uid)}:{})},body:JSON.stringify({updateId:'upd_1',type:'❤️'})});
    const detailsSecurity={...testSecurity,assertEditor:async uid=>uid==='synthetic-owner',getFirestoreDocument:async p=>fsStore.get(p)||null};
    assert.equal((await handleLivePhotoRequest(makeDetails(null),env,detailsSecurity)).status,401);
    assert.equal((await handleLivePhotoRequest(makeDetails('synthetic-viewer'),env,detailsSecurity)).status,403);
    const details=await handleLivePhotoRequest(makeDetails('synthetic-owner'),env,detailsSecurity);
    assert.equal(details.status,200);
    const detailsBody=await details.json();
    assert.ok(detailsBody.names.some(r=>r.name==='Paolo'&&r.source==='declared'));
    assert.ok(detailsBody.names.some(r=>r.source==='anonymous'));
    assert.doesNotMatch(JSON.stringify(detailsBody),/vis_session/);
    console.log('✓ [PASS] Reaction names protected by editor authorization; anonymous and named reactions separated');

    assert.equal(fsStore.get('live_feeds/synth_trip/updates/upd_1').fields.reactionCounts.mapValue.fields['❤️'].integerValue, '2');

    // POST guest message + verify persisted doc
    const m1 = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/guest-messages', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({ visitorId: 'vis_session_1', authorName: 'Zia Maria', message: 'Buon viaggio!' }),
    }), env);
    assert.equal(m1.status, 201);
    const m1Body = await m1.json();
    assert.ok(m1Body.id);
    assert.match(m1Body.id, /^d1_[a-f0-9]{32}$/);
    const savedMsg = db.prepare('SELECT author_name,message,trip_id FROM live_guest_messages WHERE id=?1').get(m1Body.id);
    assert.equal(savedMsg.author_name, 'Zia Maria');
    assert.equal(savedMsg.message, 'Buon viaggio!');
    assert.equal(savedMsg.trip_id, 'synth_trip');
    assert.equal(fsStore.has(`live_feeds/synth_trip/guest_messages/${m1Body.id}`), false);
    const guestRead = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/guest-messages', {
      method: 'GET', headers: { Origin: origin, 'CF-Connecting-IP': '6.6.6.6' }
    }), env);
    assert.equal(guestRead.status, 200);
    const guestReadBody = await guestRead.json();
    assert.equal(guestReadBody.messages[0].id, m1Body.id);
    assert.equal(guestReadBody.messages[0].visitorId, undefined);

    // POST photo comment while Firestore comment writes are denied; verify D1 persistence.
    simulateDenied = true;
    const c1 = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/comments', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
      body: JSON.stringify({ postId: 'upd_1', authorName: 'Marco', text: 'Bellissima foto!' }),
    }), env);
    assert.equal(c1.status, 201);
    const c1Body = await c1.json();
    assert.ok(c1Body.id);
    assert.match(c1Body.id, /^d1pc_[a-f0-9]{32}$/);
    const savedComment = db.prepare('SELECT * FROM live_photo_comments WHERE id=?1').get(c1Body.id);
    assert.equal(savedComment.author_name, 'Marco');
    assert.equal(savedComment.text, 'Bellissima foto!');
    assert.equal(savedComment.post_id, 'upd_1');
    assert.equal(fsStore.has(`live_feeds/synth_trip/updates/upd_1/comments/${c1Body.id}`), false);
    const readComments = (postId) => handleRequest(new Request(`https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/comments?postId=${postId}`, {
      headers: { Origin: origin, 'CF-Connecting-IP': '6.6.6.6' }
    }), env);
    const comments = await readComments('upd_1');
    assert.equal(comments.status, 200);
    assert.equal((await comments.json()).comments[0].id, c1Body.id);
    assert.equal((await readComments('missing')).status, 404);
    const deniedModeration = await handleRequest(new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/comments/moderate', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId: 'upd_1', commentId: c1Body.id })
    }), env);
    assert.equal(deniedModeration.status, 401);
    simulateDenied = false;
    console.log('✓ [PASS] Commenti foto D1 con scrittura Firestore negata, seconda sessione, foto inesistente e moderazione anonima negata');

    simulateDenied = true;
    const deniedReq = () => new Request('https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/reactions', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.8.7.6' },
      body: JSON.stringify({ updateId: 'upd_1', type: '😂', visitorId: 'denied_test', authorName: 'Test' }),
    });
    const identityMismatch = await handleRequest(deniedReq(), env);
    assert.equal(identityMismatch.status, 503);
    assert.match((await identityMismatch.json()).error, /^LIVE-ID:/);
    env.FIREBASE_SERVICE_ACCOUNT_EMAIL = 'hounigo-push-reader@app-viaggio-di-nozze.iam.gserviceaccount.com';
    const iamDenied = await handleRequest(deniedReq(), env);
    assert.equal(iamDenied.status, 503);
    assert.match((await iamDenied.json()).error, /^LIVE-IAM:/);
    denialDetails = true;
    const explained = await handleRequest(deniedReq(), env);
    assert.equal(explained.status, 503);
    const explainedBody = await explained.json();
    assert.match(explainedBody.error, /LIVE-IAM: IAM_PERMISSION_DENIED \/ datastore\.entities\.create \/ ENTITY_PERMISSION/);
    assert.doesNotMatch(explainedBody.error, /private|email@example|SECRET|projects\//i);
    simulateDenied = false;
    denialDetails = false;

    // Read-only stale GPS, then verify that an explicit STOP revokes its public projection.
    fsStore.set('live_feeds/synth_trip/gps_control/current', {
      fields: {
        status: { stringValue: 'active' },
        holderDeviceId: { stringValue: 'synthetic-device-123456789' },
        expiresAt: { timestampValue: new Date(Date.now() + 3_600_000).toISOString() }
      }
    });
    fsStore.set('live_feeds/synth_trip/locations/current', {
      fields: {
        lat: { doubleValue: 40.71 },
        lng: { doubleValue: 14.72 },
        accuracy: { integerValue: '12' },
        city: { stringValue: 'Città test' },
        country: { stringValue: 'Italia' },
        status: { stringValue: 'active' },
        publisherDeviceId: { stringValue: 'synthetic-device-123456789' },
        updatedAt: { timestampValue: new Date(Date.now() - 3_600_000).toISOString() }
      }
    });
    const locationPath = 'https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/synth_trip/last-location';
    const locationResponse = await handleRequest(new Request(locationPath, {
      method: 'GET', headers: { Origin: origin, 'CF-Connecting-IP': '8.8.8.8' }
    }), env);
    assert.equal(locationResponse.status, 200);
    const lastFix = await locationResponse.json();
    assert.equal(lastFix.available, true);
    assert.equal(lastFix.location.lat, 40.71);
    assert.equal(lastFix.location.lng, 14.72);
    assert.equal(lastFix.location.publisherDeviceId, undefined);
    assert.equal(locationResponse.headers.get('Cache-Control'), 'no-store, max-age=0');

    fsStore.get('live_feeds/synth_trip/gps_control/current').fields.status = { stringValue: 'stopped' };
    const afterStopResponse = await handleRequest(new Request(locationPath, {
      method: 'GET', headers: { Origin: origin, 'CF-Connecting-IP': '8.8.8.8' }
    }), env);
    const afterStop = await afterStopResponse.json();
    assert.equal(afterStop.available, false);
    assert.equal(afterStop.stopped, true);
    assert.equal(afterStop.location, undefined);
    console.log('✓ [PASS] Ultima posizione GPS stale + revoca STOP senza esposizione metadati privati');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

run().then(() => {
  require('node:child_process').execFileSync(process.execPath, [path.join(__dirname, 'test_live_replies_and_push.cjs')], { stdio: 'inherit' });
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
