import { useEffect, useRef, useState } from 'react';
import { auth } from '../../firebase';
import { getTripConfig } from '../../utils/tripConfig';
import { useDeviceRole } from '../../utils/useDeviceRole';
import { sharedCardText, MAX_SHARED_CARD_CAPTION } from '../../utils/liveSharedCards';

export default function ShareItineraryCard({ title, date, disabled }: { title: string; date?: string; disabled?: boolean }) {
  const { canEdit } = useDeviceRole();
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [success, setSuccess] = useState(false);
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
  if (!canEdit || external || !publicTitle) return null;
  const publish = async () => {
    if (busyRef.current || disabled) return;
    if (!navigator.onLine) { setFeedback('Serve una connessione per pubblicare questa card.'); return; }
    busyRef.current = true; setBusy(true); setFeedback(''); setSuccess(false);
    try {
      const tripId = getTripConfig()?.id;
      await auth.authStateReady?.();
      const uid = auth.currentUser?.uid;
      const valid = () => mounted.current && !!tripId && getTripConfig()?.id === tripId && auth.currentUser?.uid === uid && !auth.currentUser?.isAnonymous;
      if (!tripId || !uid || !valid()) throw new Error('Sessione non autorizzata.');
      const text = sharedCardText(date, caption);
      const { liveService, getStableLivePhoto } = await import('../../services/liveService');
      if (!valid()) throw new Error('Sessione cambiata.');
      if (file) {
        const { compressLivePhotoToDataUrl } = await import('../../utils/livePhotoImage');
        const { publishLivePhotoOnce, stableLivePhotoId } = await import('../../services/livePhotoPublication');
        const image = await compressLivePhotoToDataUrl(file);
        if (!valid()) throw new Error('Sessione cambiata.');
        const existing = await getStableLivePhoto(tripId, await stableLivePhotoId(image));
        if (existing && (existing.deleted || existing.title !== publicTitle || existing.text !== text)) {
          throw new Error('Questa foto è già associata a un altro post o è stata rimossa. Scegli un’altra foto.');
        }
        const result = await publishLivePhotoOnce(tripId, image, { title: publicTitle, text }, uid, valid);
        const confirmed = await getStableLivePhoto(tripId, result.postId);
        if (!confirmed || confirmed.deleted || confirmed.title !== publicTitle || confirmed.text !== text) throw new Error('La foto è già associata a un altro post.');
      } else {
        await liveService.publishToLive(tripId, { title: publicTitle, text });
      }
      if (mounted.current) { setFile(null); setCaption(''); setOpen(false); setSuccess(true); setFeedback('Pubblicata in Diario → Card condivise.'); }
    } catch (error) {
      if (mounted.current) setFeedback(error instanceof Error ? error.message : 'Pubblicazione non riuscita.');
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  return (
    <div className="mt-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-700" data-testid="share-itinerary-card">
      {!open ? <button type="button" disabled={disabled || busy} onClick={() => { setOpen(true); setSuccess(false); setFeedback(''); }} className="min-h-11 w-full rounded-xl border border-[#FF6B5F] px-3 text-sm font-bold text-[#C83E31] dark:text-[#FF8C82]">Condividi card in LIVE</button> : (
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
            <button type="button" disabled={busy || disabled} onClick={() => void publish()} className="min-h-11 flex-1 rounded-xl bg-[#C83E31] px-3 text-xs font-bold text-white disabled:opacity-50">{busy ? 'Pubblicazione…' : file ? 'Pubblica con foto' : 'Pubblica senza foto'}</button>
          </div>
        </div>
      )}
      {feedback && <p role="status" className={`mt-2 text-xs font-semibold ${success ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>{feedback}</p>}
    </div>
  );
}
