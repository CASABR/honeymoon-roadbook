import type { Alloggio, Coordinate, Trasporto, Tappa } from '../../types';
import { isTaskTappa } from '../../utils/taskTappa';
import { normalizeStudioPlace, studioAirport, studioArea, studioSafeLabel, studioPeerMatchesContext } from './studioPlaces';

/** Coordinates supplied in old records and explicit map pins; never infer from a map viewport. */
export function studioStoredCoordinate(value:unknown):Coordinate|null {
  if(!value||typeof value!=='object')return null;
  const raw=value as Record<string,unknown>;
  const number=(x:unknown)=>typeof x==='number'?x:typeof x==='string'&&/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(x.trim())?Number(x):NaN;
  const result={lat:number(raw.lat??raw.latitude),lng:number(raw.lng??raw.longitude)};
  return validStudioCoordinate(result)?result:null;
}
export function studioMapPin(value:string|undefined):Coordinate|null {
  if(!value)return null;
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||!/^((www|maps)\.)?google\.(com|co\.[a-z]{2}|[a-z]{2})$/i.test(url.hostname)||(!url.pathname.startsWith('/maps')&&!url.hostname.startsWith('maps.')))return null;
    if(url.pathname.startsWith('/maps/dir'))return null;
    const query=url.searchParams.get('query')||url.searchParams.get('q');
    const match=query?.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*$/)||decodeURIComponent(url.pathname).match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    return match?studioStoredCoordinate({lat:match[1],lng:match[2]}):null;
  }catch{return null}
}

export type StudioMode = 'auto' | 'camper' | 'volo' | 'traghetto' | 'treno' | 'taxi' | 'transfer' | 'metro' | 'altro';
export interface StudioStop {
  id: string;
  date: string;
  time: string;
  label: string;
  named: boolean;
  coordinate: Coordinate | null;
  mode: StudioMode;
  /** Editor-only source location, excluded from visible video titles. */
  place?: string;
  coordinateSource?: 'itinerario' | 'zona' | 'ricerca';
}
const isoDate = (value:string|undefined)=>/^\d{2}-\d{2}-\d{4}$/.test(value||'')?value!.split('-').reverse().join('-'):value||'';
const isDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date);
export function validStudioCoordinate(p: Coordinate | null | undefined): p is Coordinate {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 85 && Math.abs(p.lng) <= 180 && (p.lat !== 0 || p.lng !== 0);
}
function findCoordinate(p: Coordinate | undefined, names: (string | undefined)[], peers: Map<string,Coordinate>, iata?: string, hint?:string): Pick<StudioStop,'coordinate'|'coordinateSource'> {
  const stored=studioStoredCoordinate(p);
  if(stored)return {coordinate:stored,coordinateSource:'itinerario'};
  for(const name of names){const pin=studioMapPin(name);if(pin)return {coordinate:pin,coordinateSource:'itinerario'};}
  const airport=studioAirport(iata,names[0]);
  if(airport)return {coordinate:airport,coordinateSource:'zona'};
  const context=names.filter(Boolean).join(', ');
  for(const name of names){
    const peer=peers.get(normalizeStudioPlace(name));
    if(validStudioCoordinate(peer)&&studioPeerMatchesContext(peer,name,hint,context))return {coordinate:peer,coordinateSource:'itinerario'};
  }
  for(const name of names){
    const area=studioArea(name,hint,context);
    if(area)return {coordinate:area.coordinate,coordinateSource:'zona'};
  }
  return {coordinate:null};
}
const notCancelled = (item: { cancellation?: unknown; status?: string }) => !item.cancellation && item.status !== 'annullato';
export const modes: Record<StudioMode, string> = {auto:'Auto', camper:'Camper / van', volo:'Aereo', traghetto:'Traghetto', treno:'Treno', taxi:'Taxi', transfer:'Transfer', metro:'Metro', altro:'Altro mezzo'};
export function deriveStudioStops(alloggi: Alloggio[], transports: Trasporto[], start: string, end: string, tappe:Tappa[]=[], coordinateTappe:Tappa[]=tappe, extraPeers:{coordinate?:Coordinate;names:(string|undefined)[]}[]=[]): StudioStop[] {
  const peers=new Map<string,Coordinate>();
  const collisions=new Set<string>();
  function remember(raw:Coordinate|undefined,...names:(string|undefined)[]){const p=studioStoredCoordinate(raw);if(!p)return;for(const name of names){const key=normalizeStudioPlace(name);if(!key||collisions.has(key))continue;const old=peers.get(key);if(old&&Math.hypot(old.lat-p.lat,old.lng-p.lng)>0.03){peers.delete(key);collisions.add(key)}else peers.set(key,p)}}
  for(const a of alloggi.filter(notCancelled))remember(a.coordinate,a.location,a.address,a.name);
  for(const t of transports.filter(notCancelled)){remember(t.coordinate,t.departureLocation,t.departureIata);remember(t.dropoffCoordinate,t.dropoffLocation||t.arrivalLocation,t.dropoffLocation?undefined:t.arrivalIata)}
  for(const t of coordinateTappe)if(!isTaskTappa(t))remember(t.coordinate,t.titolo,t.indirizzo);
  for(const p of extraPeers)remember(p.coordinate,...p.names);
  const validTransports = transports.filter(notCancelled).map(t=>({...t,date:isoDate(t.date||t.data),arrivalDate:isoDate(t.arrivalDate)||undefined,dropoffDate:isoDate(t.dropoffDate)||undefined}));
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
    const resolved=findCoordinate(a.coordinate,[a.address,a.location,a.name],peers,undefined,a.timeZone);
    const label = studioSafeLabel(a.location,resolved.coordinate) || studioSafeLabel(a.address,resolved.coordinate);
    const time = a.checkIn<start?'00:00':a.arrivalTime || a.checkInTime || '20:00';
    rows.push({id:'night:'+a.id,date,time,label:label||'Pernottamento',named:!!label,place:a.address&&a.location&&normalizeStudioPlace(a.address).includes(normalizeStudioPlace(a.location))?a.address:[a.address,a.location].filter((v,i,all)=>v&&all.indexOf(v)===i).join(', ')||a.name,
      ...resolved,mode:modeAt(date,time)});
  }
  for (const t of validTransports) {
    if (!isDate(t.date) || t.date > end || (t.date<start && (t.dropoffDate||t.arrivalDate||t.date)<start)) continue;
    const departureTime = t.departureTime || '08:00';
    const arrivalDate = t.arrivalDate || t.date;
    const arrivalTime = t.arrivalTime || '18:00';
    if(t.date>=start)rows.push({id:'dep:'+t.id,date:t.date,time:departureTime,label:t.departureLocation || 'Partenza',
      named:false,place:t.departureLocation,...findCoordinate(t.coordinate,[t.departureLocation],peers,t.departureIata,t.departureTimeZone),mode:modeAt(t.date,departureTime)});
    if ((t.type === 'auto' || t.type === 'camper') && t.dropoffDate) {
      if (t.dropoffDate >= start && t.dropoffDate <= end) rows.push({id:'drop:'+t.id,date:t.dropoffDate,time:t.dropoffTime || '18:00',label:t.dropoffLocation || t.arrivalLocation || 'Riconsegna',named:false,place:t.dropoffLocation||t.arrivalLocation,...findCoordinate(t.dropoffCoordinate,[t.dropoffLocation,t.arrivalLocation],peers,undefined,t.dropoffTimeZone),mode:t.type});
      continue;
    }
    if (isDate(arrivalDate) && arrivalDate >= start && arrivalDate <= end) {
      // A scheduled connection is an intermediate waypoint, never an overnight title.
      if(t.layover?.airport && t.layover.arrivalDate && t.layover.arrivalDate >= start && t.layover.arrivalDate <= end) {
        rows.push({id:'lay:'+t.id,date:t.layover.arrivalDate,time:t.layover.arrivalTime || departureTime,label:t.layover.airport,named:false,place:t.layover.airport,...findCoordinate((t.layover as {coordinate?:Coordinate}).coordinate,[t.layover.airport],peers,t.layover.iata),mode:t.type});
      }
      rows.push({id:'arr:'+t.id,date:arrivalDate,time:arrivalTime,label:t.arrivalLocation || 'Arrivo',
        named:false,place:t.arrivalLocation,...findCoordinate(t.dropoffCoordinate,[t.arrivalLocation],peers,t.arrivalIata),mode:t.type});
    }
  }
  for(const t of tappe) {
    const date=t.data||t.date||'';
    const time=t.orario||t.time;
    // Unscheduled and unlocated points cannot be placed reliably on the route.
    // Tasks are not geographic stops even if a coordinate accidentally exists.
    const coordinate=studioStoredCoordinate(t.coordinate)||studioMapPin(t.indirizzo);
    if(!isDate(date)||date<start||date>end||!time||isTaskTappa(t)||!coordinate)continue;
    rows.push({id:'way:'+t.id,date,time,label:t.titolo||'Tappa intermedia',named:false,coordinate,coordinateSource:'itinerario',mode:modeAt(date,time)});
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
