// Service-worker clicks can arrive while iOS is starting the lazy-loaded
// organizer shell. Install the receiver at the entry point, not inside App.
import { isAdminLocation, isExternalLiveLocation } from './externalLiveLocation';

const KEY = 'hounigo_pending_push_navigation_v2';
const MAX_AGE = 5 * 60_000;
const VIEWS = new Set(['oggi','trasporti','attivita','alloggi','tappe','ristoranti','shopping','scadenze','live']);
type PendingPush = { url: string; tripId: string | null; ts: number };
let pending: PendingPush | null = null;
const listeners = new Set<() => void>();

function currentTripId(): string | null {
  try { return localStorage.getItem('houni_trip_id'); } catch { return null; }
}

function validTarget(raw: string): URL | null {
  try {
    const target = new URL(raw, window.location.href);
    const root = (path: string) => path.replace(/index\.html$/, '').replace(/\/$/, '');
    if (target.origin !== window.location.origin || root(target.pathname) !== root(window.location.pathname)
      || !VIEWS.has(target.searchParams.get('pushView') || '') || isAdminLocation(target) || isExternalLiveLocation(target)) return null;
    return target;
  } catch { return null; }
}

function save(raw: string): boolean {
  const target = validTarget(raw);
  if (!target || isAdminLocation(window.location) || isExternalLiveLocation(window.location)) return false;
  pending = { url: target.href, tripId: currentTripId(), ts: Date.now() };
  try { sessionStorage.setItem(KEY, JSON.stringify(pending)); } catch {}
  for (const listener of listeners) listener();
  return true;
}

export function peekPushNavigation(): PendingPush | null {
  if (!pending) {
    try { pending = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch {}
  }
  if (!pending) return null;
  if (Date.now() - pending.ts > MAX_AGE || !validTarget(pending.url)
    || (pending.tripId && currentTripId() && pending.tripId !== currentTripId())) {
    clearPushNavigation();
    return null;
  }
  return pending;
}
export function clearPushNavigation() {
  pending = null;
  try { sessionStorage.removeItem(KEY); } catch {}
}
export function subscribePushNavigation(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function initializePushNavigation() {
  if (typeof window === 'undefined') return;
  if (new URLSearchParams(location.search).has('pushView')) save(location.href);
  navigator.serviceWorker?.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.type !== 'HOUNIGO_PUSH_NAVIGATE' || typeof event.data.url !== 'string') return;
    if (save(event.data.url)) event.ports?.[0]?.postMessage('received');
  });
}
