import { useEffect, useRef, useState } from 'react';
import { cleanGuestName, readGuestName } from '../../utils/liveGuestIdentity';
import {
  grantLiveNameChoice, isKnownLiveTeamBrowser, liveStatsPrivacyRestricted, isLiveStatsEnabled, setLiveStatsEnabled,
  readLiveNameChoice, removeLiveNameChoice,
} from '../../services/liveInsightsService';

export default function LiveVisitPrivacy({tripId, excluded}:{tripId:string; excluded:boolean}) {
  const [disclosureOpen,setDisclosureOpen]=useState(false);
  const [choice,setChoice]=useState(()=>readLiveNameChoice(tripId));
  const [name,setName]=useState(()=>cleanGuestName(readGuestName()));
  const [statsEnabled,setStatsEnabled]=useState(()=>isLiveStatsEnabled(tripId));
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const inFlight=useRef(false);
  const allowed=!excluded && !isKnownLiveTeamBrowser(tripId) && !liveStatsPrivacyRestricted();

  const remove=async () => {
    if (inFlight.current) return;
    inFlight.current=true;
    setBusy(true);
    setMessage('');
    // Persist the revocation first. If offline, the name token is not used in visits anymore.
    try {
      const pending=removeLiveNameChoice(tripId);
      setChoice(readLiveNameChoice(tripId));
      await pending;
      setMessage('Nome rimosso dalle statistiche.');
    } catch { setMessage('Rimozione in attesa di connessione. Non verrà aggiunto alle nuove visite.'); }
    finally { setChoice(readLiveNameChoice(tripId)); setBusy(false); inFlight.current=false; }
  };

  useEffect(()=>{
    const retry=()=>{
      if (!readLiveNameChoice(tripId)?.removing || inFlight.current || !navigator.onLine) return;
      inFlight.current=true;
      setBusy(true);
      removeLiveNameChoice(tripId).then(()=>{
        setChoice(readLiveNameChoice(tripId));
        setMessage('Nome rimosso dalle statistiche.');
      }).catch(()=>{}).finally(()=>{inFlight.current=false;setBusy(false);});
    };
    retry();
    window.addEventListener('online',retry);
    return ()=>window.removeEventListener('online',retry);
  },[tripId]);

  const grant=async () => {
    const cleaned=cleanGuestName(choice?.name ?? name);
    if (!cleaned || !allowed || !statsEnabled || inFlight.current) return;
    inFlight.current=true;
    setBusy(true);
    setMessage('');
    try {
      setChoice(await grantLiveNameChoice(tripId,cleaned));
      setMessage('Scelta salvata. Il nome comparirà dalle prossime aperture.');
    } catch { setMessage('Non sono riuscito ad attivare la condivisione del nome. Riprova.'); }
    finally {setBusy(false);inFlight.current=false;}
  };

  return <details onToggle={event=>{
      const open=event.currentTarget.open;
      setDisclosureOpen(open);
      if (open && !choice && !name) setName(cleanGuestName(readGuestName()));
    }} className="text-xs text-slate-500 dark:text-slate-400" data-swipe-navigation="ignore">
    <summary className="min-h-11 cursor-pointer py-3">Privacy delle visite</summary>
    {disclosureOpen && <div className="space-y-2 pb-2">
      <p>Se lo scegli, HouniGo conta le tue aperture e stima i browser diversi con un codice casuale valido 7 giorni, solo per questo viaggio. Solo chi organizza vede i totali. <a className="font-semibold underline" href={import.meta.env.BASE_URL+'privacy.html#statistiche-live'}>Informativa completa</a>.</p>
      {allowed && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={statsEnabled} disabled={busy} onChange={event=>{
          try {
            setLiveStatsEnabled(tripId,event.currentTarget.checked);
            setStatsEnabled(isLiveStatsEnabled(tripId));
            setChoice(readLiveNameChoice(tripId));
            setMessage(event.currentTarget.checked ? 'Statistiche attive dalle prossime aperture.' : 'Non conteremo le tue prossime aperture.');
          } catch {setMessage('Non riesco a salvare la scelta su questo dispositivo.');}
        }} /> Condividi le statistiche delle mie visite
      </label>}
      {(allowed && statsEnabled || choice) && <div className="rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-700">
        {!choice && allowed && statsEnabled && <label className="block font-semibold">Nome da mostrare
          <input type="text" maxLength={40} autoComplete="off" value={name} onChange={event=>setName(event.target.value)}
            className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-transparent px-2 text-base" />
        </label>}
        <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-200">
          <input type="checkbox" checked={Boolean(statsEnabled && choice?.confirmedForStats && !choice.removing)}
            disabled={busy || Boolean(choice?.removing) || !allowed || !statsEnabled || !cleanGuestName(choice?.name ?? name)}
            onChange={event=>event.target.checked?void grant():void remove()} />
          Mostra il mio nome a chi organizza quando apro il LIVE
        </label>
        <p>{statsEnabled && choice?.confirmedForStats && !choice.removing ? `Nome condiviso: ${choice.name}.` : choice && !choice.removing ? `Nome disponibile: ${choice.name}. Non sarà condiviso senza una scelta esplicita.` : 'Facoltativo. Vale per le prossime aperture di questo viaggio su questo browser.'}</p>
        {choice && !choice.removing && (!statsEnabled || !choice.confirmedForStats) && <button type="button" className="min-h-11 font-bold underline" disabled={busy} onClick={()=>void remove()}>Rimuovi nome dalle statistiche</button>}
        {choice?.removing && <button type="button" className="min-h-11 font-bold underline" disabled={busy} onClick={()=>void remove()}>Riprova la rimozione</button>}
      </div>}
      {message && <p role="status">{message}</p>}
    </div>}
  </details>;
}
