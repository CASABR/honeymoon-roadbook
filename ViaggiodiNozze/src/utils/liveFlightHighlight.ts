import type { PublicNextTransportInfo } from './liveNextTransport';

// Same upcoming window as the itinerary active-card focus (60 minutes).
export const LIVE_FLIGHT_HIGHLIGHT_MINUTES = 60;

export function findImminentFlight(
  items: readonly PublicNextTransportInfo[],
  nowMs: number,
): PublicNextTransportInfo | null {
  if (!Number.isFinite(nowMs)) return null;
  return items.reduce<PublicNextTransportInfo | null>((earliest, item) => {
    const remaining = item.departureUtcMs - nowMs;
    if (item.type !== 'volo' || !Number.isFinite(remaining) ||
        remaining <= 0 || remaining > LIVE_FLIGHT_HIGHLIGHT_MINUTES * 60_000) return earliest;
    return !earliest || item.departureUtcMs < earliest.departureUtcMs ? item : earliest;
  }, null);
}
