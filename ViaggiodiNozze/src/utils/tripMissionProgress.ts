import { isRealMissionDay, isMissionWithinTrip } from './tripMissions';

export const automaticTripMissions = [
  { id: 'planner', title: 'Il piano batte la chat', text: 'Salva almeno una tappa in due giorni diversi del viaggio.', target: 2, points: 15 },
  { id: 'pins', title: 'Dove hai detto che andiamo?', text: 'Salva tre tappe con tre punti diversi sulla mappa. Vale anche prima di partire.', target: 3, points: 20 },
  { id: 'copilot', title: 'Due teste, una valigia', text: 'Aggiungi un copilota al viaggio. Conta quando risulta tra i membri.', target: 1, points: 10 },
  { id: 'timedDay', title: 'Non era alle otto?', text: 'Salva due tappe dello stesso giorno con orari diversi.', target: 2, points: 15 },
  { id: 'transfer', title: 'Partiti. E poi?', text: 'Salva un trasporto con partenza e arrivo: luogo e orario per entrambi.', target: 1, points: 20 },
] as const;

export type AutoId = typeof automaticTripMissions[number]['id'];
export type AutoProgress = Record<AutoId, number | null>;
export const emptyAutoProgress: AutoProgress = {planner:null,pins:null,copilot:null,timedDay:null,transfer:null};
const isActive = (row:Record<string,unknown>)=>!row.deleted && !row.deletedAt && !['annullato','annullata','cancelled','canceled'].includes(String(row.status));
const timeFormat = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function stopProgress(rows: readonly Record<string,unknown>[], start:string, end:string) {
  const dates = new Set<string>();
  const places = new Set<string>();
  const timesByDay = new Map<string,Set<string>>();
  if (!isRealMissionDay(start) || !isRealMissionDay(end) || start>end) return {planner:0,pins:0,timedDay:0};
  for (const row of rows) {
    if (!isActive(row)) continue;
    if (![row.titolo,row.title,row.nome].some(value=>typeof value==='string' && value.trim())) continue;
    const date = typeof row.data==='string' && isRealMissionDay(row.data) ? row.data : row.date;
    if (typeof date !== 'string' || !isMissionWithinTrip(date,start,end)) continue;
    dates.add(date);
    const time = row.orario || row.time;
    if (typeof time==='string' && timeFormat.test(time)) {
      let times=timesByDay.get(date);
      if (!times) {times=new Set();timesByDay.set(date,times);}
      times.add(time);
    }
    const pin = row.coordinate as {lat?: unknown; lng?: unknown} | null;
    if (typeof pin?.lat !== 'number' || typeof pin.lng !== 'number' ||
      !Number.isFinite(pin.lat) || !Number.isFinite(pin.lng) ||
      Math.abs(pin.lat)>90 || Math.abs(pin.lng)>180 || (pin.lat===0 && pin.lng===0)) continue;
    places.add(pin.lat.toFixed(5)+':'+pin.lng.toFixed(5));
  }
  return {planner:Math.min(2,dates.size),pins:Math.min(3,places.size),timedDay:Math.min(2,Math.max(0,...Array.from(timesByDay.values(),times=>times.size)))};
}


export function transferProgress(rows:readonly Record<string,unknown>[],start:string,end:string) {
  if (!isRealMissionDay(start) || !isRealMissionDay(end) || start>end) return 0;
  return rows.some(row=>{
    if (!isActive(row)) return false;
    const date=row.date || row.data;
    const from=row.departureLocation || row.departureIata, to=row.arrivalLocation || row.arrivalIata;
    return typeof date==='string' && isMissionWithinTrip(date,start,end) &&
      typeof from==='string' && Boolean(from.trim()) && typeof to==='string' && Boolean(to.trim()) &&
      typeof row.departureTime==='string' && timeFormat.test(row.departureTime) &&
      typeof row.arrivalTime==='string' && timeFormat.test(row.arrivalTime);
  }) ? 1 : 0;
}
