import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { auth } from '../../firebase';
import { APP_VERSION } from '../../utils/appVersion';
import { canSendEarlyBird, submitEarlyBirdFeedback } from '../../services/earlyBirdFeedbackService';

export default function EarlyBirdFeedback({ onClose }: { onClose: () => void }) {
  const panel = useRef<HTMLDialogElement>(null);
  const [message,setMessage] = useState('');
  const [state,setState] = useState<'idle'|'sending'|'sent'>('idle');
  const [notice,setNotice] = useState('');
  const reportId = useRef<string|null>(null);
  const busy = useRef(false);
  useEffect(()=>{const dialog=panel.current;dialog?.showModal();return ()=>{if(dialog?.open)dialog.close();};},[]);
  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();
    const text=message.trim();
    if(busy.current || text.length<5 || text.length>1200)return;
    if(!navigator.onLine){setNotice('Sei offline. Riprova quando torna la connessione.');return;}
    const user=auth?.currentUser;
    if(!canSendEarlyBird(user)){setNotice('Accedi con Google per inviare la segnalazione.');return;}
    busy.current=true;setNotice('');setState('sending');
    try{
      // Same report on an uncertain retry, without persisting its message.
      // Only a digest and random ID live in sessionStorage until confirmation.
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(user.uid+'\n'+APP_VERSION+'\n'+text));
      const key='hounigo_earlybird_pending_'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
      try{reportId.current ||= sessionStorage.getItem(key);}catch{}
      reportId.current ||= crypto.randomUUID();
      try{sessionStorage.setItem(key,reportId.current);}catch{}
      await submitEarlyBirdFeedback(user.uid,reportId.current,text,APP_VERSION);
      try{sessionStorage.removeItem(key);}catch{}
      setState('sent');
    }catch{setState('idle');setNotice('Invio non confermato. Attendi qualche secondo e riprova: il testo è ancora qui.');}
    finally{busy.current=false;}
  };
  const close=()=>{if(!busy.current)onClose();};
  return createPortal(<dialog ref={panel} aria-labelledby="earlybird-title" onCancel={e=>{e.preventDefault();close();}}
    className="m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-sm overflow-y-auto rounded-3xl border border-slate-200 bg-white p-5 text-[#172033] shadow-2xl backdrop:bg-slate-950/55 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
    <div className="flex items-center justify-between"><p className="text-xs font-bold uppercase tracking-wider text-[#98372f] dark:text-[#FF9F95]">Early bird</p><button type="button" aria-label="Chiudi segnalazione" disabled={state==='sending'} onClick={close} className="size-11 rounded-xl text-lg disabled:opacity-50">×</button></div>
    <h2 id="earlybird-title" className="text-xl font-black">{state==='sent'?'Grazie, esploratore!':'Qualcosa non torna?'}</h2>
    {state==='sent'?<><p role="status" className="mt-2 text-sm">Segnalazione ricevuta. Grazie per averci dato una mano.</p><button type="button" onClick={close} className="mt-4 min-h-12 w-full rounded-xl bg-[#172033] text-white font-bold dark:bg-white dark:text-slate-900">Torna al viaggio</button></>:
      <form onSubmit={submit} className="mt-2 space-y-3">
        <p className="text-sm text-slate-600 dark:text-slate-300">Sei tra i primi a usare HouniGo. Un bug, un pulsante sparito o un’idea? Raccontacelo.</p>
        <label className="block text-sm font-bold" htmlFor="earlybird-message">La tua segnalazione</label>
        <textarea id="earlybird-message" rows={4} maxLength={1200} required minLength={5} disabled={state==='sending'} value={message} onChange={e=>{setMessage(e.target.value);reportId.current=null;setNotice('');}}
          placeholder="Es. Non riesco ad aggiungere una tappa…" className="w-full rounded-xl border border-slate-300 bg-transparent p-3 text-base dark:border-slate-700" />
        <p className="text-xs text-slate-500 dark:text-slate-400">Messaggio privato a chi gestisce HouniGo, non pubblicato sul LIVE. Non inserire password, documenti o dati di prenotazione. <a className="underline" href={import.meta.env.BASE_URL+'privacy.html#earlybird-feedback'}>Privacy</a></p>
        {state==='sending'&&<p role="status" className="text-xs text-slate-500">Stiamo aspettando la conferma del server.</p>}
        {notice&&<p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{notice}</p>}
        <button type="submit" disabled={message.trim().length<5||state==='sending'} className="min-h-12 w-full rounded-xl bg-[#172033] text-white font-bold disabled:opacity-50 dark:bg-white dark:text-slate-900">{state==='sending'?'Invio in corso…':'Invia segnalazione'}</button>
      </form>}
  </dialog>,document.body);
}
