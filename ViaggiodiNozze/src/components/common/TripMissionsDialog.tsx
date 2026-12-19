import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Star, X } from 'lucide-react';
import { storageService } from '../../storage/storageService';
import { getLocalIsoDate } from '../../utils/reliableTimeZone';
import { withTimeout } from '../../utils/withTimeout';
import { MISSION_POINTS, missionFor, missionPoints, missionStorageKey, pickMission, readMissionHistory, recordMission, type MissionKind, type MissionReceipt } from '../../utils/tripMissions';

type Props = {tripId: string; uid: string; start: string; end: string; onClose: () => void};

export function TripMissionsButton({ onClick }: {onClick:()=>void}) {
  return <button type="button" onClick={onClick} aria-label="Missioni del viaggio" title="Missioni" aria-haspopup="dialog"
    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-amber-700 hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-amber-600 dark:text-amber-300 dark:hover:bg-amber-900/30">
    <Star size={20} aria-hidden="true"/>
  </button>;
}

export default function TripMissionsDialog({tripId,uid,start,end,onClose}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const key = missionStorageKey(tripId,uid);
  const [day,setDay] = useState(getLocalIsoDate);
  const [history,setHistory] = useState(() => readMissionHistory(localStorage,key));
  const [suggestion,setSuggestion] = useState<{day:string; kind:MissionKind} | null>(null);
  const [error,setError] = useState('');
  const inTrip = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && day >= start && day <= end;
  const receipt = history[day];
  const kind = receipt?.kind || (suggestion?.day === day ? suggestion.kind : null);
  const current = kind ? missionFor(kind) : null;
  const completed = Object.entries(history).filter(([,item])=>item.status==='done').sort(([a],[b])=>b.localeCompare(a));

  useEffect(() => { dialog.current?.showModal(); },[]);
  useEffect(() => {
    const refresh = () => setDay(getLocalIsoDate());
    const refreshStore = (event:StorageEvent) => { if (!event.key || event.key===key) setHistory(readMissionHistory(localStorage,key)); };
    window.addEventListener('focus',refresh);
    window.addEventListener('storage',refreshStore);
    const timer=window.setInterval(refresh,30_000);
    return () => { window.clearInterval(timer); window.removeEventListener('focus',refresh); window.removeEventListener('storage',refreshStore); };
  },[key]);

  useEffect(() => {
    if (!inTrip || receipt) return;
    let active = true;
    const source = storageService.getCurrentTripId() === tripId
      ? withTimeout(storageService.getTimelineForDate(day),900,[]).catch(()=>[]) : Promise.resolve([]);
    void source.then(rows => {
      if (!active) return;
      const types = storageService.getCurrentTripId() === tripId ? rows.map(item=>item.type) : [];
      setSuggestion({day,kind:pickMission(day,types)});
    });
    return () => { active = false; };
  },[day,inTrip,receipt,tripId]);

  function mark(status: MissionReceipt['status']) {
    if (!inTrip || !kind || receipt || day !== getLocalIsoDate()) return;
    try {
      setHistory(recordMission(localStorage,key,day,{kind,status}));
      setError('');
    } catch { setError('Non riesco a salvare su questo dispositivo. Riprova.'); }
  }

  return createPortal(<dialog ref={dialog} onCancel={event=>{event.preventDefault();onClose();}} aria-labelledby="trip-missions-title"
    className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-1.25rem)] max-w-sm overflow-y-auto rounded-3xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-black/55 dark:bg-slate-900 dark:text-slate-100">
    <header className="flex items-center justify-between gap-2">
      <h2 id="trip-missions-title" className="text-xl font-black">Missioni</h2>
      <button type="button" aria-label="Chiudi Missioni" onClick={onClose} className="flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"><X size={20} aria-hidden="true"/></button>
    </header>
    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Una piccola sfida al giorno, se ti va.</p>
    <p className="my-3 text-sm font-bold text-amber-800 dark:text-amber-300" aria-live="polite">{missionPoints(history)} punti</p>
    {inTrip && current ? <section className="rounded-2xl bg-amber-50 p-3 dark:bg-slate-800" aria-label="Missione di oggi">
      <p className="mb-1 text-xs font-bold uppercase text-amber-800 dark:text-amber-300">Oggi · {MISSION_POINTS} punti</p>
      <h3 className="text-base font-black">{current.title}</h3>
      <p className="mt-1 text-sm">{current.text}</p>
      {receipt ? <p className="mt-2 text-sm font-bold" role="status">{receipt.status==='done' ? 'Missione fatta!' : 'Saltata. Nessuna penalità.'}</p> :
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={()=>mark('done')} className="min-h-11 rounded-xl bg-slate-900 px-4 text-sm font-bold text-white dark:bg-white dark:text-slate-900">Fatta</button>
          <button type="button" onClick={()=>mark('skipped')} className="min-h-11 px-3 text-sm font-bold underline">Salta</button>
        </div>}
    </section> : inTrip ? <p role="status" className="py-2 text-sm">Cerco una missione per oggi…</p> :
      <p className="text-sm">{day < start ? 'La prima missione arriva il giorno della partenza.' : 'Non ci sono missioni da fare oggi.'}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-rose-700 dark:text-rose-300">{error}</p>}
    {completed.length>0 && <details className="mt-3"><summary className="cursor-pointer py-2 text-sm font-bold">Missioni fatte ({completed.length})</summary>
      <ul className="space-y-2 pb-2 text-sm">{completed.map(([date,item])=><li key={date}><time dateTime={date}>{date.slice(8,10)}/{date.slice(5,7)}</time> · {missionFor(item.kind).title}</li>)}</ul>
    </details>}
    <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">I punti di questo viaggio sono salvati solo su questo dispositivo.</p>
  </dialog>,document.body);
}
