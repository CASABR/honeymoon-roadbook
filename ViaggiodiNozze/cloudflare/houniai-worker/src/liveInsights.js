const QUARTER = 15 * 60_000;
const DAY = 24 * 3600_000;
const DAYS_SHOWN = 7;
const NAME_CONSENT_TTL = 60 * DAY;
const schemaReady = new WeakMap();
const purgeByDatabase = new WeakMap();

const tripPattern = /^[A-Za-z0-9_-]{1,128}$/;
const visitorPattern = /^[a-f0-9]{32}$/;
const fields = doc => doc?.fields || {};
const stringField = (doc, key) => fields(doc)[key]?.stringValue;

async function digest(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}

function localDayFormat(zone) {
  if (!zone || zone.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)) throw new Error('zone');
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
}

function localMidnight(date, center, format) {
  let lo = Math.floor((center - 2 * DAY) / QUARTER);
  let hi = Math.ceil((center + 2 * DAY) / QUARTER);
  while (lo < hi) {
    const m = Math.floor((lo + hi) / 2);
    if (format.format(m * QUARTER) < date) lo = m + 1;
    else hi = m;
  }
  return lo * QUARTER;
}

export function insightIntervals(now, zone) {
  const format = localDayFormat(zone);
  const localToday = format.format(now);
  const dateAnchor = Date.parse(localToday + 'T00:00:00Z');
  const edges = Array.from({length: DAYS_SHOWN + 1}, (_, i) => {
    const anchor = dateAnchor + (i - DAYS_SHOWN + 1) * DAY;
    const date = new Date(anchor).toISOString().slice(0, 10);
    return { date, at: localMidnight(date, anchor, format) };
  });
  return edges.slice(0, -1).map((e, i) => ({ date:e.date, from:e.at, to:edges[i + 1].at })).reverse();
}

function init(binding, db) {
  let pending = schemaReady.get(binding);
  if (!pending) {
    pending = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS live_insight_quarters (
        trip_id TEXT NOT NULL, quarter INTEGER NOT NULL, visitor_hash TEXT NOT NULL,
        openings INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (trip_id, quarter, visitor_hash)) WITHOUT ROWID`),
      db.prepare('CREATE INDEX IF NOT EXISTS live_insight_retention ON live_insight_quarters(quarter)'),
      db.prepare('CREATE TABLE IF NOT EXISTS live_insight_throttle (bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, n INTEGER NOT NULL) WITHOUT ROWID'),
      db.prepare('CREATE INDEX IF NOT EXISTS live_insight_throttle_retention ON live_insight_throttle(expires)'),
      db.prepare(`CREATE TABLE IF NOT EXISTS live_insight_name_choices (
        trip_id TEXT NOT NULL, consent_hash TEXT NOT NULL, name TEXT NOT NULL,
        granted_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (trip_id,consent_hash)) WITHOUT ROWID`),
      db.prepare('CREATE INDEX IF NOT EXISTS live_insight_name_expiry ON live_insight_name_choices(expires_at)'),
      db.prepare(`CREATE TABLE IF NOT EXISTS live_insight_named_openings (
        trip_id TEXT NOT NULL, quarter INTEGER NOT NULL, consent_hash TEXT NOT NULL,
        PRIMARY KEY (trip_id,quarter,consent_hash)) WITHOUT ROWID`),
      db.prepare('CREATE INDEX IF NOT EXISTS live_insight_named_retention ON live_insight_named_openings(quarter)'),
      db.prepare('CREATE INDEX IF NOT EXISTS live_insight_named_revoke ON live_insight_named_openings(trip_id,consent_hash)'),

    ]).catch(error => { schemaReady.delete(binding); throw error; });
    schemaReady.set(binding, pending);
  }
  return pending;
}

function take(db, bucket, expires, limit) {
  return db.prepare(`INSERT INTO live_insight_throttle(bucket,expires,n) VALUES(?1,?2,1)
    ON CONFLICT(bucket) DO UPDATE SET n=n+1 WHERE n<?3 RETURNING n`).bind(bucket, expires, limit).first();
}

async function cleanOldRows(binding, db, now) {
  if ((purgeByDatabase.get(binding) || 0) > now - 60 * 60_000) return;
  purgeByDatabase.set(binding, now);
  try {
    await db.batch([
      db.prepare(`DELETE FROM live_insight_quarters WHERE (trip_id,quarter,visitor_hash) IN
        (SELECT trip_id,quarter,visitor_hash FROM live_insight_quarters WHERE quarter<?1 LIMIT 5000)`).bind(now - 9 * DAY),
      db.prepare(`DELETE FROM live_insight_throttle WHERE bucket IN
        (SELECT bucket FROM live_insight_throttle WHERE expires<?1 LIMIT 5000)`).bind(now),
      db.prepare(`DELETE FROM live_insight_named_openings WHERE (trip_id,quarter,consent_hash) IN
        (SELECT trip_id,quarter,consent_hash FROM live_insight_named_openings WHERE quarter<?1 LIMIT 5000)`).bind(now - 9 * DAY),
      db.prepare(`DELETE FROM live_insight_name_choices WHERE (trip_id,consent_hash) IN
        (SELECT trip_id,consent_hash FROM live_insight_name_choices WHERE expires_at<?1 LIMIT 5000)`).bind(now),

    ]);
  } catch { purgeByDatabase.delete(binding); }
}

export async function handleLiveInsights(request, env, security, now = Date.now()) {
  const url = new URL(request.url);
  const segments = url.pathname.split('/');
  const tripId = segments[3];
  const action = segments[4];
  const headers = { 'Access-Control-Allow-Origin':env.ALLOWED_ORIGIN, 'Access-Control-Allow-Headers':'Content-Type, Authorization',
    'Access-Control-Allow-Methods':'POST, OPTIONS', 'Access-Control-Max-Age':'600', 'Cache-Control':'no-store', 'Vary':'Origin' };
  const error = status => Response.json({ error:'Statistiche LIVE non disponibili.' }, { status, headers });
  const empty = () => new Response(null, {status:204, headers});
  if (!env.ALLOWED_ORIGIN || request.headers.get('Origin') !== env.ALLOWED_ORIGIN) return error(403);
  if (segments.length !== 5 || !tripPattern.test(tripId) || !['summary','visit','name-consent'].includes(action)) return error(404);
  if (request.method === 'OPTIONS') return empty();
  if (request.method !== 'POST') return error(405);
  if (!env.RATE_LIMITS) return error(503);

  try {
    if (Number(request.headers.get('Content-Length') || 0) > 512) return error(400);
    const raw = await request.text();
    if (raw.length > 512) return error(400);
    let input;
    try { input = JSON.parse(raw); } catch { return error(400); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return error(400);

    const db = env.RATE_LIMITS.withSession('first-primary');
    const summary = action === 'summary';
    const preference = action === 'name-consent';
    const revoke = preference && input.enabled === false;
    const restricted = request.headers.get('DNT') === '1' || request.headers.get('Sec-GPC') === '1';
    let givenName;
    let consentHash;
    let intervals;
    if (summary) {
      if (Object.keys(input).length !== 1) return error(400);
      const match = /^Bearer ([\w.\-]{1,8192})$/.exec(request.headers.get('Authorization') || '');
      if (!match) return error(401);
      const token = match[1];
      try { intervals=insightIntervals(now, input.timeZone); } catch { return error(400); }
      const uid = await security.verifyFirebaseIdentity(token, env);
      if (!uid) return error(401);
      const trip = await security.getFirestoreDocument(`trips/${tripId}`, token, env);
      const owner = stringField(trip,'ownerUid') || stringField(trip,'ownerId');
      if (!owner || owner !== uid) return error(403);
    } else if (preference) {
      if (typeof input.enabled !== 'boolean' || typeof input.nameToken !== 'string' || !visitorPattern.test(input.nameToken)
        || Object.keys(input).some(k => !(revoke ? ['enabled','nameToken'] : ['enabled','nameToken','name']).includes(k))) return error(400);
      if (!revoke) {
        if (restricted) return error(403);
        if (typeof input.name !== 'string') return error(400);
        givenName = input.name.trim().replace(/\s+/g,' ');
        if (!givenName || givenName.length > 40 || /[<>\u0000-\u001f\u007f]/.test(givenName)) return error(400);
      }
      consentHash = await digest(JSON.stringify(['live-name-v1',tripId,input.nameToken]));
    } else {
      if (restricted) return empty();
      if (typeof input.browser !== 'string' || !visitorPattern.test(input.browser) ||
        Object.keys(input).some(k=>!['browser','nameToken'].includes(k))) return error(400);
      if (input.nameToken !== undefined) {
        if (typeof input.nameToken !== 'string' || !visitorPattern.test(input.nameToken)) return error(400);
        consentHash = await digest(JSON.stringify(['live-name-v1',tripId,input.nameToken]));
      }
    }
    await init(env.RATE_LIMITS, db);
    await cleanOldRows(env.RATE_LIMITS, db, now);
    if (summary) {
      const queries=intervals.map(day=>db.prepare(`SELECT COUNT(DISTINCT visitor_hash) AS visitors, COALESCE(SUM(openings),0) AS openings
        FROM live_insight_quarters WHERE trip_id=?1 AND quarter>=?2 AND quarter<?3`).bind(tripId,day.from,day.to));
      const namedQueries=intervals.map(day=>db.prepare(`SELECT DISTINCT c.name FROM live_insight_named_openings n
        JOIN live_insight_name_choices c ON c.trip_id=n.trip_id AND c.consent_hash=n.consent_hash
        WHERE n.trip_id=?1 AND n.quarter>=?2 AND n.quarter<?3 AND c.expires_at>?4 ORDER BY c.name LIMIT 100`)
        .bind(tripId,day.from,day.to,now));
      const rows=await db.batch([...queries,...namedQueries]);
      return Response.json({ days:intervals.map(({date},i)=>({date,visitors:Number(rows[i].results[0]?.visitors || 0),
        openings:Number(rows[i].results[0]?.openings || 0), names:rows[queries.length+i].results.map(row=>row.name)})) }, { headers });
    }
    if (revoke) {
      // Removing permission works even when the LIVE feed is no longer public.
      await db.batch([
        db.prepare('DELETE FROM live_insight_name_choices WHERE trip_id=?1 AND consent_hash=?2').bind(tripId,consentHash),
        db.prepare('DELETE FROM live_insight_named_openings WHERE trip_id=?1 AND consent_hash=?2').bind(tripId,consentHash),
      ]);
      return empty();
    }
    // Separate budget: traffic for Insights must not consume the upload/push limits.
    const utcDay = Math.floor(now / DAY);
    if (!await take(db,'visit-day:' + utcDay, (utcDay+2)*DAY, 2000)) return error(429);
    const minute = Math.floor(now / 60_000);
    // IP is used only for a short per-minute abuse cap, not in visit rows or reports.
    const ip = request.headers.get('CF-Connecting-IP') || '';
    // Truncate before hashing; the abuse bucket stores neither an address nor a visitor identity.
    const subnet = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) ? ip.split('.').slice(0,3).join('.')
      : ip.includes(':') ? ip.split(':').slice(0,3).join(':') : 'unknown';
    const shortIpHash = await digest(JSON.stringify([minute, subnet]));
    if (!await take(db,'m:' + shortIpHash, (minute+2)*60_000, 30) ||
        !await take(db,'global:' + minute, (minute+2)*60_000, 120)) return error(429);
    const serviceToken = await security.getServiceAccountToken(env);
    const feed = await security.getFirestoreDocument(`live_feeds/${tripId}`,serviceToken,env);
    if (!feed?.fields || fields(feed).deleted?.booleanValue === true || stringField(feed,'status')==='disabled') return error(404);
    if (preference) {
      const expiresAt = now + NAME_CONSENT_TTL;
      const result = await db.prepare(`INSERT INTO live_insight_name_choices(trip_id,consent_hash,name,granted_at,expires_at)
        VALUES(?1,?2,?3,?4,?5) ON CONFLICT(trip_id,consent_hash) DO UPDATE SET
          expires_at=MAX(live_insight_name_choices.expires_at, excluded.expires_at)
        WHERE live_insight_name_choices.name=excluded.name RETURNING expires_at`)
        .bind(tripId,consentHash,givenName,now,expiresAt).first();
      if (!result) return error(409);
      return Response.json({ expiresAt:Number(result.expires_at) }, { headers });
    }
    const visitor = await digest(JSON.stringify([tripId,input.browser]));
    const quarter = Math.floor(now / QUARTER) * QUARTER;
    await db.prepare(`INSERT INTO live_insight_quarters(trip_id,quarter,visitor_hash,openings) VALUES(?1,?2,?3,1)
      ON CONFLICT(trip_id,quarter,visitor_hash) DO UPDATE SET openings=openings+1`).bind(tripId,quarter,visitor).run();
    if (consentHash) {
      // No historical backfill: write only for an opening received with an active explicit choice.
      await db.prepare(`INSERT OR IGNORE INTO live_insight_named_openings(trip_id,quarter,consent_hash)
        SELECT ?1,?2,consent_hash FROM live_insight_name_choices
        WHERE trip_id=?1 AND consent_hash=?3 AND expires_at>?4`).bind(tripId,quarter,consentHash,now).run();
    }
    return empty();
  } catch (e) {
    return error(e?.status === 401 || e?.status === 403 ? e.status : 503);
  }
}
