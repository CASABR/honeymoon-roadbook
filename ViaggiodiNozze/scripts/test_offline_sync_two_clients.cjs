const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');

// Real storage, local queue, sync engine and IndexedDB in two contexts.
// The only replaced services are Firestore transport, authorization and push dispatch.

const entry = `
import { SyncService } from '/src/storage/syncService.ts';
import { storageService } from '/src/storage/storageService.ts';
import { idbGet, STORES } from '/src/storage/indexedDB.ts';
import { getPendingMutations, getConflictBackups } from '/src/storage/localMutationQueue.ts';
window.client = {
  start() { window.sync = new SyncService('qa-offline'); },
  create(id) { return storageService.saveActivity({ id, titolo: 'Nuova prova', time: '10:00' }); },
  edit(id, time) { return storageService.saveActivity({ id, time }, true); },
  read: id => idbGet(STORES.ATTIVITA, id),
  queue: () => getPendingMutations('qa-offline'),
  archive: () => getConflictBackups('qa-offline'),
};
`;
const firestore = `
const watchers = new Map();
const snapshot = data => ({ exists: () => data !== null, data: () => data, metadata: { fromCache: false, hasPendingWrites: false } });
export const doc = (_, ...parts) => parts.join('/');
export const collection = doc;
export const query = ref => ref;
export const where = () => null;
export const snapshotEqual = (a, b) => JSON.stringify(a.data()) === JSON.stringify(b.data());
export const getDoc = async ref => {
  const result = await window.cloud('get', ref);
  return result?.cached ? { ...snapshot(result.data), metadata: { fromCache: true } } : snapshot(result);
};
export const getDocFromServer = async ref => {
  const result = await window.cloud('get', ref);
  if (result?.cached) throw new Error('Remote unavailable');
  return snapshot(result);
};
export const getDocs = async ref => ({ docs: (await window.cloud('list', ref)).map(([id, data]) => ({ id, ...snapshot(data) })) });
export const setDoc = (ref, data) => window.cloud('commit', [[ref, data]], {});
export const deleteDoc = ref => setDoc(ref, null);
export const writeBatch = () => {
  const writes = [];
  return { set: (ref, data) => writes.push([ref, data]), commit: () => window.cloud('commit', writes, {}) };
};
export const runTransaction = async (_, fn) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const reads = {}, writes = [];
    await fn({
      get: async ref => {
        reads[ref] = await window.cloud('transactionGet', ref);
        return snapshot(reads[ref]);
      },
      set: (ref, data) => writes.push([ref, data]),
    });
    if (await window.cloud('commit', writes, reads)) return;
  }
  throw new Error('Simulated contention');
};
export const onSnapshot = (ref, fn) => {
  if (!watchers.has(ref)) watchers.set(ref, new Set());
  watchers.get(ref).add(fn);
  return () => watchers.get(ref)?.delete(fn);
};
window.cloudChanged = (ref, id, type, data) => {
  if (!navigator.onLine) return;
  for (const fn of watchers.get(ref) || []) {
    fn({ metadata: { fromCache: false, hasPendingWrites: false }, docChanges: () => [{ type, doc: { id, ...snapshot(data) } }] });
  }
};
`;

async function until(page, fn, arg) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (await page.evaluate(fn, arg)) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error('Timed out waiting for ' + fn + ' ' + JSON.stringify(arg));
}

(async () => {
  const { createServer } = await import('vite');
  const virtual = {
    'qa-entry': entry,
    'qa-firestore': firestore,
    'qa-firebase': "export const auth = { currentUser: { uid: window.name, isAnonymous: false } }; export const db = {};",
    'qa-role': "export const getAuthoritativeCloudRole = () => window.name; export const isCloudAuthorized = () => true; export const isTripAuthRevoked = () => false; export const assertCanMutate = () => {}; export const getAuthorizedLocalEditorRole = () => window.name;",
    'qa-push': "export const describeCollaborationFields = () => ['time']; export const recordPushSyncDiagnostic = () => {}; export const syncPushRemindersFromStorage = async () => {}; export const recordPushMutation = payload => window.cloud('notice', payload);",
  };
  const server = await createServer({
    root: require('node:path').resolve(__dirname, '..'),
    configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'offline-qa',
      enforce: 'pre',
      resolveId(source) {
        const name = ({
          'firebase/firestore': 'qa-firestore', '../firebase': 'qa-firebase',
          '../utils/useAuthIdentity': 'qa-role', '../services/pushNotificationService': 'qa-push',
          '/qa-entry': 'qa-entry',
        })[source];
        return name ? '\0' + name : null;
      },
      load(id) { return virtual[id.slice(1)] || null; },
      configureServer(s) {
        s.middlewares.use((req, res, next) => {
          if (req.url !== '/qa') return next();
          res.setHeader('content-type', 'text/html');
          res.end('<script type="module">import "/qa-entry";</script>');
        });
      }
    }]
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  const docs = new Map(), writes = [], notices = [], pages = {};
  const failures = new Map();
  let race = null;
  const col = 'trips/qa-offline/attivita';
  const ref = id => col + '/' + id;
  const checkedAt = Date.now() - 10_000;
  for (const id of ['normal', 'conflict', 'cached', 'race', 'clock', 'ack', 'twice']) {
    docs.set(ref(id), { id, titolo: 'Attività di prova', time: '10:00', orario: '10:00', orarioInizio: '10:00',
      orarioRitrovo: '10:00', createdAt: checkedAt, updatedAt: checkedAt, publicSchemaVersion: 2 });
  }
  try {
    await server.listen();
    const url = 'http://127.0.0.1:' + server.httpServer.address().port;
    const publish = (key, data) => {
      const i = key.lastIndexOf('/');
      for (const page of Object.values(pages)) {
        page.evaluate(args => window.cloudChanged?.(...args), [key.slice(0, i), key.slice(i + 1), 'modified', data]).catch(() => {});
      }
    };
    async function device(role) {
      const context = await browser.newContext(devices['iPhone 15']);
      await context.route('**/*', route => route.request().url().startsWith(url + '/') ? route.continue() : route.abort());
      await context.addInitScript(role => { window.name = role; localStorage.setItem('houni_trip_id', 'qa-offline'); localStorage.setItem('roadbook_trip_config', JSON.stringify({id:'qa-offline'})); }, role);
      await context.exposeBinding('cloud', async (_source, action, arg, checks) => {
        if (action === 'notice') { notices.push({ role, ...arg }); return; }
        if (action === 'get' || action === 'transactionGet') {
          if (action === 'get' && failures.has(role + arg)) return { cached: true, data: failures.get(role + arg) };
          return docs.get(arg) || null;
        }
        if (action === 'list') return [...docs].filter(([key]) => key.slice(0, key.lastIndexOf('/')) === arg)
          .map(([key, data]) => [key.slice(key.lastIndexOf('/') + 1), data]);
        if (action === 'commit') {
          if (race && race.role === role && arg.some(([key]) => key === race.key)) {
            const { key, data } = race;
            race = null;
            docs.set(key, data);
            writes.push({ role: 'owner', key, time: data.time });
            publish(key, data);
          }
          if (Object.entries(checks).some(([key, value]) => JSON.stringify(docs.get(key) || null) !== JSON.stringify(value))) return false;
          for (const [key, data] of arg) {
            docs.set(key, { ...docs.get(key), ...data });
            writes.push({ role, key, time: data.time });
            publish(key, docs.get(key));
          }
          if (role === 'copilota' && arg.some(([key]) => key === ref('ack')) && writes.filter(w => w.key === ref('ack')).length === 1) {
            throw new Error('Acknowledgement lost after commit');
          }
          return true;
        }
        throw new Error(action);
      });
      const page = await context.newPage();
      page.on('pageerror', err => console.error(err));
      pages[role] = page;
      await page.goto(url + '/qa');
      await page.waitForFunction(() => window.client);
      await page.evaluate(() => window.client.start());
      await until(page, async () => (await window.client.read('twice'))?.time === '10:00');
      return { context, page };
    }
    const owner = await device('owner'), co = await device('copilota');
    const edit = (client, id, time) => client.page.evaluate(([id, time]) => window.client.edit(id, time), [id, time]);
    const queueCount = (n) => until(co.page, async n => (await window.client.queue()).length === n, n);
    const received = (client, id, time) => until(client.page, async ([id, time]) => (await window.client.read(id))?.time === time, [id, time]);
    const count = (id, role) => writes.filter(w => w.key === ref(id) && w.role === role).length;
    const offline = () => co.context.setOffline(true);
    const online = () => co.context.setOffline(false);
    const tick = () => new Promise(resolve => setTimeout(resolve, 600));
    const retry = () => co.page.evaluate(() => window.dispatchEvent(new Event('focus')));

    await offline();
    await edit(co, 'normal', '11:00');
    await edit(co, 'conflict', '12:00');
    await queueCount(2);
    assert.equal(docs.get(ref('normal')).time, '10:00');
    await edit(owner, 'conflict', '13:00');
    await until(owner.page, async () => (await window.client.queue()).length === 0);
    await online();
    await received(owner, 'normal', '11:00');
    await received(co, 'conflict', '13:00');
    await queueCount(0);
    await retry();
    await tick();
    assert.equal(count('normal', 'copilota'), 1);
    assert.equal(notices.filter(x => x.role === 'copilota' && x.entityId === 'normal').length, 1);
    assert.equal(count('conflict', 'copilota'), 0);
    assert.ok(await co.page.evaluate(async () => (await window.client.archive()).some(x => x.dataId === 'conflict' && x.localData.time === '12:00')));
    console.log('PASS automatic reconnect, one delivery and push submission, stale edit archived');

    const old = docs.get(ref('cached'));
    await offline();
    await edit(co, 'cached', '11:00');
    await queueCount(1);
    await edit(owner, 'cached', '14:00');
    await until(owner.page, async () => (await window.client.queue()).length === 0);
    failures.set('copilota' + ref('cached'), old);
    try {
      await online();
      await tick();
      assert.equal(docs.get(ref('cached')).time, '14:00', 'Reconnection with a cached snapshot must not overwrite the owner');
      assert.equal(await co.page.evaluate(async () => (await window.client.queue()).length), 1);
    } finally { failures.clear(); }
    await retry();
    await received(co, 'cached', '14:00');
    await queueCount(0);
    console.log('PASS unavailable fresh cloud read keeps queued edit');

    await offline();
    await edit(co, 'race', '11:00');
    await queueCount(1);
    race = { role: 'copilota', key: ref('race'), data: { ...docs.get(ref('race')), time: '15:00', updatedAt: Date.now() + 100 } };
    await online();
    await tick();
    assert.equal(docs.get(ref('race')).time, '15:00', 'Remote change during replay must not be overwritten');
    assert.equal(count('race', 'copilota'), 0);
    await retry();
    await received(co, 'race', '15:00');
    await queueCount(0);
    console.log('PASS race between remote read and commit');

    await offline();
    await co.page.evaluate(() => Date.now = () => new Date().getTime() + 3600000);
    await edit(co, 'clock', '11:00');
    await edit(co, 'clock', '11:20');
    await edit(co, 'twice', '11:00');
    await edit(co, 'twice', '11:30');
    await queueCount(2);
    await edit(owner, 'clock', '16:00');
    await until(owner.page, async () => (await window.client.queue()).length === 0);
    await online();
    await received(co, 'clock', '16:00');
    await received(owner, 'twice', '11:30');
    await queueCount(0);
    assert.equal(count('clock', 'copilota'), 0);
    assert.equal(count('twice', 'copilota'), 1);
    console.log('PASS divergent offline edit with clock skew; multiple edits collapse to last version');

    await offline();
    await co.page.evaluate(() => window.client.create('new'));
    await edit(co, 'new', '11:30');
    await queueCount(1);
    // Reopen the browser page with the sync engine not yet started. The real IndexedDB queue must survive.
    await co.page.close();
    delete pages.copilota;
    await online();
    co.page = await co.context.newPage();
    pages.copilota = co.page;
    await co.page.goto(url + '/qa');
    await co.page.waitForFunction(() => window.client);
    await queueCount(1);
    await co.page.evaluate(() => window.client.start());
    await received(owner, 'new', '11:30');
    await queueCount(0);
    assert.equal(count('new', 'copilota'), 1);
    assert.equal(notices.filter(x => x.role === 'copilota' && x.entityId === 'new').length, 1);
    console.log('PASS new card persists through reload and is published once');

    await offline();
    await edit(co, 'ack', '17:00');
    await queueCount(1);
    await online();
    await received(owner, 'ack', '17:00');
    await tick();
    await retry();
    await queueCount(0);
    assert.equal(count('ack', 'copilota'), 1);
    console.log('PASS retry after lost acknowledgement does not repeat the cloud write');
  } finally { await browser.close(); await server.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
