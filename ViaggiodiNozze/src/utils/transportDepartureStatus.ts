import type { Trasporto } from '../types';
import { isValidIanaTimeZone, resolveReliableIataTimeZone, resolveUnambiguousPlaceTimeZone, zonedDateTimeToEpochMs } from './reliableTimeZone';
import { resolveAirportIataAndTimeZone, resolveTimeZoneFromIata } from './transportIataTzHelper';

/** Presentation only: elapsed scheduled time is not evidence of actual departure/check-in. */
export function scheduledDepartureEpoch(transport: Trasporto): number | null {
  if (!['volo', 'traghetto', 'treno', 'transfer'].includes(transport.type)) return null;
  const saved = transport.departureTimeZone;
  const code = resolveTimeZoneFromIata(transport.departureIata) || resolveReliableIataTimeZone(transport.departureIata);
  const place = resolveUnambiguousPlaceTimeZone(transport.departureLocation)
    || (transport.type === 'volo' ? resolveAirportIataAndTimeZone(transport.departureLocation).timeZone : undefined);
  const zone = isValidIanaTimeZone(saved) ? saved.trim() : code && place && code !== place ? null : code || place || null;
  return zonedDateTimeToEpochMs(transport.date || transport.data, transport.departureTime, zone);
}

export function hasScheduledDepartureElapsed(transport: Trasporto, now = Date.now()): boolean {
  const departure = scheduledDepartureEpoch(transport);
  return departure !== null && Number.isFinite(now) && now >= departure;
}
