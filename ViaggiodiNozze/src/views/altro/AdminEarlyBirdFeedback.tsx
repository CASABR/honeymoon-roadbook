import { useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { auth } from '../../firebase';
import { readEarlyBirdReports, type EarlyBirdReport } from '../../services/earlyBirdFeedbackService';

// Rendered only inside the server-checked platform owner panel. Firestore rules
// apply the same verified-Google + explicit owner capability to every list.
export default function AdminEarlyBirdFeedback({user}:{user:User}){
  const [reports,setReports]=useState<EarlyBirdReport[]>([]);
  const [status,setStatus]=useState<'idle'|'loading'|'ready'|'error'>('idle');
  const busy=useRef(false);
  const refresh=async()=>{
    if(busy.current || auth?.currentUser?.uid!==user.uid)return;
    busy.current=true;setStatus('loading');setReports([]);
    try{const rows=await readEarlyBirdReports(user.uid);if(auth?.currentUser?.uid===user.uid){setReports(rows);setStatus('ready');}}
    catch{if(auth?.currentUser?.uid===user.uid)setStatus('error');}finally{busy.current=false;}
  };
  if(auth?.currentUser?.uid!==user.uid)return null;
  return <section data-testid="platform-earlybird-feedback" className="rounded-2xl border border-slate-200 bg-white p-4 dark:bg-slate-900 dark:border-slate-700">
    <div className="flex items-center justify-between gap-2"><h2 className="text-base font-black">Segnalazioni Early bird</h2><button type="button" disabled={status==='loading'} onClick={refresh} className="min-h-11 rounded-xl bg-indigo-600 px-3 text-xs font-bold text-white disabled:opacity-50">{status==='loading'?'Caricamento…':'Carica ultime 30'}</button></div>
    <p className="mt-1 text-xs text-slate-500">Solo per il tuo account. Segnalazioni inviate volontariamente dagli utenti.</p>
    {status==='ready'&&reports.length===0&&<p className="mt-2 text-sm">Ancora nessuna segnalazione.</p>}
    {status==='error'&&<p role="alert" className="mt-2 text-sm text-rose-600">Lettura non riuscita. Riprova quando torna la connessione.</p>}
    <ul className="divide-y divide-slate-200 dark:divide-slate-700">{reports.map(r=><li key={r.id} className="py-3"><p className="whitespace-pre-wrap break-words text-sm">{r.message}</p><p className="mt-1 text-xs text-slate-500">{r.createdAt?.toDate?.().toLocaleString('it-IT')||'Data non disponibile'} · v{r.version}</p></li>)}</ul>
  </section>;
}
