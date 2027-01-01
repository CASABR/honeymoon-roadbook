import type { Alloggio, Coordinate, Trasporto, Tappa } from '../../types';
import { getFlightCardTiming } from '../../utils/flightCardTiming';
import { isTaskTappa } from '../../utils/taskTappa';
import { normalizeStudioPlace, studioAirport, studioArea, studioSafeLabel, studioPeerMatchesContext, studioStoryLabel } from './studioPlaces';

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
  modeSource?: 'trasporto'|'noleggio'|'sconosciuto'|'manuale';
  /** Editor-only source location, excluded from visible video titles. */
  place?: string;
  coordinateSource?: 'itinerario' | 'zona' | 'ricerca';
  transportType?: StudioMode;
  rentalBoundary?: boolean;
  /** In a story, a stay is the night endpoint, not the hotel check-in time. */
  carryInNight?: boolean;
  storyNightEnd?: boolean;
  storyMode?: Pick<StudioStop,'mode'|'modeSource'>;
}
const isoDate = (value:string|undefined)=>/^\d{2}-\d{2}-\d{4}$/.test(value||'')?value!.split('-').reverse().join('-'):value||'';
const isDate = (date: string) => {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const parsed=new Date(date+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
};
/** Older records may contain seconds, unpadded hours, or free-text times.
 * Normalize for the video only; if unavailable use the source's usual fallback. */
export function studioTime(value:unknown,fallback:string):string {
  const match=typeof value==='string'?value.trim().match(/^(\d{1,2})[:.](\d{2})(?::\d{2}(?:\.\d+)?)?(?:\s*(?:circa|ca\.?))?$/i):null;
  if(!match||Number(match[1])>23||Number(match[2])>59)return fallback;
  return match[1].padStart(2,'0')+':'+match[2];
}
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
export const modes: Record<StudioMode, string> = {auto:'Auto', camper:'Camper / van', volo:'Aereo', traghetto:'Traghetto', treno:'Treno', taxi:'Taxi', transfer:'Transfer', metro:'Metro', altro:'Non specificato'};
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
  // The chosen mode describes the incoming leg, never a vehicle that has
  // not been collected yet. Explicit scheduled arrivals take precedence.
  const modeAt = (date: string, time: string): Pick<StudioStop,'mode'|'modeSource'> => {
    const at=date+time;
    const active=rentals.filter(t=>t.date+studioTime(t.departureTime,'00:00')<at&&
      (t.dropoffDate||'')+studioTime(t.dropoffTime,'23:59')>=at);
    const types=new Set(active.map(t=>t.type));
    return types.size===1?{mode:active[0].type,modeSource:'noleggio'}:{mode:'altro',modeSource:'sconosciuto'};
  };
  const rows: StudioStop[] = [];
  for (const a of alloggi.filter(notCancelled)) {
    if (!isDate(a.checkIn) || a.checkIn > end || (a.checkIn < start && a.checkOut <= start)) continue;
    const date=a.checkIn<start?start:a.checkIn;
    // Use the area, not booking name, street address or private notes in exported text.
    const resolved=findCoordinate(a.coordinate,[a.address,a.location,a.name],peers,undefined,a.timeZone);
    const label = studioStoryLabel([a.location,a.address,a.name].filter(Boolean).join(', '),studioSafeLabel(a.location,resolved.coordinate) || studioSafeLabel(a.address,resolved.coordinate),resolved.coordinate);
    const time = a.checkIn<start?'00:00':studioTime(a.arrivalTime,studioTime(a.checkInTime,'20:00'));
    rows.push({id:'night:'+a.id,date,time,label:label||'Pernottamento',named:!!label,place:a.address&&a.location&&normalizeStudioPlace(a.address).includes(normalizeStudioPlace(a.location))?a.address:[a.address,a.location].filter((v,i,all)=>v&&all.indexOf(v)===i).join(', ')||a.name,
      ...resolved,...modeAt(date,time),carryInNight:a.checkIn<start,storyMode:modeAt(date,'23:59')});
  }
  for (const t of validTransports) {
    if (!isDate(t.date) || t.date > end || (t.date<start && (t.dropoffDate||t.arrivalDate||t.date)<start)) continue;
    const departureTime = studioTime(t.departureTime,'08:00');
    const timing=t.type==='volo'?getFlightCardTiming(t):null;
    // Use an inferred date only if a reliable positive, zone-aware duration exists.
    const arrivalDate = t.arrivalDate || (timing?.elapsedMinutes && timing.dayOffset
      ?new Date(Date.parse(t.date+'T00:00:00Z')+timing.dayOffset*86_400_000).toISOString().slice(0,10):t.date);
    const departureMinutes=departureTime.split(':').reduce((n,v,i)=>n+Number(v)*(i===0?60:1),0);
    const later=Math.min(1439,departureMinutes+30);
    const lateDefault=String(Math.floor(later/60)).padStart(2,'0')+':'+String(later%60).padStart(2,'0');
    const arrivalTime=studioTime(t.arrivalTime,arrivalDate===t.date&&departureTime>'18:00'?lateDefault:'18:00');
    if(t.date>=start)rows.push({id:'dep:'+t.id,date:t.date,time:departureTime,label:t.departureLocation || 'Partenza',
      named:false,transportType:t.type,rentalBoundary:!!t.dropoffDate,place:t.departureLocation,...findCoordinate(t.coordinate,[t.departureLocation],peers,t.departureIata,t.departureTimeZone),...modeAt(t.date,departureTime)});
    if ((t.type === 'auto' || t.type === 'camper') && t.dropoffDate) {
      if (t.dropoffDate >= start && t.dropoffDate <= end) rows.push({id:'drop:'+t.id,date:t.dropoffDate,time:studioTime(t.dropoffTime,'18:00'),label:t.dropoffLocation || t.arrivalLocation || 'Riconsegna',named:false,transportType:t.type,rentalBoundary:true,place:t.dropoffLocation||t.arrivalLocation,...findCoordinate(t.dropoffCoordinate,[t.dropoffLocation,t.arrivalLocation],peers,undefined,t.dropoffTimeZone),mode:t.type,modeSource:'trasporto'});
      continue;
    }
    if (isDate(arrivalDate) && arrivalDate >= start && arrivalDate <= end) {
      // A scheduled connection is an intermediate waypoint, never an overnight title.
      const layoverDate=isoDate(t.layover?.arrivalDate);
      if(t.layover?.airport && isDate(layoverDate) && layoverDate >= start && layoverDate <= end) {
        rows.push({id:'lay:'+t.id,date:layoverDate,time:studioTime(t.layover.arrivalTime,departureTime),label:t.layover.airport,named:false,transportType:t.type,place:t.layover.airport,...findCoordinate((t.layover as {coordinate?:Coordinate}).coordinate,[t.layover.airport],peers,t.layover.iata),mode:t.type,modeSource:'trasporto'});
      }
      rows.push({id:'arr:'+t.id,date:arrivalDate,time:arrivalTime,label:t.arrivalLocation || 'Arrivo',
        named:false,transportType:t.type,place:t.arrivalLocation,...findCoordinate(t.dropoffCoordinate,[t.arrivalLocation],peers,t.arrivalIata),mode:t.type,modeSource:'trasporto'});
    }
  }
  for(const t of tappe) {
    const date=t.data||t.date||'';
    const time=studioTime(t.orario,studioTime(t.time,''));
    // Unscheduled and unlocated points cannot be placed reliably on the route.
    // Tasks are not geographic stops even if a coordinate accidentally exists.
    const coordinate=studioStoredCoordinate(t.coordinate)||studioMapPin(t.indirizzo);
    if(!isDate(date)||date<start||date>end||!time||isTaskTappa(t)||!coordinate)continue;
    rows.push({id:'way:'+t.id,date,time,label:t.titolo||'Tappa intermedia',named:false,coordinate,coordinateSource:'itinerario',...modeAt(date,time)});
  }
  return orderStudioStops(rows);
}
/** Stable topological chronological order: a transport cannot arrive before
 * departure, even when its local clock goes backwards across time zones.
 * All other rows retain their chronological order unless required by a leg. */
export function orderStudioStops<T extends StudioStop>(rows:readonly T[]):T[]{
  const orderKey=(r:StudioStop)=>r.date+(r.storyNightEnd?'24:00':r.time);
  const remaining=[...rows].sort((a,b)=>orderKey(a).localeCompare(orderKey(b))||Number(a.named)-Number(b.named));
  const present=new Set(remaining.map(r=>r.id)), emitted=new Set<string>(), ordered:T[]=[];
  function prerequisites(r:T):string[]{
    if(r.id.startsWith('arr:'))return ['dep:'+r.id.slice(4),'lay:'+r.id.slice(4)];
    if(r.id.startsWith('lay:'))return ['dep:'+r.id.slice(4)];
    if(r.id.startsWith('drop:'))return ['dep:'+r.id.slice(5)];
    if(r.storyNightEnd)return rows.filter(p=>p.date===r.date&&/^(arr|drop):/.test(p.id)).map(p=>p.id);
    return [];
  }
  while(remaining.length){
    const i=remaining.findIndex(r=>prerequisites(r).every(id=>!present.has(id)||emitted.has(id)));
    const row=remaining.splice(i<0?0:i,1)[0];
    ordered.push(row);emitted.add(row.id);
  }
  return ordered;
}
export function studioStopIssue(row:StudioStop):string|null {
  if(!validStudioCoordinate(row.coordinate))return 'Da localizzare';
  if(!isDate(row.date))return 'Data da correggere';
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.time))return 'Orario da correggere';
  if(row.named&&!row.label.trim())return 'Nome da inserire o nascondere';
  return null;
}
export function readyStops(rows: StudioStop[]): rows is (StudioStop & {coordinate: Coordinate})[] {
  return rows.length >= 2 && rows.length <= 180 && rows.every(r=>studioStopIssue(r)===null);
}
export function displayLabel(row: StudioStop, previous: StudioStop[]): string {
  if (!row.named) return '';
  const label = row.label.trim().slice(0,55);
  // A repeated overnight area remains a point on the route, but not a repeated title.
  return previous.some(p=>p.named && p.label.trim().toLocaleLowerCase()===row.label.trim().toLocaleLowerCase()) ? '' : label;
}

/** Story mode keeps nights and transport transitions; the detailed option
 * retains every planned stop. An unlocated local transfer does not block a
 * nightly recap. A trip with no overnight records keeps its ordinary route. */
export function studioStoryStops(rows:StudioStop[]):StudioStop[]{
  if(!rows.some(r=>r.id.startsWith('night:')))return rows;
  const groups=new Map<string,StudioStop[]>();
  for(const row of rows)if(/^(dep|arr|lay|drop):/.test(row.id)){
    const id=row.id.slice(row.id.indexOf(':')+1);groups.set(id,[...(groups.get(id)||[]),row]);
  }
  const main=new Set<string>();
  for(const group of groups.values()){
    const valid=group.filter(r=>validStudioCoordinate(r.coordinate));
    const a=valid[0]?.coordinate,b=valid[valid.length-1]?.coordinate;
    const km=a&&b?Math.hypot((a.lat-b.lat)*111,(a.lng-b.lng)*111*Math.cos((a.lat+b.lat)*Math.PI/360)):0;
    if(group.some(r=>r.transportType==='volo'||r.transportType==='traghetto'||r.rentalBoundary)||new Set(group.map(r=>r.date)).size>1||km>=35)for(const r of group)main.add(r.id);
  }
  const selected=rows.filter(r=>r.id.startsWith('night:')||main.has(r.id));
  // A listed hotel check-in is normally the permitted arrival time, not
  // evidence of visiting the room before the day's flights or ferry. Promote
  // each night's actual location to the end of its day in the summary only.
  const story=selected.map(r=>r.id.startsWith('night:')&&!r.carryInNight
    ?{...r,storyNightEnd:true,...(r.storyMode||{})}:r);
  return selected.length>=2?orderStudioStops(story):orderStudioStops(rows);
}

/** Never move a pin or label a transport as an overnight stop. Prefer
 * recognizable public areas; if an area repeats, retain a different genuine
 * locality when available, otherwise displayLabel suppresses the repetition. */
export function studioStoryTitles(rows:StudioStop[]):StudioStop[]{
  const used=new Set<string>();
  return rows.map(r=>{
    if(!r.id.startsWith('night:'))return r;
    const fallback=r.label==='Pernottamento'?studioSafeLabel(r.place,r.coordinate):r.label;
    const preferred=studioStoryLabel(r.place,fallback,r.coordinate)||fallback;
    const normalize=(text:string)=>normalizeStudioPlace(text);
    const local=studioSafeLabel(r.place,r.coordinate);
    const title=used.has(normalize(preferred))&&local&&!used.has(normalize(local))?local:preferred;
    if(!title)return r;
    used.add(normalize(title));
    return {...r,label:title,named:true};
  });
}
