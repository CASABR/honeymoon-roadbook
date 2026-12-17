import { hashIdentity, readFirestoreFields, validateTripId } from './core.js';

export const PHOTO_MAX_BYTES = 512000;
const PHOTO_PREVIEW_MAX_BYTES = 61440;
export const PHOTO_TOTAL_LIMIT = 400; // Lifetime reservations, including failed/deleted uploads: <= 205 MB.
export const PHOTO_DAY_LIMIT = 80;
export const PHOTO_UID_DAY_LIMIT = 20;
export const PHOTO_UID_MINUTE_LIMIT = 3;
const ID = /^[a-f0-9]{48}$/;
const error = (status, message) => Object.assign(new Error(message), { status });

const INTERACTION_PAGE_SIZE = 50;
function interactionBefore(url) {
  const stamp = url.searchParams.get('before'), id = url.searchParams.get('beforeId');
  if (stamp === null && id === null) return null;
  if (!stamp || !/^\d{1,15}$/.test(stamp) || !id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw error(400, 'Pagina non valida.');
  }
  return [Number(stamp), id];
}

function configuredServiceAccountMatchesExpected(env) {
  // Compare identities server-side; never return/log the secret, email or key.
  let email = String(env?.FIREBASE_SERVICE_ACCOUNT_EMAIL || '').trim().replace(/^["']|["']$/g, '');
  const raw = String(env?.FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  if (!email && raw.startsWith('{')) {
    try { email = String(JSON.parse(raw)?.client_email || '').trim(); } catch {}
  }
  return email === 'hounigo-push-reader@app-viaggio-di-nozze.iam.gserviceaccount.com';
}

function classifyFirestoreDenial(body) {
  const details = Array.isArray(body?.error?.details) ? body.error.details : [];
  const info = details.find(item => item && typeof item === 'object'
    && String(item['@type'] || '').endsWith('/google.rpc.ErrorInfo')) || {};
  const rawReason = String(info.reason || '');
  // Google ErrorInfo.reason is an enum; never echo arbitrary error messages or paths.
  const reason = /^[A-Z][A-Z0-9_]{2,63}$/.test(rawReason) ? rawReason : 'NO_ERROR_INFO';
  const rawPermission = String(info.metadata?.permission || '');
  const permission = /^datastore\.(?:entities|databases)\.[a-zA-Z]{2,40}$/.test(rawPermission)
    ? rawPermission : 'NOT_SPECIFIED';
  const message = String(body?.error?.message || '');
  let hint = 'GENERIC_DENIAL';
  if (/serviceusage\.services\.use|quota project|consumer project/i.test(message)) hint = 'PROJECT_USAGE';
  else if (/service (?:is )?disabled|api .*not enabled|has not been used/i.test(message)) hint = 'API_DISABLED';
  else if (/vpc.service.controls|service perimeter|organization policy/i.test(message)) hint = 'SECURITY_PERIMETER';
  else if (/datastore\.entities\.(?:create|update)|permission .*denied/i.test(message)) hint = 'ENTITY_PERMISSION';
  else if (/missing or insufficient permissions|caller does not have permission/i.test(message)) hint = 'ACCESS_DENIED';
  return { reason, permission, hint };
}

async function throwFirestoreWriteError(response, endpoint, env) {
  const body = await response.json().catch(() => ({}));
  const code = String(body?.error?.status || body?.error?.code || 'UNKNOWN')
    .replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48);
  const identityMatches = configuredServiceAccountMatchesExpected(env);
  const denied = response.status === 403 ? classifyFirestoreDenial(body) : null;
  // Only whitelisted diagnostic tokens: never log content, emails, identifiers, keys or paths.
  console.error('HOUNIGO_LIVE_FIRESTORE_WRITE_FAILED', {
    endpoint, httpStatus: response.status, code,
    ...(denied ? { identityMatches, ...denied } : {})
  });
  if (response.status === 403) {
    if (!identityMatches) throw error(503, 'LIVE-ID: identità Cloudflare differente da quella autorizzata.');
    throw error(503, `LIVE-IAM: ${denied.reason} / ${denied.permission} / ${denied.hint}. Comunica solo questi codici agli organizzatori.`);
  }
  throw error(503, 'Salvataggio LIVE non riuscito. Riprova tra poco.');
}

// Bootstrap only the new public guestbook table through the existing D1 Worker binding.
// This avoids requiring a broader GitHub Cloudflare API token with D1 admin privileges.
// No table is dropped or altered; one shared promise serializes initialisation per isolate.
let guestSchemaInitPromise = null;
async function ensureGuestSchema(database) {
  if (!guestSchemaInitPromise) {
    guestSchemaInitPromise = (async () => {
      await database.prepare(`CREATE TABLE IF NOT EXISTS live_guest_messages (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        ip_hash TEXT NOT NULL,
        reply_to_id TEXT,
        reply_to_author TEXT,
        reply_to_preview TEXT
      )`).run();
      await ensureReplyColumns(database, 'live_guest_messages');
      await database.prepare(`CREATE TABLE IF NOT EXISTS live_guest_message_reactions (
        trip_id TEXT NOT NULL, message_id TEXT NOT NULL, visitor_id TEXT NOT NULL,
        type TEXT NOT NULL, author_name TEXT NOT NULL,
        PRIMARY KEY(trip_id,message_id,visitor_id)
      )`).run();
      await database.prepare(
        'CREATE INDEX IF NOT EXISTS idx_live_guest_messages_trip_created ON live_guest_messages(trip_id, created_at DESC)'
      ).run();
    })().catch(error => {
      guestSchemaInitPromise = null;
      throw error;
    });
  }
  await guestSchemaInitPromise;
}

async function ensureReplyColumns(database, tableName) {
  const info = await database.prepare(`PRAGMA table_info(${tableName})`).all();
  const cols = new Set((info.results || []).map(c => c.name));
  for (const col of ['reply_to_id', 'reply_to_author', 'reply_to_preview']) {
    if (!cols.has(col)) {
      await database.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${col} TEXT`).run();
    }
  }
}

// Photo comments use their own D1 table; legacy Firestore comments remain readable.
let photoCommentSchemaInitPromise = null;
async function ensurePhotoCommentSchema(database) {
  if (!photoCommentSchemaInitPromise) {
    photoCommentSchemaInitPromise = (async () => {
      await database.prepare(`CREATE TABLE IF NOT EXISTS live_photo_comments (
        id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, post_id TEXT NOT NULL,
        author_name TEXT NOT NULL, text TEXT NOT NULL,
        created_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
        reply_to_id TEXT, reply_to_author TEXT, reply_to_preview TEXT
      )`).run();
      await ensureReplyColumns(database, 'live_photo_comments');
      await database.prepare('CREATE INDEX IF NOT EXISTS idx_live_photo_comments_post ON live_photo_comments(trip_id, post_id, deleted, created_at)').run();
    })().catch(err => { photoCommentSchemaInitPromise = null; throw err; });
  }
  await photoCommentSchemaInitPromise;
}

function cleanReplyText(value, maxLen) {
  return String(value || '').replace(/<[^>]*>/g, '').trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

async function resolveGuestMessageReply(database, security, env, tripId, rawReplyToId, saToken) {
  if (!rawReplyToId) return null;
  const replyToId = String(rawReplyToId).trim();
  if (/^d1_[a-f0-9]{32}$/.test(replyToId)) {
    const row = await database.prepare(
      'SELECT id, author_name AS authorName, message, hidden, deleted FROM live_guest_messages WHERE id=?1 AND trip_id=?2'
    ).bind(replyToId, tripId).first();
    if (!row || Number(row.deleted) === 1 || Number(row.hidden) === 1) {
      throw error(400, 'Messaggio originale non trovato o non più disponibile.');
    }
    return {
      replyToId: row.id,
      replyToAuthor: cleanReplyText(row.authorName || 'Ospite', 40),
      replyToPreview: cleanReplyText(row.message, 100),
    };
  }
  const safeId = validateTripId(replyToId);
  if (!safeId) throw error(400, 'Riferimento risposta non valido.');
  const doc = await security.getFirestoreDocument(
    `live_feeds/${encodeURIComponent(tripId)}/guest_messages/${encodeURIComponent(safeId)}`,
    saToken,
    env
  ).catch(() => null);
  const data = readFirestoreFields(doc?.fields || {});
  if (!doc?.fields || data.deleted === true || data.hidden === true || typeof data.message !== 'string') {
    throw error(400, 'Messaggio originale non trovato o non più disponibile.');
  }
  return {
    replyToId: safeId,
    replyToAuthor: cleanReplyText(data.authorName || 'Ospite', 40),
    replyToPreview: cleanReplyText(data.message, 100),
  };
}

async function resolvePhotoCommentReply(database, security, env, tripId, postId, rawReplyToId) {
  if (!rawReplyToId) return null;
  const replyToId = String(rawReplyToId).trim();
  if (/^d1pc_[a-f0-9]{32}$/.test(replyToId)) {
    const row = await database.prepare(
      'SELECT id, author_name AS authorName, text, deleted FROM live_photo_comments WHERE id=?1 AND trip_id=?2 AND post_id=?3'
    ).bind(replyToId, tripId, postId).first();
    if (!row || Number(row.deleted) === 1) {
      throw error(400, 'Commento originale non trovato o non più disponibile.');
    }
    return {
      replyToId: row.id,
      replyToAuthor: cleanReplyText(row.authorName || 'Ospite', 40),
      replyToPreview: cleanReplyText(row.text, 100),
    };
  }
  const safeId = validateTripId(replyToId);
  if (!safeId) throw error(400, 'Riferimento risposta non valido.');
  const saToken = await security.getServiceAccountToken(env);
  const doc = await security.getFirestoreDocument(
    `live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(postId)}/comments/${encodeURIComponent(safeId)}`,
    saToken,
    env
  ).catch(() => null);
  const data = readFirestoreFields(doc?.fields || {});
  if (!doc?.fields || data.deleted === true || typeof data.text !== 'string') {
    throw error(400, 'Commento originale non trovato o non più disponibile.');
  }
  return {
    replyToId: safeId,
    replyToAuthor: cleanReplyText(data.authorName || 'Ospite', 40),
    replyToPreview: cleanReplyText(data.text, 100),
  };
}

async function requirePublicPhoto(security, env, tripId, postId) {
  if (!postId) throw error(400, 'Foto non valida.');
  const token = await security.getServiceAccountToken(env);
  const feed = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, token, env);
  const feedData = readFirestoreFields(feed?.fields || {});
  if (!feed?.fields || feedData.deleted === true || feedData.status === 'disabled') throw error(404, 'Feed LIVE non attivo.');
  const post = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(postId)}`, token, env);
  const data = readFirestoreFields(post?.fields || {});
  if (!post?.fields || data.publicSchemaVersion !== 2 || data.deleted === true || typeof data.photoUrl !== 'string' || !data.photoUrl.trim()) {
    throw error(404, 'Foto pubblica non trovata.');
  }
}

// Only baseline JPEG from the client canvas. Strip ALL APP and comment segments
// again on the server; reject malformed/trailing data, progressive images and huge dimensions.
export function sanitizeJpeg(input) {
  const b = new Uint8Array(input);
  if (b.length < 20 || b.length > PHOTO_MAX_BYTES || b[0] !== 255 || b[1] !== 216) throw error(415, 'Immagine JPEG non valida.');
  let p = 2, dimensions = false;
  const parts = [b.subarray(0, 2)];
  while (p < b.length) {
    const start = p;
    if (b[p++] !== 255) throw error(415, 'Struttura JPEG non valida.');
    const marker = b[p++];
    if (![0xe0,0xe1,0xe2,0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xeb,0xec,0xed,0xee,0xef,0xfe,0xc0,0xc4,0xdb,0xdd,0xda].includes(marker)) throw error(415, 'Formato JPEG non supportato.');
    const length = (b[p] << 8) | b[p + 1];
    if (length < 2 || p + length > b.length) throw error(415, 'Immagine incompleta.');
    if (marker === 0xc0) {
      const height = (b[p + 3] << 8) | b[p + 4], width = (b[p + 5] << 8) | b[p + 6];
      const channels = b[p + 7];
      if (dimensions || length !== 8 + channels * 3 || ![1,3].includes(channels) || b[p + 2] !== 8
          || !width || !height || width > 2000 || height > 2000 || width * height > 4_000_000) throw error(415, 'Dimensioni immagine non supportate.');
      dimensions = true;
    }
    p += length;
    if (marker === 0xda) {
      if (!dimensions) throw error(415, 'Dimensioni JPEG mancanti.');
      while (p < b.length) {
        if (b[p++] !== 255) continue;
        const next = b[p++];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) continue;
        if (next === 0xd9 && p === b.length) {
          parts.push(b.subarray(start, p));
          const result = new Uint8Array(parts.reduce((n, v) => n + v.length, 0));
          let offset = 0; for (const part of parts) { result.set(part, offset); offset += part.length; }
          return result;
        }
        throw error(415, 'Dati JPEG non validi.');
      }
      throw error(415, 'Immagine incompleta.');
    }
    if (marker < 0xe0 || marker > 0xef) { if (marker !== 0xfe) parts.push(b.subarray(start, p)); }
  }
  throw error(415, 'Immagine incompleta.');
}

async function boundedBody(request) {
  if (Number(request.headers.get('Content-Length')) > PHOTO_MAX_BYTES) throw error(413, 'Foto troppo grande: massimo 500 KB.');
  const reader = request.body?.getReader();
  if (!reader) throw error(400, 'Foto mancante.');
  const chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.length;
    if (size > PHOTO_MAX_BYTES) { await reader.cancel(); throw error(413, 'Foto troppo grande: massimo 500 KB.'); }
    chunks.push(value);
  }
  const all = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
  return all;
}

async function gate(database, bucket, limit, expiry) {
  const row = await database.prepare(`INSERT INTO live_photo_requests(bucket,count,expires_at) VALUES (?1,1,?3)
    ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count < ?2 RETURNING count`)
    .bind(bucket, limit, expiry).first();
  if (!row) throw error(429, 'Limite foto gratuito raggiunto. Riprova più tardi; la foto resta sul dispositivo.');
  return Number(row.count);
}

export async function handleLivePhotoRequest(request, env, security) {
  const origin = request.headers.get('Origin') || '';
  const headers = { 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN, 'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Max-Age': '600', 'Vary': 'Origin', 'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  const reply = (status, body) => Response.json(body, { status, headers });
  try {
    if (env.LIVE_PHOTOS_ENABLED !== 'true' || env.LIVE_PHOTOS_FREE_PLAN_CONFIRMED !== 'true' || !env.LIVE_PHOTOS || !env.RATE_LIMITS) {
      throw error(503, 'Foto LIVE non ancora attivate. La foto resta sul dispositivo.');
    }
    const url = new URL(request.url), segments = url.pathname.split('/').filter(Boolean);
    const tripId = validateTripId(segments[2]), id = segments[3], action = segments[4];
    const isCommentModerationPath = id === 'comments' && action === 'moderate';
    const isCommentGet = request.method === 'GET' && id === 'comments' && !action;
    const isGuestMessageModerationPath = id === 'guest-messages' && action === 'moderate';
    const isGuestMessageGet = request.method === 'GET' && id === 'guest-messages' && !action;
    const isPublicEndpoint = ((id === 'comments' || id === 'reactions' || id === 'guest-messages' || id === 'last-location' || id === 'planned-location' || id === 'next-plan' || id === 'reaction-details') && !action) || isGuestMessageModerationPath || isCommentModerationPath;
    const isLastLocationGet = request.method === 'GET' && id === 'last-location' && !action;
    const resolveMutationId = async (prefix, actorUid, clientMutationId, scope) => {
      if (clientMutationId == null) return prefix + crypto.randomUUID().replace(/-/g, '');
      if (!actorUid) throw error(401, 'Sessione necessaria per inviare dalla coda.');
      if (typeof clientMutationId !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(clientMutationId)) {
        throw error(400, 'Identificativo invio non valido.');
      }
      return prefix + (await hashIdentity(JSON.stringify([tripId, actorUid, scope, clientMutationId]))).slice(0, 32);
    };
    const isCommentPost = request.method === 'POST' && id === 'comments' && !action;
    const isReactionPost = request.method === 'POST' && id === 'reactions' && !action;
    const isGuestMessagePost = request.method === 'POST' && id === 'guest-messages' && !action;
    // Verified identity is used only for push attribution; guest writes remain public.
    const resolvePublicPushActor = async () => {
      const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
      if (!token || token.length > 8192) return null;
      try {
        const uid = await security.verifyFirebaseIdentity(token, env);
        return uid && await security.assertEditor(uid, tripId, token, env) ? uid : null;
      } catch { return null; }
    };
    if (!tripId || (id && !isPublicEndpoint && !ID.test(id)) || segments.length > 5 || (action && action !== 'publish' && !isGuestMessageModerationPath && !isCommentModerationPath)) throw error(404, 'Foto non disponibile.');
    if (request.method === 'OPTIONS') {
      if (origin !== env.ALLOWED_ORIGIN) throw error(403, 'Origine non autorizzata.');
      return new Response(null, { status: 204, headers });
    }
    const read = request.method === 'GET' && id && !action;
    if (!read && origin !== env.ALLOWED_ORIGIN) throw error(403, 'Origine non autorizzata.');
    if (!read && !['POST','DELETE'].includes(request.method)) throw error(405, 'Operazione non supportata.');
    // Always start at D1 primary. A stale KV replica must never bypass a revocation.
    const database = env.RATE_LIMITS.withSession('first-primary');
    const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
    const ip = await hashIdentity(request.headers.get('CF-Connecting-IP') || 'unknown');
    const dailyCount = await gate(database, `${read ? 'read' : 'mutation'}:${day}`, read ? 20000 : 1000, now + 172800000);
    if (dailyCount % 100 === 0) {
      // Bounded cleanup of THIS module's counters only, even after the upload
      // budget is full. Never touch AI/push counters or scan their tables.
      await database.prepare('DELETE FROM live_photo_requests WHERE bucket IN (SELECT bucket FROM live_photo_requests WHERE expires_at < ?1 LIMIT 1000)').bind(now).run();
    }
    await gate(database, `ip:${Math.floor(now / 60000)}:${ip}`, 120, now + 120000);
    const key = id ? `photo:${tripId}:${id}` : null;
    if (request.method === 'GET' && id === 'next-plan' && !action) {
      if (tripId !== '0000') return reply(200,{available:false});
      const saToken = await security.getServiceAccountToken(env);
      const feed = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`,saToken,env);
      const status = readFirestoreFields(feed?.fields || {});
      if (!feed?.fields || status.deleted === true || status.status === 'disabled' || status.status === 'completato') return reply(200,{available:false});
      await database.prepare('CREATE TABLE IF NOT EXISTS live_next_day_plan (trip_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, payload TEXT NOT NULL)').run();
      const row = await database.prepare('SELECT payload,expires_at FROM live_next_day_plan WHERE trip_id=?1 AND expires_at>?2').bind(tripId,now).first();
      if (!row) return reply(200,{available:false});
      const plan = JSON.parse(row.payload);
      const next = plan.items.find(item => item.startAt !== null && item.startAt >= now) || plan.items.find(item => item.startAt === null) || null;
      return reply(200,{available:true,date:plan.date,expiresAt:row.expires_at,next});
    }
    if (request.method === 'GET' && id === 'planned-location' && !action) {
      const saToken = await security.getServiceAccountToken(env);
      const feed = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, saToken, env);
      const data = readFirestoreFields(feed?.fields || {});
      if (!feed?.fields || data.deleted === true || data.status === 'disabled' || data.status === 'completato') {
        return reply(200, { available: false });
      }
      await database.prepare('CREATE TABLE IF NOT EXISTS live_planned_points (trip_id TEXT PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, updated_at INTEGER NOT NULL)').run();
      const row = await database.prepare('SELECT lat,lng,updated_at FROM live_planned_points WHERE trip_id=?1 AND updated_at>?2').bind(tripId, now - 1800000).first();
      if (!row) return reply(200, { available: false });
      return reply(200, { available: true, location: { lat: row.lat, lng: row.lng, updatedAt: row.updated_at } });
    }
    if (isLastLocationGet) {
      if (typeof security.getServiceAccountToken !== 'function') throw error(503, 'Posizione non disponibile.');
      const token = await security.getServiceAccountToken(env);
      const feed = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, token, env);
      const publicFeed = readFirestoreFields(feed?.fields || {});
      if (!feed?.fields || publicFeed.deleted === true || publicFeed.status === 'disabled') {
        throw error(404, 'Feed LIVE non disponibile.');
      }
      const [lease, location] = await Promise.all([
        security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/gps_control/current`, token, env),
        security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/locations/current`, token, env),
      ]);
      const leaseData = readFirestoreFields(lease?.fields || {});
      const locData = readFirestoreFields(location?.fields || {});
      // A deliberate pause/stop revokes the public projection. Never return private lease fields.
      if (leaseData.status === 'stopped' || leaseData.status === 'paused'
          || locData.status === 'stopped' || locData.status === 'paused') {
        return reply(200, { available: false, stopped: true });
      }
      const leaseExpiry = Date.parse(lease?.fields?.expiresAt?.timestampValue || '');
      const capturedAt = location?.fields?.updatedAt?.timestampValue || '';
      const latitude = Number(locData.lat), longitude = Number(locData.lng);
      const validCoords = Number.isFinite(latitude) && Math.abs(latitude) <= 90
        && Number.isFinite(longitude) && Math.abs(longitude) <= 180;
      if (leaseData.status !== 'active' || !Number.isFinite(leaseExpiry) || leaseExpiry <= now
          || locData.status !== 'active' || !location?.fields || !validCoords
          || !Number.isFinite(Date.parse(capturedAt))
          || !leaseData.holderDeviceId || leaseData.holderDeviceId !== locData.publisherDeviceId) {
        return reply(200, { available: false, stopped: false });
      }
      return reply(200, {
        available: true, stopped: false,
        location: {
          lat: latitude, lng: longitude,
          accuracy: Number.isFinite(Number(locData.accuracy)) ? Number(locData.accuracy) : 0,
          city: typeof locData.city === 'string' ? locData.city.slice(0, 120) : '',
          country: typeof locData.country === 'string' ? locData.country.slice(0, 120) : '',
          updatedAt: capturedAt,
          status: 'active',
        },
      });
    }
    if (isGuestMessageGet) {
      const saToken = await security.getServiceAccountToken(env);
      const feedDoc = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, saToken, env);
      const feed = readFirestoreFields(feedDoc?.fields || {});
      if (!feedDoc?.fields || feed.deleted === true || feed.status === 'disabled') {
        throw error(404, 'Feed LIVE non attivo.');
      }
      const privateView = url.searchParams.get('includeHidden') === '1';
      if (privateView) {
        const idToken = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
        if (!idToken || idToken.length > 8192) throw error(401, 'Sessione necessaria.');
        const uid = await security.verifyFirebaseIdentity(idToken, env);
        if (!uid || !await security.assertEditor(uid, tripId, idToken, env)) throw error(403, 'Solo gli organizzatori possono vedere messaggi nascosti.');
      }
      await ensureGuestSchema(database);
      const before = interactionBefore(url);
      const access = privateView ? ' AND deleted=0' : ' AND hidden=0 AND deleted=0';
      const cursor = before ? ' AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))' : '';
      const sql = `SELECT id,author_name AS authorName,message,created_at AS createdAt,hidden,deleted,reply_to_id AS replyToId,reply_to_author AS replyToAuthor,reply_to_preview AS replyToPreview FROM live_guest_messages WHERE trip_id=?1${access}${cursor} ORDER BY created_at DESC,id DESC LIMIT ${INTERACTION_PAGE_SIZE + 1}`;
      const rows = (await database.prepare(sql).bind(tripId, ...(before ?? [])).all()).results || [];
      const page = rows.slice(0, INTERACTION_PAGE_SIZE);
      // Restrict reaction aggregation to the page, not every message in the trip.
      const ids = page.filter(row => !row.hidden && !row.deleted).map(row => row.id);
      const counts = ids.length ? await database.prepare(`SELECT message_id AS id,type,COUNT(*) AS n FROM live_guest_message_reactions WHERE trip_id=? AND message_id IN (${ids.map(() => '?').join(',')}) GROUP BY message_id,type`).bind(tripId,...ids).all() : {results:[]};
      const byMessage = new Map();
      for (const row of counts.results || []) {
        const entry = byMessage.get(row.id) || {};
        entry[row.type] = Number(row.n);
        byMessage.set(row.id,entry);
      }
      const legacyReactionCounts = Object.create(null);
      if (privateView) {
        const legacy = await database.prepare('SELECT r.message_id AS id,r.type,COUNT(*) AS n FROM live_guest_message_reactions r LEFT JOIN live_guest_messages m ON m.id=r.message_id AND m.trip_id=r.trip_id WHERE r.trip_id=?1 AND m.id IS NULL GROUP BY r.message_id,r.type LIMIT 400').bind(tripId).all();
        for (const row of legacy.results || []) {
          (legacyReactionCounts[row.id] ??= Object.create(null))[row.type] = Number(row.n);
        }
      }
      return reply(200, { hasMore: rows.length > INTERACTION_PAGE_SIZE, messages: page.map(item => ({
        id: item.id, authorName: item.authorName, message: item.message,
        createdAt: Number(item.createdAt), hidden: Boolean(item.hidden), deleted: Boolean(item.deleted), reactionCounts: byMessage.get(item.id) || {},
        ...(item.replyToId ? { replyToId: item.replyToId, replyToAuthor: item.replyToAuthor || '', replyToPreview: item.replyToPreview || '' } : {})
      })), ...(privateView ? {legacyReactionCounts} : {}) });
    }
    if (isCommentGet) {
      const postId = validateTripId(url.searchParams.get('postId'));
      await requirePublicPhoto(security, env, tripId, postId);
      await ensurePhotoCommentSchema(database);
      const before = interactionBefore(url);
      const cursor = before ? ' AND (created_at < ?3 OR (created_at = ?3 AND id < ?4))' : '';
      const rows = (await database.prepare(
        `SELECT id,author_name AS authorName,text,created_at AS createdAt,reply_to_id AS replyToId,reply_to_author AS replyToAuthor,reply_to_preview AS replyToPreview FROM live_photo_comments WHERE trip_id=?1 AND post_id=?2 AND deleted=0${cursor} ORDER BY created_at DESC,id DESC LIMIT ${INTERACTION_PAGE_SIZE + 1}`
      ).bind(tripId, postId, ...(before ?? [])).all()).results || [];
      return reply(200, { hasMore: rows.length > INTERACTION_PAGE_SIZE, comments: rows.slice(0, INTERACTION_PAGE_SIZE).map(row => ({
        id: row.id, authorName: row.authorName, text: row.text, createdAt: Number(row.createdAt),
        ...(row.replyToId ? { replyToId: row.replyToId, replyToAuthor: row.replyToAuthor || '', replyToPreview: row.replyToPreview || '' } : {})
      })) });
    }
    if (read) {
      const row = await database.prepare('SELECT status FROM live_photo_objects WHERE id=?1 AND trip_id=?2').bind(id, tripId).first();
      if (row?.status !== 'published') throw error(404, 'Foto non disponibile.');
      const wantPreview = url.searchParams.get('preview') === '1';
      const preview = wantPreview
        ? await env.LIVE_PHOTOS.get(`${key}:preview`, { type: 'arrayBuffer' }).catch(() => null)
        : null;
      const data = preview ?? await env.LIVE_PHOTOS.get(key, { type: 'arrayBuffer' });
      if (!data) throw error(404, 'Foto in propagazione o non disponibile. Riprova tra poco.');
      const current = await database.prepare('SELECT status FROM live_photo_objects WHERE id=?1 AND trip_id=?2').bind(id, tripId).first();
      if (current?.status !== 'published') throw error(404, 'Foto non disponibile.');
      return new Response(data, { headers: { ...headers, 'Content-Type': 'image/jpeg' } });
    }
    if (isCommentPost) {
      await gate(database, `comment_day:${day}`, 500, now + 172800000);
      await gate(database, `comment_ip:${Math.floor(now / 60000)}:${ip}`, 5, now + 120000);
      const rawText = await request.text();
      if (!rawText || rawText.length > 2048) throw error(400, 'Richiesta commento non valida.');
      let body;
      try { body = JSON.parse(rawText); } catch { throw error(400, 'JSON non valido.'); }
      const postId = validateTripId(body?.postId);
      const cleanAuthor = String(body?.authorName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const cleanText = String(body?.text || '').trim().replace(/\s+/g, ' ').slice(0, 280);
      if (!postId || !cleanAuthor || !cleanText || /[<>]|javascript:|data:text\/html/i.test(`${cleanAuthor} ${cleanText}`)) {
        throw error(400, 'Nome o commento non validi.');
      }
      await requirePublicPhoto(security, env, tripId, postId);
      await ensurePhotoCommentSchema(database);
      const actorUid = await resolvePublicPushActor();
      const commentId = await resolveMutationId('d1pc_', actorUid, body?.clientMutationId, postId);
      if (body?.clientMutationId != null) {
        const existing = await database.prepare('SELECT created_at AS createdAt FROM live_photo_comments WHERE id=?1 AND trip_id=?2 AND post_id=?3').bind(commentId, tripId, postId).first();
        if (existing) return reply(200, { id: commentId, createdAt: Number(existing.createdAt) });
      }
      const replyRef = await resolvePhotoCommentReply(database, security, env, tripId, postId, body?.replyToId);
      await database.prepare(
        'INSERT OR IGNORE INTO live_photo_comments(id,trip_id,post_id,author_name,text,created_at,deleted,reply_to_id,reply_to_author,reply_to_preview) VALUES (?1,?2,?3,?4,?5,?6,0,?7,?8,?9)'
      ).bind(
        commentId, tripId, postId, cleanAuthor, cleanText, now,
        replyRef?.replyToId || null, replyRef?.replyToAuthor || null, replyRef?.replyToPreview || null
      ).run();
      await security.enqueueLivePushEvent?.(env, {
        tripId,
        eventType: 'live_comment',
        actorUid,
        dedupeKey: commentId,
        photoId: postId,
        authorName: cleanAuthor,
        isReply: Boolean(replyRef),
      }).catch(() => {});
      return reply(201, { id: commentId, createdAt: now, ...(replyRef || {}) });
    }
    if (isReactionPost) {
      await gate(database, `reaction_day:${day}`, 2000, now + 172800000);
      await gate(database, `reaction_ip:${Math.floor(now / 60000)}:${ip}`, 20, now + 120000);
      const rawText = await request.text();
      if (!rawText || rawText.length > 1024) throw error(400, 'Richiesta reazione non valida.');
      let body;
      try { body = JSON.parse(rawText); } catch { throw error(400, 'JSON non valido.'); }
      const ALLOWED_REACTIONS = ['❤️', '😍', '😂', '👋'];
      const updateId = validateTripId(body?.updateId);
      const type = String(body?.type || '');
      const visitorId = typeof body?.visitorId === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(body.visitorId) ? body.visitorId : null;
      if (!updateId || !ALLOWED_REACTIONS.includes(type) || !visitorId) throw error(400, 'Reazione o visitatore non validi.');
      const cleanName = typeof body?.authorName === 'string' ? body.authorName.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,40) : '';
      if (!cleanName) throw error(400, 'Inserisci il tuo nome per lasciare una reazione.');
      if (typeof security.getServiceAccountToken !== 'function') throw error(503, 'Servizio reazioni non configurato.');
      const saToken = await security.getServiceAccountToken(env);
      const feedDoc = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, saToken, env);
      const feedData = readFirestoreFields(feedDoc?.fields || {});
      if (!feedDoc?.fields || feedData.deleted === true || feedData.status === 'disabled') {
        throw error(404, 'Feed LIVE non attivo.');
      }
      const isD1Message = /^d1_[a-f0-9]{32}$/.test(updateId);
      if (isD1Message || body?.target === 'message') {
        await ensureGuestSchema(database);
        if (isD1Message) {
          const msg = await database.prepare('SELECT id FROM live_guest_messages WHERE trip_id=?1 AND id=?2 AND hidden=0 AND deleted=0').bind(tripId,updateId).first();
          if (!msg) throw error(404,'Messaggio non disponibile.');
          await database.prepare('INSERT INTO live_guest_message_reactions(trip_id,message_id,visitor_id,type,author_name) SELECT ?1,?2,?3,?4,?5 WHERE EXISTS (SELECT 1 FROM live_guest_messages WHERE trip_id=?1 AND id=?2 AND hidden=0 AND deleted=0) ON CONFLICT(trip_id,message_id,visitor_id) DO UPDATE SET type=excluded.type,author_name=CASE WHEN excluded.author_name<>\'\' THEN excluded.author_name ELSE author_name END').bind(tripId,updateId,visitorId,type,cleanName).run();
        } else {
          if (!await resolvePublicPushActor()) throw error(403,'Solo gli organizzatori possono reagire a questo messaggio.');
          await resolveGuestMessageReply(database, security, env, tripId, updateId, saToken);
          await database.prepare('INSERT INTO live_guest_message_reactions(trip_id,message_id,visitor_id,type,author_name) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(trip_id,message_id,visitor_id) DO UPDATE SET type=excluded.type,author_name=excluded.author_name').bind(tripId,updateId,visitorId,type,cleanName).run();
        }
        const rows = await database.prepare('SELECT type,COUNT(*) AS n FROM live_guest_message_reactions WHERE trip_id=?1 AND message_id=?2 GROUP BY type').bind(tripId,updateId).all();
        return reply(200,{reactionCounts:Object.fromEntries((rows.results||[]).map(row=>[row.type,Number(row.n)]))});
      }
      const updateDoc = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}`, saToken, env);
      const updateData = readFirestoreFields(updateDoc?.fields || {});
      if (!updateDoc?.fields || updateData.publicSchemaVersion !== 2 || updateData.deleted === true) {
        throw error(404, 'Aggiornamento pubblico non trovato.');
      }
      let prevType = null;
      const existingReaction = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}/reactions/${encodeURIComponent(visitorId)}`, saToken, env);
      const existingReactionData = readFirestoreFields(existingReaction?.fields || {});
      if (existingReaction?.fields) prevType = existingReactionData.type || null;
      const currentCounts = updateData.reactionCounts && typeof updateData.reactionCounts === 'object' ? updateData.reactionCounts : {};
      const nextCounts = {};
      for (const emoji of ALLOWED_REACTIONS) {
        const n = Number(currentCounts[emoji]);
        nextCounts[emoji] = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
      }
      if (prevType === type) {
        if (cleanName && cleanName !== existingReactionData.authorName) {
          const nameUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}/reactions/${encodeURIComponent(visitorId)}?updateMask.fieldPaths=authorName`;
          const nameRes = await fetch(nameUrl, {method:'PATCH',headers:{Authorization:`Bearer ${saToken}`,'Content-Type':'application/json'},body:JSON.stringify({fields:{authorName:{stringValue:cleanName}}})});
          if (!nameRes.ok) await throwFirestoreWriteError(nameRes,'reaction-name',env);
        }
        return reply(200, { reactionCounts: nextCounts, selected: type, unchanged: true });
      }
      if (prevType && ALLOWED_REACTIONS.includes(prevType) && nextCounts[prevType] > 0) {
        nextCounts[prevType] -= 1;
      }
      nextCounts[type] = (nextCounts[type] || 0) + 1;

      const reactionUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}/reactions/${encodeURIComponent(visitorId)}`;
      const rRes = await fetch(reactionUrl, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${saToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            type: { stringValue: type },
            visitorId: { stringValue: visitorId },
            timestamp: { integerValue: String(now) },
            authorName: { stringValue: cleanName }
          }
        })
      });
      if (!rRes.ok) await throwFirestoreWriteError(rRes, 'reaction', env);

      const countFields = Object.fromEntries(ALLOWED_REACTIONS.map(emoji => [emoji, { integerValue: String(nextCounts[emoji]) }]));
      const updatePatchUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}?updateMask.fieldPaths=reactionCounts`;
      const uRes = await fetch(updatePatchUrl, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${saToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            reactionCounts: { mapValue: { fields: countFields } }
          }
        })
      });
      if (!uRes.ok) await throwFirestoreWriteError(uRes, 'reaction-count', env);
      return reply(200, { reactionCounts: nextCounts, selected: type });
    }
    if (isGuestMessagePost) {
      const rawText = await request.text();
      if (!rawText || rawText.length > 2048) throw error(400, 'Richiesta messaggio non valida.');
      let body;
      try { body = JSON.parse(rawText); } catch { throw error(400, 'JSON non valido.'); }
      const cleanAuthor = String(body?.authorName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const cleanMsg = String(body?.message || '').trim().replace(/\s+/g, ' ').slice(0, 280);
      const rawVisitor = typeof body?.visitorId === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(body.visitorId) ? body.visitorId : `vis_${ip.slice(0, 24)}`;
      if (!cleanAuthor || !cleanMsg || /[<>]|javascript:|data:text\/html/i.test(`${cleanAuthor} ${cleanMsg}`)) {
        throw error(400, 'Nome o messaggio non validi.');
      }
      const actorUid = await resolvePublicPushActor();
      const messageId = await resolveMutationId('d1_', actorUid, body?.clientMutationId, 'guest-messages');
      await ensureGuestSchema(database);
      if (body?.clientMutationId != null) {
        const existing = await database.prepare('SELECT created_at AS createdAt FROM live_guest_messages WHERE id=?1 AND trip_id=?2').bind(messageId, tripId).first();
        if (existing) return reply(200, { id: messageId, createdAt: Number(existing.createdAt) });
      }
      // Shared networks: many legitimate guests may have the same public IP.
      // Enforce both IP-wide guardrails and a per-visitor cooldown; no sign-in required.
      const visitorHash = await hashIdentity(`${tripId}|${rawVisitor}`);
      try {
        await gate(database, `guest_msg_day:${day}`, 600, now + 172800000);
        await gate(database, `guest_msg_ip:${Math.floor(now / 60000)}:${ip}`, 20, now + 120000);
        await gate(database, `guest_msg_trip_ip:${tripId}:${day}:${ip}`, 200, now + 172800000);
        await gate(database, `guest_msg_visitor_30s:${Math.floor(now / 30000)}:${visitorHash}`, 1, now + 60000);
        await gate(database, `guest_msg_visitor_day:${day}:${visitorHash}`, 15, now + 172800000);
      } catch (limitError) {
        if (limitError?.status === 429) throw error(429, 'Troppi messaggi ravvicinati. Riprova tra poco.');
        throw limitError;
      }
      if (typeof security.getServiceAccountToken !== 'function') throw error(503, 'Servizio messaggi non configurato.');
      const saToken = await security.getServiceAccountToken(env);
      const feedDoc = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, saToken, env);
      const feedData = readFirestoreFields(feedDoc?.fields || {});
      if (!feedDoc?.fields || feedData.deleted === true || feedData.status === 'disabled') {
        throw error(404, 'Feed LIVE non attivo.');
      }
      // Public guests never need Firestore write permissions. D1 is the authoritative
      // store for NEW guestbook messages; Firestore historical messages remain readable.
      const replyRef = await resolveGuestMessageReply(database, security, env, tripId, body?.replyToId, saToken);
      await database.prepare(
        'INSERT OR IGNORE INTO live_guest_messages(id,trip_id,visitor_id,author_name,message,created_at,hidden,deleted,ip_hash,reply_to_id,reply_to_author,reply_to_preview) VALUES (?1,?2,?3,?4,?5,?6,0,0,?7,?8,?9,?10)'
      ).bind(
        messageId, tripId, rawVisitor, cleanAuthor, cleanMsg, now, ip,
        replyRef?.replyToId || null, replyRef?.replyToAuthor || null, replyRef?.replyToPreview || null
      ).run();
      await security.enqueueLivePushEvent?.(env, {
        tripId,
        eventType: 'live_guest_msg',
        actorUid,
        dedupeKey: messageId,
        authorName: cleanAuthor,
        isReply: Boolean(replyRef),
      }).catch(() => {});
      return reply(201, { id: messageId, createdAt: now, ...(replyRef || {}) });
    }
    const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (!token || token.length > 8192) throw error(401, 'Sessione Firebase non valida.');
    await gate(database, `auth:${Math.floor(now / 60000)}:${ip}`, 12, now + 120000);
    const uid = await security.verifyFirebaseIdentity(token, env);
    if (!uid) throw error(401, 'Accedi con il tuo account per pubblicare foto.');
    try {
      const part = token.split('.')[1];
      const claims = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
      if (claims.sub !== uid || claims.aud !== env.FIREBASE_PROJECT_ID
          || claims.iss !== `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`
          || !claims.firebase?.sign_in_provider || claims.firebase.sign_in_provider === 'anonymous') throw new Error();
    } catch { throw error(401, 'Sessione Firebase non valida o anonima.'); }
    await gate(database, `mutation:${Math.floor(now / 60000)}:${await hashIdentity(uid)}`, 10, now + 120000);
    if (!await security.assertEditor(uid, tripId, token, env)) throw error(403, 'Solo Owner e Copilota possono pubblicare o rimuovere foto.');
    if (id === 'reaction-details' && !action && request.method === 'POST') {
      // The generic mutation path above has already verified a non-anonymous editor.
      const raw = await request.text();
      if (raw.length > 512) throw error(400,'Richiesta non valida.');
      let data;try {data=JSON.parse(raw);} catch {throw error(400,'Richiesta non valida.');}
      const updateId=validateTripId(data?.updateId);
      const emoji=data?.type;
      if(!updateId||!['❤️','😍','😂','👋'].includes(emoji)) throw error(400,'Reazione non valida.');
      const saToken=await security.getServiceAccountToken(env);
      const feed=await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`,saToken,env);
      if (data?.target === 'message' || /^d1_[a-f0-9]{32}$/.test(updateId)) {
        if(!feed?.fields||readFirestoreFields(feed.fields).deleted===true||readFirestoreFields(feed.fields).status==='disabled') throw error(404,'Feed non disponibile.');
        await ensureGuestSchema(database);
        await resolveGuestMessageReply(database, security, env, tripId, updateId, saToken);
        const rows=await database.prepare(`SELECT r.author_name AS name, (SELECT MIN(m.author_name) FROM live_guest_messages m WHERE m.trip_id=r.trip_id AND m.visitor_id=r.visitor_id AND m.deleted=0 AND m.hidden=0 AND TRIM(m.author_name)<>'' GROUP BY m.visitor_id HAVING COUNT(DISTINCT LOWER(TRIM(m.author_name)))=1) AS recoveredName FROM live_guest_message_reactions r WHERE r.trip_id=?1 AND r.message_id=?2 AND r.type=?3 LIMIT 401`).bind(tripId,updateId,emoji).all();
        const list=rows.results||[];
        return reply(200,{names:list.slice(0,400).map(r=>({name:r.name||r.recoveredName||'',source:r.name?'declared':r.recoveredName?'same_browser':'anonymous'})),truncated:list.length>400});
      }
      const post=await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}`,saToken,env);
      if(!feed?.fields||readFirestoreFields(feed.fields).deleted===true||readFirestoreFields(feed.fields).status==='disabled'||!post?.fields||readFirestoreFields(post.fields).deleted===true||readFirestoreFields(post.fields).publicSchemaVersion!==2) throw error(404,'Post non disponibile.');
      const url=`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(updateId)}/reactions`;
      const rows=[];let pageToken='';
      for(let page=0;page<4;page++){
        const query=new URLSearchParams({pageSize:'100'});
        if(pageToken)query.set('pageToken',pageToken);
        const res=await fetch(url+'?'+query,{headers:{Authorization:'Bearer '+saToken}});
        if(!res.ok)throw error(503,'Elenco reazioni non disponibile.');
        const body=await res.json();
        for(const doc of body.documents||[]) {
          const row=readFirestoreFields(doc.fields||{});
          if(row.type===emoji)rows.push(row);
        }
        pageToken=typeof body.nextPageToken==='string'?body.nextPageToken:'';
        if(!pageToken)break;
      }
      const clean = value => typeof value==='string'?value.replace(/<[^>]*>/g,'').trim().slice(0,40):'';
      const missing = [...new Set(rows.filter(r=>!clean(r.authorName)&&typeof r.visitorId==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(r.visitorId)).map(r=>r.visitorId))];
      const known=new Map();
      if(missing.length){
        // Historical names are matched only against messages from this same trip and
        // browser ID, never by IP, and only when a single name was used.
        await ensureGuestSchema(database);
        for(let i=0;i<missing.length;i+=40){
          const ids=missing.slice(i,i+40);
          const placeholders=ids.map((_,j)=>'?'+(j+2)).join(',');
          const matches=await database.prepare('SELECT visitor_id AS visitorId,MIN(author_name) AS authorName FROM live_guest_messages WHERE trip_id=?1 AND deleted=0 AND hidden=0 AND visitor_id IN ('+placeholders+') GROUP BY visitor_id HAVING COUNT(DISTINCT LOWER(TRIM(author_name)))=1').bind(tripId,...ids).all();
          for(const row of matches.results||[])known.set(row.visitorId,clean(row.authorName));
        }
      }
      const names=rows.map(r=>({name:clean(r.authorName)||known.get(r.visitorId)||'',source:clean(r.authorName)?'declared':known.get(r.visitorId)?'same_browser':'anonymous'}));
      return reply(200,{names,truncated:Boolean(pageToken)});
    }
    if (id === 'next-plan' && !action && request.method === 'POST') {
      if (tripId !== '0000') throw error(403,'Programma pubblico non abilitato.');
      const trip = await security.getFirestoreDocument(`trips/${encodeURIComponent(tripId)}`,token,env);
      const data = readFirestoreFields(trip?.fields || {});
      if (data.ownerUid !== uid && data.ownerId !== uid) throw error(403,'Solo il proprietario può condividere il programma.');
      const saToken = await security.getServiceAccountToken(env);
      const feed = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`,saToken,env);
      const status = readFirestoreFields(feed?.fields || {});
      if (!feed?.fields || status.deleted === true || status.status === 'disabled' || status.status === 'completato') throw error(404,'Feed LIVE non attivo.');
      const raw = await request.text();
      if (raw.length > 5000) throw error(400,'Programma non valido.');
      let plan;try {plan=JSON.parse(raw);} catch {throw error(400,'Programma non valido.');}
      if (!plan || Object.keys(plan).some(k=>!['date','expiresAt','items'].includes(k)) || !/^\d{4}-\d{2}-\d{2}$/.test(plan.date) || !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt<=now || plan.expiresAt>now+26*3600000 || !Array.isArray(plan.items) || plan.items.length>8) throw error(400,'Programma non valido.');
      for(const item of plan.items) {
        if(!item || Object.keys(item).some(k=>!['title','kind','time','startAt','approximate'].includes(k)) || typeof item.title!=='string' || !item.title.trim() || item.title.length>100 || !['Attività','Tappa','Trasporto','Pasto','Shopping'].includes(item.kind) || typeof item.approximate!=='boolean' || typeof item.time!=='string' || (item.startAt===null?item.time!=='':(!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)||!Number.isSafeInteger(item.startAt)||item.startAt<now-120000||item.startAt>=plan.expiresAt))) throw error(400,'Appuntamento non valido.');
      }
      plan.items.sort((a,b)=>(a.startAt??Infinity)-(b.startAt??Infinity));
      await database.prepare('CREATE TABLE IF NOT EXISTS live_next_day_plan (trip_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, payload TEXT NOT NULL)').run();
      await database.prepare('INSERT INTO live_next_day_plan(trip_id,expires_at,payload) VALUES (?1,?2,?3) ON CONFLICT(trip_id) DO UPDATE SET expires_at=excluded.expires_at,payload=excluded.payload').bind(tripId,plan.expiresAt,JSON.stringify(plan)).run();
      return reply(200,{updated:true});
    }
    if (id === 'planned-location' && !action && request.method === 'POST') {
      // Only the verified trip owner publishes this deliberately coarse projection.
      const trip = await security.getFirestoreDocument(`trips/${encodeURIComponent(tripId)}`, token, env);
      const tripData = readFirestoreFields(trip?.fields || {});
      if (tripData.ownerUid !== uid && tripData.ownerId !== uid) throw error(403, 'Solo il proprietario può condividere il programma.');
      const saToken = await security.getServiceAccountToken(env);
      const feed = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}`, saToken, env);
      const feedData = readFirestoreFields(feed?.fields || {});
      if (!feed?.fields || feedData.deleted === true || feedData.status === 'disabled' || feedData.status === 'completato') throw error(404, 'Feed LIVE non attivo.');
      const raw = await request.text();
      if (!raw || raw.length > 512) throw error(400, 'Richiesta non valida.');
      let data;
      try { data = JSON.parse(raw); } catch { throw error(400, 'JSON non valido.'); }
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => !['lat','lng','clear'].includes(k))) throw error(400, 'Dati non validi.');
      const clear = data.clear === true && Object.keys(data).length === 1;
      if (!clear && (Object.keys(data).length !== 2 || !Number.isFinite(data.lat) || !Number.isFinite(data.lng) || Math.abs(data.lat)>90 || Math.abs(data.lng)>180)) throw error(400, 'Coordinate non valide.');
      await database.prepare('CREATE TABLE IF NOT EXISTS live_planned_points (trip_id TEXT PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, updated_at INTEGER NOT NULL)').run();
      if (clear) await database.prepare('DELETE FROM live_planned_points WHERE trip_id=?1').bind(tripId).run();
      else await database.prepare('INSERT INTO live_planned_points(trip_id,lat,lng,updated_at) VALUES (?1,?2,?3,?4) ON CONFLICT(trip_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,updated_at=excluded.updated_at').bind(tripId, Math.round(data.lat*100)/100, Math.round(data.lng*100)/100, now).run();
      return reply(200, { updated: true });
    }
    if (isCommentModerationPath && request.method === 'POST') {
      const raw = await request.text();
      if (!raw || raw.length > 1024) throw error(400, 'Richiesta non valida.');
      let data;
      try { data = JSON.parse(raw); } catch { throw error(400, 'JSON non valido.'); }
      const postId = validateTripId(data?.postId);
      const commentId = String(data?.commentId || '');
      if (!postId || !/^d1pc_[a-f0-9]{32}$/.test(commentId)) throw error(400, 'Commento non valido.');
      await ensurePhotoCommentSchema(database);
      const row = await database.prepare(
        "UPDATE live_photo_comments SET deleted=1,text='[Rimosso]' WHERE trip_id=?1 AND post_id=?2 AND id=?3 RETURNING id"
      ).bind(tripId, postId, commentId).first();
      if (!row) throw error(404, 'Commento non trovato.');
      return reply(200, { updated: true, id: commentId });
    }
    if (isGuestMessageModerationPath && request.method === 'POST') {
      const raw = await request.text();
      if (!raw || raw.length > 1024) throw error(400, 'Richiesta non valida.');
      let data;
      try { data = JSON.parse(raw); } catch { throw error(400, 'JSON non valido.'); }
      const messageId = String(data?.messageId || '');
      const decision = String(data?.action || '');
      if (!/^d1_[a-f0-9]{32}$/.test(messageId) || !['hide','unhide','delete'].includes(decision)) {
        throw error(400, 'Moderazione non valida.');
      }
      const hidden = decision !== 'unhide' ? 1 : 0;
      const deleted = decision === 'delete' ? 1 : 0;
      await ensureGuestSchema(database);
      const row = await database.prepare(
        'UPDATE live_guest_messages SET hidden=?3,deleted=CASE WHEN deleted=1 THEN 1 ELSE ?4 END WHERE trip_id=?1 AND id=?2 RETURNING id'
      ).bind(tripId, messageId, hidden, deleted).first();
      if (!row) throw error(404, 'Messaggio non trovato.');
      return reply(200, { updated: true, id: messageId });
    }
    if (request.method === 'POST' && !id) {
      const type = request.headers.get('Content-Type');
      if (type !== 'image/jpeg' && type !== 'application/octet-stream') throw error(415, 'Formato richiesto: JPEG.');
      const bytes = await boundedBody(request);
      let image, preview = null;
      if (type === 'application/octet-stream') {
        if (bytes.length < 44) throw error(415, 'Pacchetto foto incompleto.');
        const fullLength = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
        const previewLength = bytes.length - 4 - fullLength;
        if (fullLength < 20 || previewLength < 20 || previewLength > PHOTO_PREVIEW_MAX_BYTES) throw error(415, 'Anteprima non valida.');
        image = sanitizeJpeg(bytes.subarray(4, 4 + fullLength));
        try { preview = sanitizeJpeg(bytes.subarray(4 + fullLength)); }
        catch { /* The full image is enough to publish. */ }
      } else image = sanitizeJpeg(bytes);
      const photoId = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join('');
      // One atomic conditional insert: no eventually-consistent KV counters.
      // Reservations are NEVER refunded, including failed uploads or deletion.
      const reserved = await database.prepare(`INSERT INTO live_photo_objects(id,trip_id,owner_hash,bytes,status,created_at)
        SELECT ?1,?2,?3,?4,'pending',?5 WHERE
        (SELECT COUNT(*) FROM live_photo_objects) < 400 AND
        (SELECT COUNT(*) FROM live_photo_objects WHERE created_at >= ?6) < 80 AND
        (SELECT COUNT(*) FROM live_photo_objects WHERE owner_hash=?3 AND created_at >= ?6) < 20 AND
        (SELECT COUNT(*) FROM live_photo_objects WHERE owner_hash=?3 AND created_at >= ?7) < 3 RETURNING id`)
        .bind(photoId, tripId, await hashIdentity(uid), image.length + (preview?.length ?? 0), now, Date.parse(day + 'T00:00:00Z'), now - 60000).first();
      if (!reserved) throw error(429, 'Spazio o quota foto gratuita esauriti (massimo 400 caricamenti). La foto resta sul dispositivo.');
      try { await env.LIVE_PHOTOS.put(`photo:${tripId}:${photoId}`, image, { expirationTtl: 90 * 86400 }); }
      catch { await database.prepare("UPDATE live_photo_objects SET status='failed' WHERE id=?1").bind(photoId).run(); throw error(503, 'Archivio foto gratuito non disponibile o esaurito. La foto resta sul dispositivo.'); }
      if (preview) await env.LIVE_PHOTOS.put(`photo:${tripId}:${photoId}:preview`, preview, { expirationTtl: 90 * 86400 }).catch(() => {});
      await database.prepare('DELETE FROM live_photo_requests WHERE expires_at < ?1').bind(now).run();
      return reply(201, { photoId, downloadUrl: `${url.origin}/v1/live-photos/${tripId}/${photoId}`, path: `photo:${tripId}:${photoId}` });
    }
    if (!id) throw error(404, 'Foto non disponibile.');
    const row = await database.prepare('SELECT status,post_id,owner_hash FROM live_photo_objects WHERE id=?1 AND trip_id=?2').bind(id, tripId).first();
    if (!row) throw error(404, 'Foto non disponibile.');
    if (request.method === 'DELETE' && !action) {
      await database.prepare("UPDATE live_photo_objects SET status='deleted' WHERE id=?1 AND trip_id=?2").bind(id, tripId).run();
      let storageCleanupPending = false;
      for (const target of [key, `${key}:preview`]) {
        try { await env.LIVE_PHOTOS.delete(target); } catch { storageCleanupPending = true; }
      }
      return reply(200, { revoked: true, storageCleanupPending });
    }
    if (request.method === 'POST' && action === 'publish') {
      if (row.owner_hash !== await hashIdentity(uid)) throw error(403, 'Solo chi ha caricato la foto può confermarne la pubblicazione.');
      const postId = validateTripId(url.searchParams.get('postId'));
      if (!postId || row.status === 'deleted' || row.status === 'failed') throw error(409, 'Foto non pubblicabile.');
      const post = await security.getFirestoreDocument(`live_feeds/${encodeURIComponent(tripId)}/updates/${encodeURIComponent(postId)}`, token, env);
      const data = readFirestoreFields(post?.fields || {});
      if (data.publicSchemaVersion !== 2 || data.deleted === true || data.photoUrl !== `${url.origin}/v1/live-photos/${tripId}/${id}`) throw error(409, 'Pubblicazione LIVE non confermata. La foto resta privata.');
      const published = await database.prepare("UPDATE live_photo_objects SET status='published',post_id=?3 WHERE id=?1 AND trip_id=?2 AND status IN ('pending','published') RETURNING id")
        .bind(id, tripId, postId).first();
      if (!published) throw error(409, 'Foto rimossa o non pubblicabile.');
      await security.enqueueLivePushEvent?.(env, {
        tripId,
        eventType: 'live_photo',
        actorUid: uid,
        dedupeKey: `${id}:${postId}`,
        photoId: postId,
      }).catch(() => {});
      return reply(200, { published: true });
    }
    throw error(405, 'Operazione non supportata.');
  } catch (err) {
    return reply(err.status || 503, { error: err.status ? err.message : 'Servizio foto gratuito temporaneamente non disponibile. La foto resta sul dispositivo.' });
  }
}
