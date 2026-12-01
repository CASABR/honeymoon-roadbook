import type { TimelineItem } from '../types';
import { getLocalIsoDate, parseHourMinuteParts, zonedDateTimeToEpochMs } from './reliableTimeZone';
export interface PublicPlanItem {
  title: string;
  kind: string;
  time: string;
  startAt: number | null;
  approximate: boolean;
}
export interface PublicDayPlan { date: string; expiresAt: number; items: PublicPlanItem[]; }
export function derivePublicDayPlan(items: TimelineItem[], now: number, zone: string): PublicDayPlan | null {
  const date = getLocalIsoDate(new Date(now), zone);
  const nextDate = new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0,10);
  const expiresAt = zonedDateTimeToEpochMs(nextDate,'00:00',zone);
  if (!expiresAt || expiresAt <= now) return null;
  const entries: PublicPlanItem[] = [];
  for (const item of items) {
    if (item.completed || item.informational || item.physicalLocation === false || item.originalData?.sottocategoria === 'Task' || (item.effectiveDate && item.effectiveDate !== date)) continue;
    const kinds: Record<string,string> = {attivita:'Attività',tappa:'Tappa',trasporto:'Trasporto',ristorante:'Pasto',shopping:'Shopping'};
    const kind = kinds[item.type];
    if (!kind) continue;
    // Do not automatically publish lodging names, restaurant reservations, routes, or private task data.
    const rawTitle = item.type === 'attivita' || item.type === 'tappa' ? item.title : kind === 'Trasporto' ? 'Spostamento previsto' : kind === 'Pasto' ? 'Pausa per mangiare' : 'Tempo per acquisti';
    const title = String(rawTitle || '').replace(/[\r\n\t]/g,' ').replace(/\s+/g,' ').trim().slice(0,100);
    if (!title) continue;
    const parts = parseHourMinuteParts(item.time);
    const time = parts && item.timeStatus !== 'non_specificato' ? parts.map(n=>String(n).padStart(2,'0')).join(':') : '';
    const startAt = time ? zonedDateTimeToEpochMs(date,time,zone) : null;
    if (time && (startAt === null || startAt < now || startAt >= expiresAt)) continue;
    entries.push({title,kind,time,startAt,approximate:Boolean(time && (item.timeIsDefault || item.timeStatus === 'indicativo'))});
  }
  entries.sort((a,b)=>(a.startAt ?? Infinity)-(b.startAt ?? Infinity));
  const distinct = entries.filter((v,i,a)=>a.findIndex(x=>x.title===v.title&&x.kind===v.kind&&x.startAt===v.startAt)===i);
  return {date,expiresAt,items:distinct.slice(0,8)};
}
export function splitLongLiveText(text: string, limit: number): { preview: string; truncated: boolean } {
  const clean = text.trim();
  const chars = Array.from(clean);
  const lines = clean.split('\n');
  if (chars.length <= limit && lines.length <= 4) return {preview:clean,truncated:false};
  const candidate = Array.from(lines.slice(0,4).join('\n')).slice(0,limit).join('').trimEnd();
  return {preview:candidate,truncated:true};
}
