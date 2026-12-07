import LiveCaptionField from './LiveCaptionField';
import { useEffect, useRef, useState } from 'react';
import { MAX_LIVE_PHOTO_CAPTION } from '../../utils/liveSharedCards';
import type { ItineraryPhotoSource } from '../../services/livePhotoPublication';
import type { TransportAttachment } from '../../types';
import { getTripConfig } from '../../utils/tripConfig';
import { useDeviceRole } from '../../utils/useDeviceRole';

export function isShareableTripPhoto(attachment: TransportAttachment): boolean {
  // A voucher, QR code or generic image attachment is never offered for public sharing.
  return attachment.purpose === 'photo' && attachment.type === 'image'
    && /^data:image\/(jpeg|png|webp|heic|heif);base64,/i.test(attachment.dataUrl || '');
}

export default function ShareTripPhotoButton({ photo, source }: { photo: TransportAttachment; source: ItineraryPhotoSource }) {
  const { canEdit } = useDeviceRole();
  const busy = useRef(false);
  const mounted = useRef(true);
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [sending, setSending] = useState(false);
  const [shared, setShared] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const external = typeof window !== 'undefined' && (
    ['1','true'].includes(new URLSearchParams(window.location.search).get('live') || '') ||
    new URLSearchParams(window.location.search).get('view') === 'live' ||
    window.location.hash.toLowerCase().includes('live')
  );
  if (!canEdit || external || !isShareableTripPhoto(photo)) return null;

  const publish = async () => {
    if (busy.current || !open || !canEdit) return;
    if (!navigator.onLine) { setMessage('Foto conservata nella tappa. Riprova quando sei online.'); return; }
    const tripId = getTripConfig()?.id;
    if (!tripId) { setMessage('Viaggio non configurato.'); return; }
    busy.current = true;
    setSending(true);
    setMessage('');
    try {
      const { auth } = await import('../../firebase');
      const { verifyPrivilegedLivePublisher } = await import('../../services/liveService');
      const { publishItineraryPhotoInDiary } = await import('../../services/livePhotoPublication');
      const { compressLivePhotoToDataUrl } = await import('../../utils/livePhotoImage');
      await auth.authStateReady?.();
      const user = auth.currentUser;
      if (!user || user.isAnonymous) throw new Error('Accedi come Owner o Copilota per condividere foto.');
      const valid = () => mounted.current && auth.currentUser?.uid === user.uid && !auth.currentUser?.isAnonymous && getTripConfig()?.id === tripId;
      const { isMember } = await verifyPrivilegedLivePublisher(tripId, user.uid);
      if (!isMember || !valid()) throw new Error('Sessione o viaggio non autorizzato. La foto resta nella tappa.');
      const normalized = await compressLivePhotoToDataUrl(photo.dataUrl);
      if (!valid()) throw new Error('Sessione cambiata. La foto resta nella tappa.');
      await publishItineraryPhotoInDiary(tripId, normalized, source, caption, user.uid, valid);
      if (!valid()) return;
      setShared(true);
      setOpen(false);
      setMessage(shared ? 'Foto aggiornata nel Diario LIVE.' : 'Foto collegata alla tappa nel Diario LIVE.');
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : 'Pubblicazione non riuscita. La foto resta nella tappa.');
    } finally {
      busy.current = false;
      if (mounted.current) setSending(false);
    }
  };

  return (
    <div className="min-w-0 flex-1 space-y-2" onClick={e => e.stopPropagation()}>
      {!open ? <button type="button" data-testid="share-trip-photo-live"
        disabled={sending}
        className="min-h-11 rounded-xl border border-[#FF6B5F]/40 px-3 py-1.5 text-xs font-bold text-[#B83F36] dark:text-[#FF9A90] disabled:opacity-60"
        onClick={() => {setOpen(true);setMessage('');}}>
        {shared ? '✓ Nel Diario LIVE' : 'Condividi foto nel Diario LIVE'}
      </button> : <div data-testid="trip-photo-live-composer" className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <h3 className="text-sm font-bold">Anteprima pubblica</h3>
        <img src={photo.dataUrl} alt="Foto da pubblicare" decoding="async" className="max-h-40 w-full rounded-lg object-contain bg-slate-50 dark:bg-slate-800" />
        <p className="text-xs text-slate-500">Comparirà nel Diario LIVE sotto «{source.title}», visibile agli ospiti. Condividi solo foto senza informazioni private.</p>
        <LiveCaptionField value={caption} onChange={setCaption} disabled={sending} maxLength={MAX_LIVE_PHOTO_CAPTION} />
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={sending} onClick={()=>{setOpen(false);setCaption('');setMessage('');}} className="min-h-11 flex-1 rounded-xl border border-slate-300 px-3 text-xs font-bold">Annulla</button>
          <button type="button" data-testid="publish-trip-photo-live" disabled={sending} onClick={()=>void publish()} className="min-h-11 flex-1 rounded-xl bg-[#C83E31] px-3 text-xs font-bold text-white disabled:opacity-50">{sending?'Pubblicazione…':shared?'Aggiorna nel Diario':'Pubblica nel Diario'}</button>
        </div>
      </div>}
      {message && <p role="status" className={`text-xs font-semibold ${shared?'text-emerald-700 dark:text-emerald-300':'text-rose-600 dark:text-rose-300'}`}>{message}</p>}
    </div>
  );
}

export function TripPhotoShareActions({ attachments, source }: { attachments?: TransportAttachment[]; source: ItineraryPhotoSource }) {
  const photos = (attachments || []).filter(isShareableTripPhoto);
  if (!photos.length) return null;
  return <div className="space-y-2">
    {photos.map(photo => <div key={source.type+':'+source.id+':'+photo.id} className="flex items-start gap-2">
      {photos.length > 1 && <img src={photo.dataUrl} alt="Foto da condividere" className="h-10 w-10 shrink-0 rounded-lg object-cover" />}
      <ShareTripPhotoButton photo={photo} source={source} />
    </div>)}
  </div>;
}
