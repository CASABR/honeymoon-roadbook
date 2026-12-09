import type { LiveGpsLease } from './liveGpsService';

export type LiveGpsStopStatus = 'paused' | 'stopped';
type LeaseIdentity = Pick<LiveGpsLease, 'holderUid' | 'holderDeviceId' | 'expiresAt' | 'updatedAt'>;
export type LiveGpsStopIntent = {
  status: LiveGpsStopStatus;
  phase: 'pending' | 'failed' | 'confirmed' | 'superseded';
  lease: { holderUid: string; holderDeviceId: string; expiresAtMs: number; updatedAtMs: number };
  requestedAt: number;
  attempts: number;
  retryAfter: number;
  version: string;
};

const prefix = 'hounigo_gps_stop_intent_v1:';
const memory = new Map<string, LiveGpsStopIntent>();
const listeners = new Set<() => void>();
const inFlight = new Set<string>();
const delays = [3_000, 12_000, 45_000];
const maxAttempts = delays.length + 1;
let sequence = 0;
const key = (tripId: string, requesterUid: string) => prefix + JSON.stringify([tripId, requesterUid]);
const notify = () => listeners.forEach(listener => { try { listener(); } catch { /* isolate UI listeners */ } });

function persist(itemKey: string, intent: LiveGpsStopIntent): boolean {
  let durable = false;
  try {
    localStorage.setItem(itemKey, JSON.stringify(intent));
    memory.delete(itemKey);
    durable = true;
  } catch {
    // At least preserve ordering and the explicit stop for this tab.
    memory.set(itemKey, intent);
  }
  notify();
  return durable;
}

export function readLiveGpsStopIntent(tripId: string, requesterUid: string): LiveGpsStopIntent | null {
  const itemKey = key(tripId, requesterUid);
  const local = memory.get(itemKey);
  if (local) return local;
  try {
    const value = JSON.parse(localStorage.getItem(itemKey) || 'null') as LiveGpsStopIntent | null;
    if (!value || !['paused','stopped'].includes(value.status)
        || !['pending','failed','confirmed','superseded'].includes(value.phase)
        || typeof value.lease?.holderUid !== 'string' || typeof value.lease?.holderDeviceId !== 'string'
        || !Number.isFinite(value.lease?.expiresAtMs) || !Number.isFinite(value.lease?.updatedAtMs) || !Number.isFinite(value.requestedAt)
        || !Number.isInteger(value.attempts) || value.attempts < 0 || !Number.isFinite(value.retryAfter)
        || typeof value.version !== 'string') return null;
    return value;
  } catch { return null; }
}

export function hasPendingLiveGpsStopIntent(tripId: string, requesterUid: string): boolean {
  const phase = readLiveGpsStopIntent(tripId, requesterUid)?.phase;
  return phase === 'pending' || phase === 'failed';
}

/** Explicit local stop prevents auto-sharing, even if the separate local flags could not be saved. */
export function hasLiveGpsStopBarrier(tripId: string, requesterUid: string): boolean {
  return readLiveGpsStopIntent(tripId, requesterUid) !== null;
}

export function subscribeLiveGpsStopIntent(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (!event.key || event.key.startsWith(prefix)) listener(); };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

export function queueLiveGpsStopIntent(tripId: string, requesterUid: string, status: LiveGpsStopStatus, lease: LeaseIdentity): boolean {
  const expiresAtMs = lease?.expiresAt?.getTime();
  const updatedAtMs = lease?.updatedAt?.getTime();
  if (!tripId || !requesterUid || !lease?.holderUid || !lease?.holderDeviceId || !Number.isFinite(expiresAtMs) || !Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return false;
  const previous = readLiveGpsStopIntent(tripId, requesterUid);
  if (previous?.status === 'stopped' && status === 'paused' && hasPendingLiveGpsStopIntent(tripId, requesterUid)) {
    // A second click must never downgrade a pending STOP for this lease.
    if (sameLease(previous, lease)) return !memory.has(key(tripId, requesterUid));
  }
  return persist(key(tripId, requesterUid), {
    status,
    phase: 'pending',
    lease: { holderUid: lease.holderUid, holderDeviceId: lease.holderDeviceId, expiresAtMs, updatedAtMs },
    requestedAt: Date.now(),
    retryAfter: 0,
    attempts: 0,
    version: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID() : Date.now() + ':' + (++sequence),
  });
}

function sameLease(intent: LiveGpsStopIntent, lease: LeaseIdentity): boolean {
  return intent.lease.holderUid === lease.holderUid
    && intent.lease.holderDeviceId === lease.holderDeviceId
    && intent.lease.expiresAtMs === lease.expiresAt.getTime()
    && intent.lease.updatedAtMs === lease.updatedAt.getTime();
}

export function retryLiveGpsStopIntent(tripId: string, requesterUid: string): void {
  const current = readLiveGpsStopIntent(tripId, requesterUid);
  if (!current || current.phase !== 'failed') return;
  persist(key(tripId, requesterUid), { ...current, phase: 'pending', attempts: 0, retryAfter: 0 });
}

export function clearLiveGpsStopIntent(tripId: string, requesterUid: string): void {
  if (hasPendingLiveGpsStopIntent(tripId, requesterUid)) return;
  const itemKey = key(tripId, requesterUid);
  try { localStorage.removeItem(itemKey); } catch { /* previous consent flags unchanged */ }
  memory.delete(itemKey);
  notify();
}

/** The writer must enforce the lease identity against the backend, not a local snapshot. */
export async function flushLiveGpsStopIntent(
  tripId: string,
  requesterUid: string,
  submit: (status: LiveGpsStopStatus, expectedLease: LeaseIdentity) => Promise<'confirmed' | 'superseded'>,
): Promise<void> {
  const itemKey = key(tripId, requesterUid);
  const intent = readLiveGpsStopIntent(tripId, requesterUid);
  if (inFlight.has(itemKey) || !intent || intent.phase !== 'pending' || intent.retryAfter > Date.now()) return;

  inFlight.add(itemKey);
  try {
    const phase = await submit(intent.status, {
      holderUid: intent.lease.holderUid,
      holderDeviceId: intent.lease.holderDeviceId,
      expiresAt: new Date(intent.lease.expiresAtMs),
      updatedAt: new Date(intent.lease.updatedAtMs),
    });
    const stillCurrent = readLiveGpsStopIntent(tripId, requesterUid);
    if (stillCurrent?.version === intent.version) persist(itemKey, { ...stillCurrent, phase });
  } catch {
    const stillCurrent = readLiveGpsStopIntent(tripId, requesterUid);
    if (stillCurrent?.version !== intent.version) return;
    const attempts = stillCurrent.attempts + 1;
    const phase = attempts >= maxAttempts ? 'failed' : 'pending';
    persist(itemKey, {
      ...stillCurrent,
      attempts,
      phase,
      retryAfter: Date.now() + (delays[attempts - 1] ?? 0),
    });
  } finally {
    inFlight.delete(itemKey);
    notify();
  }
}
