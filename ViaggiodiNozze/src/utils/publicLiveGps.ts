import type { LiveGpsLocation } from '../services/liveGpsService';

export interface PublicLiveGpsState {
  fix: LiveGpsLocation | null;
  /** Most recent authorized server publication seen, even if it is now hidden. */
  watermark: number;
  /** After an authoritative negative response, only the Worker may confirm a new fix. */
  blocked: false | 'empty' | 'stopped';
}

export const initialPublicLiveGpsState = (): PublicLiveGpsState => ({
  fix: null, watermark: Number.NEGATIVE_INFINITY, blocked: false,
});

export function publicGpsPublicationTime(fix: LiveGpsLocation | null): number | null {
  if (!fix || fix.status !== 'active'
    || !Number.isFinite(fix.lat) || Math.abs(fix.lat) > 90
    || !Number.isFinite(fix.lng) || Math.abs(fix.lng) > 180) return null;
  const time = fix.updatedAt instanceof Date ? fix.updatedAt.getTime() : NaN;
  return Number.isFinite(time) && time > 0 ? time : null;
}

export function revokePublicLiveGps(state: PublicLiveGpsState, stopped: boolean): PublicLiveGpsState {
  const blocked = stopped || state.blocked === 'stopped' ? 'stopped' : 'empty';
  return state.blocked === blocked && state.fix === null ? state : { ...state, fix: null, blocked };
}

export function acceptPublicLiveGps(
  state: PublicLiveGpsState,
  source: 'firestore' | 'worker',
  fix: LiveGpsLocation,
): PublicLiveGpsState {
  const time = publicGpsPublicationTime(fix);
  if (time === null || time < state.watermark) return state;
  if (state.blocked && source === 'firestore') return state;
  // After a no-fix/stream race the Worker can independently confirm the same
  // latest point; explicit STOP always requires a new publication instead.
  if (time === state.watermark && state.blocked !== 'empty') return state;
  return { fix, watermark: time, blocked: false };
}
