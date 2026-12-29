import type { Coordinate, Trasporto } from '../types';
import { resolveAirportIataAndTimeZone } from './transportIataTzHelper';
import { lookupKnownCoordinate } from './geoCoordinatesHelper';

interface SequentialItem {
  id: string;
  type: string;
  location: string;
  departurePoint?: string;
  arrivalPoint?: string;
  coordinate?: Coordinate;
  segmentContext?: string;
  originalData?: unknown;
}
interface Endpoint { label: string; coordinate?: Coordinate; terminal?: string }

function terminalIdentity(label: string, explicitIata?: string): string | undefined {
  const matches = [...label.matchAll(/\b(?:terminal(?:e)?\s*|T\s*)([1-9][0-9]*[A-Z]?|[A-Z])\b/gi)];
  if (matches.length !== 1) return undefined;
  const normalized = label.replace(/\bNAIA\b/gi, 'Ninoy Aquino');
  const savedCode = explicitIata?.trim().toUpperCase();
  const bareCode = /^([A-Z]{3})\s+(?:terminal(?:e)?\s*|T\s*)/i.exec(normalized)?.[1]?.toUpperCase();
  const namedCode = bareCode || resolveAirportIataAndTimeZone(normalized).iata;
  if (savedCode && namedCode && savedCode !== namedCode) return undefined;
  const code = savedCode || namedCode;
  return code && /^[A-Z]{3}$/.test(code) ? `${code}:${matches[0][1].toUpperCase()}` : undefined;
}

function splitDirections(label: string): [string, string] | null {
  const arrow = label.split(/\s*(?:→|->)\s*/);
  if (arrow.length === 2 && arrow.every(Boolean)) return [arrow[0], arrow[1]];
  // In a written itinerary, “Da ... a ...” identifies a route, not a point.
  // Do not interpret arbitrary addresses or names as routes.
  const directional = /^(?:da|from)\s+(.+)\s+(?:a|to|verso)\s+(.+)$/i.exec(label.trim());
  if (!directional) return null;
  return [directional[1], directional[2].replace(/\s+via\s+.+$/i, '').trim()];
}
function endpoint(item: SequentialItem, side: 'arrival' | 'departure'): Endpoint {
  const label = (side === 'arrival' ? item.arrivalPoint : item.departurePoint) || item.location || '';
  if (item.type === 'trasporto' && item.originalData && typeof item.originalData === 'object') {
    const tr = item.originalData as Trasporto;
    const arrival = item.segmentContext === 'arrival';
    const rentalDropoff = item.id.endsWith('_dropoff') || item.segmentContext === 'dropoff';
    const rentalPickup = item.id.endsWith('_pickup') || item.segmentContext === 'pickup' ||
      (['camper','auto'].includes(tr.type) && !rentalDropoff);
    const fromArrival = arrival || (!rentalPickup && (rentalDropoff || side === 'arrival'));
    const code = fromArrival ? tr.arrivalIata : tr.departureIata;
    // The legacy coordinate describes departure only. Never reuse it for the other endpoint.
    // A known terminal label is preferable to an airport-wide coordinate.
    const terminal = terminalIdentity(label, code);
    const coordinate = fromArrival ? tr.dropoffCoordinate : tr.coordinate;
    return { label, terminal, coordinate: terminal ? undefined : coordinate || lookupKnownCoordinate(label) || undefined };
  }
  const split = splitDirections(label);
  const point = split ? split[side === 'arrival' ? 1 : 0] : label;
  const terminal = terminalIdentity(point);
  return {label: point, terminal, coordinate: terminal || split ? undefined : item.coordinate || lookupKnownCoordinate(point) || undefined};
}
export function getSequentialRouteEndpoints(previous: SequentialItem, next: SequentialItem) {
  const from = endpoint(previous, 'arrival');
  const to = endpoint(next, 'departure');
  const sameText = from.label.trim().toLowerCase() === to.label.trim().toLowerCase();
  const sameTerminal = !!from.terminal && from.terminal === to.terminal;
  return { from, to, samePlace: sameText || sameTerminal };
}
