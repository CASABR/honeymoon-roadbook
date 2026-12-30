import type { RouteInfo, Tappa } from '../types';

export function routeSegmentKey(from: Tappa, to: Tappa): string {
  return JSON.stringify([from.id, from.titolo, from.coordinate, to.id, to.titolo, to.coordinate]);
}

/** A partial total of current chronological legs, not mileage driven or a cache inventory. */
export function routeDistanceSummary(keys: string[], routes: Record<string, RouteInfo | null>) {
  const unique = [...new Set(keys)];
  let total = 0;
  let resolved = 0;
  for (const key of unique) {
    const route = routes[key];
    if (!route || !Number.isFinite(route.distanceKm) || route.distanceKm < 0 || route.distanceKm > 1000) continue;
    if (/verificare|aere[oa]|transoceanic|volo/i.test(route.formattedDistance + ' ' + route.formattedDuration)) continue;
    total += route.distanceKm;
    resolved++;
  }
  return { total, resolved, expected: unique.length };
}
