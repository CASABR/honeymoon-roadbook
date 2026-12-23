import {
  Timestamp,
  collection,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  type Unsubscribe
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getOrCreateDeviceId } from '../utils/deviceSession';

export type LiveGpsStatus = 'active' | 'paused' | 'stopped';

export interface LiveGpsLease {
  holderUid: string;
  holderDeviceId: string;
  status: LiveGpsStatus;
  updatedAt: Date;
  expiresAt: Date;
}

export interface LiveGpsLocation {
  lat: number;
  lng: number;
  accuracy: number;
  city: string;
  country: string;
  updatedAt: Date;
  publisherDeviceId: string;
  status: LiveGpsStatus;
}

export interface LiveGpsDevice {
  deviceId: string;
  uid: string;
  role: string;
  label: string;
  lastSeen: number;
}

export interface TripMemberInfo {
  uid: string;
  name: string;
  role: string;
}

export interface LiveGpsPositionInput {
  lat: number;
  lng: number;
  accuracy: number;
  city?: string;
  country?: string;
  capturedAt?: number;
}

export type LiveGpsLeaseIdentity = Pick<LiveGpsLease, 'holderUid' | 'holderDeviceId' | 'expiresAt' | 'updatedAt'>;
const MAX_FIX_AGE_MS = 60_000;
const MAX_FIX_FUTURE_MS = 10_000;

function assertFreshFix(capturedAt: number | undefined, now: number): void {
  if (typeof capturedAt !== 'number' || !Number.isSafeInteger(capturedAt)
      || capturedAt < now - MAX_FIX_AGE_MS || capturedAt > now + MAX_FIX_FUTURE_MS) {
    throw new Error('Il telefono non ha ancora una posizione recente da condividere.');
  }
}

const LEASE_HOURS = 18;
const MIN_PUBLISH_INTERVAL_MS = 15_000;
export const GPS_STALE_THRESHOLD_MS = 15 * 60 * 1000; // 15 minuti
const lastPublishTimestampByTrip = new Map<string, number>();

const asDate = (value: unknown): Date =>
  value instanceof Timestamp ? value.toDate() : new Date(typeof value === 'number' ? value : 0);

const friendlyError = (error: unknown): Error => {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
  const message = error instanceof Error ? error.message : '';
  if (code.includes('permission-denied') || message.includes('permission-denied')) {
    return new Error('Non hai i permessi per controllare questa condivisione GPS. Assicurati di essere registrato come Copilota o Organizzatore.');
  }
  if (code === 'resource-exhausted' || code.includes('resource-exhausted')) {
    return new Error('Limite temporaneo operazioni cloud raggiunto. Riprova tra qualche minuto.');
  }
  if (code.includes('unavailable')) return new Error('Connessione non disponibile. Riprova quando sei online.');
  if (code.includes('aborted')) return new Error('La guida è cambiata da un altro dispositivo. Stato aggiornato.');
  return error instanceof Error ? error : new Error('Operazione GPS non riuscita.');
};

export function describeLiveGpsStartError(error: unknown): string {
  const candidate = error as { code?: number | string; message?: string; name?: string };
  const message = String(candidate?.message || '').trim();
  const normalized = message.toLowerCase();

  if (candidate?.code === 1 || candidate?.name === 'NotAllowedError' || /permission|permess|denied|negat/.test(normalized)) {
    return 'Attiva la posizione nelle impostazioni del browser e riprova.';
  }
  if (candidate?.code === 2 || candidate?.name === 'PositionUnavailableError' || /position unavailable|gps non disponibile/.test(normalized)) {
    return 'GPS non disponibile. Spostati in un punto aperto e riprova.';
  }
  if (candidate?.code === 3 || candidate?.name === 'TimeoutError' || /timeout|timed out/.test(normalized)) {
    return 'GPS non disponibile entro il tempo previsto. Riprova.';
  }
  if (/offline|network|connessione non disponibile|unavailable/.test(normalized)) {
    return 'Connessione assente. La posizione non è stata condivisa.';
  }
  if (/altro dispositivo|guida è cambiata|already.*sharing/.test(normalized)) {
    return 'Un altro dispositivo sta condividendo la posizione.';
  }
  return message || 'Impossibile avviare la condivisione.';
}

const leaseRef = (tripId: string) => doc(db, 'live_feeds', tripId, 'gps_control', 'current');
const locationRef = (tripId: string) => doc(db, 'live_feeds', tripId, 'locations', 'current');

export const liveGpsService = {
  getDeviceId: getOrCreateDeviceId,

  subscribeLease(tripId: string, callback: (lease: LiveGpsLease | null) => void, onError?: (error: Error) => void): Unsubscribe {
    return onSnapshot(leaseRef(tripId), { includeMetadataChanges: true }, snapshot => {
      if (snapshot.metadata.hasPendingWrites) return;
      if (!snapshot.exists()) return callback(null);
      const data = snapshot.data();
      callback({
        holderUid: data.holderUid,
        holderDeviceId: data.holderDeviceId,
        status: data.status,
        updatedAt: asDate(data.updatedAt),
        expiresAt: asDate(data.expiresAt)
      });
    }, error => {
      callback(null);
      onError?.(friendlyError(error));
    });
  },

  subscribeLocation(
    tripId: string,
    isPrivileged: boolean,
    callback: (location: LiveGpsLocation | null, isStale: boolean) => void
  ): Unsubscribe {
    let active = true;
    let unsubFirestore: Unsubscribe | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const setupListener = () => {
      if (!active) return;
      try {
        unsubFirestore = onSnapshot(locationRef(tripId), { includeMetadataChanges: !isPrivileged }, snapshot => {
          if (!active) return;
          // Public markers must never originate in a stale local cache or a pending local write.
          if (!isPrivileged && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) return;
          if (!snapshot.exists()) return callback(null, false);
          const data = snapshot.data();
          const location: LiveGpsLocation = {
            lat: data.lat,
            lng: data.lng,
            accuracy: data.accuracy,
            city: data.city || '',
            country: data.country || '',
            updatedAt: asDate(data.updatedAt),
            publisherDeviceId: data.publisherDeviceId,
            status: data.status
          };
          const isStale = Date.now() - location.updatedAt.getTime() >= GPS_STALE_THRESHOLD_MS;
          if (isPrivileged) {
            callback(location, isStale);
          } else {
            callback(location.status === 'active' && !isStale ? location : null, isStale);
          }
        }, () => {
          if (!active) return;
          callback(null, false);
          // Riconnessione periodica: se le Security Rules hanno negato l'accesso (posizione inattiva o lease scaduta),
          // riprova tra 20s così che appena la guida avvia la condivisione, l'ospite si ricolleghi automaticamente.
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = setTimeout(() => {
            if (active) setupListener();
          }, 20_000);
        });
      } catch {
        if (!active) return;
        callback(null, false);
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          if (active) setupListener();
        }, 20_000);
      }
    };

    setupListener();

    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (unsubFirestore) unsubFirestore();
    };
  },

  subscribePublicLocation(tripId: string, callback: (location: LiveGpsLocation | null) => void): Unsubscribe {
    return this.subscribeLocation(tripId, false, (location) => callback(location));
  },

  /** Read-only public projection: last authorized fix even after it becomes stale. */
  async fetchPublicLastLocation(tripId: string, signal?: AbortSignal): Promise<{ location: LiveGpsLocation | null; stopped: boolean }> {
    if (!tripId || !/^[A-Za-z0-9_-]{1,128}$/.test(tripId)) {
      throw new Error('Viaggio non valido.');
    }
    const { LIVE_PHOTO_ORIGIN } = await import('./liveStorageService');
    if (!LIVE_PHOTO_ORIGIN) throw new Error('Servizio posizione non configurato.');
    const res = await fetch(`${LIVE_PHOTO_ORIGIN}/v1/live-photos/${encodeURIComponent(tripId)}/last-location`, {
      method: 'GET',
      cache: 'no-store',
      signal,
    });
    // Only the explicit Worker result revokes a feed; a CDN/routing 404 can be transient.
    if (res.status === 404) {
      const unavailable = await res.json().catch(() => null);
      if (unavailable?.error === 'Feed LIVE non disponibile.') return { location: null, stopped: true };
    }
    if (!res.ok) throw new Error('Ultima posizione non disponibile.');
    const payload = await res.json();
    if (payload?.stopped === true) return { location: null, stopped: true };
    if (payload?.available === false) return { location: null, stopped: false };
    if (payload?.available !== true || !payload.location) throw new Error('Risposta posizione non valida.');
    const candidate = payload.location;
    const captured = new Date(candidate.updatedAt);
    if (!Number.isFinite(candidate.lat) || Math.abs(candidate.lat) > 90
      || !Number.isFinite(candidate.lng) || Math.abs(candidate.lng) > 180
      || !Number.isFinite(captured.getTime())) {
      throw new Error('Ultima posizione non valida.');
    }
    return {
      stopped: false,
      location: {
        lat: candidate.lat,
        lng: candidate.lng,
        accuracy: typeof candidate.accuracy === 'number' ? candidate.accuracy : 0,
        city: typeof candidate.city === 'string' ? candidate.city : '',
        country: typeof candidate.country === 'string' ? candidate.country : '',
        updatedAt: captured,
        publisherDeviceId: '',
        status: 'active'
      }
    };
  },

  subscribeDevices(tripId: string, callback: (devices: LiveGpsDevice[]) => void): Unsubscribe {
    return onSnapshot(collection(db, 'trips', tripId, 'devices'), snapshot => {
      callback(snapshot.docs.map(item => {
        const data = item.data();
        return {
          deviceId: item.id,
          uid: typeof data.uid === 'string' ? data.uid : '',
          role: typeof data.role === 'string' ? data.role : '',
          label: typeof data.label === 'string' ? data.label : `Dispositivo ${item.id.slice(0, 6)}`,
          lastSeen: typeof data.lastSeen === 'number' ? data.lastSeen : 0
        };
      }));
    }, () => callback([]));
  },

  subscribeMembers(tripId: string, callback: (members: TripMemberInfo[]) => void): () => void {
    if (!db || !tripId) {
      callback([]);
      return () => {};
    }
    const memRef = collection(db, 'trips', tripId, 'members');
    return onSnapshot(memRef, (snapshot) => {
      callback(snapshot.docs.map(docSnap => {
        const data = docSnap.data();
        return {
          uid: docSnap.id,
          name: typeof data.name === 'string' ? data.name : (data.role === 'copilota' ? 'Copilota' : 'Organizzatore'),
          role: typeof data.role === 'string' ? data.role : 'copilota'
        };
      }));
    }, () => callback([]));
  },

  async assignGuide(tripId: string, holderUid: string, holderDeviceId?: string, mayProceed: () => boolean = () => true): Promise<void> {
    const user = auth.currentUser;
    if (!user || !mayProceed()) throw new Error('Accedi prima di assegnare la guida GPS.');
    const safeDeviceId = holderDeviceId && holderDeviceId.trim().length >= 16
      ? holderDeviceId.trim()
      : `delegated_pending_${holderUid}`.slice(0, 120);
    try {
      await runTransaction(db, async tx => {
        const ref = leaseRef(tripId);
        await tx.get(ref);
        if (!mayProceed() || auth.currentUser?.uid !== user.uid) throw new Error('Sessione GPS cambiata.');
        tx.set(ref, {
          holderUid,
          holderDeviceId: safeDeviceId,
          status: 'active',
          updatedAt: serverTimestamp(),
          expiresAt: Timestamp.fromMillis(Date.now() + LEASE_HOURS * 60 * 60 * 1000)
        });
      }, { maxAttempts: 2 });
    } catch (error) {
      throw friendlyError(error);
    }
  },

  async claimOrResumeDelegatedGuide(tripId: string, holderUid: string, holderDeviceId: string, expiresAt: Date, mayProceed: () => boolean = () => true): Promise<void> {
    const user = auth.currentUser;
    if (!user || user.uid !== holderUid || !mayProceed()) throw new Error('Solo la guida designata può attivare questa delega GPS.');
    try {
      await runTransaction(db, async tx => {
        const ref = leaseRef(tripId);
        const lease = (await tx.get(ref)).data();
        if (!mayProceed() || auth.currentUser?.uid !== user.uid || lease?.holderUid !== holderUid
            || asDate(lease?.expiresAt).getTime() !== expiresAt.getTime()) {
          throw new Error('La guida è cambiata da un altro dispositivo. Stato aggiornato.');
        }
        tx.update(ref, { holderUid, holderDeviceId, status: 'active',
          updatedAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(expiresAt.getTime()) });
      }, { maxAttempts: 2 });
    } catch (error) {
      throw friendlyError(error);
    }
  },

  async publishLocation(tripId: string, position: LiveGpsPositionInput, options: { force?: boolean; mayPublish?: () => boolean } = {}): Promise<boolean> {
    const user = auth.currentUser;
    if (!user) throw new Error('Accedi prima di condividere la posizione.');
    try {
      if (options.mayPublish && !options.mayPublish()) return false;
      const now = Date.now();
      assertFreshFix(position.capturedAt, now);
      const lastPublishTimestamp = lastPublishTimestampByTrip.get(tripId) || 0;
      if (!options.force && now - lastPublishTimestamp < MIN_PUBLISH_INTERVAL_MS) {
        return false;
      }
      const deviceId = getOrCreateDeviceId();
      // Unlike setDoc, a transaction does not queue this old fix offline.
      // Keep the existing wire schema until updated GPS Rules are deployed separately.
      await runTransaction(db, async tx => {
        const lease = (await tx.get(leaseRef(tripId))).data();
        assertFreshFix(position.capturedAt, Date.now());
        if ((options.mayPublish && !options.mayPublish()) || auth.currentUser?.uid !== user.uid || lease?.status !== 'active'
            || lease.holderUid !== user.uid || lease.holderDeviceId !== deviceId
            || asDate(lease.expiresAt).getTime() <= Date.now()) {
          throw new Error('La guida GPS non è più attiva su questo dispositivo.');
        }
        tx.set(locationRef(tripId), {
          lat: position.lat,
          lng: position.lng,
          accuracy: Math.max(0, position.accuracy || 0),
          city: (position.city || '').slice(0, 120),
          country: (position.country || '').slice(0, 120),
          updatedAt: serverTimestamp(),
          publisherDeviceId: deviceId,
          status: 'active'
        });
      }, { maxAttempts: 2 });
      lastPublishTimestampByTrip.set(tripId, Date.now());
      return true;
    } catch (error) {
      throw friendlyError(error);
    }
  },

  async pauseOrStop(tripId: string, status: 'paused' | 'stopped', expectedLease?: LiveGpsLeaseIdentity): Promise<'confirmed' | 'superseded'> {
    const user = auth.currentUser;
    if (!user) throw new Error('Accedi prima di modificare la condivisione.');
    const ref = leaseRef(tripId);
    const location = locationRef(tripId);
    const sameHolder = (data: Record<string, unknown>, identity: LiveGpsLeaseIdentity): boolean =>
      data.holderUid === identity.holderUid && data.holderDeviceId === identity.holderDeviceId
      && asDate(data.expiresAt).getTime() === identity.expiresAt.getTime();
    try {
      const identity = await runTransaction(db, async tx => {
        const lease = (await tx.get(ref)).data();
        if (!lease || auth.currentUser?.uid !== user.uid
            || (expectedLease && !sameHolder(lease, expectedLease))
            || asDate(lease.expiresAt).getTime() <= Date.now()) return null;
        const confirmed = lease.status === 'stopped' || lease.status === status;
        if (!confirmed && expectedLease && asDate(lease.updatedAt).getTime() !== expectedLease.updatedAt.getTime()) return null;
        if (!confirmed) tx.update(ref, { status, updatedAt: serverTimestamp() });
        return { holderUid: lease.holderUid, holderDeviceId: lease.holderDeviceId,
          expiresAt: asDate(lease.expiresAt), updatedAt: asDate(lease.updatedAt),
          status: confirmed ? lease.status as 'paused' | 'stopped' : status };
      }, { maxAttempts: 2 });
      if (!identity) return 'superseded';
      // Public authorization is already revoked. Wake older subscribers by
      // marking the location too, but never let cleanup undo a new assignment.
      // Existing Rules require two commits; they read the pre-change lease.
      void runTransaction(db, async tx => {
        const lease = (await tx.get(ref)).data();
        const position = (await tx.get(location)).data();
        if (auth.currentUser?.uid !== user.uid || !lease || !sameHolder(lease, identity)
            || lease.status !== identity.status || !position || position.status === identity.status
            || position.publisherDeviceId !== identity.holderDeviceId) return;
        tx.update(location, { status: identity.status, updatedAt: serverTimestamp() });
      }, { maxAttempts: 2 }).catch(() => undefined);
      return 'confirmed';
    } catch (error) {
      throw friendlyError(error);
    }
  },

  async resume(tripId: string, holderUid: string, holderDeviceId: string): Promise<void> {
    await this.assignGuide(tripId, holderUid, holderDeviceId);
  }
};
