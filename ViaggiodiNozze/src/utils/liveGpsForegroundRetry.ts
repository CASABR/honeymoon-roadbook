/** A timer may silently retry granted permissions. WebKit's unsupported
 * Permissions API is eligible for one bounded retry per foreground session,
 * only when this device previously granted location and still opted in. */
export function canRetryForegroundGps(permission: string, flags: {
  sharingEnabled: boolean; sharingPaused: boolean; sharingStopped: boolean;
  browserGeoGranted: boolean; browserGeoDeniedExplicitly: boolean;
}, unsupportedAttempted: boolean): boolean {
  if (!flags.sharingEnabled || flags.sharingPaused || flags.sharingStopped || permission === 'denied') return false;
  return permission === 'granted' ||
    (permission === 'unsupported' && flags.browserGeoGranted && !flags.browserGeoDeniedExplicitly && !unsupportedAttempted);
}
