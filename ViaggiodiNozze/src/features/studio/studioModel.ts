import type { Alloggio, Coordinate, Trasporto, Tappa } from '../../types';
import { isTaskTappa } from '../../utils/taskTappa';
import { lookupKnownCoordinate } from '../../utils/geoCoordinatesHelper';

export type StudioMode = 'auto' | 'camper' | 'volo' | 'traghetto' | 'treno' | 'taxi' | 'transfer' | 'metro' | 'altro';
export interface StudioStop {
  id: string;
  date: string;
  time: string;
  label: string;
  named: boolean;
  coordinate: Coordinate | null;
  mode: StudioMode;
}
const isDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date);
export function validStudioCoordinate(p: Coordinate | null | undefined): p is Coordinate {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 85 && Math.abs(p.lng) <= 180;
}
function findCoordinate(p: Coordinate | undefined, ...names: (string | undefined)[]): Coordinate | null {
  if (validStudioCoordinate(p)) return { lat: p.lat, lng: p.lng };
  for (const name of names) {
    const found = lookupKnownCoordinate(name || '');
    if (validStudioCoordinate(found)) return { lat: found.lat, lng: found.lng };
  }
  return null;
}
const notCancelled = (item: { cancellation?: unknown; status?: string }) => !item.cancellation && item.status !== 'annullato';
export const modes: Record<StudioMode, string> = {auto:'Auto', camper:'Camper / van', volo:'Aereo', traghetto:'Traghetto', treno:'Treno', taxi:'Taxi', transfer:'Transfer', metro:'Metro', altro:'Altro mezzo'};
export function deriveStudioStops(alloggi: Alloggio[], transports: Trasporto[], start: string, end: string, tappe:Tappa[]=[]): StudioStop[] {
  const validTransports = transports.filter(notCancelled);
  const rentals = validTransports.filter(t => (t.type === 'auto' || t.type === 'camper') && t.dropoffDate);
  const modeAt = (date: string, time: string): StudioMode => {
    const rental = rentals.find(t => t.date + (t.departureTime || '00:00') <= date + time &&
      (t.dropoffDate || '') + (t.dropoffTime || '23:59') >= date + time);
    return rental?.type || 'altro';
  };
  const rows: StudioStop[] = [];
  for (const a of alloggi.filter(notCancelled)) {
    if (!isDate(a.checkIn) || a.checkIn > end || (a.checkIn < start && a.checkOut <= start)) continue;
    const date=a.checkIn<start?start:a.checkIn;
    // Use the area, not booking name, street address or private notes in exported text.
    const label = a.location?.trim() || 'Pernottamento';
    const time = a.checkIn<start?'00:00':a.arrivalTime || a.checkInTime || '20:00';
    rows.push({id:'night:'+a.id,date,time,label,named:true,
      coordinate:findCoordinate(a.coordinate,a.location),mode:modeAt(date,time)});
  }
  for (const t of validTransports) {
    if (!isDate(t.date) || t.date > end || (t.date<start && (t.dropoffDate||t.arrivalDate||t.date)<start)) continue;
    const departureTime = t.departureTime || '08:00';
    const arrivalDate = t.arrivalDate || t.date;
    const arrivalTime = t.arrivalTime || '18:00';
    if(t.date>=start)rows.push({id:'dep:'+t.id,date:t.date,time:departureTime,label:t.departureLocation || 'Partenza',
      named:false,coordinate:findCoordinate(t.coordinate,t.departureIata,t.departureLocation),mode:modeAt(t.date,departureTime)});
    if ((t.type === 'auto' || t.type === 'camper') && t.dropoffDate) {
      if (t.dropoffDate >= start && t.dropoffDate <= end) rows.push({id:'drop:'+t.id,date:t.dropoffDate,time:t.dropoffTime || '18:00',label:t.dropoffLocation || t.arrivalLocation || 'Riconsegna',named:false,coordinate:findCoordinate(t.dropoffCoordinate,t.dropoffLocation,t.arrivalLocation),mode:t.type});
      continue;
    }
    if (isDate(arrivalDate) && arrivalDate >= start && arrivalDate <= end) {
      // A scheduled connection is an intermediate waypoint, never an overnight title.
      if(t.layover?.airport && t.layover.arrivalDate && t.layover.arrivalDate >= start && t.layover.arrivalDate <= end) {
        rows.push({id:'lay:'+t.id,date:t.layover.arrivalDate,time:t.layover.arrivalTime || departureTime,label:t.layover.airport,named:false,coordinate:findCoordinate(undefined,t.layover.iata,t.layover.airport),mode:t.type});
      }
      rows.push({id:'arr:'+t.id,date:arrivalDate,time:arrivalTime,label:t.arrivalLocation || 'Arrivo',
        named:false,coordinate:findCoordinate(undefined,t.arrivalIata,t.arrivalLocation),mode:t.type});
    }
  }
  for(const t of tappe) {
    const date=t.data||t.date||'';
    const time=t.orario||t.time;
    // Unscheduled and unlocated points cannot be placed reliably on the route.
    // Tasks are not geographic stops even if a coordinate accidentally exists.
    if(!isDate(date)||date<start||date>end||!time||isTaskTappa(t)||!validStudioCoordinate(t.coordinate))continue;
    rows.push({id:'way:'+t.id,date,time,label:t.titolo||'Tappa intermedia',named:false,coordinate:{lat:t.coordinate.lat,lng:t.coordinate.lng},mode:modeAt(date,time)});
  }
  return rows.sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time) || Number(a.named)-Number(b.named));
}
export function readyStops(rows: StudioStop[]): rows is (StudioStop & {coordinate: Coordinate})[] {
  return rows.length >= 2 && rows.length <= 180 && rows.every(r=>validStudioCoordinate(r.coordinate) && isDate(r.date) && /^\d{2}:\d{2}$/.test(r.time) && (!r.named || r.label.trim().length > 0));
}
export function displayLabel(row: StudioStop, previous: StudioStop[]): string {
  if (!row.named) return '';
  const label = row.label.trim().slice(0,55);
  // A repeated overnight area remains a point on the route, but not a repeated title.
  return previous.some(p=>p.named && p.label.trim().toLocaleLowerCase()===row.label.trim().toLocaleLowerCase()) ? '' : label;
}
