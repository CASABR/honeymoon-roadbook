const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { webcrypto } = require('node:crypto');
const root = path.resolve(__dirname, '..');
function load(file, dependencies, globals = {}) {
  const exports = {};
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports, require: id => {
    assert.ok(id in dependencies, 'Unexpected import: ' + id); return dependencies[id];
  }, console, TextEncoder, crypto: webcrypto, ...globals });
  return exports;
}
(async () => {
  const auth = { currentUser: { uid: 'owner-test', isAnonymous: false }, authStateReady: async () => {} };
  const records = new Map();
  let uploads = 0, writes = 0, tripId = 'trip-a', allowed = true;
  const key = (trip, id) => JSON.stringify([trip,id]);
  const cards = load('src/utils/liveSharedCards.ts', {});
  const origin = load('src/utils/livePhotoOrigin.ts', {'./liveSharedCards':cards});
  const diaryCalls = [];
  let diaryRemoved = false;
  const pub = load('src/services/livePhotoPublication.ts', {
    '../firebase': { auth },
    '../utils/liveSharedCards': cards, '../utils/livePhotoOrigin':origin,
    '../utils/tripConfig': { getTripConfig: () => ({ id: tripId }) },
    './liveService': {
      verifyPrivilegedLivePublisher: async () => ({ isMember: allowed }),
      getStableLivePhoto: async (trip,id) => records.get(key(trip,id)) || null,
      ensureStablePhotoVisible: async () => {},
      liveService: {
        publishSharedCardOnce: async (trip,id,info,uid,_title,valid,republish) => {
          assert.equal(valid(),true);
          diaryCalls.push([trip,id,info.title,info.text,uid,republish||false]);
          return {publication:{id:'public-wellington',deleted:diaryRemoved}};
        },
        publishToLive: async (trip,info,_header,id) => {
          writes++; records.set(key(trip,id), { ...info, deleted:false }); return id;
        },
        attachExistingLivePhoto: async (trip,parent,id,url,caption,valid) => {
          assert.equal(valid(),true);
          const old=records.get(key(trip,id));
          assert.equal(old.photoUrl,url);
          const text=cards.sharedCardPhotoText(parent,caption||cards.editablePhotoCaption(old.text));
          records.set(key(trip,id),{...old,text});
          return text;
        }
      }
    },
    './liveStorageService': {
      uploadLivePhoto: async () => { uploads++; await new Promise(resolve => setTimeout(resolve, 10)); return { downloadUrl: 'https://example.test/photo/'+uploads }; },
      deleteLivePhoto: async () => true
    }
  });
  const image = 'data:image/jpeg;base64,synthetic-photo';
  const args = ['trip-a', image, {title:'test'}, 'owner-test'];
  const [first, second] = await Promise.all([pub.publishLivePhotoOnce(...args), pub.publishLivePhotoOnce(...args)]);
  assert.equal(first.postId, second.postId);
  assert.equal(uploads, 1); assert.equal(writes, 1);
  assert.equal((await pub.publishLivePhotoOnce(...args)).postId, first.postId);
  assert.equal(uploads, 1); assert.equal(writes, 1);
  assert.notEqual(await pub.stableLivePhotoId(image+'2'), first.postId);
  records.set(key('trip-a',first.postId), { deleted:true, photoUrl:'' });
  await assert.rejects(() => pub.publishLivePhotoOnce(...args), /rimossa/);
  assert.equal(uploads,1);
  allowed = false;
  await assert.rejects(() => pub.publishLivePhotoOnce(...args), /Owner/);
  allowed = true; tripId = 'trip-b';
  await assert.rejects(() => pub.publishLivePhotoOnce(...args), /Sessione/);
  assert.equal(uploads,1);
  tripId = 'trip-a';
  const attachmentInfo = {title:'Hobbiton',text:'Foto collegata alla card: hobbiton'};
  const [attached1,attached2] = await Promise.all([
    pub.publishLivePhotoOnce('trip-a',image,attachmentInfo,'owner-test'),
    pub.publishLivePhotoOnce('trip-a',image,attachmentInfo,'owner-test')
  ]);
  assert.equal(attached1.postId, attached2.postId);
  assert.notEqual(attached1.postId, first.postId);
  const another = await pub.publishLivePhotoOnce('trip-a',image,{...attachmentInfo,text:'Foto collegata alla card: waitomo'},'owner-test');
  assert.notEqual(another.postId, attached1.postId);
  assert.equal(uploads,3);
  assert.equal(writes,3);

  const source = {type:'tappa',id:'wellington-private-id',title:'Waterfront Shared Path',date:'2026-12-06'};
  const oldPhoto = image+'-wellington';
  const oldId = await pub.stableLivePhotoId(oldPhoto);
  const oldUrl = 'https://example.test/photo/old-wellington';
  records.set(key('trip-a',oldId),{title:origin.TRIP_PHOTO_TITLE,photoUrl:oldUrl,timestamp:123,reactionCounts:{'❤️':5},text:cards.livePhotoCaptionText('Vecchia didascalia')});
  const share = (photo,caption='')=>pub.publishItineraryPhotoInDiary('trip-a',photo,source,caption,'owner-test',()=>true);
  const repaired = await share(oldPhoto);
  assert.equal(repaired.postId,oldId);
  assert.equal(repaired.downloadUrl,oldUrl);
  const oldSaved=records.get(key('trip-a',oldId));
  assert.equal(cards.sharedCardPhotoParent(oldSaved.text),'public-wellington');
  assert.equal(cards.editablePhotoCaption(oldSaved.text),'Vecchia didascalia');
  assert.equal(oldSaved.timestamp,123);
  assert.deepEqual(oldSaved.reactionCounts,{'❤️':5});
  assert.equal(diaryCalls[0][1],await cards.sharedItineraryPostId('trip-a','tappa',source.id));
  assert.deepEqual(diaryCalls[0].slice(2),['Waterfront Shared Path',cards.sharedCardText('2026-12-06'),'owner-test',false]);
  assert.equal(uploads,3,'Relinking the old photo does not upload a second copy');
  assert.equal(writes,3,'Relinking does not create another photo post');
  assert.equal((await share(oldPhoto,'Nuova didascalia')).postId,oldId);
  assert.equal(cards.editablePhotoCaption(records.get(key('trip-a',oldId)).text),'Nuova didascalia');
  assert.equal(uploads,3);
  const newPhoto = await share(image+'-unpublished','Foto nuova');
  assert.equal(cards.sharedCardPhotoParent(records.get(key('trip-a',newPhoto.postId)).text),'public-wellington');
  assert.equal(cards.editablePhotoCaption(records.get(key('trip-a',newPhoto.postId)).text),'Foto nuova');
  assert.equal((await share(image+'-unpublished')).postId,newPhoto.postId);
  assert.equal(uploads,4);
  const uncertain=image+'-generic';
  records.set(key('trip-a',await pub.stableLivePhotoId(uncertain)),{title:'Ricordo fotografico',photoUrl:'https://example.test/photo/generic'});
  await assert.rejects(()=>share(uncertain),/per non duplicarla/i);
  diaryRemoved=true;
  await assert.rejects(()=>share(image+'-new'),/ricordo è stato rimosso/i);
  diaryRemoved=false; allowed=false;
  await assert.rejects(()=>share(image+'-other'),/Owner/);
  assert.equal(uploads,4);
  allowed=true;

  const store = new Map(), archive = new Map();
  const localStorage = {
    getItem: k => store.get(k) || null,
    setItem: (k,v) => store.set(k,v),
    removeItem: k => store.delete(k)
  };
  const journal = load('src/services/photoJournalService.ts', {
    '../firebase': { auth },
    '../utils/deviceSession': { getOrCreateDeviceId: () => 'device' },
    '../storage/storageService': { storageService: {} },
    './predeparturePhotoArchive': {
      readArchivedPredeparturePhoto: async (t,u) => archive.get(key(t,u)) || null,
      writeArchivedPredeparturePhoto: async photo => archive.set(key(photo.tripId,photo.userId), {...photo})
    }
  }, { localStorage });
  const saved = await journal.savePredeparturePhotoDurably('trip-a',image,'owner-test');
  store.delete('hounigo_live_gallery');
  assert.equal((await journal.loadPredeparturePhoto('trip-a','owner-test')).url,image);
  assert.equal(await journal.loadPredeparturePhoto('trip-b','owner-test'),null);
  assert.equal(await journal.loadPredeparturePhoto('trip-a','another-user'),null);
  const linked = await journal.linkPredeparturePhotoToLive(saved,first.postId);
  assert.equal(linked.liveUpdateId,first.postId);
  assert.equal((await journal.savePredeparturePhotoDurably('trip-a',image,'owner-test')).liveUpdateId,first.postId);
  const edited = await journal.updatePredepartureCaption(linked, '  Ricordo di viaggio  ');
  assert.equal(edited.caption,'Ricordo di viaggio'); assert.equal(edited.id,linked.id);
  assert.equal(edited.url,linked.url); assert.equal(edited.liveUpdateId,first.postId);
  store.delete('hounigo_live_gallery');
  assert.equal((await journal.loadPredeparturePhoto('trip-a','owner-test')).caption,'Ricordo di viaggio');
  auth.currentUser.uid = 'other-user';
  await assert.rejects(() => journal.updatePredepartureCaption(edited,'no'), /Sessione/);
  auth.currentUser.uid = 'owner-test';
  const replaced = await journal.savePredeparturePhotoDurably('trip-a',image+'2','owner-test');
  assert.notEqual(replaced.id,saved.id); assert.equal(replaced.liveUpdateId,undefined);
  await assert.rejects(() => journal.linkPredeparturePhotoToLive(saved,'obsolete'), /cambiata/);
  console.log('PASS: concurrent and repeated photo publishing, tombstones, authorization, archive recovery and identity isolation');
})().catch(error => { console.error(error); process.exitCode=1; });
