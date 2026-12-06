import { ROADBOOK_DRAFT_PREFIX } from './roadbookDraftHandoff';

/** Shared by the entry point and router so every LIVE link opens without the intro overlay. */
export function isExternalLiveLocation({ search, hash }: Pick<Location, 'search' | 'hash'>): boolean {
  const params = new URLSearchParams(search);
  return params.get('live') === '1' || params.get('live') === 'true'
    || params.get('view') === 'live' || hash.toLowerCase().includes('live');
}

export function isAdminLocation({ search, hash }: Pick<Location, 'search' | 'hash'>): boolean {
  const params = new URLSearchParams(search);
  return params.get('admin') === '1' || params.get('admin') === 'true'
    || params.get('view') === 'admin' || hash.toLowerCase().includes('admin');
}

// These hints belong to the existing organizer/device session, not the public
// guest identity used for the guestbook. Leave recovery and private links to App.
const ORGANIZER_HINTS = [
  'houni_authenticated', 'houni_pin_authenticated', 'auth_pin_verified',
  'houni_trip_id', 'houni_device_role', 'app_device_role',
  'houni_verified_trip_auth', 'roadbook_trip_config', 'houni_onboarding_completed_v1',
] as const;

export function getFastGuestTripId(location: Pick<Location, 'search' | 'hash'>, storage?: Pick<Storage, 'getItem'>): string | null {
  if (!isExternalLiveLocation(location) || isAdminLocation(location)) return null;
  const params = new URLSearchParams(location.search);
  if (params.has('join') || params.has('pushView') || location.hash.startsWith(ROADBOOK_DRAFT_PREFIX)) return null;
  const tripId = params.get('tripId') || params.get('trip');
  if (!tripId?.trim()) return null;

  try {
    if (storage && ORGANIZER_HINTS.some(key => storage.getItem(key))) return null;
  } catch {
    // When storage is blocked, the explicit public link can still open without
    // trying to recover a signed-in session or touch organizer data.
  }
  return tripId;
}
