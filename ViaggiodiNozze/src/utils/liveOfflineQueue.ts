import type { LiveReplyTarget } from '../services/liveService';

export type LiveOfflineQueueKind = 'guest_message' | 'photo_comment' | 'diary_message';

export interface LiveOfflineQueueItem {
  id: string;
  kind: LiveOfflineQueueKind;
  tripId: string;
  uid: string;
  authorName: string;
  text: string;
  photoId?: string;
  locationName?: string;
  replyTo?: LiveReplyTarget | null;
  createdAt: number;
}

const LIVE_OFFLINE_QUEUE_KEY = 'hounigo_live_offline_queue_v1';
const inFlightFlushes = new Map<string, Promise<number>>();

function notifyQueueChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hounigo_live_offline_queue_changed'));
  }
}

function readAllQueue(strict = false): LiveOfflineQueueItem[] {
  if (typeof window === 'undefined') {
    if (strict) throw new Error('Memoria locale non disponibile.');
    return [];
  }
  try {
    const raw = localStorage.getItem(LIVE_OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Coda non leggibile.');
    const valid = parsed.filter(
      (item): item is LiveOfflineQueueItem =>
        Boolean(item && typeof item.id === 'string' && typeof item.tripId === 'string' && typeof item.uid === 'string' && typeof item.text === 'string')
    );
    if (strict && valid.length !== parsed.length) throw new Error('Coda non leggibile.');
    return valid;
  } catch {
    if (strict) throw new Error('Impossibile leggere la coda offline. Il testo non è stato salvato.');
    return [];
  }
}

function writeAllQueue(items: LiveOfflineQueueItem[], strict = false): void {
  if (typeof window === 'undefined') {
    if (strict) throw new Error('Memoria locale non disponibile.');
    return;
  }
  try {
    localStorage.setItem(LIVE_OFFLINE_QUEUE_KEY, JSON.stringify(items));
  } catch {
    if (strict) throw new Error('Salvataggio offline non riuscito. Il testo resta nel campo di scrittura.');
    return;
  }
  notifyQueueChanged();
}

export function loadLiveOfflineQueue(tripId?: string, strict = false): LiveOfflineQueueItem[] {
  const all = readAllQueue(strict);
  if (!tripId) return all;
  return all.filter(item => item.tripId === tripId);
}

export function createOfflineMutationId(prefix = 'off'): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${raw}`.slice(0, 48);
}

export function enqueueLiveOfflineItem(
  input: Omit<LiveOfflineQueueItem, 'id' | 'createdAt'> & { id?: string; createdAt?: number }
): LiveOfflineQueueItem {
  const item: LiveOfflineQueueItem = {
    ...input,
    id: input.id || createOfflineMutationId('off'),
    createdAt: input.createdAt ?? Date.now(),
  };
  const all = readAllQueue(true);
  if (!all.some(existing => existing.id === item.id && existing.tripId === item.tripId && existing.uid === item.uid)) {
    if (all.length >= 100) throw new Error('Coda offline piena. Nessun messaggio precedente è stato eliminato. Riprova quando sei online.');
    all.push(item);
    writeAllQueue(all, true);
  }
  return item;
}

export function removeLiveOfflineItem(id: string, scope?: { tripId: string; uid: string }): void {
  if (!id) return;
  const all = readAllQueue(true);
  const next = all.filter(item => item.id !== id || (scope && (item.tripId !== scope.tripId || item.uid !== scope.uid)));
  if (next.length !== all.length) {
    writeAllQueue(next, true);
  }
}

export async function flushLiveOfflineQueue(params: {
  tripId: string;
  currentUid: string | null | undefined;
  isOnline: boolean;
  verifyPermission: (tripId: string, uid: string) => Promise<boolean>;
  maySend?: () => boolean;
  sendItem: (item: LiveOfflineQueueItem) => Promise<void>;
}): Promise<number> {
  const { tripId, currentUid, isOnline, verifyPermission, maySend = () => true, sendItem } = params;
  if (!tripId || !currentUid || !isOnline || !maySend()) return 0;

  const key = JSON.stringify([tripId, currentUid]);
  const existingFlush = inFlightFlushes.get(key);
  if (existingFlush) return existingFlush;

  const run = (async () => {
    const pending = loadLiveOfflineQueue(tripId).filter(item => item.uid === currentUid);
    if (pending.length === 0) return 0;

    // Unavailable and denied both block replay, but neither deletes the writer's only copy.
    // The calling view shows drafts only to the same verified account and trip.
    try {
      if (!await verifyPermission(tripId, currentUid)) return 0;
    } catch {
      return 0;
    }

    let sentCount = 0;
    for (const item of pending) {
      if (!maySend()) break;
      try {
        const stillPresent = readAllQueue(true).some(q => q.id === item.id && q.tripId === tripId && q.uid === currentUid);
        if (!stillPresent) continue;
        await sendItem(item);
        removeLiveOfflineItem(item.id, { tripId, uid: currentUid });
        sentCount += 1;
      } catch {
        // Keep the draft if a request or its acknowledgement failed. Replay the same mutation ID.
        break;
      }
    }
    return sentCount;
  })().finally(() => {
    inFlightFlushes.delete(key);
  });

  inFlightFlushes.set(key, run);
  return run;
}
