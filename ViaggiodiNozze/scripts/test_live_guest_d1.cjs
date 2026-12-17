// End-to-end Worker handler against an isolated in-memory D1 (no production writes).
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');

async function main() {
  const root = path.resolve(__dirname, '..');
  const { handleLivePhotoRequest } = await import(pathToFileURL(path.join(root, 'cloudflare/houniai-worker/src/livePhotos.js')).href);
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE live_photo_requests(bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
  `);
  // Intentionally start without the guestbook schema: the Worker must initialize it via D1 binding.
  const database = {
    withSession() { return this; },
    prepare(sql) {
      return {
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() { return db.prepare(sql).get(...this.args) || null; },
        async all() { return { results: db.prepare(sql).all(...this.args) }; },
        async run() { return db.prepare(sql).run(...this.args); },
      };
    }
  };
  const feedStore = new Map([
    ['live_feeds/trip_test', { fields: { status: { stringValue: 'in_corso' }, deleted: { booleanValue: false } } }],
    ['live_feeds/trip_other', { fields: { status: { stringValue: 'in_corso' }, deleted: { booleanValue: false } } }]
  ]);
  const ownerToken = 'test.' + Buffer.from(JSON.stringify({
    sub: 'owner123',
    aud: 'test-project',
    iss: 'https://securetoken.google.com/test-project',
    firebase: { sign_in_provider: 'password' }
  })).toString('base64url') + '.fake-signature';
  const env = {
    FIREBASE_PROJECT_ID: 'test-project',
    ALLOWED_ORIGIN: 'https://casabr.github.io',
    RATE_LIMITS: database,
    LIVE_PHOTOS_ENABLED: 'true',
    LIVE_PHOTOS_FREE_PLAN_CONFIRMED: 'true',
    LIVE_PHOTOS: { get: async () => null },
  };
  const security = {
    getServiceAccountToken: async () => 'fake-access-token',
    getFirestoreDocument: async (p) => feedStore.get(p) || null,
    verifyFirebaseIdentity: async (token) => token === ownerToken ? 'owner123' : null,
    assertEditor: async (uid) => uid === 'owner123',
  };
  const base = 'https://hounigo-ai.nunzio114.workers.dev/v1/live-photos/';
  const origin = 'https://casabr.github.io';
  const call = (trip, endpoint, method = 'GET', body = undefined, headers = {}) => {
    const h = { Origin: origin, 'CF-Connecting-IP': '11.22.33.44', ...headers };
    if (body) h['Content-Type'] = 'application/json';
    return handleLivePhotoRequest(new Request(base + trip + '/' + endpoint, {
      method, headers: h, ...(body ? { body: JSON.stringify(body) } : {})
    }), env, security);
  };

  const opts = await call('trip_test','guest-messages','OPTIONS',undefined,
    { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' });
  assert.equal(opts.status,204);
  assert.equal(opts.headers.get('Access-Control-Allow-Origin'),origin);

  const guest1 = await call('trip_test', 'guest-messages', 'POST',
    { visitorId: 'guest_phone_01', authorName: 'Zia Maria', message: 'Buon viaggio!' });
  assert.equal(guest1.status, 201);
  const saved = await guest1.json();
  assert.match(saved.id, /^d1_[a-f0-9]{32}$/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM live_guest_messages').get().n, 1);

  // Separate browser without Firebase session: exact same persistent message.
  const view = await call('trip_test', 'guest-messages');
  assert.equal(view.status, 200);
  const viewData = await view.json();
  assert.equal(viewData.messages.length, 1);
  assert.equal(viewData.messages[0].message, 'Buon viaggio!');
  assert.equal(viewData.messages[0].authorName, 'Zia Maria');
  assert.equal(viewData.messages[0].visitorId, undefined, 'Never expose private visitor ID');
  const other = await call('trip_other', 'guest-messages');
  assert.deepEqual((await other.json()).messages, []);

  const wrongOrigin = await handleLivePhotoRequest(new Request(base + 'trip_test/guest-messages', {
    method: 'POST', headers: { Origin:'https://evil.invalid', 'CF-Connecting-IP':'22.22.22.22', 'Content-Type':'application/json' },
    body: JSON.stringify({ visitorId: 'guest_evil_1', authorName:'x', message:'y' })
  }),env,security);
  assert.equal(wrongOrigin.status,403);
  const invalid = await call('trip_test','guest-messages','POST',
    {visitorId:'guest_phone_02',authorName:'',message:'Hello'},
    {'CF-Connecting-IP':'33.33.33.33'});
  assert.equal(invalid.status,400);

  // Reactions on D1 messages are per visitor, trip-scoped and names stay editor-only.
  const react = (trip,type,visitorId='guest_phone_01') => call(trip,'reactions','POST',
    {updateId:saved.id,type,visitorId,authorName:'Zia Maria'});
  for (const authorName of [undefined, '', '   ', '<b></b>']) {
    const noName = await call('trip_test','reactions','POST',{updateId:saved.id,type:'❤️',visitorId:'guest_noname',authorName});
    assert.equal(noName.status,400);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM live_guest_message_reactions').get().n,0);
  assert.equal((await react('trip_other','❤️')).status,404);
  assert.deepEqual((await (await react('trip_test','❤️')).json()).reactionCounts,{'❤️':1});
  assert.deepEqual((await (await react('trip_test','❤️')).json()).reactionCounts,{'❤️':1});
  assert.deepEqual((await (await react('trip_test','😍')).json()).reactionCounts,{'😍':1});
  assert.deepEqual((await (await react('trip_test','❤️','guest_phone_02')).json()).reactionCounts,{'❤️':1,'😍':1});
  const reacted = (await (await call('trip_test','guest-messages')).json()).messages[0];
  assert.deepEqual(reacted.reactionCounts,{'❤️':1,'😍':1});
  assert.equal(reacted.visitorId,undefined);
  assert.equal((await call('trip_test','reaction-details','POST',{updateId:saved.id,type:'😍'})).status,401);
  const names = await call('trip_test','reaction-details','POST',{updateId:saved.id,type:'😍'},
    {Authorization:'Bearer '+ownerToken});
  assert.equal(names.status,200);
  assert.deepEqual((await names.json()).names,[{name:'Zia Maria',source:'declared'}]);

  // Historical same-browser names remain available when no name was attached to the reaction.
  db.prepare("UPDATE live_guest_message_reactions SET author_name='' WHERE trip_id=? AND message_id=? AND visitor_id=?").run('trip_test',saved.id,'guest_phone_01');
  const recovered = await call('trip_test','reaction-details','POST',{updateId:saved.id,type:'😍'},{Authorization:'Bearer '+ownerToken});
  assert.equal(recovered.status,200);
  assert.deepEqual((await recovered.json()).names,[{name:'Zia Maria',source:'same_browser'}]);
  // Legacy Firestore messages support organizer actions without being copied or made editable by guests.
  feedStore.set('live_feeds/trip_test/guest_messages/legacy_msg', {fields:{
    message:{stringValue:'Saluto originale'},authorName:{stringValue:'Amico'},hidden:{booleanValue:false},deleted:{booleanValue:false}
  }});
  const authHeaders = {Authorization:'Bearer '+ownerToken,'CF-Connecting-IP':'22.33.44.55'};
  const legacy = {updateId:'legacy_msg',type:'❤️',target:'message',visitorId:'phone_owner',authorName:'Organizzatore test'};
  assert.equal((await call('trip_test','reactions','POST',legacy)).status,403);
  assert.equal((await call('trip_other','reactions','POST',legacy,authHeaders)).status,400);
  assert.deepEqual((await (await call('trip_test','reactions','POST',legacy,authHeaders)).json()).reactionCounts,{'❤️':1});
  assert.deepEqual((await (await call('trip_test','reactions','POST',legacy,authHeaders)).json()).reactionCounts,{'❤️':1});
  assert.deepEqual((await (await call('trip_test','guest-messages?includeHidden=1','GET',undefined,authHeaders)).json()).legacyReactionCounts,{legacy_msg:{'❤️':1}});
  assert.equal((await (await call('trip_test','guest-messages')).json()).legacyReactionCounts,undefined);
  assert.equal((await call('trip_test','reaction-details','POST',legacy)).status,401);
  assert.deepEqual((await (await call('trip_test','reaction-details','POST',legacy,authHeaders)).json()).names,[{name:'Organizzatore test',source:'declared'}]);
  feedStore.get('live_feeds/trip_test/guest_messages/legacy_msg').fields.hidden.booleanValue = true;
  assert.equal((await call('trip_test','reaction-details','POST',legacy,authHeaders)).status,400);
  assert.equal((await call('trip_test','reactions','POST',legacy,authHeaders)).status,400);

  const privateUnauth = await call('trip_test','guest-messages?includeHidden=1');
  assert.equal(privateUnauth.status,401);
  const moderateUnauth = await call('trip_test','guest-messages/moderate','POST',
    {messageId:saved.id,action:'hide'});
  assert.equal(moderateUnauth.status,401);
  const hide = await call('trip_test','guest-messages/moderate','POST',
    {messageId:saved.id,action:'hide'}, { Authorization: 'Bearer ' + ownerToken });
  assert.equal(hide.status,200);
  assert.equal((await react('trip_test','❤️')).status,404);
  assert.deepEqual((await (await call('trip_test','guest-messages')).json()).messages, []);
  const hidden = await call('trip_test','guest-messages?includeHidden=1','GET',undefined,
    {Authorization:'Bearer ' + ownerToken});
  assert.equal(hidden.status,200);
  assert.equal((await hidden.json()).messages[0].hidden,true);
  const unhide = await call('trip_test','guest-messages/moderate','POST',
    {messageId:saved.id,action:'unhide'}, { Authorization: 'Bearer ' + ownerToken });
  assert.equal(unhide.status,200);
  assert.equal((await (await call('trip_test','guest-messages')).json()).messages.length,1);
  const remove = await call('trip_test','guest-messages/moderate','POST',
    {messageId:saved.id,action:'delete'}, { Authorization: 'Bearer ' + ownerToken });
  assert.equal(remove.status,200);
  assert.deepEqual((await (await call('trip_test','guest-messages')).json()).messages,[]);
  await call('trip_test','guest-messages/moderate','POST',
    {messageId:saved.id,action:'unhide'}, { Authorization: 'Bearer ' + ownerToken });
  assert.deepEqual((await (await call('trip_test','guest-messages')).json()).messages,[],
    'Deleting a message must be irreversible even if unhidden later');

  // Read the same public routes an anonymous guest uses, against 55 visible items.
  const guestInsert = db.prepare('INSERT INTO live_guest_messages (id,trip_id,visitor_id,author_name,message,created_at,ip_hash) VALUES (?,?,?,?,?,?,?)');
  for (let i=1;i<=55;i++) guestInsert.run('d1_'+i.toString(16).padStart(32,'0'),'trip_test','fixture','Ospite test','Messaggio '+i,i,'synthetic');
  const mg = await (await call('trip_test','guest-messages')).json();
  const olderMg = await (await call('trip_test','guest-messages?before='+mg.messages.at(-1).createdAt+'&beforeId='+mg.messages.at(-1).id)).json();
  assert.equal(mg.messages.length,50);
  assert.equal(mg.messages.at(-1).createdAt,6);
  assert.equal(mg.hasMore,true);
  assert.equal(olderMg.hasMore,false);
  assert.deepEqual(olderMg.messages.map(x=>x.createdAt),[5,4,3,2,1]);
  assert.equal(new Set([...mg.messages,...olderMg.messages].map(x=>x.id)).size,55);
  const oldId=olderMg.messages[0].id;
  assert.equal((await call('trip_test','guest-messages/moderate','POST',{messageId:oldId,action:'hide'},authHeaders)).status,200);
  const moderated = await (await call('trip_test','guest-messages?before='+mg.messages.at(-1).createdAt+'&beforeId='+mg.messages.at(-1).id)).json();
  assert.ok(!moderated.messages.some(x=>x.id===oldId));
  assert.equal((await call('trip_test','guest-messages?before=6')).status,400);

  feedStore.set('live_feeds/trip_test/updates/synth_photo',{fields:{
    publicSchemaVersion:{integerValue:'2'},photoUrl:{stringValue:'https://example.invalid/photo.jpg'}
  }});
  const initialComments = await call('trip_test','comments?postId=synth_photo');
  assert.equal(initialComments.status,200);
  const photoInsert = db.prepare('INSERT INTO live_photo_comments (id,trip_id,post_id,author_name,text,created_at) VALUES (?,?,?,?,?,?)');
  for (let i=1;i<=55;i++) photoInsert.run('d1pc_'+i.toString(16).padStart(32,'0'),'trip_test','synth_photo','Ospite test','Commento '+i,i);
  const comments = await (await call('trip_test','comments?postId=synth_photo')).json();
  const olderComments = await (await call('trip_test','comments?postId=synth_photo&before='+comments.comments.at(-1).createdAt+'&beforeId='+comments.comments.at(-1).id)).json();
  assert.equal(comments.comments.length,50);
  assert.equal(comments.comments.at(-1).createdAt,6);
  assert.equal(comments.hasMore,true);
  assert.equal(olderComments.hasMore,false);
  assert.deepEqual(olderComments.comments.map(x=>x.createdAt),[5,4,3,2,1]);
  assert.equal(new Set([...comments.comments,...olderComments.comments].map(x=>x.id)).size,55);
  db.prepare('UPDATE live_photo_comments SET created_at=100 WHERE post_id=?').run('synth_photo');
  const sameTimeHead=(await (await call('trip_test','comments?postId=synth_photo')).json()).comments;
  const sameTimeTail=(await (await call('trip_test','comments?postId=synth_photo&before=100&beforeId='+sameTimeHead.at(-1).id)).json()).comments;
  assert.equal(new Set([...sameTimeHead,...sameTimeTail].map(x=>x.id)).size,55,'Tie-breaker must not drop comments with equal timestamps');
  db.prepare('UPDATE live_photo_comments SET deleted=1 WHERE id=?').run(sameTimeTail[0].id);
  const filtered=(await (await call('trip_test','comments?postId=synth_photo&before=100&beforeId='+sameTimeHead.at(-1).id)).json()).comments;
  assert.equal(filtered.length,4,'Deleted archive rows stay hidden');
  console.log('PASS older pages for guest messages and photo comments, stable ties and moderation.');
  db.prepare('DELETE FROM live_guest_messages WHERE ip_hash=?').run('synthetic');
  // The public feed must be active to accept a new guest message.
  feedStore.set('live_feeds/trip_test', { fields: { status: { stringValue: 'disabled' } } });
  const inactive = await call('trip_test','guest-messages','POST',
    { visitorId:'guest_phone_03',authorName:'Luca', message:'Hi' }, {'CF-Connecting-IP':'44.44.44.44'});
  assert.equal(inactive.status,404);
  console.log('LIVE GUEST D1: PASS — guest without login, persistence, second viewer, privacy, limits, moderation, STOP feed, no production changes');
}
main().catch(e => { console.error(e); process.exit(1); });
