import { useEffect, useRef, useState } from 'react';
import { auth } from '../../firebase';
import { getTripConfig } from '../../utils/tripConfig';
import { useDeviceRole } from '../../utils/useDeviceRole';
import { sharedCardText, sharedItineraryPostId, MAX_SHARED_CARD_CAPTION } from '../../utils/liveSharedCards';

export default function ShareItineraryCard({ title, date, cardType, cardId, disabled }: { title: string; date?: string; cardType: string; cardId: string; disabled?: boolean }) {
  const { canEdit } = useDeviceRole();
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [success, setSuccess] = useState(false);
  const [retryCheck,setRetryCheck] = useState(0);
  const [check,setCheck] = useState<{key:string; state:'ready'|'shared'|'removed'|'error'; postId?:string; photoUrl?:string; legacy?:boolean} | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const external = typeof window !== 'undefined' && (
    ['1','true'].includes(new URLSearchParams(window.location.search).get('live') || '') ||
    new URLSearchParams(window.location.search).get('view') === 'live' ||
    window.location.hash.toLowerCase().includes('live')
  );
  const publicTitle = title.trim().slice(0,120);
  const tripId = getTripConfig()?.id || '';
  const scope = JSON.stringify([tripId,cardType,cardId,publicTitle,date||'']);
  const status = check?.key === scope ? check : null;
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
  if (!canEdit || external || !publicTitle) return null;
  const publish = async () => {
    if (busyRef.current || disabled || status?.state !== 'ready' || !status.postId) return;
    if (!navigator.onLine) { setFeedback('Serve una connessione per pubblicare questa card.'); return; }
    busyRef.current = true; setBusy(true); setFeedback(''); setSuccess(false);
    const postId = status.postId;
    let uploadedUrl = '';
    try {
      // The detail-open preflight already loaded the service and checked old shares.
      await auth.authStateReady?.();
      const uid = auth.currentUser?.uid;
      const valid = () => mounted.current && !!tripId && getTripConfig()?.id === tripId && auth.currentUser?.uid === uid && !auth.currentUser?.isAnonymous;
      if (!uid || !valid()) throw new Error('Sessione non autorizzata.');
      const text = sharedCardText(date, caption);
      const { liveService, ensureStablePhotoVisible } = await import('../../services/liveService');
      if (!valid()) throw new Error('Sessione cambiata.');
      if (file) {
        const { uploadLivePhoto } = await import('../../services/liveStorageService');
        // One compression inside uploadLivePhoto, not a second base64 re-compression.
        const uploaded = await uploadLivePhoto(tripId,file,postId,uid);
        uploadedUrl = uploaded.downloadUrl;
        if (!valid()) throw new Error('Sessione cambiata.');
      }
      const result = await liveService.publishSharedCardOnce(tripId,postId,{title:publicTitle,text,photoUrl:uploadedUrl},uid,getTripConfig()?.title,valid);
      const existing = result.publication;
      if (uploadedUrl && uploadedUrl !== existing.photoUrl) {
        const { deleteLivePhoto } = await import('../../services/liveStorageService');
        if (valid()) await deleteLivePhoto(tripId,uploadedUrl).catch(()=>{});
      }
      if (!existing.deleted && existing.photoUrl) {
        await ensureStablePhotoVisible(tripId,existing.photoUrl,existing.id);
      }
      if (mounted.current) {
        setCheck({key:scope,state:existing.deleted?'removed':'shared',postId,photoUrl:existing.photoUrl});
        setFile(null); setCaption(''); setOpen(false); setSuccess(!existing.deleted);
        setFeedback(existing.deleted?'Questa card era già stata condivisa e poi rimossa.':result.created?'Pubblicata nel Diario LIVE.':'Card già condivisa nel LIVE.');
      }
    } catch (error) {
      // An uncertain commit is never blindly repeated or deleted. The same stable ID is safe to retry.
      if (mounted.current) setFeedback(error instanceof Error ? error.message : 'Pubblicazione non riuscita.');
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  return (
    <div className="mt-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-700" data-testid="share-itinerary-card">
      {status?.state === 'shared' || status?.state === 'removed' ? (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 p-2.5 text-xs font-bold dark:bg-slate-800" role="status">
          <span className={status.state==='shared'?'text-emerald-700 dark:text-emerald-300':'text-slate-500'}>{status.state==='shared'?'✓ Già condivisa nel LIVE':'Già condivisa · rimossa dal LIVE'}</span>
          {status.legacy && <span className="text-[10px] font-normal text-slate-500">Condivisione precedente</span>}
        </div>
      ) : status?.state === 'error' ? (
        <div className="flex items-center justify-between gap-2 text-xs"><span>Stato LIVE non disponibile.</span><button type="button" onClick={()=>setRetryCheck(n=>n+1)} className="min-h-10 font-bold text-[#C83E31]">Riprova</button></div>
      ) : !open ? <button type="button" disabled={disabled || busy} onClick={() => { setOpen(true); setSuccess(false); setFeedback(''); }} className="min-h-11 w-full rounded-xl border border-[#FF6B5F] px-3 text-sm font-bold text-[#C83E31] dark:text-[#FF8C82]">Condividi card in LIVE</button> : (
        <div className="space-y-3">
          <h3 className="text-sm font-bold">Anteprima pubblica</h3>
          <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
            <p className="font-bold break-words">{publicTitle}</p>
            {date && /^\d{4}-\d{2}-\d{2}$/.test(date) && <p className="text-xs text-slate-500">{date.split('-').reverse().join('/')}</p>}
            {preview && <img src={preview} alt="Anteprima foto da pubblicare" className="mt-2 max-h-52 w-full rounded-lg object-contain" />}
          </div>
          <p className="text-xs text-slate-500">Solo titolo e data salvati, più la foto e la didascalia che scegli. Note, spese e documenti restano privati. Salva prima eventuali modifiche alla card.</p>
          <label className="block text-xs font-bold">Didascalia pubblica (facoltativa)
            <textarea rows={3} maxLength={MAX_SHARED_CARD_CAPTION} value={caption} disabled={busy} onChange={event => setCaption(event.target.value)} placeholder="Racconta questo momento…" className="mt-2 block w-full rounded-xl border border-slate-300 bg-transparent p-3 text-sm dark:border-slate-700" />
          </label>
          <label className="block text-xs font-bold">Vuoi aggiungere una foto? (facoltativa)
            <input type="file" accept="image/*,.heic,.heif" disabled={busy} className="mt-2 block w-full text-xs" onChange={event => {
              const selected = event.target.files?.[0] || null;
              if (selected && !selected.type.startsWith('image/') && !/\.(heic|heif|jpg|jpeg|png|webp)$/i.test(selected.name)) { setFeedback('Seleziona un’immagine.'); return; }
              setFeedback(''); setFile(selected);
            }} />
          </label>
          {file && <button type="button" disabled={busy} onClick={() => setFile(null)} className="min-h-9 text-xs font-bold text-rose-600">Rimuovi foto</button>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setFile(null); setCaption(''); setFeedback(''); }} className="min-h-11 flex-1 rounded-xl border border-slate-300 px-3 text-xs font-bold">Annulla</button>
            <button type="button" disabled={busy || disabled || status?.state !== 'ready'} onClick={() => void publish()} className="min-h-11 flex-1 rounded-xl bg-[#C83E31] px-3 text-xs font-bold text-white disabled:opacity-50">{busy ? 'Pubblicazione…' : !status ? 'Verifica condivisione…' : file ? 'Pubblica con foto' : 'Pubblica senza foto'}</button>
          </div>
        </div>
      )}
      {feedback && <p role="status" className={`mt-2 text-xs font-semibold ${success ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>{feedback}</p>}
    </div>
  );
}
