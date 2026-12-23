import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { getOrCreateDeviceId } from '../utils/deviceSession';
import { getTripConfig } from '../utils/tripConfig';
import { BACKGROUND_PUSH_ENABLED, PUSH_WORKER_URL } from '../config/freeArchitecture';
import {
  buildPushDayContext,
  collectTripPushReminderItems,
  diagnoseClientPushReminders,
  type ClientPushSyncItem,
  type PushReminderSkipReason,
  type TimeZoneSource,
} from '../utils/pushReminders';
import { isCloudAuthorized } from '../utils/useAuthIdentity';
import { getActiveTripId, idbReadCollectionsForTrip, STORES } from '../storage/indexedDB';

export interface PushPreferences {
  transports: boolean;
  activities: boolean;
  lodging: boolean;
  deadlines: boolean;
  collaboration: boolean;
  reminderMinutes: number;
}

export interface StoredPushRegistration {
  subscriberId: string;
  tripId: string;
  deviceId: string;
  uid: string;
  endpointHash: string;
  preferences: PushPreferences;
}

export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  transports: true,
  activities: true,
  lodging: true,
  deadlines: true,
  collaboration: true,
  reminderMinutes: 60,
};

const STORAGE_KEY = 'hounigo_push_registration_v2';
const COLLABORATION_ENTITIES = new Set([
  'trasporto', 'trasporti', 'attivita', 'activity', 'alloggio', 'alloggi',
  'tappa', 'tappe', 'ristorante', 'ristoranti', 'shopping', 'note', 'nota', 'documenti'
]);

/**
 * Garantisce la presenza di un utente Firebase autenticato per le notifiche push.
 * Attende sempre il ripristino della sessione persistente (Google, email, token)
 * e NON sostituisce mai un'identità esistente con un accesso anonimo effimero.
 */
async function ensurePushAuthUser() {
  if (auth.currentUser && !auth.currentUser.isAnonymous) {
    return auth.currentUser;
  }

  // 1. Attendi il completamento del ripristino auth locale da IndexedDB (PWA / iOS WebKit)
  if (typeof (auth as any)?.authStateReady === 'function') {
    try {
      await (auth as any).authStateReady();
    } catch { }
  }

  if (auth.currentUser && !auth.currentUser.isAnonymous) {
    return auth.currentUser;
  }

  // 2. Attesa non distruttiva del listener onAuthStateChanged
  await new Promise<void>((resolve) => {
    let resolved = false;
    const unsub = auth.onAuthStateChanged((user: User | null) => {
      if (!resolved && user && !user.isAnonymous) {
        resolved = true;
        unsub();
        resolve();
      }
    });
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        unsub();
        resolve();
      }
    }, 3000);
  });

  if (auth.currentUser && !auth.currentUser.isAnonymous) {
    return auth.currentUser;
  }

  // 3. Se è presente un utente la cui identità coincide con l'autorizzazione verificata locale del viaggio:
  if (auth.currentUser) {
    const tripConfig = getTripConfig();
    const tripId = tripConfig?.id?.trim() || '0000';
    const verified = (await import('../utils/useAuthIdentity')).getVerifiedTripAuth(tripId);
    if (verified && verified.uid === auth.currentUser.uid && ['owner', 'copilota'].includes(verified.role)) {
      return auth.currentUser;
    }
  }

  // 4. Se nessun account autorizzato è presente, solleva errore diagnostico dettagliato
  if (!auth.currentUser) {
    throw new Error('Accedi con il tuo account Organizzatore o Copilota (Google o Email) per attivare le notifiche del viaggio.');
  }
  throw new Error('La sessione attiva non è autorizzata come Organizzatore o Copilota del viaggio sul server push.');
}

const PUSH_TEST_COOLDOWN_MS = 30_000;
const PUSH_TEST_STORAGE_KEY = 'hounigo_push_test_last_sent';

export function getPushTestRemainingSeconds(): number {
  if (typeof sessionStorage === 'undefined') return 0;
  const raw = sessionStorage.getItem(PUSH_TEST_STORAGE_KEY);
  if (!raw) return 0;
  const elapsed = Date.now() - Number(raw);
  if (elapsed >= PUSH_TEST_COOLDOWN_MS || isNaN(elapsed)) {
    sessionStorage.removeItem(PUSH_TEST_STORAGE_KEY);
    return 0;
  }
  return Math.max(1, Math.ceil((PUSH_TEST_COOLDOWN_MS - elapsed) / 1000));
}

export function recordPushTestSent(remainingSeconds?: number): void {
  if (typeof sessionStorage === 'undefined') return;
  const targetMs = (typeof remainingSeconds === 'number' && remainingSeconds > 0)
    ? remainingSeconds * 1000
    : PUSH_TEST_COOLDOWN_MS;
  const effectiveTimestamp = Date.now() - (PUSH_TEST_COOLDOWN_MS - targetMs);
  sessionStorage.setItem(PUSH_TEST_STORAGE_KEY, String(effectiveTimestamp));
}

type PushScope = { tripId: string; uid: string };
function assertPushScope(scope: PushScope, authorized = false, accountOnly = false): void {
  const activeMatches = (getTripConfig()?.id?.trim() || '0000') === scope.tripId && getActiveTripId() === scope.tripId;
  if (!scope.uid || auth?.currentUser?.uid !== scope.uid || (!accountOnly && !activeMatches) ||
      (authorized && !isCloudAuthorized(scope.tripId))) {
    throw new Error('Sessione o viaggio cambiati. Riprova dalla sezione notifiche.');
  }
}

async function callPush<T>(action: string, payload: Record<string, unknown>, scope: PushScope, authorized = false): Promise<T> {
  // Signup opt-in is platform-admin-only on the worker and tied to the
  // exact stored subscription, independently of the currently viewed trip.
  const accountOnly = action === 'admin-registration-alert';
  if (!BACKGROUND_PUSH_ENABLED || !PUSH_WORKER_URL) throw new Error('Servizio push gratuito non ancora attivo.');
  assertPushScope(scope, authorized, accountOnly);
  const user = await ensurePushAuthUser();
  if (user.uid !== scope.uid) throw new Error('Account notifiche cambiato.');
  assertPushScope(scope, authorized, accountOnly);
  const token = await user.getIdToken();
  assertPushScope(scope, authorized, accountOnly);
  const response = await fetch(`${PUSH_WORKER_URL}/${action}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({})) as T & { error?: string; retryAfter?: number };
  assertPushScope(scope, authorized, accountOnly);
  if (!response.ok) {
    const rawError = result.error || 'Servizio push non disponibile.';
    let errMessage = rawError;
    const isRateLimited = response.status === 429 || rawError === 'PUSH_RATE_LIMITED' || rawError.includes('RATE_LIMITED');
    const retrySeconds = result.retryAfter || 30;
    if (isRateLimited) {
      errMessage = `Limite anti-spam attivo: attendi ancora ${retrySeconds} secondi prima di richiedere un'altra notifica di prova.`;
    }
    const err: any = new Error(errMessage);
    err.status = response.status;
    err.code = isRateLimited ? 'PUSH_RATE_LIMITED' : (result.error || 'PUSH_ERROR');
    err.retryAfter = retrySeconds;
    throw err;
  }
  return result;
}

async function sha256(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Crittografia browser non disponibile.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function getPushIdentity(endpoint?: string) {
  const tripId = getTripConfig()?.id?.trim() || '0000';
  const previousUid = auth?.currentUser?.uid;
  const user = await ensurePushAuthUser();
  const uid = user.uid;
  if (previousUid && previousUid !== uid) throw new Error('Account notifiche cambiato.');
  assertPushScope({tripId,uid});
  const deviceId = getOrCreateDeviceId();
  const subscriberId = (await sha256(`${uid}\n${tripId}\n${deviceId}`)).slice(0, 48);
  const endpointHash = endpoint ? await sha256(endpoint) : '';
  assertPushScope({tripId,uid});
  return { uid, tripId, deviceId, subscriberId, endpointHash };
}

export function readStoredPushRegistration(): StoredPushRegistration | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) as StoredPushRegistration : null;
  } catch {
    return null;
  }
}

export function saveStoredPushRegistration(value: StoredPushRegistration): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function clearStoredPushRegistration(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function getRegistrationPushSetting(registration: StoredPushRegistration, enabled?: boolean) {
  return callPush<{ enabled: boolean }>('admin-registration-alert', {
    tripId: registration.tripId,
    subscriberId: registration.subscriberId,
    ...(typeof enabled === 'boolean' ? { enabled } : {}),
  }, registration);
}

export async function registerPushOnServer(subscription: PushSubscription, preferences: PushPreferences) {
  const identity = await getPushIdentity(subscription.endpoint);
  const previous = readStoredPushRegistration();
  const data = await callPush<{ active?: boolean }>('register', {
    tripId: identity.tripId,
    deviceId: identity.deviceId,
    subscriberId: identity.subscriberId,
    previousSubscriberId: previous && previous.uid === identity.uid ? previous.subscriberId : null,
    subscription: subscription.toJSON(),
    preferences,
    userAgent: navigator.userAgent,
  }, identity);
  if (data.active !== true) throw new Error('Il server non ha confermato la subscription.');
  const stored: StoredPushRegistration = { ...identity, preferences };
  saveStoredPushRegistration(stored);
  return stored;
}

export async function checkPushOnServer(subscription: PushSubscription) {
  const identity = await getPushIdentity(subscription.endpoint);
  const data = await callPush<{ active: boolean; reason?: string; preferences?: PushPreferences | null }>('status', identity, identity);
  return { identity, ...data };
}

export async function unregisterPushOnServer(subscriberId: string): Promise<void> {
  const identity = await getPushIdentity();
  if (subscriberId !== identity.subscriberId) throw new Error('Subscription associata a un altro viaggio o account.');
  await callPush('unregister', { tripId: identity.tripId, subscriberId }, identity);
}

export async function sendPushTestOnServer(subscriberId: string) {
  const identity = await getPushIdentity();
  if (subscriberId !== identity.subscriberId) throw new Error('Subscription associata a un altro viaggio o account.');
  return callPush<{ accepted: boolean; deliveryConfirmed: false; status: string }>('test', {
    tripId: identity.tripId,
    subscriberId,
  }, identity);
}

const REMINDER_SYNC_STORAGE_PREFIX = 'hounigo_push_reminders_sync_v1_';
const PUSH_DIAGNOSTICS_KEY = 'hounigo_push_diagnostics_v1';
const LAST_DEVICE_TZ_KEY = 'hounigo_last_device_tz_v1';
const REMINDER_SYNC_TTL_MS = 12 * 60 * 60 * 1000;
const inFlightReminderSync = new Map<string, Promise<void>>();

export function getDeviceTimeZone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz.includes('/') ? tz : null;
  } catch {
    return null;
  }
}

export function detectDeviceTimeZoneChange(): {
  currentTz: string | null;
  previousTz: string | null;
  changed: boolean;
} {
  const currentTz = getDeviceTimeZone();
  if (!currentTz || typeof localStorage === 'undefined') {
    return { currentTz, previousTz: null, changed: false };
  }
  try {
    const previousTz = localStorage.getItem(LAST_DEVICE_TZ_KEY);
    if (!previousTz) {
      localStorage.setItem(LAST_DEVICE_TZ_KEY, currentTz);
      return { currentTz, previousTz: null, changed: false };
    }
    if (previousTz !== currentTz) {
      localStorage.setItem(LAST_DEVICE_TZ_KEY, currentTz);
      return { currentTz, previousTz, changed: true };
    }
    return { currentTz, previousTz, changed: false };
  } catch {
    return { currentTz, previousTz: null, changed: false };
  }
}

export interface PushDiagnosticEntry {
  ts: number;
  stage: 'mutation' | 'sync_reminders' | 'sync_deferred' | 'cloud_sync_error';
  entityType?: string;
  skipReason?: PushReminderSkipReason;
  reminderCount: number;
  scheduledCount?: number;
  recoveredCount?: number;
  skippedPastLeadCount?: number;
  removedCount?: number;
  appliedTimeZone?: string | null;
  timeZoneSource?: TimeZoneSource;
  recoveryReason?: string;
  error?: string;
}

export function recordPushSyncDiagnostic(input: {
  stage: 'sync_deferred' | 'cloud_sync_error';
  entityType?: string;
  error: string;
}): void {
  appendPushDiagnostic({
    ts: Date.now(),
    stage: input.stage,
    entityType: input.entityType,
    reminderCount: 0,
    error: String(input.error || '').slice(0, 60),
  });
}

export function readPushDiagnostics(): PushDiagnosticEntry[] {
  try {
    const raw = localStorage.getItem(PUSH_DIAGNOSTICS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendPushDiagnostic(entry: PushDiagnosticEntry): void {
  try {
    const next = [...readPushDiagnostics(), entry].slice(-20);
    localStorage.setItem(PUSH_DIAGNOSTICS_KEY, JSON.stringify(next));
  } catch {
    // storage non disponibile
  }
}

async function buildMutationDayContext(deviceTimeZone: string | null, scope: PushScope) {
  assertPushScope(scope,true);
  const [giorni,tappe,trasporti,alloggi,settings] = await idbReadCollectionsForTrip(scope.tripId,[
    STORES.GIORNI,STORES.TAPPE,STORES.TRASPORTI,STORES.ALLOGGI,STORES.SETTINGS,
  ]) as Array<Array<Record<string,unknown>>>;
  assertPushScope(scope,true);
  const tombstones = new Set(settings.map(record=>record.id).filter(id=>typeof id==='string' && id.startsWith('tombstone_')));
  const active = (entity:string,records:Array<Record<string,unknown>>) => records.filter(record=>record && !tombstones.has(`tombstone_${entity}_${record.id}`));
  const tList=active('trasporti',trasporti),aList=active('alloggi',alloggi);
  const ctx=buildPushDayContext({giorni:active('giorni',giorni),tappe:active('tappe',tappe),trasporti:tList,alloggi:aList},deviceTimeZone);
  return {...ctx,trasporti:tList,alloggi:aList};
}

// Only field labels, never previous/new values, leave the device in the change summary.
const COLLABORATION_FIELD_GROUPS: Record<string,string[]> = {
  titolo:['titolo','title','nome','name'], data:['data','date','startDate','endDate','departureDate','arrivalDate','checkInDate','checkOutDate'],
  orario:['orario','time','orarioInizio','orarioFine','orarioRitrovo','startTime','endTime','timeStatus'],
  partenza:['departureTime','departureLocation','partenza'], arrivo:['arrivalTime','arrivalLocation','arrivo'],
  'check-in':['checkInTime','checkIn'], 'check-out':['checkOutTime','checkOut'],
  luogo:['location','luogo','indirizzo','address','citta','city'], stato:['status','stato','completed','done'],
  descrizione:['description','descrizione'], durata:['duration','durata'], note:['notes','note','noteCopilota','copilotNotes'],
  allegati:['attachments'], pagamento:['paymentStatus','paid','pagato','statoPagamento'], importo:['price','cost','amount','prezzo','importo','costo']
};
export function describeCollaborationFields(before: Record<string,unknown>, after: Record<string,unknown>): string[] {
  const differs = (key:string) => {
    if (!Object.prototype.hasOwnProperty.call(after,key) || after[key] === undefined) return false;
    const a=before[key] ?? '', b=after[key] ?? '';
    if (key === 'attachments') {
      const ids=(v:unknown)=>Array.isArray(v)?v.map(item=>String(item?.id||'')).sort().join('|'):'';
      return ids(a)!==ids(b);
    }
    if (typeof a === 'object' || typeof b === 'object') return false;
    return a!==b;
  };
  return Object.entries(COLLABORATION_FIELD_GROUPS).filter(([,keys])=>keys.some(differs)).map(([label])=>label);
}
export async function recordPushMutation(input: {
  tripId: string;
  entityType: string;
  action: 'save' | 'delete';
  entityId: string;
  mutationId: string;
  changeKind?: 'created' | 'updated';
  changedFields?: string[];
  data?: Record<string, unknown>;
}): Promise<void> {
  if (!BACKGROUND_PUSH_ENABLED || !COLLABORATION_ENTITIES.has(input.entityType)) return;
  if (!auth.currentUser) {
    appendPushDiagnostic({
      ts: Date.now(),
      stage: 'mutation',
      entityType: input.entityType,
      reminderCount: 0,
      error: 'auth_missing',
    });
    return;
  }
  // Non consentire broadcast di notifiche di mutazione a viewer, ospiti sola lettura o non autorizzati
  if (!isCloudAuthorized(input.tripId)) {
    appendPushDiagnostic({
      ts: Date.now(),
      stage: 'mutation',
      entityType: input.entityType,
      reminderCount: 0,
      error: 'not_authorized',
    });
    console.warn(`[PushService] Mutazione push ignorata per ${input.entityType}: permessi di scrittura assenti per viaggio ${input.tripId}.`);
    return;
  }
  const actorUid = auth.currentUser.uid;
  const scope = {tripId:input.tripId,uid:actorUid};
  try { assertPushScope(scope,true); } catch { return; }
  const actorName = auth.currentUser.displayName?.trim().split(/\s+/)[0] || undefined;
  const deviceTimeZone = getDeviceTimeZone();
  const dayContext = input.action === 'save' && input.data
    ? await buildMutationDayContext(deviceTimeZone,scope)
    : undefined;
  const diagnosis = input.action === 'save' && input.data
    ? diagnoseClientPushReminders(input.entityType, input.data, {
        dayLocationsByDate: dayContext?.dayLocationsByDate,
        multiTzDates: dayContext?.multiTzDates,
        hasForeignTripContext: dayContext?.hasForeignTripContext,
        trasporti: dayContext?.trasporti,
        alloggi: dayContext?.alloggi,
        deviceTimeZone,
      })
    : { reminders: [], skipReason: 'ok' as PushReminderSkipReason, appliedTimeZone: null as string | null, timeZoneSource: 'none' as TimeZoneSource };
  const reminders = diagnosis.reminders;
  if (auth.currentUser?.uid !== actorUid || !isCloudAuthorized(input.tripId)) return;
  try {
    // The deployed worker only consumes a short title for eligible card types.
    // Never transmit the full record (PNR, prices, private notes, document bytes).
    const { data, tripId, entityType, action, entityId, mutationId, changeKind, changedFields } = input;
    const labelTypes = new Set(['trasporto','trasporti','attivita','activity','alloggio','alloggi','tappa','tappe','ristorante','ristoranti']);
    const rawTitle = data?.titolo || data?.title || data?.nome || data?.name;
    const title = input.action === 'save' && labelTypes.has(input.entityType) && typeof rawTitle === 'string'
      ? rawTitle.trim().slice(0,42) : '';
    const res = await callPush<{ scheduledCount?: number; recoveredCount?: number; skippedPastLeadCount?: number }>('mutation', {
      tripId, entityType, action, entityId, mutationId, changeKind, changedFields,
      ...(title ? {data:{title}} : {}), actorName, reminders,
    }, scope, true);
    appendPushDiagnostic({
      ts: Date.now(),
      stage: 'mutation',
      entityType: input.entityType,
      skipReason: diagnosis.skipReason,
      reminderCount: reminders.length,
      scheduledCount: res?.scheduledCount,
      recoveredCount: res?.recoveredCount,
      skippedPastLeadCount: res?.skippedPastLeadCount,
      appliedTimeZone: diagnosis.appliedTimeZone ?? null,
      timeZoneSource: diagnosis.timeZoneSource,
    });
  } catch (err: any) {
    appendPushDiagnostic({
      ts: Date.now(),
      stage: 'mutation',
      entityType: input.entityType,
      skipReason: diagnosis.skipReason,
      reminderCount: reminders.length,
      appliedTimeZone: diagnosis.appliedTimeZone ?? null,
      timeZoneSource: diagnosis.timeZoneSource,
      error: String(err?.code || err?.message || 'PUSH_MUTATION_FAILED').slice(0, 60),
    });
    throw err;
  }
}

export async function collectLocalTripPushSyncItems(options: {
  recoverIfMissed?: boolean;
  deviceTimeZone?: string | null;
  scope?: PushScope;
} = {}): Promise<ClientPushSyncItem[]> {
  const scope = options.scope || {tripId:getActiveTripId(),uid:auth?.currentUser?.uid || ''};
  assertPushScope(scope, true);
  // One strict, trip-pinned IDB transaction; the UI's convenient getters may
  // return [] after an error and are not an authoritative reconciliation source.
  const [giorni, trasporti, attivita, alloggi, ristoranti, tappe, shopping, notes, settings] = await idbReadCollectionsForTrip(scope.tripId, [
    STORES.GIORNI, STORES.TRASPORTI, STORES.ATTIVITA, STORES.ALLOGGI, STORES.RISTORANTI,
    STORES.TAPPE, STORES.SHOPPING, STORES.NOTE, STORES.SETTINGS,
  ]) as Array<Array<Record<string, unknown>>>;
  assertPushScope(scope,true);
  const tombstones = new Set(settings.map(record=>record.id).filter(id=>typeof id==='string' && id.startsWith('tombstone_')));
  const active = (entity: string, records: Array<Record<string,unknown>>) => records.filter(record=>record && !tombstones.has(`tombstone_${entity}_${record.id}`));
  const deviceTimeZone = options.deviceTimeZone !== undefined ? options.deviceTimeZone : getDeviceTimeZone();
  return collectTripPushReminderItems({
    giorni:active('giorni',giorni), trasporti:active('trasporti',trasporti), attivita:active('attivita',attivita),
    alloggi:active('alloggi',alloggi), ristoranti:active('ristoranti',ristoranti), tappe:active('tappe',tappe),
    shopping:active('shopping',shopping), note:active('note',notes).filter(record=>record.recordKind==='scadenza'),
  }, Date.now(), {deviceTimeZone,recoverIfMissed:options.recoverIfMissed});
}

export async function syncPushRemindersFromStorage(options: {
  force?: boolean;
  preferences?: PushPreferences;
  recoveryReason?: string;
} = {}): Promise<void> {
  if (!BACKGROUND_PUSH_ENABLED || typeof localStorage === 'undefined') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const stored = readStoredPushRegistration();
  if (!stored) return;
  const tripId = getTripConfig()?.id?.trim() || '0000';
  const scope = {tripId,uid:auth?.currentUser?.uid || ''};
  if (!auth?.currentUser || auth.currentUser.isAnonymous || stored.uid !== scope.uid || stored.tripId !== tripId) return;
  try { assertPushScope(scope,true); } catch { return; }
  const flightKey = JSON.stringify([scope.uid,tripId,stored.subscriberId]);
  const existing = inFlightReminderSync.get(flightKey);
  if (existing) return existing;
  const run = (async () => {
    const tzCheck = detectDeviceTimeZoneChange();
    const effectiveRecoveryReason = options.recoveryReason || (tzCheck.changed ? 'device_tz_changed' : undefined);
    const shouldForce = Boolean(options.force || tzCheck.changed);
    const currentDeviceTz = tzCheck.currentTz || getDeviceTimeZone();
    try {
      const items = await collectLocalTripPushSyncItems({
        deviceTimeZone: currentDeviceTz,
        recoverIfMissed: Boolean(effectiveRecoveryReason), scope,
      });
      const prefs = options.preferences || stored.preferences || DEFAULT_PUSH_PREFERENCES;
      const fingerprintPayload = JSON.stringify({
        tripId,
        subscriberId: stored.subscriberId,
        deviceTz: currentDeviceTz,
        prefs: {
          transports: prefs.transports,
          activities: prefs.activities,
          lodging: prefs.lodging,
          deadlines: prefs.deadlines,
          reminderMinutes: prefs.reminderMinutes,
        },
        items,
      });
      const fingerprint = await sha256(fingerprintPayload);
      const cacheKey = `${REMINDER_SYNC_STORAGE_PREFIX}${tripId}_${stored.subscriberId}`;
      if (!shouldForce) {
        try {
          const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null') as { fingerprint?: string; syncedAt?: number } | null;
          if (cached && cached.fingerprint === fingerprint && Date.now() - Number(cached.syncedAt || 0) < REMINDER_SYNC_TTL_MS) {
            return;
          }
        } catch {
          // cache assente o non leggibile: prosegui con la sincronizzazione
        }
      }
      const syncPayload = items.slice(0, 200);
      const res = await callPush<{ scheduledCount?: number; recoveredCount?: number; skippedPastLeadCount?: number; removedCount?: number }>('sync-reminders', {
        tripId,
        subscriberId: stored.subscriberId,
        items: syncPayload,
        // This is a local snapshot, not proof of complete cloud membership data.
        // Missing entities must not delete all other devices' reminders. Explicit
        // confirmed mutations retain their existing server-side cancellation path.
        pruneRemoved: false,
      }, scope, true);
      appendPushDiagnostic({
        ts: Date.now(),
        stage: 'sync_reminders',
        reminderCount: syncPayload.length,
        scheduledCount: res?.scheduledCount,
        recoveredCount: res?.recoveredCount,
        skippedPastLeadCount: res?.skippedPastLeadCount,
        removedCount: res?.removedCount,
        appliedTimeZone: currentDeviceTz,
        recoveryReason: effectiveRecoveryReason,
      });
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ fingerprint, syncedAt: Date.now() }));
      } catch {
        // quota storage ignorabile
      }
    } catch (err: any) {
      appendPushDiagnostic({
        ts: Date.now(),
        stage: 'sync_reminders',
        reminderCount: 0,
        appliedTimeZone: currentDeviceTz,
        recoveryReason: effectiveRecoveryReason,
        error: String(err?.code || err?.message || 'SYNC_REMINDERS_FAILED').slice(0, 60),
      });
    }
  })().finally(() => {
    if (inFlightReminderSync.get(flightKey) === run) inFlightReminderSync.delete(flightKey);
  });
  inFlightReminderSync.set(flightKey, run);
  return run;
}

export async function recordLivePushEvent(input: {
  tripId: string;
  eventType: 'live_photo' | 'live_comment' | 'live_guest_msg';
  dedupeKey?: string;
  photoId?: string;
  authorName?: string;
  isReply?: boolean;
}): Promise<void> {
  if (!BACKGROUND_PUSH_ENABLED || !input.tripId) return;
  const user = auth.currentUser;
  if (!user || user.isAnonymous || !isCloudAuthorized(input.tripId)) return;
  try {
    await callPush('live-event', {
      tripId: input.tripId,
      eventType: input.eventType,
      dedupeKey: input.dedupeKey || '',
      photoId: input.photoId || '',
      authorName: input.authorName || '',
      isReply: Boolean(input.isReply),
    }, {tripId:input.tripId,uid:user.uid}, true);
  } catch {
    // Non bloccare mai l'azione LIVE se la notifica push fallisce
  }
}
