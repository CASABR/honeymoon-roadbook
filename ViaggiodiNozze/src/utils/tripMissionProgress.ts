import { isRealMissionDay, isMissionWithinTrip } from './tripMissions';
import { isTaskTappa } from './taskTappa';

// v1 award weights: 100 points across all eight stamps. With the existing
// 50 calendar points, a long trip can reach 150 without legacy claims.
// These confirm synchronised app data, not real-world travel or financial rewards.
const AUTO_AWARD_POINTS_V1 = Object.freeze({note:5,journal:10,chronicle:20,planner:20,pins:20,copilot:10,timedDay:5,transfer:10} as const);
export const automaticTripMissions = [
  { id: 'note', title: 'Souvenir da zero euro', text: 'Salva un tuo appunto nelle Note del viaggio. Un dettaglio, una frase, una scoperta: non occupa spazio in valigia.', evidence: 'Appunto privato sincronizzato', group:'travel', target: 1, points: AUTO_AWARD_POINTS_V1.note },
  { id: 'journal', title: 'Taccuino di bordo', text: 'Raccogli tre appunti diversi: le cose migliori del viaggio spesso non erano nel programma.', evidence: 'Tre appunti privati distinti', group:'travel', target: 3, points: AUTO_AWARD_POINTS_V1.journal },
  { id: 'chronicle', title: 'Cronista a puntate', text: 'Tre giorni, tre ricordi diversi nelle Note: una scena, un incontro o una cosa imprevista. Niente post obbligatori.', evidence:'Appunti sincronizzati in tre giorni UTC del viaggio', group:'travel', target: 3, points: AUTO_AWARD_POINTS_V1.chronicle },
  { id: 'planner', title: 'Il piano batte la chat', text: 'Salva almeno una tappa in due giorni diversi del viaggio.', evidence:'Tappe pianificate salvate', group:'planning', target: 2, points: AUTO_AWARD_POINTS_V1.planner },
  { id: 'pins', title: 'Dove hai detto che andiamo?', text: 'Salva tre tappe con tre punti diversi sulla mappa. Vale anche prima di partire.', evidence:'Punti sulla mappa salvati', group:'planning', target: 3, points: AUTO_AWARD_POINTS_V1.pins },
  { id: 'copilot', title: 'Due teste, una valigia', text: 'Aggiungi un copilota al viaggio. Conta quando risulta tra i membri.', evidence:'Copilota registrato nel viaggio', group:'planning', target: 1, points: AUTO_AWARD_POINTS_V1.copilot },
  { id: 'timedDay', title: 'Non era alle otto?', text: 'Salva due tappe dello stesso giorno con orari diversi.', evidence:'Due orari pianificati salvati', group:'planning', target: 2, points: AUTO_AWARD_POINTS_V1.timedDay },
  { id: 'transfer', title: 'Partiti. E poi?', text: 'Salva un trasporto con partenza e arrivo: luogo e orario per entrambi.', evidence:'Trasporto pianificato salvato', group:'planning', target: 1, points: AUTO_AWARD_POINTS_V1.transfer },
] as const;

export type AutoId = typeof automaticTripMissions[number]['id'];
export type AutoProgress = Record<AutoId, number | null>;
export type AutoAwards = Partial<Record<AutoId, true>>;
// The version is frozen: later catalog weights must not revalue v1 receipts.
export const AUTO_AWARD_PREFIX = 'trip_mission_v1_auto_award_';
export const AUTO_AWARD_VERSION = 1;
export const autoAwardId = (id:AutoId) => AUTO_AWARD_PREFIX + id;
export const isAutoId = (id:string):id is AutoId => automaticTripMissions.some(item=>item.id===id);
export function parseAutoAward(id:string,value:unknown):AutoId|null {
  if(!id.startsWith(AUTO_AWARD_PREFIX)||!value||typeof value!=='object')return null;
  const mission=id.slice(AUTO_AWARD_PREFIX.length);
  const receipt=value as {status?:unknown;version?:unknown};
  return isAutoId(mission)&&receipt.status==='done'&&receipt.version===AUTO_AWARD_VERSION?mission:null;
}
export function automaticAwardPoints(awards:AutoAwards) {
  return automaticTripMissions.reduce((sum,item)=>sum+(awards[item.id]===true?AUTO_AWARD_POINTS_V1[item.id]:0),0);
}
export function eligibleAutoAwards(progress:AutoProgress,start:string,end:string,known:AutoAwards={}) {
  if(!isRealMissionDay(start)||!isRealMissionDay(end)||start>end)return [];
  return applicableTripMissions(start,end).filter(item=>!known[item.id]&&typeof progress[item.id]==='number'&&(progress[item.id]??-1)>=item.target).map(item=>item.id);
}

export const emptyAutoProgress: AutoProgress = {note:null,journal:null,chronicle:null,planner:null,pins:null,copilot:null,timedDay:null,transfer:null};
const isActive = (row:Record<string,unknown>)=>!row.deleted && !row.deletedAt && !row.cancellation && !['annullato','annullata','cancelled','canceled'].includes(String(row.status));
const timeFormat = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function stopProgress(rows: readonly Record<string,unknown>[], start:string, end:string) {
  const dates = new Set<string>();
  const places = new Set<string>();
  const timesByDay = new Map<string,Set<string>>();
  if (!isRealMissionDay(start) || !isRealMissionDay(end) || start>end) return {planner:0,pins:0,timedDay:0};
  for (const row of rows) {
    if (!isActive(row) || isTaskTappa({sottocategoria:typeof row.sottocategoria==='string'?row.sottocategoria:undefined})) continue;
    if (![row.titolo,row.title,row.nome].some(value=>typeof value==='string' && value.trim())) continue;
    const date = typeof row.data==='string' && isRealMissionDay(row.data) ? row.data : row.date;
    if (typeof date !== 'string' || !isMissionWithinTrip(date,start,end)) continue;
    dates.add(date);
    const time = row.orario || row.time;
    if (row.timeStatus!=='non_specificato' && typeof time==='string' && timeFormat.test(time)) {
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
    if (!isActive(row) || row.timeStatus==='non_specificato') return false;
    const date=row.date || row.data;
    const from=row.departureLocation || row.departureIata, to=row.arrivalLocation || row.arrivalIata;
    return typeof date==='string' && isMissionWithinTrip(date,start,end) &&
      typeof from==='string' && Boolean(from.trim()) && typeof to==='string' && Boolean(to.trim()) &&
      typeof row.departureTime==='string' && timeFormat.test(row.departureTime) &&
      typeof row.arrivalTime==='string' && timeFormat.test(row.arrivalTime);
  }) ? 1 : 0;
}

// Only positive evidence of an actual saved private note. Ignore generic
// metadata, deadlines, budget records, empty text, and daily assignments.
// This does not inspect where, when, or why the content was written.
export function noteProgress(rows: readonly Record<string,unknown>[]) {
  const ids = new Set<string>();
  const texts = new Set<string>();
  for (const row of rows) {
    if (!isActive(row) || row.recordKind!=='nota' || typeof row.id!=='string' || !row.id ||
      row.id.startsWith('copilota_') || row.title==='Note Copilota di Giornata' || typeof row.content!=='string') continue;
    const content=row.content.trim().replace(/\s+/g,' ').toLowerCase();
    if (!content || ids.has(row.id) || texts.has(content)) continue;
    ids.add(row.id); texts.add(content);
    if (ids.size===3) break;
  }
  return {note:Math.min(1,ids.size),journal:Math.min(3,ids.size)};
}


/** Existing positive note evidence, separated by recorded UTC calendar day.
 * A synchronised saved note is not GPS/photo proof or a prize-qualified verification.
 * Duplicates, planning outside the dates and unknown timestamps never count. */
export function travelNoteDayProgress(rows: readonly Record<string,unknown>[],start:string,end:string): number {
  if (!isRealMissionDay(start) || !isRealMissionDay(end) || start>end) return 0;
  const ids=new Set<string>(), texts=new Set<string>(), days=new Set<string>();
  const ordered=[...rows].sort((a,b)=>(Number(a.createdAt)||0)-(Number(b.createdAt)||0));
  for (const row of ordered) {
    if (!isActive(row) || row.recordKind!=='nota' || typeof row.id!=='string' || !row.id ||
      row.id.startsWith('copilota_') || row.title==='Note Copilota di Giornata' || typeof row.content!=='string' ||
      typeof row.createdAt!=='number' || !Number.isSafeInteger(row.createdAt) || row.createdAt<=0) continue;
    const instant=new Date(row.createdAt);
    if (!Number.isFinite(instant.getTime())) continue;
    const day=instant.toISOString().slice(0,10);
    if (!isMissionWithinTrip(day,start,end)) continue;
    const text=row.content.trim().replace(/\s+/g,' ').toLowerCase();
    if (!text || ids.has(row.id) || texts.has(text)) continue;
    ids.add(row.id); texts.add(text); days.add(day);
    if (days.size===3) return 3;
  }
  return days.size;
}

/** Never present a multiple-day stamp as required on a short trip. */
export function applicableTripMissions(start:string,end:string) {
  const days=isRealMissionDay(start)&&isRealMissionDay(end)&&start<=end
    ? Math.round((Date.parse(end)-Date.parse(start))/86_400_000)+1 : 0;
  return automaticTripMissions.filter(item=>item.id==='planner'?days>=2:item.id==='chronicle'?days>=3:true);
}
