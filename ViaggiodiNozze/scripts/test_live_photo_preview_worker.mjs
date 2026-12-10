import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { handleLivePhotoRequest } from '../cloudflare/houniai-worker/src/livePhotos.js';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
let full, preview;
try {
  const page = await browser.newPage();
  const pair = await page.evaluate(async () => {
    const create = async (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, 'navy'); gradient.addColorStop(1, 'gold');
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height);
      return Array.from(new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))).arrayBuffer()));
    };
    return [await create(1200, 800), await create(600, 400)];
  });
  [full, preview] = pair.map(bytes => Buffer.from(bytes));
} finally { await browser.close(); }

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../cloudflare/houniai-worker/migrations/0003_live_photos.sql', import.meta.url), 'utf8'));
const store = new Map(), posts = new Map();
const origin = 'https://editor.test', root = 'https://photo.test/v1/live-photos/qa-trip';
const project = 'qa-photo-project';
const token = 'header.' + Buffer.from(JSON.stringify({sub:'owner',aud:project,iss:'https://securetoken.google.com/'+project,firebase:{sign_in_provider:'google.com'}})).toString('base64url') + '.signature';
const env = {
  ALLOWED_ORIGIN: origin, FIREBASE_PROJECT_ID: project, LIVE_PHOTOS_ENABLED: 'true', LIVE_PHOTOS_FREE_PLAN_CONFIRMED: 'true',
  RATE_LIMITS: {
    withSession(mode) { assert.equal(mode, 'first-primary'); return this; },
    prepare(q) { return { bind: (...args) => ({
      first: async () => db.prepare(q).get(...args),
      run: async () => db.prepare(q).run(...args)
    }) }; }
  },
  LIVE_PHOTOS: {
    put: async (k,v) => { store.set(k, new Uint8Array(v)); },
    get: async k => store.get(k)?.slice().buffer ?? null,
    delete: async k => { store.delete(k); }
  }
};
const security = {
  verifyFirebaseIdentity: async supplied => supplied === token ? 'owner' : '',
  assertEditor: async uid => uid === 'owner',
  getFirestoreDocument: async path => posts.get(path)
};
const call = (url=root, method='GET', type, body, auth=true) =>
  handleLivePhotoRequest(new Request(url, { method,
    headers: { Origin: origin, ...(auth ? { Authorization: 'Bearer '+token } : {}), ...(type ? {'Content-Type': type} : {}) }, body
  }), env, security);
const pack = () => {
  const prefix = Buffer.alloc(4); prefix.writeUInt32BE(full.length);
  return Buffer.concat([prefix, full, preview]);
};
const activate = async (item, id) => {
  posts.set('live_feeds/qa-trip/updates/'+id, { fields: { publicSchemaVersion: {integerValue:'2'}, photoUrl: {stringValue:item.downloadUrl} } });
  assert.equal((await call(item.downloadUrl+'/publish?postId='+id, 'POST')).status, 200);
};
assert.equal((await call(root,'POST','application/octet-stream',pack(),false)).status, 401);
assert.equal((await call(root,'POST','application/octet-stream',Buffer.alloc(60))).status, 415);
const upload = await call(root,'POST','application/octet-stream',pack());
assert.equal(upload.status, 201);
const item = await upload.json(), compact = item.downloadUrl+'?preview=1';
assert.equal((await call(compact,'GET',undefined,undefined,false)).status, 404, 'Preview remains private until published');
assert.equal((await call(item.downloadUrl,'GET',undefined,undefined,false)).status, 404);
await activate(item,'post-one');
const image = async url => {
  const response = await call(url,'GET',undefined,undefined,false);
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.equal(response.headers.get('content-type'),'image/jpeg');
  return Buffer.from(await response.arrayBuffer());
};
const displayBytes = await image(compact), fullBytes = await image(item.downloadUrl);
assert.ok(displayBytes.length < fullBytes.length * .7);
assert.deepEqual(await image(compact+'&retry=2'), displayBytes);
assert.deepEqual(await image(item.downloadUrl), fullBytes);
const reserved = db.prepare('SELECT bytes FROM live_photo_objects WHERE id=?').get(item.photoId);
assert.equal(reserved.bytes, displayBytes.length + fullBytes.length);
const old = await (await call(root,'POST','image/jpeg',full)).json();
await activate(old,'post-two');
assert.deepEqual(await image(old.downloadUrl+'?preview=1'), await image(old.downloadUrl));
assert.equal((await call(item.downloadUrl,'DELETE')).status,200);
assert.ok(!store.has(item.path) && !store.has(item.path+':preview'));
assert.equal((await call(compact,'GET',undefined,undefined,false)).status,404);
db.close();
console.log(`PASS: guest sees ${displayBytes.length} B preview vs ${fullBytes.length} B full; legacy, authorization, publish and revoke unchanged`);
