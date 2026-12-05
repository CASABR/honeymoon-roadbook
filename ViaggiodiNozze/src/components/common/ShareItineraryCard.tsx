import LiveCaptionField from './LiveCaptionField';
import { isShareableTripPhoto } from './ShareTripPhotoButton';
import type { TransportAttachment } from '../../types';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LiveFormIntent, LiveSavedFields } from '../../hooks/useLiveFormSubmission';
import { auth } from '../../firebase';
import { getTripConfig } from '../../utils/tripConfig';
import { useDeviceRole } from '../../utils/useDeviceRole';
import { sharedCardText, sharedCardPhotoText, sharedItineraryPostId, MAX_SHARED_CARD_CAPTION } from '../../utils/liveSharedCards';

const MAX_SELECTED_PHOTOS = 10;
const fileKey = (file: File) => JSON.stringify([file.name, file.size, file.lastModified, file.type]);

export default function ShareItineraryCard({ title, date, cardType, cardId, disabled, onFormIntent, savedPhotos }: { title: string; date?: string; cardType: string; cardId: string; disabled?: boolean; savedPhotos?: TransportAttachment[]; onFormIntent?: (intent: LiveFormIntent) => void }) {
  const { canEdit } = useDeviceRole();
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [selectedSavedIds,setSelectedSavedIds]=useState<string[]>([]);
  const availablePhotos=(savedPhotos||[]).filter(isShareableTripPhoto);
  const selectedSaved=availablePhotos.filter(photo=>selectedSavedIds.includes(photo.id));
  const selectedCount=files.length+selectedSaved.length;
  const [previews, setPreviews] = useState<{key:string;url:string}[]>([]);
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [success, setSuccess] = useState(false);
  const [retryCheck,setRetryCheck] = useState(0);
  const [check,setCheck] = useState<{key:string; state:'ready'|'shared'|'removed'|'error'; postId?:string; photoUrl?:string; legacy?:boolean} | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const next = files.map(file => ({key:fileKey(file),url:URL.createObjectURL(file)}));
    setPreviews(next);
    return () => next.forEach(item => URL.revokeObjectURL(item.url));
  }, [files]);
  const external = typeof window !== 'undefined' && (
    ['1','true'].includes(new URLSearchParams(window.location.search).get('live') || '') ||
    new URLSearchParams(window.location.search).get('view') === 'live' ||
    window.location.hash.toLowerCase().includes('live')
  );
  const publicTitle = title.trim().slice(0,120);
  const tripId = getTripConfig()?.id || '';
  const scope = JSON.stringify([tripId,cardType,cardId,publicTitle,date||'']);
  const status = check?.key === scope ? check : null;
  const republish = status?.state === 'shared' || status?.state === 'removed';
  useEffect(()=>{
    if (!canEdit || external || !tripId || !cardId || !publicTitle) return;
    let cancelled=false;
    setCheck(null);
    const inspect = async () => {
      try {
        const [postId,{liveService}] = await Promise.all([sharedItineraryPostId(tripId,cardType,cardId),import('../../services/liveService')]);
        const found = await liveService.inspectSharedCard(tripId,postId,publicTitle,date);
        if (!cancelled) setCheck({key:scope,state:found?(found.deleted?'removed':'shared'):'ready',postId,photoUrl:found?.photoUrl,legacy:found?.legacy});
      } catch {
        if (!cancelled) setCheck({key:scope,state:'error'});
      }
    };
    void inspect();
    return ()=>{cancelled=true;};
  },[scope,retryCheck,canEdit,external]);
  const publish = async (saved?: LiveSavedFields, expectedUid?: string): Promise<boolean> => {
    if (busyRef.current || (!saved && disabled) || !canEdit || external || !status?.postId || (status.state !== 'ready' && !republish)) return false;
    if (!navigator.onLine) { setFeedback('Serve una connessione per pubblicare questa card.'); return false; }
    const savedTitle = (saved?.title || publicTitle).trim().slice(0,120);
    const savedDate = saved ? saved.date : date;
    busyRef.current = true; setBusy(true); setFeedback(''); setSuccess(false); setProgress('');
    const postId = status.postId;
    try {
      // The detail-open preflight already loaded the service and checked old shares.
      await auth.authStateReady?.();
      const uid = auth.currentUser?.uid;
      const valid = () => mounted.current && !!tripId && getTripConfig()?.id === tripId && auth.currentUser?.uid === uid && !auth.currentUser?.isAnonymous;
      if (!uid || (saved && uid!==expectedUid) || !valid()) throw new Error('Sessione non autorizzata o cambiata.');
      const text = sharedCardText(savedDate, caption);
      const { liveService, ensureStablePhotoVisible } = await import('../../services/liveService');
      if (!valid()) throw new Error('Sessione cambiata.');
      const result = await liveService.publishSharedCardOnce(tripId,postId,{title:savedTitle,text,photoUrl:''},uid,getTripConfig()?.title,valid,republish,{title:publicTitle,date});
      const existing = result.publication;
      let missing = 0;
      if (!existing.deleted && existing.photoUrl) {
        try { await ensureStablePhotoVisible(tripId,existing.photoUrl,existing.id); }
        catch { missing++; }
      }
      // Same idempotent attachment path for one or many files and explicitly selected
      // itinerary photos. Never delete or mutate the original private attachment.
      const sources:(File|string)[]=[...selectedSaved.map(photo=>photo.dataUrl),...files].slice(0,MAX_SELECTED_PHOTOS);
      if (!existing.deleted && sources.length) {
        for (let i=0; i<sources.length; i++) {
          if (!valid()) { missing += sources.length-i; break; }
          if (mounted.current) setProgress('Foto '+(i+1)+' di '+sources.length);
          try {
            const { compressLivePhotoToDataUrl } = await import('../../utils/livePhotoImage');
            const { publishLivePhotoOnce } = await import('../../services/livePhotoPublication');
            const compressed = await compressLivePhotoToDataUrl(sources[i]);
            await publishLivePhotoOnce(tripId,compressed,{title:savedTitle,text:sharedCardPhotoText(existing.id)},uid,valid);
          } catch { missing++; }
        }
      }
      if (mounted.current) {
        setCheck({key:scope,state:existing.deleted?'removed':'shared',postId,photoUrl:existing.photoUrl});
        if (!existing.deleted && !missing) { setFiles([]); setSelectedSavedIds([]); setCaption(''); setOpen(false); }
        setSuccess(!existing.deleted && !missing);
        setFeedback(existing.deleted?'La card è stata rimossa durante la pubblicazione. Riapri e riprova.':missing?'Card presente nel LIVE. '+missing+' foto non confermate: controllale dal diario LIVE.':republish?'Ripubblicata in cima al Diario LIVE (ordine più recenti).':result.created?'Pubblicata nel Diario LIVE.':'Card già condivisa nel LIVE.');
      }
      return !existing.deleted && !missing;
    } catch (error) {
      // An uncertain commit is never blindly repeated or deleted. The same stable ID is safe to retry.
      if (mounted.current) setFeedback(error instanceof Error ? error.message : 'Pubblicazione non riuscita.');
      return false;
    } finally { busyRef.current = false; if (mounted.current) { setBusy(false); setProgress(''); } }
  };
  const formMode = Boolean(onFormIntent);
  const ready = Boolean(canEdit && !external && publicTitle && status?.postId && (status.state==='ready' || republish));
  // Publish through the saved form only when the user explicitly enables the toggle.
  useLayoutEffect(() => {
    const uid=auth.currentUser?.uid;
    onFormIntent?.({enabled:open && canEdit && !external && !!publicTitle,ready:ready&&!!uid,label:status?.state==='shared'?'Salva e aggiorna nel LIVE':status?.state==='removed'?'Salva e ripubblica nel LIVE':'Salva e pubblica nel LIVE',run:fields=>publish(fields,uid)});
  });
  if (!canEdit || external || !publicTitle) return null;
  return (
    <div className="mt-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-700" data-testid="share-itinerary-card">
      {formMode && <div className="mb-2 flex items-center justify-between gap-3">
        <div className="min-w-0"><h3 className="text-sm font-bold">Condivisione LIVE</h3><p className="text-xs text-slate-500">Facoltativa · visibile agli ospiti</p></div>
        <label className="flex items-center gap-2 text-xs font-semibold">
          <input type="checkbox" role="switch" aria-label="Pubblica anche nel LIVE" checked={open} disabled={disabled||busy} onChange={event=>{setOpen(event.target.checked);setFeedback('');setSuccess(false);}} className="h-5 w-5 accent-[#C83E31]"/>
          {open?'Attiva':'Disattiva'}
        </label>
      </div>}
      {formMode && !open ? (
        <p className="text-xs text-slate-500">{status?.state==='shared'?'Già condivisa nel LIVE. Attiva per aggiornarla.':status?.state==='removed'?'Rimossa dal LIVE. Attiva per ripubblicarla.':'Salva la card senza pubblicarla.'}</p>
      ) : republish && !open ? (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 p-2.5 text-xs font-bold dark:bg-slate-800" role="status">
          <div className="min-w-0"><span className={status?.state==='shared'?'text-emerald-700 dark:text-emerald-300':'text-slate-500'}>{status?.state==='shared'?'✓ Già condivisa nel LIVE':'Rimossa dal LIVE'}</span>
          {status?.legacy && <span className="block text-[10px] font-normal text-slate-500">Condivisione precedente</span>}</div>
          <button type="button" disabled={disabled||busy} onClick={()=>{setOpen(true);setSuccess(false);setFeedback('');}} className="min-h-11 shrink-0 rounded-lg border border-[#FF6B5F] px-3 text-xs font-bold text-[#C83E31] dark:text-[#FF8C82] disabled:opacity-50">{status?.state==='shared'?'Aggiorna nel LIVE':'Ripubblica'}</button>
        </div>
      ) : status?.state === 'error' && !open ? (
        <div className="flex items-center justify-between gap-2 text-xs"><span>Stato LIVE non disponibile.</span><button type="button" onClick={()=>setRetryCheck(n=>n+1)} className="min-h-10 font-bold text-[#C83E31]">Riprova</button></div>
      ) : !open ? <button type="button" disabled={disabled || busy} onClick={() => { setOpen(true); setSuccess(false); setFeedback(''); }} className="min-h-11 w-full rounded-xl border border-[#FF6B5F] px-3 text-sm font-bold text-[#C83E31] dark:text-[#FF8C82]">Condividi card in LIVE</button> : (
        <div className="space-y-3">
          {(!status || status.state==='error') && <div role="status" className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 p-2 text-xs dark:bg-slate-800"><span>{status?.state==='error'?'Verifica LIVE non riuscita. La bozza resta qui.':'Verifica della condivisione in corso… Puoi intanto preparare il testo.'}</span>{status?.state==='error' && <button type="button" disabled={busy||disabled} onClick={()=>setRetryCheck(n=>n+1)} className="min-h-11 shrink-0 font-bold text-[#C83E31]">Riprova</button>}</div>}
          <h3 className="text-sm font-bold">{republish?'Ripubblica nel Diario LIVE':'Anteprima pubblica'}</h3>
          {republish && <p className="text-xs text-slate-500">{status?.state==='shared'?'Riporta la card in cima senza duplicarla. Didascalia vuota: conserva quella già pubblicata.':'Crea una nuova pubblicazione senza ripristinare foto o commenti eliminati.'}</p>}
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
            <p className="font-bold break-words">{publicTitle}</p>
            {date && /^\d{4}-\d{2}-\d{2}$/.test(date) && <p className="text-xs text-slate-500">{date.split('-').reverse().join('/')}</p>}
            {previews.length > 0 && <div className="mt-2 grid grid-cols-3 gap-2">
              {previews.map((item,index) => <div key={item.key} className="relative aspect-square overflow-hidden rounded-lg bg-slate-200 dark:bg-slate-700">
                <img src={item.url} alt={'Anteprima foto '+(index+1)} decoding="async" className="h-full w-full object-cover" />
                <button type="button" disabled={busy||disabled} aria-label={'Rimuovi foto '+(index+1)} onClick={()=>setFiles(current=>current.filter(file=>fileKey(file)!==item.key))} className="absolute right-0 top-0 flex h-9 w-9 items-center justify-center rounded-full bg-black/70 text-lg text-white">×</button>
              </div>)}
            </div>}
          </div>
          <p className="text-xs text-slate-500">Solo titolo e data salvati, più le foto e la didascalia che scegli. Note, spese e documenti restano privati.{formMode?'':' Salva prima eventuali modifiche alla card.'}</p>
          <LiveCaptionField value={caption} onChange={setCaption} disabled={busy||disabled} maxLength={MAX_SHARED_CARD_CAPTION} />
          {availablePhotos.length>0 && <div className="space-y-2">
            <p className="text-xs font-bold">Foto già nella card</p>
            <p className="text-xs text-slate-500">Seleziona solo gli scatti che vuoi rendere pubblici.</p>
            <div className="grid grid-cols-3 gap-2">{availablePhotos.map(photo=>{
              const selected=selectedSavedIds.includes(photo.id);
              return <button key={photo.id} type="button" aria-label={(selected?'Deseleziona ':'Seleziona ')+(photo.name||'foto della card')} aria-pressed={selected} disabled={busy||disabled||(!selected&&selectedCount>=MAX_SELECTED_PHOTOS)} onClick={()=>setSelectedSavedIds(ids=>selected?ids.filter(id=>id!==photo.id):[...ids,photo.id])} className={'relative aspect-square min-w-0 overflow-hidden rounded-lg border-2 '+(selected?'border-[#C83E31]':'border-transparent')}>
                <img src={photo.dataUrl} alt="Foto della card" decoding="async" className="h-full w-full object-cover"/>
                <span aria-hidden="true" className={'absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full text-sm font-bold text-white '+(selected?'bg-[#C83E31]':'bg-black/60')}>{selected?'✓':'+'}</span>
              </button>;
            })}</div>
          </div>}
          <label className={'flex min-h-14 items-center gap-3 rounded-xl border border-dashed border-[#FF6B5F] px-3 py-2 text-[#C83E31] dark:text-[#FF8C82] '+(busy||disabled||selectedCount>=MAX_SELECTED_PHOTOS?'opacity-50':'cursor-pointer focus-within:ring-2 focus-within:ring-[#FF6B5F]')}>
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FF6B5F]/10 text-xl">+</span>
            <span className="flex-1"><span className="block text-sm font-bold">{files.length?'Aggiungi altre foto':'Aggiungi foto'}</span><span className="block text-xs text-slate-500">{selectedCount}/{MAX_SELECTED_PHOTOS} selezionate · facoltative</span></span>
            <input type="file" multiple aria-label="Seleziona foto per il LIVE" accept="image/*,.heic,.heif" disabled={busy||disabled||selectedCount>=MAX_SELECTED_PHOTOS} className="sr-only" onChange={event => {
              const selected = Array.from(event.currentTarget.files || []);
              event.currentTarget.value = '';
              if (selected.some(file=>(!file.type.startsWith('image/') && !/\.(heic|heif|jpg|jpeg|png|webp)$/i.test(file.name)) || file.size>15*1024*1024)) { setFeedback('Scegli immagini supportate fino a 15 MB.'); return; }
              const next = Array.from(new Map([...files,...selected].map(file=>[fileKey(file),file])).values());
              setFiles(next.slice(0,Math.max(0,MAX_SELECTED_PHOTOS-selectedSaved.length))); setFeedback(next.length+selectedSaved.length>MAX_SELECTED_PHOTOS?'Massimo 10 foto per invio; puoi aggiungerne altre dal diario LIVE.':'');
            }} />
          </label>
          {formMode ? <p className="rounded-lg bg-slate-50 p-2 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">{busy ? progress || 'Pubblicazione in corso…' : selectedCount+' foto selezionate · pubblicazione al salvataggio'}</p> : <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setFiles([]); setSelectedSavedIds([]); setCaption(''); setFeedback(''); }} className="min-h-11 flex-1 rounded-xl border border-slate-300 px-3 text-xs font-bold">Annulla</button>
            <button type="button" disabled={busy || disabled || (!republish && status?.state !== 'ready')} onClick={() => void publish()} className="min-h-11 flex-1 rounded-xl bg-[#C83E31] px-3 text-xs font-bold text-white disabled:opacity-50">{busy ? progress || 'Pubblicazione…' : !status ? 'Verifica condivisione…' : republish ? 'Ripubblica'+(selectedCount?' con '+selectedCount+' foto':'') : selectedCount ? 'Pubblica con '+selectedCount+' foto' : 'Pubblica senza foto'}</button>
          </div>}
        </div>
      )}
      {feedback && <p role="status" className={`mt-2 text-xs font-semibold ${success ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>{feedback}</p>}
    </div>
  );
}
