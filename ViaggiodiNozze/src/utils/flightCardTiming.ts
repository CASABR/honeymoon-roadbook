import type { Trasporto } from '../types';
import {
  isValidIanaTimeZone, parseIsoDateParts, resolveReliableIataTimeZone,
  resolveUnambiguousPlaceTimeZone, zonedDateTimeToEpochMs,
} from './reliableTimeZone';
import { resolveAirportIataAndTimeZone, resolveTimeZoneFromIata } from './transportIataTzHelper';

function endpointZone(saved?: string, iata?: string, place?: string): string | null {
  if (isValidIanaTimeZone(saved)) return saved.trim();
  const byCode = resolveTimeZoneFromIata(iata) || resolveReliableIataTimeZone(iata);
  const byPlace = resolveUnambiguousPlaceTimeZone(place) || resolveAirportIataAndTimeZone(place).timeZone;
  return byCode && byPlace && byCode !== byPlace ? null : byCode || byPlace || null;
}

export function getFlightCardTiming(flight: Trasporto) {
  const date = flight.date || flight.data;
  const zoneFrom = endpointZone(flight.departureTimeZone, flight.departureIata, flight.departureLocation);
  // Despite its legacy name, the flight form stores the arrival zone here.
  const zoneTo = endpointZone(flight.dropoffTimeZone, flight.arrivalIata, flight.arrivalLocation);
  const dateParts = parseIsoDateParts(date);
  const source = zonedDateTimeToEpochMs(date, flight.departureTime, zoneFrom);
  const arrivalParts = parseIsoDateParts(flight.arrivalDate);
  const explicitArrival = Boolean(flight.arrivalDate?.trim());
  let arrival = flight.arrivalDate?.trim();
  let elapsedMinutes: number | null = null;
  const baseline = dateParts ? Date.UTC(dateParts[0], dateParts[1] - 1, dateParts[2]) : NaN;
  if (source !== null && dateParts && zoneTo) {
    if (explicitArrival) {
      const target = zonedDateTimeToEpochMs(arrival, flight.arrivalTime, zoneTo);
      if (target !== null && target > source) elapsedMinutes = (target - source) / 60_000;
    } else {
      // Legacy cards often omit the arrival date. Only infer one nearby date
      // when there is exactly one plausible positive duration below 24 h.
      const options = [-1, 0, 1].map(offset => {
        const localDay = new Date(baseline + offset * 86_400_000).toISOString().slice(0, 10);
        const target = zonedDateTimeToEpochMs(localDay, flight.arrivalTime, zoneTo);
        return { localDay, minutes: target === null ? NaN : (target - source) / 60_000 };
      }).filter(option => option.minutes > 0 && option.minutes < 1_440);
      if (options.length === 1) {
        arrival = options[0].localDay;
        elapsedMinutes = options[0].minutes;
      }
    }
  }
  const arrived = explicitArrival ? arrivalParts : parseIsoDateParts(arrival);
  const dayOffset = arrived && dateParts
    ? (Date.UTC(arrived[0], arrived[1] - 1, arrived[2]) - baseline) / 86_400_000
    : 0;
  return { elapsedMinutes, dayOffset };
}

export function formatFlightDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return [hours ? `${hours} h` : '', remainder ? `${remainder} min` : ''].filter(Boolean).join(' ');
}
