const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const storage = new Map();
const localStorage = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) };
function load(relative, deps = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  vm.runInNewContext(code, {
    exports, localStorage, window: { dispatchEvent() {} }, CustomEvent: class {}, console,
    require: key => deps[key] || {}
  });
  return exports;
}

(async () => {
  const tripId = 'only-local-synthetic';
  const uid = 'copilot-test';
  const photo = 'fixture-photo';
  const snap = (data, hasPendingWrites = false) => ({ metadata: { hasPendingWrites }, data: () => data });
  let mode = 'transient';
  let cachedReads = 0;
  let realReads = [];
  const { verifyLiveDraftPublisher } = load('src/services/liveService.ts', {
    '../firebase': { db: {} },
    'firebase/firestore': {
      doc: (_, ...parts) => parts.join('/'),
      getDoc: async () => { cachedReads++; return snap({ role: 'copilota' }); },
      getDocFromServer: async ref => {
        realReads.push(ref);
        if (!ref.includes('/members/')) return snap({ ownerUid: 'owner-test' });
        if (mode === 'transient') throw new Error('RPC unavailable');
        if (mode === 'denied') return snap({ role: 'viewer' });
        if (mode === 'optimistic') return snap({ role: 'copilota' }, true);
        return snap({ role: 'copilota' });
      },
    },
  });
  const { enqueueLiveOfflineItem, loadLiveOfflineQueue, flushLiveOfflineQueue, removeLiveOfflineItem } = load('src/utils/liveOfflineQueue.ts');
  for (const [id, kind] of [['pending-diary', 'diary_message'], ['pending-reply', 'guest_message'], ['pending-photo', 'photo_comment']]) {
    enqueueLiveOfflineItem({
      id, tripId, uid, kind, authorName: 'Editor test', text: 'Da non perdere: ' + id, photoId: photo,
      replyTo: { id: 'public-parent', authorName: 'Ospite', preview: 'ciao' },
    });
  }
  enqueueLiveOfflineItem({ id: 'other-uid', tripId, uid: 'other-test', kind: 'diary_message', authorName: 'Other', text: 'Other draft' });
  enqueueLiveOfflineItem({ id: 'other-trip', tripId: 'trip-other', uid, kind: 'diary_message', authorName: 'Same user', text: 'Other trip' });
  const original = JSON.stringify(loadLiveOfflineQueue());
  const sent = [];
  let active = true;
  const flush = sendItem => flushLiveOfflineQueue({ tripId, currentUid: uid, isOnline: true,
    verifyPermission: verifyLiveDraftPublisher, maySend: () => active, sendItem: sendItem || (async item => { sent.push(item.id); })
  });

  // Drop only the member RPC, after the trip read succeeded. No cached permissions and no destructive false result.
  assert.equal(await flush(), 0);
  assert.deepEqual(realReads, ['trips/' + tripId, 'trips/' + tripId + '/members/' + uid]);
  assert.equal(JSON.stringify(loadLiveOfflineQueue()), original);
  for (const blocked of ['denied', 'optimistic']) {
    mode = blocked;
    assert.equal(await flush(), 0);
    assert.equal(JSON.stringify(loadLiveOfflineQueue()), original);
  }
  assert.equal(cachedReads, 0);
  assert.deepEqual(sent, []);

  // A role/identity switch during server verification or after the first network send stops the remaining batch.
  const interrupted = await flushLiveOfflineQueue({ tripId, currentUid: uid, isOnline: true, maySend: () => active,
    verifyPermission: async () => { active = false; return true; }, sendItem: async item => { sent.push(item.id); }
  });
  assert.equal(interrupted, 0);
  assert.equal(JSON.stringify(loadLiveOfflineQueue()), original);
  active = true;
  mode = 'verified';
  const retries = [];
  assert.equal(await flush(async item => { retries.push(item.id); throw new Error('ack lost'); }), 0);
  assert.equal(JSON.stringify(loadLiveOfflineQueue()), original);
  assert.equal(await flush(async item => { retries.push(item.id); active = false; }), 1);
  assert.deepEqual(retries, ['pending-diary', 'pending-diary'], 'Use the same mutation ID when server acknowledgement is unclear');
  active = true;
  assert.equal(await flush(), 2);
  assert.deepEqual(sent, ['pending-reply', 'pending-photo']);
  assert.deepEqual(Array.from(loadLiveOfflineQueue(), item => item.id), ['other-uid', 'other-trip']);
  removeLiveOfflineItem('other-uid', { tripId, uid });
  assert.deepEqual(Array.from(loadLiveOfflineQueue(), item => item.id), ['other-uid', 'other-trip']);
  // Exercise actual text service replay paths with stopped acknowledgements and server-side edits.
  const posts = new Map([
    ['trips/' + tripId, { ownerUid: uid, title: 'Viaggio di prova' }],
  ]);
  let loseAck = false;
  const auth = { currentUser: { uid, isAnonymous: false } };
  const doc = (...keys) => ({ path: keys.slice(1).join('/'), id: keys.at(-1) });
  const docSnap = ref => ({ ...snap(posts.get(ref.path)), exists: () => posts.has(ref.path) });
  const { liveService } = load('src/services/liveService.ts', {
    '../firebase': { db: {}, auth },
    '../utils/liveSharedCards': load('src/utils/liveSharedCards.ts'),
    'firebase/firestore': {
      doc,
      getDoc: async ref => docSnap(ref),
      getDocFromServer: async ref => docSnap(ref),
      runTransaction: async (_, action) => {
        const writes = [];
        const result = await action({
          get: async ref => docSnap(ref),
          set: (ref, data, options) => writes.push([ref.path, data, options]),
        });
        for (const [k, data, options] of writes) posts.set(k, { ...(options?.merge ? posts.get(k) : null), ...data });
        if (loseAck && writes.length) {
          loseAck = false;
          throw new Error('test: acknowledgement lost after write');
        }
        return result;
      },
      setDoc: async () => { throw new Error('test: queued writes must be transactional'); },
    },
  });
  const feed = 'live_feeds/' + tripId;
  const update = feed + '/updates/diary-id';
  loseAck = true;
  await assert.rejects(() => liveService.publishToLive(tripId, { title: 'Tappa', text: 'Prima versione' }, {}, 'diary-id'), /acknowledgement lost/);
  const old = { ...posts.get(update), reactionCounts: { '❤️': 4 }, deleted: true };
  posts.set(update, old);
  const header = posts.get(feed);
  assert.equal(await liveService.publishToLive(tripId, { title: 'Tappa', text: 'Prima versione' }, {}, 'diary-id'), 'diary-id');
  assert.equal(posts.get(update), old, 'Neither reactions nor marked deletion are reset by a replay');
  assert.equal(posts.get(feed), header, 'An already-published draft must not move the feed');

  const message = feed + '/guest_messages/message-id';
  const comment = feed + '/updates/photo-id/comments/comment-id';
  for (const [key, publish] of [
    [message, () => liveService.sendGuestMessage(tripId, 'Test', 'Messaggio', null, 'message-id')],
    [comment, () => liveService.addPhotoComment(tripId, 'photo-id', 'Test', 'Commento', null, 'comment-id')],
  ]) {
    loseAck = true;
    await assert.rejects(publish, /acknowledgement lost/);
    const moderated = { ...posts.get(key), hidden: true, deleted: true };
    posts.set(key, moderated);
    await publish();
    assert.equal(posts.get(key), moderated, 'A lost acknowledgement cannot resurrect moderated content');
  }
  console.log('PASS transactional replay preserves timestamps, reactions and moderator changes');
  console.log('PASS Copilota reconnect RPC failure, denial, cached/optimistic permission rejection, identity switch and idempotent retry');
})().catch(err => { console.error(err); process.exitCode = 1; });
