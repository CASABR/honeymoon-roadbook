export const automaticTripMissions = [
  { id: 'planner', title: 'Il piano batte la chat', text: 'Salva almeno una tappa in due giorni diversi del viaggio.', target: 2, points: 15 },
  { id: 'pins', title: 'Dove hai detto che andiamo?', text: 'Salva tre tappe con tre punti diversi sulla mappa. Vale anche prima di partire.', target: 3, points: 20 },
  { id: 'copilot', title: 'Due teste, una valigia', text: 'Aggiungi un copilota al viaggio. Conta quando risulta tra i membri.', target: 1, points: 10 },
] as const;

export type AutoId = typeof automaticTripMissions[number]['id'];
export type AutoProgress = Record<AutoId, number | null>;
export const emptyAutoProgress: AutoProgress = {planner:null,pins:null,copilot:null};
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

export function stopProgress(rows: readonly Record<string,unknown>[], start:string, end:string) {
  const dates = new Set<string>();
  const places = new Set<string>();
  if (!isoDay.test(start) || !isoDay.test(end) || start>end) return {planner:0,pins:0};
  for (const row of rows) {
    if (row.deleted || row.deletedAt || ['annullato','annullata','cancelled','canceled'].includes(String(row.status))) continue;
    if (![row.titolo,row.title,row.nome].some(value=>typeof value==='string' && value.trim())) continue;
    const date = typeof row.data==='string' && isoDay.test(row.data) ? row.data : row.date;
    if (typeof date !== 'string' || !isoDay.test(date) || date<start || date>end) continue;
    dates.add(date);
    const pin = row.coordinate as {lat?: unknown; lng?: unknown} | null;
    if (typeof pin?.lat !== 'number' || typeof pin.lng !== 'number' ||
      !Number.isFinite(pin.lat) || !Number.isFinite(pin.lng) ||
      Math.abs(pin.lat)>90 || Math.abs(pin.lng)>180 || (pin.lat===0 && pin.lng===0)) continue;
    places.add(pin.lat.toFixed(5)+':'+pin.lng.toFixed(5));
  }
  return {planner:Math.min(2,dates.size),pins:Math.min(3,places.size)};
}
