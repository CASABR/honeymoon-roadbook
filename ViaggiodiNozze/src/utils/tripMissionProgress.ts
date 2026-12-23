import { isRealMissionDay, isMissionWithinTrip } from './tripMissions';

// These are confirmations of synchronised app data, not proof of travel or a
// permanent award ledger. Keep the existing planning values separate from rank.
export const automaticTripMissions = [
  { id: 'note', title: 'Souvenir da zero euro', text: 'Salva un tuo appunto nelle Note del viaggio. Un dettaglio, una frase, una scoperta: non occupa spazio in valigia.', evidence: 'Appunto privato sincronizzato', group:'travel', target: 1, points: 0 },
  { id: 'journal', title: 'Taccuino di bordo', text: 'Raccogli tre appunti diversi: le cose migliori del viaggio spesso non erano nel programma.', evidence: 'Tre appunti privati distinti', group:'travel', target: 3, points: 0 },
  { id: 'planner', title: 'Il piano batte la chat', text: 'Salva almeno una tappa in due giorni diversi del viaggio.', evidence:'Tappe pianificate salvate', group:'planning', target: 2, points: 15 },
  { id: 'pins', title: 'Dove hai detto che andiamo?', text: 'Salva tre tappe con tre punti diversi sulla mappa. Vale anche prima di partire.', evidence:'Punti sulla mappa salvati', group:'planning', target: 3, points: 20 },
  { id: 'copilot', title: 'Due teste, una valigia', text: 'Aggiungi un copilota al viaggio. Conta quando risulta tra i membri.', evidence:'Copilota registrato nel viaggio', group:'planning', target: 1, points: 10 },
  { id: 'timedDay', title: 'Non era alle otto?', text: 'Salva due tappe dello stesso giorno con orari diversi.', evidence:'Due orari pianificati salvati', group:'planning', target: 2, points: 15 },
  { id: 'transfer', title: 'Partiti. E poi?', text: 'Salva un trasporto con partenza e arrivo: luogo e orario per entrambi.', evidence:'Trasporto pianificato salvato', group:'planning', target: 1, points: 20 },
] as const;

export type AutoId = typeof automaticTripMissions[number]['id'];
export type AutoProgress = Record<AutoId, number | null>;
export const emptyAutoProgress: AutoProgress = {note:null,journal:null,planner:null,pins:null,copilot:null,timedDay:null,transfer:null};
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
