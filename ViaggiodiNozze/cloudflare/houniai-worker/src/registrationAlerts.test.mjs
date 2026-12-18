import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handlePushRequest, isNewRegistration, queueNewRegistration } from './push.js';

const now = Date.now();
const signup = {
  localId: 'new-google-account', createdAt: String(now - 1000), lastLoginAt: String(now - 999),
  emailVerified: true, providerUserInfo: [{ providerId: 'google.com' }],
};
test('only a fresh verified Google account qualifies', () => {
  assert.equal(isNewRegistration(signup, now), true);
  for (const rejected of [
    null, { ...signup, providerUserInfo: [] }, { ...signup, emailVerified: false },
    { ...signup, createdAt: String(now - 20 * 60_000) },
    { ...signup, createdAt: String(now - 120_000) },
    { ...signup, lastLoginAt: undefined }, { ...signup, createdAt: String(now + 1000) },
  ]) assert.equal(isNewRegistration(rejected, now), false);
});

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0002_push_notifications.sql', import.meta.url), 'utf8'));
  const R = {
    prepare(sql) {
      return { bind(...args) {
        const statement = sqlite.prepare(sql);
        // D1 binds numbered placeholders positionally; node:sqlite treats them as named.
        const params = Object.fromEntries(args.map((a, i) => [`?${i + 1}`, a]));
        return { async run() { return statement.run(params); }, async first() { return statement.get(params); } };
      } };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { for (const s of statements) await s.run(); sqlite.exec('COMMIT'); }
      catch (err) { sqlite.exec('ROLLBACK'); throw err; }
    },
  };
  return { sqlite, env: { RATE_LIMITS: R, SYSTEM_ADMIN_UIDS: 'admin' } };
}

test('existing D1 schema: opt-in belongs to an admin device, later signups enqueue once', async () => {
  const { sqlite, env } = fixture();
  const id = 'a'.repeat(48);
  const other = 'b'.repeat(48);
  const path = '/v1/push/admin-registration-alert';
  for (const [sub, uid] of [[id, 'admin'], [other, 'other']]) {
    sqlite.prepare("INSERT INTO push_subscriptions VALUES (?, 'test', ?, 'device', ?, '{}', '{}', 1, 0)")
      .run(sub, uid, sub);
  }
  await assert.rejects(handlePushRequest(path, 'admin', 'test', { subscriberId: other, enabled: true }, env), /NOT_FOUND/);
  assert.deepEqual(await handlePushRequest(path, 'admin', 'test', { subscriberId: id }, env), { enabled: false });
  assert.deepEqual(await handlePushRequest(path, 'admin', 'test', { subscriberId: id, enabled: true }, env), { enabled: true });
  const activation = Date.now();
  const recent = { ...signup, createdAt: String(activation + 1), lastLoginAt: String(activation + 2) };
  await queueNewRegistration(recent, env, activation + 3);
  sqlite.exec('DELETE FROM push_jobs'); // Worker consumed the first delivery.
  await queueNewRegistration(recent, env, activation + 5);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM push_jobs').get().n, 0);
  await queueNewRegistration({ ...recent, localId: 'another-real-new-user' }, env, activation + 6);
  assert.equal(sqlite.prepare('SELECT subscriber_id FROM push_jobs').get().subscriber_id, id);
  assert.equal(sqlite.prepare('SELECT kind FROM push_jobs').get().kind, 'new_registration');
  assert.deepEqual(await handlePushRequest(path, 'admin', 'test', { subscriberId: id, enabled: false }, env), { enabled: false });
  await queueNewRegistration({ ...recent, localId: 'signup-after-opt-out' }, env, activation + 7);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM push_jobs').get().n, 1);
});
