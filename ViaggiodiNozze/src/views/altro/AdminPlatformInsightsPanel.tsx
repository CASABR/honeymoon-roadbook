import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { doc, getDocFromServer } from 'firebase/firestore';
import { auth, db } from '../../firebase';
import { LIVE_PHOTO_ORIGIN } from '../../services/liveStorageService';
import AdminEarlyBirdFeedback from './AdminEarlyBirdFeedback';

interface InsightDay { date: string; openings: number | null; browserTripPairs: number | null; observedRegistrations: number | null }
interface Summary { days: InsightDay[]; live: { openings: number; browserTripPairs: number; returningPairs: number } | null; observedRegistrations: number | null; app: { registeredProfiles: number | null; appProfilesWithAccess: number | null; tripRecords: number | null } | null; geographyAvailable: false }
const value = (n: number | null | undefined) => typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('it-IT') : '—';
const calendar = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8,10)}/${d.slice(5,7)}` : '';

// Explicit single-account capability, not a local UI role or a trip's owner.
// The Worker rechecks the same capability for each request; no data is cached.
export function AdminPlatformInsightsPanel({ user }: { user: User }) {
  const [authorized,setAuthorized]=useState(false);
  const [open,setOpen]=useState(false);
  const [data,setData]=useState<Summary|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const request=useRef<AbortController|null>(null);
  const mounted=useRef(true);
  useEffect(()=>{
    mounted.current=true;
    setAuthorized(false);setData(null);setOpen(false);setBusy(false);
    let live=true;
    if (user.emailVerified && !user.isAnonymous && user.providerData.some(p=>p.providerId==='google.com') && db) {
      void getDocFromServer(doc(db,'system_admins',user.uid)).then(snapshot=>{
        if(live&&auth?.currentUser?.uid===user.uid&&snapshot.exists()&&snapshot.data().role==='admin'&&snapshot.data().platformInsightsOwner===true) setAuthorized(true);
      }).catch(()=>{});
    }
    return()=>{live=false;mounted.current=false;request.current?.abort();};
  },[user]);

  async function load(){
    if(!authorized||busy||auth?.currentUser?.uid!==user.uid)return;
    if(!LIVE_PHOTO_ORIGIN){setError('Statistiche non ancora disponibili.');return;}
    request.current?.abort();const controller=new AbortController();request.current=controller;
    setBusy(true);setError('');setData(null);
    try{
      const token=await user.getIdToken();
      if(auth?.currentUser?.uid!==user.uid||controller.signal.aborted)return;
      const response=await fetch(`${LIVE_PHOTO_ORIGIN}/v1/platform-insights/summary`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({timeZone:'Europe/Rome'}),cache:'no-store',signal:controller.signal});
      if(controller.signal.aborted||auth?.currentUser?.uid!==user.uid)return;
      if(response.status===401||response.status===403){setAuthorized(false);setData(null);setOpen(false);return;}
      if(!response.ok)throw Error('unavailable');
      const result=await response.json() as Summary;
      if(!Array.isArray(result.days)||result.days.length!==7)throw Error('invalid');
      if(mounted.current&&!controller.signal.aborted&&auth?.currentUser?.uid===user.uid)setData(result);
    }catch{if(mounted.current&&!controller.signal.aborted)setError('Non riesco ad aggiornare i dati. Riprova.');}
    finally{if(mounted.current&&!controller.signal.aborted)setBusy(false);}
  }
  if(!authorized||auth?.currentUser?.uid!==user.uid)return null;
  const max=Math.max(1,...(data?.days.map(d=>d.openings||0)||[]));
  const cards=[['Aperture LIVE',data?.live?.openings],['Visitatori stimati',data?.live?.browserTripPairs],['Ritorni su più giorni',data?.live?.returningPairs],['Nuove registrazioni rilevate',data?.observedRegistrations]] as const;
  return <><section data-testid="platform-insights" className="rounded-3xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-900">
    <button type="button" className="flex w-full items-center justify-between gap-3 text-left" aria-expanded={open} aria-controls="platform-insights-content" onClick={()=>{if(!open){setOpen(true);void load();}else{setOpen(false);request.current?.abort();setData(null);setBusy(false);}}}>
      <span><span className="block text-sm font-bold text-slate-900 dark:text-white">HouniGo · Insights</span><span className="text-[11px] text-slate-500 dark:text-slate-400">Riservato al tuo account · ultimi 7 giorni</span></span>
      <span aria-hidden="true" className="text-lg text-slate-500">{open?'−':'+'}</span>
    </button>
    {open&&<div id="platform-insights-content" className="mt-3 space-y-3">
      {busy&&<p role="status" className="text-xs text-slate-500">Caricamento statistiche…</p>}
      {error&&<p role="alert" className="text-xs text-rose-600">{error}</p>}
      {data&&<>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{cards.map(([label,n])=><div key={label} className="min-w-0 rounded-2xl bg-slate-50 p-2.5 dark:bg-slate-800"><p className="text-[11px] leading-tight text-slate-600 dark:text-slate-300">{label}</p><p className="pt-1 text-xl font-black tabular-nums text-slate-900 dark:text-white">{value(n)}</p></div>)}</div>
        <div className="grid grid-cols-3 gap-2 rounded-2xl border border-slate-200 p-2 dark:border-slate-700">{[['Profili non anonimi censiti',data.app?.registeredProfiles],['Profili con accesso app (7 gg)',data.app?.appProfilesWithAccess],['Viaggi presenti',data.app?.tripRecords]].map(([label,n])=><div key={String(label)} className="min-w-0"><p className="text-[10px] leading-tight text-slate-500 dark:text-slate-400">{label}</p><p className="font-bold tabular-nums text-slate-900 dark:text-white">{value(typeof n==='number'?n:null)}</p></div>)}</div>
        <div className="space-y-1.5"><p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Aperture LIVE per giorno</p>{[...data.days].reverse().map(d=><div key={d.date} className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300"><span className="w-9 shrink-0">{calendar(d.date)}</span><div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-amber-400" style={{width:`${(d.openings||0)*100/max}%`}}/></div><span className="w-9 shrink-0 text-right tabular-nums">{value(d.openings)}</span><span className="w-14 shrink-0 text-right tabular-nums" aria-label={`${value(d.observedRegistrations)} registrazioni`}>+{value(d.observedRegistrations)}</span></div>)}</div>
        <p className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">Visitatori: stima per browser e singolo viaggio, non persone uniche tra viaggi. Ritorni: stesso browser e viaggio in giorni diversi. Iscrizioni: nuovi account Google rilevati dal servizio, non il totale storico. Profili e viaggi presenti possono includere prove; non contano persone uniche. Provenienza geografica non raccolta.</p>
      </>}
      <button type="button" disabled={busy} onClick={()=>void load()} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-800 disabled:opacity-50 dark:bg-slate-800 dark:text-white">Aggiorna</button>
    </div>}
  </section>
    <AdminEarlyBirdFeedback key={user.uid} user={user} />
  </>;
}
