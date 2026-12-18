import webpush from 'web-push';
import { isAuthorizedEditor } from './core.js';

const BASE_PATH = '/honeymoon-roadbook/';
const MAX_DAILY_SENDS = 100;
const MAX_JOBS_PER_DISPATCH = 20;
const ALLOWED_KINDS = new Set([
  'transport_departure', 'rental_return', 'activity_start',
  'lodging_checkin', 'lodging_checkout', 'deadline_due', 'collaboration'
]);
const COLLABORATION_ENTITIES = new Set([
  'trasporto', 'trasporti', 'attivita', 'activity', 'alloggio', 'alloggi',
  'tappa', 'tappe', 'ristorante', 'ristoranti', 'shopping', 'note', 'nota', 'documenti'
]);
const REMINDER_MINUTES = new Set([15, 30, 60, 120, 360, 720, 1440]);
let firebaseAccessToken = null;
let firebaseAccessTokenExpiresAt = 0;
let firebaseAccessTokenEmail = '';

function base64Url(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function normalizePreferences(value) {
  const input = value && typeof value === 'object' ? value : {};
  const reminderMinutes = Number(input.reminderMinutes);
  return {
    transports: input.transports !== false,
    activities: input.activities !== false,
    lodging: input.lodging !== false,
    deadlines: input.deadlines !== false,
    collaboration: input.collaboration !== false,
    reminderMinutes: REMINDER_MINUTES.has(reminderMinutes) ? reminderMinutes : 60,
  };
}

function preferenceAllows(preferences, kind) {
  if (kind === 'new_registration') return true;
  if (kind === 'collaboration') return preferences.collaboration;
  if (kind === 'deadline_due') return preferences.deadlines;
  if (kind === 'activity_start') return preferences.activities;
  if (kind === 'lodging_checkin' || kind === 'lodging_checkout') return preferences.lodging;
  return preferences.transports;
}

function formatActualLeadText(eventAt, now = Date.now()) {
  const numEventAt = Number(eventAt);
  if (!Number.isFinite(numEventAt)) return '';
  const remainingMin = Math.max(0, Math.round((numEventAt - now) / 60_000));
  if (remainingMin <= 1) return remainingMin === 1 ? 'Tra 1 minuto' : 'Adesso';
  if (remainingMin < 50) return `Tra ${remainingMin} minuti`;
  if (remainingMin <= 70) return 'Tra circa 1 ora';
  if (remainingMin < 1410) return `Tra ${Math.max(2, Math.round(remainingMin / 60))} ore`;
  const days = Math.max(1, Math.round(remainingMin / 1440));
  return days === 1 ? 'Tra circa 1 giorno' : `Tra ${days} giorni`;
}

function sanitizeEventLabel(raw, maxLen = 64) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\S+@\S+\.\S+/g, '')
    .replace(/\b(?:pnr|booking\s*code|codice|code|prenotazione|ticket\s*id|biglietto|conferma|voucher|ref|rif)\b\s*[:#=-]?\s*[A-Z0-9-]{3,}/gi, '')
    .replace(/(?:\+?\d[\d\s().-]{6,}\d)/g, '')
    .replace(/(?:€|\$|£|¥|AUD|NZD|PHP|CNY|EUR|USD)\s*\d[\d.,]*|\d[\d.,]*\s*(?:€|\$|£|¥|EUR|USD)/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
}

function buildReminderMetaJson(reminder) {
  if (!reminder || typeof reminder !== 'object') return null;
  const category = sanitizeEventLabel(reminder.category, 24);
  const title = sanitizeEventLabel(reminder.title, 64);
  const localTime = typeof reminder.localTime === 'string' && /^\d{2}:\d{2}$/.test(reminder.localTime.trim())
    ? reminder.localTime.trim()
    : '';
  const place = sanitizeEventLabel(reminder.place, 48);
  if (!category && !title && !localTime && !place) return null;
  return JSON.stringify({
    ...(category ? { category } : {}),
    ...(title ? { title } : {}),
    ...(localTime ? { localTime } : {}),
    ...(place ? { place } : {}),
  }).slice(0, 300);
}

function parseJobMeta(rawMetaJson) {
  if (typeof rawMetaJson !== 'string' || !rawMetaJson.trim()) return null;
  try {
    const parsed = JSON.parse(rawMetaJson);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function sanitizeDeepLinkUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return `${BASE_PATH}?pushView=oggi`;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith(`${BASE_PATH}?pushView=`)) return `${BASE_PATH}?pushView=oggi`;
  return trimmed.length <= 400 ? trimmed : `${BASE_PATH}?pushView=live&liveTab=messaggi`;
}

function genericPayload(kind, context = {}) {
  if (kind === 'collaboration') {
    const cleanTitle = sanitizeEventLabel(context?.title, 64) || 'Viaggio aggiornato';
    const cleanBody = sanitizeEventLabel(context?.body, 140) || 'Il roadbook condiviso contiene un aggiornamento.';
    const cleanTag = sanitizeEventLabel(context?.tag, 64).replace(/[^A-Za-z0-9_-]/g, '') || undefined;
    return {
      title: cleanTitle,
      body: cleanBody,
      url: sanitizeDeepLinkUrl(context?.url),
      ...(cleanTag ? { tag: cleanTag } : {}),
      type: kind,
    };
  }
  const cleanCategory = sanitizeEventLabel(context?.category, 24);
  const cleanTitle = sanitizeEventLabel(context?.title, 64);
  const cleanPlace = sanitizeEventLabel(context?.place, 48);
  const localTime = typeof context?.localTime === 'string' && /^\d{2}:\d{2}$/.test(context.localTime.trim())
    ? context.localTime.trim()
    : '';
  const leadText = context?.eventAt != null ? formatActualLeadText(context.eventAt, context?.now) : '';
  const detailParts = [localTime ? `Ore ${localTime}` : '', cleanPlace, leadText].filter(Boolean);
  const detailLine = detailParts.join(' · ');

  if (kind === 'deadline_due') return {
    title: cleanTitle ? `${cleanCategory || 'Scadenza'}: ${cleanTitle}` : 'Scadenza del viaggio',
    body: detailLine || 'Hai un promemoria da controllare in HOUNIGO.',
    url: `${BASE_PATH}?pushView=scadenze`, type: 'reminder',
  };
  const labels = {
    transport_departure: [cleanTitle ? `${cleanCategory || 'Partenza'}: ${cleanTitle}` : 'Trasporto in programma', detailLine || 'Controlla orario e dettagli in HOUNIGO.'],
    rental_return: [cleanTitle ? `${cleanCategory || 'Riconsegna'}: ${cleanTitle}` : 'Riconsegna noleggio', detailLine || 'Controlla orario e luogo di riconsegna in HOUNIGO.'],
    activity_start: [cleanTitle ? `${cleanCategory || 'In programma'}: ${cleanTitle}` : 'Attività in programma', detailLine || 'Controlla orario e dettagli in HOUNIGO.'],
    lodging_checkin: [cleanTitle ? `${cleanCategory || 'Check-in'}: ${cleanTitle}` : 'Check-in in programma', detailLine || 'Controlla orario e indirizzo in HOUNIGO.'],
    lodging_checkout: [cleanTitle ? `${cleanCategory || 'Check-out'}: ${cleanTitle}` : 'Check-out in programma', detailLine || 'Verifica orario e dettagli in HOUNIGO.'],
  };
  const [title, body] = labels[kind] || ['Promemoria HOUNIGO', detailLine || 'Apri HOUNIGO per i dettagli.'];
  return { title, body, url: `${BASE_PATH}?pushView=oggi`, type: 'reminder' };
}

function validSubscription(value) {
  return value && typeof value === 'object'
    && typeof value.endpoint === 'string' && value.endpoint.startsWith('https://')
    && typeof value.keys?.p256dh === 'string' && value.keys.p256dh.length > 20
    && typeof value.keys?.auth === 'string' && value.keys.auth.length > 8;
}

function validReminder(value) {
  return value && ALLOWED_KINDS.has(value.kind) && value.kind !== 'collaboration'
    && Number.isFinite(Number(value.eventAt))
    && Number(value.eventAt) > Date.now()
    && Number(value.eventAt) < Date.now() + 400 * 24 * 60 * 60 * 1000;
}

async function expectedSubscriberId(uid, tripId, deviceId) {
  return (await sha256(`${uid}\n${tripId}\n${deviceId}`)).slice(0, 48);
}

function parseServiceAccountConfig(env) {
  let email = String(env?.FIREBASE_SERVICE_ACCOUNT_EMAIL || '').trim().replace(/^["']|["']$/g, '');
  let rawKey = String(env?.FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY || '').trim();
  if (rawKey.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawKey);
      if (typeof parsed?.private_key === 'string') rawKey = parsed.private_key.trim();
      if (!email && typeof parsed?.client_email === 'string') email = parsed.client_email.trim();
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY_INVALID');
    }
  }
  if (!email || !rawKey) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_NOT_CONFIGURED');
  }
  const pem = rawKey
    .replace(/^["']|["']$/g, '')
    .replace(/\\\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r');
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY_INVALID');
  }
  try {
    const der = Uint8Array.from(atob(b64), char => char.charCodeAt(0));
    return { email, der };
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY_INVALID');
  }
}

function safeCronErrorReason(error) {
  const msg = String(error?.message || '');
  if (/^(FIREBASE_SERVICE_ACCOUNT_[A-Z0-9_]+|FIRESTORE_MEMBERSHIP_CHECK_FAILED|VAPID_NOT_CONFIGURED|PUSH_QUOTA_EXHAUSTED)(:[A-Za-z0-9_.-]{1,40})?$/.test(msg)) {
    return msg;
  }
  if (Number.isInteger(error?.statusCode)) return `PUSH_HTTP_${error.statusCode}`;
  return String(error?.name || 'CRON_ERROR').slice(0, 40);
}

export async function getServiceAccountToken(env) {
  const { email, der } = parseServiceAccountConfig(env);
  if (firebaseAccessToken && firebaseAccessTokenEmail === email && firebaseAccessTokenExpiresAt > Date.now() + 60_000) {
    return firebaseAccessToken;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(JSON.stringify({
    iss: email,
    sub: email,
    aud: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/datastore',
    iat: now,
    exp: now + 3600,
  }));
  let key;
  try {
    key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY_INVALID');
  }
  const input = `${header}.${claims}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  const assertion = `${input}.${base64Url(new Uint8Array(signature))}`;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!response.ok) {
    const errBody = await response.json().catch(() => null);
    const oauthErr = typeof errBody?.error === 'string' ? errBody.error.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32) : '';
    throw new Error(`FIREBASE_SERVICE_ACCOUNT_DENIED:${oauthErr || response.status}`);
  }
  const data = await response.json();
  if (typeof data?.access_token !== 'string' || !data.access_token) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_DENIED:EMPTY_TOKEN');
  }
  firebaseAccessTokenEmail = email;
  firebaseAccessToken = data.access_token;
  firebaseAccessTokenExpiresAt = Date.now() + Math.min(Number(data.expires_in || 3600), 3600) * 1000;
  return firebaseAccessToken;
}

async function firestoreDocument(path, token, env) {
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`FIRESTORE_MEMBERSHIP_CHECK_FAILED:${response.status}`);
  return response.json();
}

async function stillAuthorized(uid, tripId, env) {
  const token = await getServiceAccountToken(env);
  const encodedTripId = encodeURIComponent(tripId);
  const [trip, member] = await Promise.all([
    firestoreDocument(`trips/${encodedTripId}`, token, env),
    firestoreDocument(`trips/${encodedTripId}/members/${encodeURIComponent(uid)}`, token, env),
  ]);
  return Boolean(trip && isAuthorizedEditor(uid, trip, member));
}

async function canReceiveRegistrationAlerts(uid, env) {
  const configured = String(env.SYSTEM_ADMIN_UIDS || '').split(/[,\s]+/).filter(Boolean);
  if (configured.includes(uid)) return true;
  return Boolean(await firestoreDocument(`system_admins/${encodeURIComponent(uid)}`, await getServiceAccountToken(env), env));
}

async function reserveSendQuota(env) {
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.RATE_LIMITS.prepare(`
    INSERT INTO push_daily_usage (usage_day, sent_count, updated_at) VALUES (?1, 1, ?2)
    ON CONFLICT(usage_day) DO UPDATE SET sent_count = sent_count + 1, updated_at = excluded.updated_at
    RETURNING sent_count
  `).bind(day, Date.now()).first();
  if (!row || Number(row.sent_count) > MAX_DAILY_SENDS) throw new Error('PUSH_QUOTA_EXHAUSTED');
}

async function sendPush(subscription, payload, env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) throw new Error('VAPID_NOT_CONFIGURED');
  await reserveSendQuota(env);
  webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  return webpush.sendNotification(subscription, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
}

function canonicalEntityType(entityType) {
  const clean = String(entityType || '').trim().toLowerCase();
  if (clean === 'trasporto' || clean === 'trasporti' || clean === 'transport' || clean === 'transports') return 'trasporti';
  if (clean === 'attivita' || clean === 'attività' || clean === 'activity' || clean === 'activities') return 'attivita';
  if (clean === 'alloggio' || clean === 'alloggi' || clean === 'accommodation' || clean === 'accommodations') return 'alloggi';
  if (clean === 'ristorante' || clean === 'ristoranti' || clean === 'restaurant' || clean === 'restaurants') return 'ristoranti';
  if (clean === 'tappa' || clean === 'tappe' || clean === 'stage' || clean === 'stages') return 'tappe';
  if (clean === 'nota' || clean === 'note' || clean === 'notes' || clean === 'scadenza' || clean === 'scadenze') return 'note';
  if (clean === 'shopping') return 'shopping';
  return clean;
}

async function sentReminderDispatchKey(subscriberId, entityKey, kind, eventAt) {
  return (await sha256(`sent-rem|${subscriberId}|${entityKey}|${kind}|${Number(eventAt)}`)).slice(0, 56);
}

async function runD1Statements(database, statements) {
  if (!statements.length) return;
  if (typeof database.batch === 'function') {
    for (let i = 0; i < statements.length; i += 80) {
      await database.batch(statements.slice(i, i + 80));
    }
    return;
  }
  for (const stmt of statements) {
    await stmt.run();
  }
}

const MAX_RECOVERY_JOBS_PER_SYNC = 2;

async function upsertReminderJobs({ tripId, entityKey, reminders, subscribers, existingJobsMap, sentKeysSet, pendingStatements, recoveredBySubscriber, now, env }) {
  let scheduledCount = 0;
  let recoveredCount = 0;
  let skippedAlreadySentCount = 0;
  let skippedPastLeadCount = 0;
  const desiredJobIds = new Set();

  for (const subscriber of subscribers) {
    const preferences = normalizePreferences(JSON.parse(subscriber.preferences_json));
    for (const reminder of reminders) {
      if (!preferenceAllows(preferences, reminder.kind)) continue;
      const eventAt = Number(reminder.eventAt);
      if (eventAt <= now) continue;

      const sentKey = await sentReminderDispatchKey(subscriber.subscriber_id, entityKey, reminder.kind, eventAt);
      const alreadySent = sentKeysSet
        ? sentKeysSet.has(sentKey)
        : Boolean(await env.RATE_LIMITS.prepare('SELECT dispatch_key FROM push_dispatches WHERE dispatch_key = ?1')
          .bind(sentKey).first());
      if (alreadySent) {
        skippedAlreadySentCount += 1;
        continue;
      }

      let leadMinutes = reminder.kind === 'deadline_due'
        ? Math.max(0, Math.min(Number(reminder.leadMinutes || 0), 43_200))
        : preferences.reminderMinutes;
      let dueAt = eventAt - leadMinutes * 60_000;
      let isRecovery = false;
      if (dueAt <= now) {
        const recoveredSoFar = recoveredBySubscriber?.get(subscriber.subscriber_id) || 0;
        if (reminder.kind === 'deadline_due') {
          const fallbackDueAt = eventAt - 60 * 60_000;
          if (fallbackDueAt > now) {
            dueAt = fallbackDueAt;
            leadMinutes = 60;
          } else if (reminder.recoverIfMissed === true && recoveredSoFar < MAX_RECOVERY_JOBS_PER_SYNC) {
            dueAt = now;
            leadMinutes = Math.max(1, Math.round((eventAt - now) / 60_000));
            isRecovery = true;
          } else {
            skippedPastLeadCount += 1;
            continue;
          }
        } else if (reminder.recoverIfMissed === true && recoveredSoFar < MAX_RECOVERY_JOBS_PER_SYNC) {
          dueAt = now;
          leadMinutes = Math.max(1, Math.round((eventAt - now) / 60_000));
          isRecovery = true;
        } else {
          skippedPastLeadCount += 1;
          continue;
        }
      }

      const jobId = (await sha256(`reminder|${subscriber.subscriber_id}|${entityKey}|${reminder.kind}`)).slice(0, 56);
      desiredJobIds.add(jobId);

      const metaJson = buildReminderMetaJson(reminder);
      const existing = existingJobsMap?.get(jobId);
      if (
        existing
        && Number(existing.event_at) === eventAt
        && Number(existing.lead_minutes) === leadMinutes
        && (existing.meta_json || null) === (metaJson || null)
        && (Number(existing.due_at) === dueAt || Number(existing.attempts || 0) > 0)
      ) {
        continue;
      }

      if (isRecovery) {
        recoveredCount += 1;
        recoveredBySubscriber?.set(subscriber.subscriber_id, (recoveredBySubscriber.get(subscriber.subscriber_id) || 0) + 1);
      }

      const stmt = env.RATE_LIMITS.prepare(`
        INSERT OR REPLACE INTO push_jobs
          (job_id, trip_id, subscriber_id, actor_uid, entity_key, kind, event_at, lead_minutes, due_at, attempts, created_at, meta_json)
        VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10)
      `).bind(jobId, tripId, subscriber.subscriber_id, entityKey, reminder.kind, eventAt, leadMinutes, dueAt, now, metaJson);
      if (pendingStatements) pendingStatements.push(stmt);
      else await stmt.run();
      scheduledCount += 1;
    }
  }

  return { desiredJobIds, scheduledCount, recoveredCount, skippedAlreadySentCount, skippedPastLeadCount };
}

const ENTITY_TO_PUSH_VIEW = {
  trasporti: 'trasporti',
  attivita: 'attivita',
  alloggi: 'alloggi',
  tappe: 'tappe',
  ristoranti: 'ristoranti',
  shopping: 'shopping',
};

const COLLAB_LABEL = {trasporti:'Trasporto',attivita:'Attività',alloggi:'Alloggio',tappe:'Tappa',ristoranti:'Ristorante',shopping:'Shopping',note:'Nota',documenti:'Documento'};
const COLLAB_FIELD_LABELS = new Set(['titolo','data','orario','partenza','arrivo','check-in','check-out','luogo','stato','descrizione','durata','note','allegati','pagamento','importo']);
function buildCollaborationMeta(previous, entityKey, canonical, payload, tripId) {
  const prior = Array.isArray(previous?.items) ? previous.items.filter(item=>item && typeof item.key==='string' && typeof item.label==='string').slice(0,30) : [];
  const label = COLLAB_LABEL[canonical] || 'Scheda';
  const data = payload.data || {};
  const safeTitle = ['trasporti','attivita','alloggi','tappe','ristoranti'].includes(canonical)
    ? sanitizeEventLabel(data.titolo || data.title || data.nome || data.name,42) : '';
  const action = payload.action === 'delete' ? 'Rimossa' : payload.changeKind === 'created' ? 'Aggiunta' : 'Aggiornata';
  const fields = Array.isArray(payload.changedFields) ? [...new Set(payload.changedFields.filter(field=>COLLAB_FIELD_LABELS.has(field)))].slice(0,5) : [];
  const priorItem = prior.find(item=>item.key===entityKey);
  const mergedFields = action==='Aggiornata' && priorItem?.action!=='Rimossa' ? [...new Set([...(priorItem?.fields || []),...fields])].filter(field=>COLLAB_FIELD_LABELS.has(field)).slice(0,5) : fields;
  const item = {key:entityKey,label:safeTitle ? label+': '+safeTitle : label,action,fields:mergedFields,view:ENTITY_TO_PUSH_VIEW[canonical] || 'oggi'};
  if (priorItem?.action==='Aggiunta' && action==='Aggiornata') item.action='Aggiunta';
  const items = [...prior.filter(entry=>entry.key!==entityKey),item].slice(-30);
  const actor = sanitizeEventLabel(payload.actorName,30);
  const count = items.length;
  const describe = entry => entry.label+' · '+entry.action.toLowerCase()+(entry.fields?.length && entry.action==='Aggiornata'?' ('+entry.fields.join(', ')+')':'');
  return {
    title: actor ? actor+' ha aggiornato '+(count===1?'il viaggio':count+' schede') : count===1?'Viaggio aggiornato':count+' schede aggiornate',
    body: items.slice(-3).map(describe).join(' · ').slice(0,140),
    url: `${BASE_PATH}?pushView=${count===1?item.view:'oggi'}`,
    tag: `collab-${tripId}`,
    count, items,
  };
}

export async function enqueueLivePushEvent(env, {
  tripId,
  eventType,
  actorUid = null,
  dedupeKey = '',
  photoId = '',
  authorName = '',
  isReply = false,
} = {}) {
  if (!env?.RATE_LIMITS || !tripId) return { queued: false };
  const now = Date.now();
  if (dedupeKey) {
    const dispatchKey = (await sha256(`live_evt|${tripId}|${eventType}|${dedupeKey}`)).slice(0, 56);
    const accepted = await env.RATE_LIMITS.prepare(`
      INSERT OR IGNORE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)
      RETURNING dispatch_key
    `).bind(dispatchKey, tripId, now).first();
    if (!accepted) return { queued: false, duplicate: true };
  }

  const cleanAuthor = sanitizeEventLabel(authorName, 36);
  const cleanPhotoId = typeof photoId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(photoId) ? photoId : '';
  const cleanTargetId = typeof dedupeKey === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(dedupeKey) ? dedupeKey : '';
  let groupKey = `live_msg:${tripId}`;
  let url = `${BASE_PATH}?pushView=live&liveTab=messaggi${cleanTargetId ? `&messageId=${encodeURIComponent(cleanTargetId)}` : ''}`;
  let tag = `live-msg-${tripId}`;
  if (eventType === 'live_photo') {
    groupKey = `live_photo:${tripId}`;
    url = `${BASE_PATH}?pushView=live&liveTab=foto${cleanPhotoId ? `&photoId=${encodeURIComponent(cleanPhotoId)}` : ''}`;
    tag = `live-photo-${tripId}`;
  } else if (eventType === 'live_comment') {
    groupKey = `live_comment:${tripId}:${cleanPhotoId || 'all'}`;
    url = `${BASE_PATH}?pushView=live&liveTab=foto${cleanPhotoId ? `&photoId=${encodeURIComponent(cleanPhotoId)}` : ''}`;
    if (cleanPhotoId && cleanTargetId) url += `&commentId=${encodeURIComponent(cleanTargetId)}`;
    tag = `live-comment-${tripId}-${cleanPhotoId || 'all'}`;
  }

  // Separate authors so coalescing can never turn a self-action into a guest alert.
  const actorGroup = eventType === 'live_photo' ? '' : `|actor:${actorUid ? `uid:${actorUid}` : 'guest'}`;
  const jobId = (await sha256(`live_push|${groupKey}${actorGroup}`)).slice(0, 56);
  const existing = await env.RATE_LIMITS.prepare(
    'SELECT meta_json FROM push_jobs WHERE job_id = ?1'
  ).bind(jobId).first().catch(() => null);
  const prevMeta = parseJobMeta(existing?.meta_json);
  const count = Math.max(1, Number(prevMeta?.count || 0) + 1);

  let title = 'Nuovo messaggio nel LIVE';
  let body = cleanAuthor ? `${cleanAuthor} ha scritto nel Diario LIVE.` : 'Nuovo messaggio dagli ospiti.';
  if (eventType === 'live_photo') {
    title = count > 1 ? `${count} nuove foto nel LIVE` : 'Nuova foto nel LIVE';
    body = count > 1 ? `Sono state pubblicate ${count} nuove foto nel LIVE.` : 'È stato pubblicato un nuovo scatto nel LIVE.';
  } else if (eventType === 'live_comment') {
    title = count > 1 ? `${count} nuovi commenti alle foto` : (isReply ? 'Nuova risposta a una foto' : 'Nuovo commento a una foto');
    body = count > 1
      ? `${count} nuovi commenti su una foto del LIVE.`
      : (cleanAuthor ? `${cleanAuthor} ha commentato una foto.` : 'Nuovo commento su una foto del LIVE.');
  } else if (count > 1) {
    title = `${count} nuovi messaggi nel LIVE`;
    body = `Ci sono ${count} nuovi messaggi nella bacheca LIVE.`;
  } else if (isReply) {
    title = 'Nuova risposta nel LIVE';
    body = cleanAuthor ? `${cleanAuthor} ha risposto a un messaggio nel LIVE.` : 'Nuova risposta nella bacheca LIVE.';
  }

  const metaJson = JSON.stringify({ title, body, url, tag, count });
  const entityKey = `live:${eventType}:${cleanPhotoId || tripId}`.slice(0, 200);
  await env.RATE_LIMITS.prepare(`
    INSERT INTO push_jobs (job_id, trip_id, subscriber_id, actor_uid, entity_key, kind, event_at, lead_minutes, due_at, attempts, created_at, meta_json)
    VALUES (?1, ?2, NULL, ?3, ?4, 'collaboration', NULL, NULL, ?5, 0, ?6, ?7)
    ON CONFLICT(job_id) DO UPDATE SET
      actor_uid = CASE WHEN push_jobs.actor_uid IS NULL OR excluded.actor_uid IS NULL THEN NULL ELSE excluded.actor_uid END,
      due_at = MIN(push_jobs.created_at + 120000, excluded.due_at),
      meta_json = excluded.meta_json
  `).bind(jobId, tripId, actorUid || null, entityKey, now + 20_000, now, metaJson).run();

  return { queued: true, count };
}

async function scheduleMutationJobs(uid, tripId, payload, env) {
  const entityType = String(payload.entityType || '');
  const action = String(payload.action || '');
  const entityId = String(payload.entityId || '');
  const mutationId = String(payload.mutationId || '');
  if (!COLLABORATION_ENTITIES.has(entityType) || !['save', 'delete'].includes(action)
    || !/^[A-Za-z0-9_.:-]{1,200}$/.test(entityId) || !/^[A-Za-z0-9-]{8,100}$/.test(mutationId)) {
    throw new Error('INVALID_MUTATION');
  }
  const dispatchKey = (await sha256(`mutation|${tripId}|${mutationId}`)).slice(0, 56);
  const accepted = await env.RATE_LIMITS.prepare(`
    INSERT OR IGNORE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)
    RETURNING dispatch_key
  `).bind(dispatchKey, tripId, Date.now()).first();
  if (!accepted) return { accepted: true, duplicate: true };

  const entityKey = `${canonicalEntityType(entityType)}:${entityId}`;
  await env.RATE_LIMITS.prepare("DELETE FROM push_jobs WHERE trip_id = ?1 AND entity_key = ?2 AND kind <> 'collaboration'")
    .bind(tripId, entityKey).run();

  let scheduledCount = 0;
  let recoveredCount = 0;
  let skippedPastLeadCount = 0;
  if (action === 'save') {
    const reminders = Array.isArray(payload.reminders) ? payload.reminders.filter(validReminder).slice(0, 3) : [];
    const subscribers = await env.RATE_LIMITS.prepare(
      'SELECT subscriber_id, preferences_json FROM push_subscriptions WHERE trip_id = ?1 AND enabled = 1 LIMIT 20'
    ).bind(tripId).all();
    const res = await upsertReminderJobs({
      tripId,
      entityKey,
      reminders,
      subscribers: subscribers.results || [],
      now: Date.now(),
      env,
    });
    scheduledCount = res.scheduledCount;
    recoveredCount = res.recoveredCount;
    skippedPastLeadCount = res.skippedPastLeadCount;
  }

  const collaborationId = (await sha256(`collaboration|${tripId}|${uid}`)).slice(0, 56);
  const canonical = canonicalEntityType(entityType);
  const existingCollab = await env.RATE_LIMITS.prepare(
    'SELECT meta_json FROM push_jobs WHERE job_id = ?1'
  ).bind(collaborationId).first().catch(() => null);
  const collabMetaJson = JSON.stringify(buildCollaborationMeta(parseJobMeta(existingCollab?.meta_json),entityKey,canonical,payload,tripId));
  await env.RATE_LIMITS.prepare(`
    INSERT INTO push_jobs (job_id, trip_id, subscriber_id, actor_uid, entity_key, kind, event_at, lead_minutes, due_at, attempts, created_at, meta_json)
    VALUES (?1, ?2, NULL, ?3, ?4, 'collaboration', NULL, NULL, ?5, 0, ?6, ?7)
    ON CONFLICT(job_id) DO UPDATE SET due_at = MIN(push_jobs.created_at + 300000, excluded.due_at), meta_json = excluded.meta_json
  `).bind(collaborationId, tripId, uid, entityKey, Date.now() + 90_000, Date.now(), collabMetaJson).run();
  console.info('[push-mutation]', { entityType, action, scheduledCount, recoveredCount, skippedPastLeadCount });
  return { accepted: true, duplicate: false, scheduledCount, recoveredCount, skippedPastLeadCount };
}

async function syncTripReminders(tripId, payload, env) {
  const rawItems = Array.isArray(payload?.items) ? payload.items : null;
  if (!rawItems || rawItems.length > 200) throw new Error('INVALID_REMINDER_SYNC');

  const now = Date.now();
  const subscribersRes = await env.RATE_LIMITS.prepare(
    'SELECT subscriber_id, preferences_json FROM push_subscriptions WHERE trip_id = ?1 AND enabled = 1 LIMIT 20'
  ).bind(tripId).all();
  const subscribers = subscribersRes.results || [];
  if (subscribers.length === 0) {
    return { synced: true, scheduledCount: 0, skippedAlreadySentCount: 0, removedCount: 0 };
  }

  const [existingRes, sentRes] = await Promise.all([
    env.RATE_LIMITS.prepare(
      "SELECT job_id, entity_key, kind, event_at, lead_minutes, due_at, attempts, meta_json FROM push_jobs WHERE trip_id = ?1 AND kind NOT IN ('collaboration', 'new_registration')"
    ).bind(tripId).all(),
    env.RATE_LIMITS.prepare(
      'SELECT dispatch_key FROM push_dispatches WHERE trip_id = ?1'
    ).bind(tripId).all(),
  ]);
  const existingJobsMap = new Map((existingRes.results || []).map(row => [row.job_id, row]));
  const sentKeysSet = new Set((sentRes.results || []).map(row => row.dispatch_key));

  const desiredAll = new Set();
  const pendingStatements = [];
  const recoveredBySubscriber = new Map();
  let scheduledCount = 0;
  let recoveredCount = 0;
  let skippedAlreadySentCount = 0;
  let skippedPastLeadCount = 0;

  for (const item of rawItems) {
    const entityType = String(item?.entityType || '');
    const entityId = String(item?.entityId || '');
    if (!COLLABORATION_ENTITIES.has(entityType) || !/^[A-Za-z0-9_.:-]{1,200}$/.test(entityId)) continue;
    const reminders = Array.isArray(item?.reminders) ? item.reminders.filter(validReminder).slice(0, 3) : [];
    const entityKey = `${canonicalEntityType(entityType)}:${entityId}`;
    const res = await upsertReminderJobs({
      tripId,
      entityKey,
      reminders,
      subscribers,
      existingJobsMap,
      sentKeysSet,
      pendingStatements,
      recoveredBySubscriber,
      now,
      env,
    });
    res.desiredJobIds.forEach(id => desiredAll.add(id));
    scheduledCount += res.scheduledCount;
    recoveredCount += res.recoveredCount;
    skippedAlreadySentCount += res.skippedAlreadySentCount;
    skippedPastLeadCount += res.skippedPastLeadCount;
  }

  let removedCount = 0;
  if (payload?.pruneRemoved !== false) {
    for (const [jobId] of existingJobsMap) {
      if (!desiredAll.has(jobId)) {
        pendingStatements.push(env.RATE_LIMITS.prepare('DELETE FROM push_jobs WHERE job_id = ?1').bind(jobId));
        removedCount += 1;
      }
    }
  }

  await runD1Statements(env.RATE_LIMITS, pendingStatements);
  console.info('[push-sync]', { itemsCount: rawItems.length, scheduledCount, recoveredCount, skippedAlreadySentCount, skippedPastLeadCount, removedCount });

  return { synced: true, scheduledCount, recoveredCount, skippedAlreadySentCount, skippedPastLeadCount, removedCount };
}

// Reuse push storage without changing any trip or storing signup PII.
const REGISTRATION_SCOPE = '@signup';
const registrationOptInKey = (subscriberId) => `signup-opt:${subscriberId}`;

export function isNewRegistration(account, now = Date.now()) {
  const created = Number(account?.createdAt);
  const lastLogin = Number(account?.lastLoginAt);
  return Boolean(account?.localId && account.emailVerified === true &&
    account.providerUserInfo?.some?.(provider => provider.providerId === 'google.com') &&
    Number.isFinite(created) && created > 0 && created <= now &&
    now - created <= 15 * 60_000 && Number.isFinite(lastLogin) &&
    lastLogin >= created && lastLogin - created <= 60_000);
}

export async function queueNewRegistration(account, env, now = Date.now()) {
  if (!isNewRegistration(account, now)) return;
  const db = env.RATE_LIMITS;
  if (!db) throw new Error('PUSH_STORAGE_NOT_CONFIGURED');
  const eventKey = `signup:${await sha256(account.localId)}`;
  // One transaction: a returning or concurrently reporting device cannot recreate jobs.
  await db.batch([
    db.prepare(`
      INSERT OR IGNORE INTO push_jobs (job_id, trip_id, subscriber_id, entity_key, kind, event_at, due_at, attempts, created_at)
      SELECT ?1 || ':' || s.subscriber_id, s.trip_id, s.subscriber_id, ?1,
             'new_registration', ?2, ?3, 0, ?3
      FROM push_subscriptions s
      JOIN push_dispatches o ON o.dispatch_key = 'signup-opt:' || s.subscriber_id
      WHERE s.enabled = 1 AND s.uid <> ?4 AND o.created_at <= ?5
        AND NOT EXISTS (SELECT 1 FROM push_dispatches WHERE dispatch_key = ?1)
      LIMIT 10
    `).bind(eventKey, now + 60 * 60_000, now, account.localId, Number(account.createdAt)),
    db.prepare('INSERT OR IGNORE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)')
      .bind(eventKey, REGISTRATION_SCOPE, now),
  ]);
}

export async function handlePushRequest(path, uid, tripId, payload, env) {
  if (!env.RATE_LIMITS) throw new Error('PUSH_STORAGE_NOT_CONFIGURED');
  if (path === '/v1/push/register') {
    const deviceId = String(payload.deviceId || '');
    if (path === '/v1/push/live-event') {
    const eventType = String(payload?.eventType || '');
    if (!['live_photo', 'live_comment', 'live_guest_msg'].includes(eventType)) {
      throw new Error('INVALID_LIVE_EVENT');
    }
    return enqueueLivePushEvent(env, {
      tripId,
      eventType,
      actorUid: uid,
      dedupeKey: typeof payload?.dedupeKey === 'string' ? payload.dedupeKey.slice(0, 80) : '',
      photoId: typeof payload?.photoId === 'string' ? payload.photoId : '',
      authorName: typeof payload?.authorName === 'string' ? payload.authorName : '',
      isReply: Boolean(payload?.isReply),
    });
  }

  const subscriberId = String(payload.subscriberId || '');
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(deviceId) || subscriberId !== await expectedSubscriberId(uid, tripId, deviceId)
      || !validSubscription(payload.subscription)) throw new Error('INVALID_SUBSCRIPTION');
    const endpointHash = await sha256(payload.subscription.endpoint);
    const preferences = normalizePreferences(payload.preferences);
    if (payload.previousSubscriberId && payload.previousSubscriberId !== subscriberId) {
      await env.RATE_LIMITS.prepare('DELETE FROM push_subscriptions WHERE subscriber_id = ?1 AND uid = ?2')
        .bind(String(payload.previousSubscriberId), uid).run();
    }
    await env.RATE_LIMITS.prepare('DELETE FROM push_subscriptions WHERE endpoint_hash = ?1 AND subscriber_id <> ?2')
      .bind(endpointHash, subscriberId).run();
    await env.RATE_LIMITS.prepare(`
      INSERT OR REPLACE INTO push_subscriptions
        (subscriber_id, trip_id, uid, device_id, endpoint_hash, subscription_json, preferences_json, enabled, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)
    `).bind(subscriberId, tripId, uid, deviceId, endpointHash, JSON.stringify(payload.subscription), JSON.stringify(preferences), Date.now()).run();
    const nowReg = Date.now();
    await env.RATE_LIMITS.prepare(`
      DELETE FROM push_jobs
      WHERE subscriber_id = ?1 AND kind <> 'deadline_due' AND event_at IS NOT NULL AND event_at - (?2 * 60000) <= ?3
    `).bind(subscriberId, preferences.reminderMinutes, nowReg).run();
    await env.RATE_LIMITS.prepare(`
      UPDATE push_jobs
      SET due_at = event_at - (?2 * 60000), lead_minutes = ?2
      WHERE subscriber_id = ?1 AND kind <> 'deadline_due' AND event_at IS NOT NULL
    `).bind(subscriberId, preferences.reminderMinutes).run();
    return { active: true, subscriberId, endpointHash };
  }

  if (path === '/v1/push/mutation') return scheduleMutationJobs(uid, tripId, payload, env);
  if (path === '/v1/push/sync-reminders') return syncTripReminders(tripId, payload, env);

  if (path === '/v1/push/admin-registration-alert') {
    const subscriberId = String(payload.subscriberId || '');
    if (!/^[a-f0-9]{48}$/.test(subscriberId)) throw new Error('INVALID_SUBSCRIPTION');
    const sub = await env.RATE_LIMITS.prepare(
      'SELECT subscriber_id FROM push_subscriptions WHERE subscriber_id = ?1 AND uid = ?2 AND trip_id = ?3 AND enabled = 1'
    ).bind(subscriberId, uid, tripId).first();
    if (!sub) throw new Error('SUBSCRIPTION_NOT_FOUND');
    if (payload.enabled === true && !await canReceiveRegistrationAlerts(uid, env)) throw new Error('NOT_AUTHORIZED');
    const key = registrationOptInKey(subscriberId);
    if (payload.enabled === true) {
      await env.RATE_LIMITS.prepare('INSERT OR IGNORE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)')
        .bind(key, REGISTRATION_SCOPE, Date.now()).run();
    } else if (payload.enabled === false) {
      await env.RATE_LIMITS.prepare('DELETE FROM push_dispatches WHERE dispatch_key = ?1').bind(key).run();
    }
    const optedIn = await env.RATE_LIMITS.prepare('SELECT created_at FROM push_dispatches WHERE dispatch_key = ?1').bind(key).first();
    return { enabled: Boolean(optedIn) };
  }

  if (path === '/v1/push/admin-send') {
    const title = String(payload.title || '').trim().slice(0, 100);
    const body = String(payload.body || '').trim().slice(0, 250);
    const target = payload.target || 'all_subscribers';
    const isDryRun = Boolean(payload.dryRun);

    if (!title || !body) throw new Error('INVALID_PAYLOAD');

    // Anti-spam globale giornaliero: max 100 invii al giorno per Cloudflare Free
    const dailyCount = await env.RATE_LIMITS.prepare(
      'SELECT count(*) as total FROM push_dispatches WHERE trip_id = ?1 AND created_at > ?2'
    ).bind(tripId, Date.now() - 86_400_000).first();
    if (dailyCount && Number(dailyCount.total) >= MAX_DAILY_SENDS) {
      throw new Error('DAILY_PUSH_QUOTA_EXCEEDED');
    }

    // Deduplicazione: stesso titolo e testo inviati entro 60 secondi
    const dispatchTargetKey = target === 'all_trips_broadcast' ? 'all_trips' : tripId;
    const dispatchHash = (await sha256(`admin|${dispatchTargetKey}|${title}|${body}`)).slice(0, 48);
    const recent = await env.RATE_LIMITS.prepare(
      'SELECT created_at FROM push_dispatches WHERE dispatch_key = ?1'
    ).bind(dispatchHash).first();
    if (recent && Date.now() - Number(recent.created_at) < 60_000) {
      return { success: true, duplicate: true, recipientCount: 0, message: 'Notifica identica già registrata di recente (deduplicazione attiva).' };
    }

    // Selezione destinatari autorizzati con consenso esplicito (enabled = 1)
    let queryStr;
    let params = [];
    if (target === 'all_trips_broadcast') {
      // Broadcast globale multi-viaggio con deduplicazione su endpoint_hash
      queryStr = 'SELECT subscriber_id, subscription_json, trip_id FROM push_subscriptions WHERE enabled = 1 GROUP BY endpoint_hash';
    } else if (target === 'custom_uid' && payload.customUid) {
      queryStr = 'SELECT subscriber_id, subscription_json FROM push_subscriptions WHERE trip_id = ?1 AND enabled = 1 AND uid = ?2';
      params = [tripId, String(payload.customUid).trim()];
    } else {
      queryStr = 'SELECT subscriber_id, subscription_json FROM push_subscriptions WHERE trip_id = ?1 AND enabled = 1';
      params = [tripId];
    }
    const subscribers = await env.RATE_LIMITS.prepare(queryStr).bind(...params).all();
    const recipientCount = subscribers.results ? subscribers.results.length : 0;

    if (isDryRun) {
      return {
        success: true,
        dryRun: true,
        recipientCount,
        message: `Simulazione dry-run verificata con successo: ${recipientCount} dispositivi con consenso rilevati. Nessuna notifica reale inviata.`
      };
    }

    // Registra nel log dispatches
    await env.RATE_LIMITS.prepare(
      'INSERT OR REPLACE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)'
    ).bind(dispatchHash, tripId, Date.now()).run();

    let sentCount = 0;
    for (const sub of subscribers.results || []) {
      try {
        await sendPush(JSON.parse(sub.subscription_json), {
          title,
          body,
          url: `${BASE_PATH}?pushView=oggi`,
          tag: `admin-broadcast-${Date.now()}`,
          type: 'announcement'
        }, env);
        sentCount++;
      } catch (err) {
        console.warn('Errore invio singolo push:', err);
      }
    }

    return {
      success: true,
      dryRun: false,
      recipientCount: sentCount,
      message: `Notifica manuale inviata con successo a ${sentCount} dispositivi autorizzati.`
    };
  }

  if (path === '/v1/push/live-event') {
    const eventType = String(payload?.eventType || '');
    if (!['live_photo', 'live_comment', 'live_guest_msg'].includes(eventType)) {
      throw new Error('INVALID_LIVE_EVENT');
    }
    return enqueueLivePushEvent(env, {
      tripId,
      eventType,
      actorUid: uid,
      dedupeKey: typeof payload?.dedupeKey === 'string' ? payload.dedupeKey.slice(0, 80) : '',
      photoId: typeof payload?.photoId === 'string' ? payload.photoId : '',
      authorName: typeof payload?.authorName === 'string' ? payload.authorName : '',
      isReply: Boolean(payload?.isReply),
    });
  }

  const subscriberId = String(payload.subscriberId || '');
  const registration = subscriberId
    ? await env.RATE_LIMITS.prepare('SELECT * FROM push_subscriptions WHERE subscriber_id = ?1').bind(subscriberId).first()
    : null;
  if (path === '/v1/push/status') {
    const active = Boolean(registration && registration.uid === uid && registration.trip_id === tripId
      && registration.device_id === payload.deviceId && registration.endpoint_hash === payload.endpointHash && registration.enabled === 1);
    return { active, reason: active ? 'registered' : 'not-registered', preferences: active ? normalizePreferences(JSON.parse(registration.preferences_json)) : null };
  }
  if (!registration || registration.uid !== uid || registration.trip_id !== tripId) throw new Error('SUBSCRIPTION_NOT_AUTHORIZED');
  if (path === '/v1/push/unregister') {
    await env.RATE_LIMITS.prepare('DELETE FROM push_jobs WHERE subscriber_id = ?1').bind(subscriberId).run();
    await env.RATE_LIMITS.prepare('DELETE FROM push_subscriptions WHERE subscriber_id = ?1').bind(subscriberId).run();
    return { inactive: true };
  }
  if (path === '/v1/push/test') {
    const rateKey = `test:${subscriberId}`;
    const previous = await env.RATE_LIMITS.prepare('SELECT created_at FROM push_dispatches WHERE dispatch_key = ?1').bind(rateKey).first();
    const elapsed = previous ? Date.now() - Number(previous.created_at) : Infinity;
    if (elapsed < 30_000) {
      const waitSeconds = Math.max(1, Math.ceil((30_000 - elapsed) / 1000));
      const err = new Error('PUSH_RATE_LIMITED');
      err.retryAfter = waitSeconds;
      throw err;
    }
    await sendPush(JSON.parse(registration.subscription_json), {
      title: 'Notifica di prova HOUNIGO', body: 'Il dispositivo è registrato per le notifiche del viaggio.',
      url: `${BASE_PATH}?pushView=oggi`, tag: `hounigo-test-${subscriberId}-${Date.now()}`, type: 'test',
    }, env);
    await env.RATE_LIMITS.prepare('INSERT OR REPLACE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)')
      .bind(rateKey, tripId, Date.now()).run();
    return { accepted: true, deliveryConfirmed: false, status: 'accepted' };
  }
  throw new Error('PUSH_ENDPOINT_NOT_FOUND');
}

async function processJob(job, env, membershipCache) {
  if (job.kind !== 'collaboration' && job.event_at != null && Number(job.event_at) <= Date.now()) {
    console.info('[push-cron]', { kind: job.kind, outcome: 'skipped_expired' });
    return;
  }
  const subscribers = job.subscriber_id
    ? { results: [await env.RATE_LIMITS.prepare('SELECT * FROM push_subscriptions WHERE subscriber_id = ?1 AND enabled = 1').bind(job.subscriber_id).first()].filter(Boolean) }
    : await env.RATE_LIMITS.prepare('SELECT * FROM push_subscriptions WHERE trip_id = ?1 AND enabled = 1 LIMIT 20').bind(job.trip_id).all();
  for (const subscriber of subscribers.results || []) {
    if (job.kind === 'collaboration' && subscriber.uid === job.actor_uid) {
      console.info('[push-cron]', { kind: job.kind, outcome: 'skipped_actor' });
      continue;
    }
    if (job.kind === 'new_registration') {
      const currentOptIn = await env.RATE_LIMITS.prepare('SELECT created_at FROM push_dispatches WHERE dispatch_key = ?1')
        .bind(registrationOptInKey(subscriber.subscriber_id)).first();
      if (!currentOptIn || Number(currentOptIn.created_at) > Number(job.created_at)) continue;
      const adminKey = `signup-admin:${subscriber.uid}`;
      if (!membershipCache.has(adminKey)) membershipCache.set(adminKey, await canReceiveRegistrationAlerts(subscriber.uid, env));
      if (!membershipCache.get(adminKey)) continue;
    }
    const preferences = normalizePreferences(JSON.parse(subscriber.preferences_json));
    if (!preferenceAllows(preferences, job.kind)) {
      console.info('[push-cron]', { kind: job.kind, outcome: 'skipped_preference' });
      continue;
    }
    const membershipKey = `${subscriber.trip_id}:${subscriber.uid}`;
    if (!membershipCache.has(membershipKey)) {
      membershipCache.set(membershipKey, await stillAuthorized(subscriber.uid, subscriber.trip_id, env));
    }
    if (!membershipCache.get(membershipKey)) {
      console.info('[push-cron]', { kind: job.kind, outcome: 'skipped_membership' });
      await env.RATE_LIMITS.prepare('DELETE FROM push_subscriptions WHERE subscriber_id = ?1').bind(subscriber.subscriber_id).run();
      continue;
    }
    try {
      const jobMeta = parseJobMeta(job.meta_json);
      await sendPush(JSON.parse(subscriber.subscription_json), {
        ...(job.kind === 'new_registration' ? {
          title: 'Nuova registrazione su HouniGo', body: 'Una persona ha appena creato un account.',
          url: `${BASE_PATH}?pushView=oggi`, type: 'announcement',
        } : genericPayload(job.kind, {
          eventAt: job.event_at,
          ...(jobMeta || {}),
          ...(job.event_title ? { title: job.event_title } : {}),
          ...(job.local_time ? { localTime: job.local_time } : {}),
        })),
        tag: `hounigo-${job.kind}-${job.job_id}`,
      }, env);
      console.info('[push-cron]', { kind: job.kind, outcome: 'sent' });
      if (job.kind !== 'collaboration' && job.kind !== 'new_registration' && job.event_at != null && job.entity_key) {
        const sentKey = await sentReminderDispatchKey(subscriber.subscriber_id, job.entity_key, job.kind, Number(job.event_at));
        await env.RATE_LIMITS.prepare('INSERT OR IGNORE INTO push_dispatches (dispatch_key, trip_id, created_at) VALUES (?1, ?2, ?3)')
          .bind(sentKey, job.trip_id, Date.now()).run();
      }
    } catch (error) {
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        console.info('[push-cron]', { kind: job.kind, outcome: `apns_gone_${error.statusCode}` });
        await env.RATE_LIMITS.prepare('DELETE FROM push_subscriptions WHERE subscriber_id = ?1').bind(subscriber.subscriber_id).run();
        continue;
      }
      throw error;
    }
  }
}

export async function dispatchDuePushJobs(env) {
  const jobs = await env.RATE_LIMITS.prepare('SELECT * FROM push_jobs WHERE due_at <= ?1 ORDER BY due_at LIMIT ?2')
    .bind(Date.now(), MAX_JOBS_PER_DISPATCH).all();
  const membershipCache = new Map();
  for (const job of jobs.results || []) {
    try {
      await processJob(job, env, membershipCache);
      await env.RATE_LIMITS.prepare('DELETE FROM push_jobs WHERE job_id = ?1').bind(job.job_id).run();
    } catch (error) {
      const attempts = Number(job.attempts || 0) + 1;
      console.warn('[push-cron] job deferred', {
        kind: job.kind,
        attempts,
        reason: safeCronErrorReason(error),
      });
      if (attempts >= 3) await env.RATE_LIMITS.prepare('DELETE FROM push_jobs WHERE job_id = ?1').bind(job.job_id).run();
      else await env.RATE_LIMITS.prepare('UPDATE push_jobs SET attempts = ?2, due_at = ?3 WHERE job_id = ?1')
        .bind(job.job_id, attempts, Date.now() + 5 * 60_000).run();
    }
  }
}

export const pushTestHelpers = {
  normalizePreferences,
  preferenceAllows,
  validSubscription,
  validReminder,
  genericPayload,
  buildCollaborationMeta,
  formatActualLeadText,
  upsertReminderJobs,
  parseServiceAccountConfig,
  safeCronErrorReason,
  stillAuthorized,
};
