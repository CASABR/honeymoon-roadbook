import { useEffect, useState } from 'react';
import { auth } from '../firebase';
import { liveGpsService, type LiveGpsLocation } from '../services/liveGpsService';
import {
  acceptPublicLiveGps, initialPublicLiveGpsState, publicGpsPublicationTime, revokePublicLiveGps,
  type PublicLiveGpsState,
} from '../utils/publicLiveGps';

const NORMAL_RECHECK_MS = 120_000;
const MIN_RECHECK_MS = 30_000;
const REQUEST_TIMEOUT_MS = 9_000;

/**
 * Two transports, one public marker. The Firestore listener supplies fresh
 * authorized fixes, while the Worker can also see stale fixes and revocation.
 */
export function usePublicLiveGps(tripId: string | null, enabled: boolean): LiveGpsLocation | null {
  const [snapshot, setSnapshot] = useState<{ tripId: string; fix: LiveGpsLocation | null } | null>(null);
  useEffect(() => {
    setSnapshot(null);
    if (!enabled || !tripId) return;

    const activeTripId = tripId;
    let state = initialPublicLiveGpsState();
    let disposed = false;
    let lastRequestAt = Number.NEGATIVE_INFINITY;
    let lastFirestoreTime = Number.NEGATIVE_INFINITY;
    let firestoreHadFix = false;
    let urgentQueued = false;
    let usedRecoveryProbe = false;
    let nextAt = Number.POSITIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight: AbortController | null = null;

    const mayFetch = () => !disposed && document.visibilityState === 'visible' && navigator.onLine;
    const commit = (next: PublicLiveGpsState) => {
      if (next === state) return;
      state = next;
      setSnapshot({ tripId: activeTripId, fix: state.fix });
    };

    const clearTimer = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      nextAt = Number.POSITIVE_INFINITY;
    };

    function schedule(urgent = false) {
      if (!mayFetch()) return;
      if (inFlight) {
        urgentQueued ||= urgent;
        return;
      }
      const when = Math.max(Date.now(), lastRequestAt + (urgent ? MIN_RECHECK_MS : NORMAL_RECHECK_MS));
      if (when >= nextAt) return;
      clearTimer();
      nextAt = when;
      timer = setTimeout(() => {
        clearTimer();
        void refresh();
      }, when - Date.now());
    }

    function probeRecovery() {
      if (!mayFetch() || (state.blocked && usedRecoveryProbe)) return;
      if (state.blocked) usedRecoveryProbe = true;
      schedule(true);
    }

    async function refresh() {
      if (!mayFetch() || inFlight) return;
      const controller = new AbortController();
      inFlight = controller;
      lastRequestAt = Date.now();
      const lastFirestoreTimeAtStart = lastFirestoreTime;
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const result = await liveGpsService.fetchPublicLastLocation(activeTripId, controller.signal);
        if (!mayFetch() || controller.signal.aborted) return;
        if (result.stopped || !result.location) {
          commit(revokePublicLiveGps(state, result.stopped));
          // If the two channels crossed in flight, safely ask the Worker again,
          // without displaying an unconfirmed fix or causing a retry storm.
          if (lastFirestoreTime > lastFirestoreTimeAtStart) probeRecovery();
        } else {
          commit(acceptPublicLiveGps(state, 'worker', result.location));
          if (!state.blocked) usedRecoveryProbe = false;
        }
      } catch {
        // An unavailable endpoint is not a revocation. Keep a confirmed fix.
      } finally {
        clearTimeout(timeout);
        inFlight = null;
        const urgent = urgentQueued;
        urgentQueued = false;
        schedule(urgent);
      }
    }

    const unsubscribe = liveGpsService.subscribePublicLocation(activeTripId, fix => {
      if (disposed) return;
      const time = publicGpsPublicationTime(fix);
      if (time === null || !fix) {
        // Permission-denied normally means stale/paused but could coincide with
        // a transport failure. Let the Worker distinguish the two.
        if (firestoreHadFix) probeRecovery();
        firestoreHadFix = false;
        return;
      }
      firestoreHadFix = true;
      // An organizer opening the guest link may have extra Firestore read
      // rights; use the actual public authority to render that preview.
      const signedInPreview = Boolean(auth?.currentUser);
      if (time > lastFirestoreTime) {
        lastFirestoreTime = time;
        if ((state.blocked || (signedInPreview && !state.fix)) && time > state.watermark) probeRecovery();
      }
      if (!signedInPreview) commit(acceptPublicLiveGps(state, 'firestore', fix));
    });

    const onConnection = () => {
      if (mayFetch()) {
        schedule(true);
      } else {
        clearTimer();
        inFlight?.abort();
      }
    };
    document.addEventListener('visibilitychange', onConnection);
    window.addEventListener('online', onConnection);
    window.addEventListener('offline', onConnection);
    schedule(true);
    return () => {
      disposed = true;
      clearTimer();
      inFlight?.abort();
      unsubscribe();
      document.removeEventListener('visibilitychange', onConnection);
      window.removeEventListener('online', onConnection);
      window.removeEventListener('offline', onConnection);
    };
  }, [tripId, enabled]);

  // A render for a new trip must never be able to display the preceding trip.
  return enabled && snapshot?.tripId === tripId ? snapshot.fix : null;
}
