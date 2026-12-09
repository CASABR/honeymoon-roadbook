import { useEffect, useState } from 'react';
import { ChartNoAxesColumn, ChevronLeft, ChevronRight } from 'lucide-react';
import { loadLiveInsights, type LiveInsightDay } from '../../services/liveInsightsService';

export default function LiveInsightsPanel({ tripId, uid }: { tripId:string; uid:string }) {
  const [open,setOpen]=useState(false);
  const [days,setDays]=useState<LiveInsightDay[]>();
  const [index,setIndex]=useState(0);
  const [error,setError]=useState(false);
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    if (!open) return;
    const controller=new AbortController();
    const timer=window.setTimeout(()=>controller.abort('timeout'),12000);
    setError(false);
    setDays(undefined);
    loadLiveInsights(tripId,uid,controller.signal).then(result=>{
      if (!controller.signal.aborted) setDays(result);
    }).catch(()=>{
      if (!controller.signal.aborted || controller.signal.reason==='timeout') setError(true);
    }).finally(()=>window.clearTimeout(timer));
    return ()=>{window.clearTimeout(timer);controller.abort();};
  },[open,revision,tripId,uid]);
  const day=days?.[index];
  const dateLabel=day ? new Intl.DateTimeFormat('it-IT',{day:'numeric', month:'short',timeZone:'UTC'}).format(new Date(day.date+'T12:00:00Z')):'';
  return <section className="mt-2 lg:max-w-2xl">
    <button type="button" onClick={()=>setOpen(!open)} aria-expanded={open} aria-controls="hounigo-live-insights"
      className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 dark:border-slate-700 dark:text-slate-100">
      <ChartNoAxesColumn aria-hidden="true" size={16}/> Statistiche LIVE
    </button>
    {open && <div id="hounigo-live-insights" className="mt-1 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
      {error ? <div role="status">Statistiche non disponibili. <button className="min-h-11 font-bold underline" onClick={()=>setRevision(revision+1)}>Riprova</button></div>
      : !day ? <p role="status">Caricamento statistiche…</p>
      : <>
        <div className="flex items-center justify-between">
          <button type="button" disabled={index>=days.length-1} aria-label="Giorno precedente" onClick={()=>setIndex(index+1)}
            className="grid size-11 place-items-center rounded-lg border border-slate-200 disabled:opacity-30 dark:border-slate-700"><ChevronLeft size={17}/></button>
          <p className="text-sm font-bold" aria-live="polite">{index===0?'Oggi · ':index===1?'Ieri · ':''}{dateLabel}</p>
          <button type="button" disabled={index===0} aria-label="Giorno seguente" onClick={()=>setIndex(index-1)}
            className="grid size-11 place-items-center rounded-lg border border-slate-200 disabled:opacity-30 dark:border-slate-700"><ChevronRight size={17}/></button>
        </div>
        <dl aria-live="polite" className="mt-2 grid grid-cols-2 gap-3">
          <div><dt className="text-xs">Browser unici stimati</dt><dd className="text-xl font-bold">{day.visitors.toLocaleString('it-IT')}</dd></div>
          <div><dt className="text-xs">Aperture</dt><dd className="text-xl font-bold">{day.openings.toLocaleString('it-IT')}</dd></div>
        </dl>
        {!!day.names?.length && <details className="mt-2 border-t border-slate-200 dark:border-slate-700">
          <summary className="min-h-11 cursor-pointer py-3 text-xs font-bold">Nomi condivisi · {day.names.length}</summary>
          <ul className="mb-1 flex flex-wrap gap-1.5" aria-label="Nomi condivisi per questo giorno">
            {day.names.map(name=><li key={name} className="max-w-full break-words rounded-lg bg-slate-100 px-2 py-1 text-xs dark:bg-slate-800">{name}</li>)}
          </ul>
        </details>}
        <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{day.openings===0?'Nessuna apertura registrata. Il conteggio non è retroattivo.':'Solo visite alla pagina ospiti, nel fuso del tuo dispositivo.'}</p>
      </>}
    </div>}
  </section>;
}
