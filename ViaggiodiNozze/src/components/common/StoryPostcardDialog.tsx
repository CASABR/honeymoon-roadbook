import { useEffect, useRef, useState } from 'react';
import { isManagedLivePhoto } from '../../services/liveStorageService';
import { IMAGE_FILE_ACCEPT, isSupportedImageFile } from '../../utils/fileAttachment';
import { hounigoStoryLink, renderStoryPostcard } from '../../utils/storyPostcard';

export type StoryPhoto = { id: string; url: string };
type Props = { tripTitle: string; livePhotos: StoryPhoto[]; initialPhotoId?: string; onClose: () => void };
const photoPath = /^\/v1\/live-photos\/[\w-]+\/[a-f0-9]{48}$/;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

export default function StoryPostcardDialog({ tripTitle, livePhotos, initialPhotoId, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [selectedId, setSelectedId] = useState(() => initialPhotoId ?? livePhotos[0]?.id);
  const [localPhoto, setLocalPhoto] = useState<File | null>(null);
  const [attempt, setAttempt] = useState(0);
  const selectedIndex = Math.max(0, livePhotos.findIndex(item => item.id === selectedId));
  const livePhotoUrl = livePhotos[selectedIndex]?.url;
  const sourceKey = localPhoto ?? livePhotoUrl;
  const [title, setTitle] = useState(() => tripTitle.slice(0, 64));
  const [remotePhoto, setRemotePhoto] = useState<{ url: string; blob: Blob } | null>(null);
  const photo = localPhoto || (remotePhoto?.url === livePhotoUrl ? remotePhoto?.blob : null);
  const [art, setArt] = useState<{ file: File; url: string; title: string; photo: Blob } | null>(null);
  const [loadingPhoto, setLoadingPhoto] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [showManualCopy, setShowManualCopy] = useState(false);
  const link = hounigoStoryLink();
  const ready = art?.title === title && art?.photo === photo && !loadingPhoto ? art : null;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!photo) return;
    let live = true;
    let url = '';
    // A short debounce keeps text editing responsive on phones.
    const wait = setTimeout(() => {
      void renderStoryPostcard(photo, title).then(blob => {
        if (!live) return;
        const file = new File([blob], 'cartolina-hounigo.jpg', { type: 'image/jpeg' });
        url = URL.createObjectURL(file);
        setArt({ file, url, title, photo });
      }).catch(() => {
        if (live) { setArt(null); setError('Non riesco a leggere questa foto. Prova con un’altra immagine.'); }
      });
    }, 140);
    return () => { live = false; clearTimeout(wait); if (url) URL.revokeObjectURL(url); };
  }, [photo, title]);

  const chooseLocalPhoto = (file?: File) => {
    if (!file) return;
    if (!isSupportedImageFile(file) || file.size > MAX_PHOTO_BYTES) {
      setError('Scegli una foto di massimo 15 MB.'); return;
    }
    setError(''); setHint(''); setArt(null); setLoadingPhoto(false); setLocalPhoto(file);
  };

  useEffect(() => {
    if (localPhoto || !livePhotoUrl || !isManagedLivePhoto(livePhotoUrl)) return;
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    setError(''); setHint(''); setArt(null); setRemotePhoto(null); setLoadingPhoto(true);
    const read = async (url: string) => {
      const response = await fetch(url, { credentials: 'omit', signal: controller.signal, referrerPolicy: 'no-referrer' });
      if (!response.ok) {
        throw Object.assign(new Error('Foto non disponibile'), { status: response.status });
      }
      const blob = await response.blob();
      if (!blob.type.startsWith('image/') || !blob.size || blob.size > MAX_PHOTO_BYTES) throw new Error('Foto non leggibile');
      return blob;
    };
    void (async () => {
      try {
        let blob: Blob;
        try {
          blob = await read(livePhotoUrl);
        } catch (problem) {
          const status = (problem as { status?: number }).status;
          const preview = new URL(livePhotoUrl);
          if (controller.signal.aborted || (status && status !== 404 && status < 500) || !photoPath.test(preview.pathname) || preview.search || preview.hash) throw problem;
          // Reuse the published, lighter variant that the LIVE gallery already displays.
          preview.searchParams.set('preview', '1');
          blob = await read(preview.href);
        }
        if (active) setRemotePhoto({ url: livePhotoUrl, blob });
      } catch {
        if (active) setError('Non riesco a caricare questa foto. Riprova o scorri alla prossima.');
      } finally {
        clearTimeout(timeout);
        if (active) setLoadingPhoto(false);
      }
    })();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [livePhotoUrl, localPhoto, attempt]);

  const movePhoto = (direction: number) => {
    const next = localPhoto ? livePhotos[selectedIndex] : livePhotos[selectedIndex + direction];
    if (!next) return;
    setError(''); setArt(null); setLocalPhoto(null); setSelectedId(next.id);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setShowManualCopy(false);
      setHint('Link copiato. In Instagram aggiungi lo sticker Link e incollalo.');
    } catch { setShowManualCopy(true); setHint('Seleziona e copia il link, poi incollalo nello sticker Link di Instagram.'); }
  };

  const download = () => {
    if (!ready) return;
    const anchor = document.createElement('a');
    anchor.download = ready.file.name;
    anchor.href = ready.url;
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    setHint('Apri Instagram → Storia e scegli la cartolina. Se è in File, aprila e usa Condividi → Salva immagine.');
  };

  const share = async () => {
    if (!ready) return;
    if (!navigator.share || !navigator.canShare?.({ files: [ready.file] })) {
      download(); return;
    }
    try { await navigator.share({ files: [ready.file] }); }
    catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setHint('Instagram non compare? Usa «Salva» e apri una nuova Storia.');
    }
  };

  const soft = 'min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-bold dark:border-slate-600';
  return (
    <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }} aria-labelledby="story-title" data-story-postcard-dialog
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto rounded-3xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-black/65 dark:bg-slate-900 dark:text-white">
      <div className="flex items-center justify-between gap-2">
        <h2 id="story-title" className="text-xl font-black">Crea cartolina</h2>
        <button type="button" className="min-h-11 min-w-11 rounded-full border border-slate-300 text-xl" onClick={onClose} aria-label="Chiudi cartolina">×</button>
      </div>
      <div className="mt-2">
        <input ref={input} aria-label="Foto per la cartolina" type="file" accept={IMAGE_FILE_ACCEPT} className="hidden"
          onChange={event => { chooseLocalPhoto(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
        {sourceKey && <div className="relative mx-auto flex min-h-40 touch-pan-y items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800"
          data-testid="story-photo-preview"
          onTouchStart={event => {
            const touch = event.touches[0];
            touchStart.current = event.touches.length === 1 && touch ? {x:touch.clientX,y:touch.clientY} : null;
          }}
          onTouchCancel={() => { touchStart.current = null; }}
          onTouchEnd={event => {
            const start = touchStart.current;
            const end = event.changedTouches[0];
            touchStart.current = null;
            if (!start || !end || event.touches.length) return;
            const dx = end.clientX - start.x, dy = end.clientY - start.y;
            if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.4) movePhoto(dx < 0 ? 1 : -1);
          }}>
          {ready && <img src={ready.url} alt="Anteprima della cartolina HouniGo" draggable={false} className="max-h-[36dvh] max-w-full select-none rounded-xl object-contain" />}
          {!ready && !error && <p className="p-3 text-center text-sm" role="status">Preparo la cartolina…</p>}
          {livePhotos.length > 1 && !localPhoto && <>
            <button type="button" className="absolute left-1 min-h-11 min-w-11 rounded-full bg-white text-xl text-slate-900 shadow disabled:opacity-40"
              aria-label="Foto precedente" disabled={selectedIndex === 0} onClick={() => movePhoto(-1)}>‹</button>
            <button type="button" className="absolute right-1 min-h-11 min-w-11 rounded-full bg-white text-xl text-slate-900 shadow disabled:opacity-40"
              aria-label="Foto successiva" disabled={selectedIndex === livePhotos.length - 1} onClick={() => movePhoto(1)}>›</button>
          </>}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          {livePhotos.length > 0 && !localPhoto && <p className="text-xs text-slate-600 dark:text-slate-300" aria-live="polite">
            {selectedIndex + 1} / {livePhotos.length}{livePhotos.length > 1 ? ' · Scorri per cambiare foto' : ''}
          </p>}
          {localPhoto && livePhotos.length > 0 && <button type="button" className="min-h-11 text-xs font-bold" onClick={() => movePhoto(0)}>Torna alle foto LIVE</button>}
          <button type="button" className="min-h-11 text-xs font-bold underline" onClick={() => input.current?.click()}>Scegli dal telefono</button>
        </div>
      </div>
      {error && <div className="text-sm text-rose-700 dark:text-rose-300">
        <p role="alert">{error}</p>
        {!localPhoto && livePhotoUrl && <button type="button" className="min-h-11 font-bold underline" onClick={() => setAttempt(n => n + 1)}>Riprova</button>}
      </div>}
      <label className="mt-1 block text-sm font-bold">Titolo
        <input value={title} onChange={event => { if (photo) setError(''); setArt(null); setTitle(event.target.value); }} maxLength={64}
          className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base font-normal dark:border-slate-600" />
      </label>
      {ready && <div className="mt-3 space-y-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-11 rounded-xl bg-[#172033] px-3 text-sm font-bold text-white dark:bg-white dark:text-slate-900" onClick={() => void share()}>Condividi cartolina</button>
          <button type="button" className={soft} onClick={download}>Salva</button>
          <button type="button" className="min-h-11 text-xs font-bold underline" onClick={() => void copyLink()}>Copia link HouniGo</button>
        </div>
        {showManualCopy && <input readOnly value={link} aria-label="Link HouniGo da copiare"
          onFocus={event => event.currentTarget.select()} className="min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-2 text-base" />}
        <p className="text-xs text-slate-600 dark:text-slate-300">In Instagram: nuova Storia → scegli la cartolina → sticker Link → incolla. Il link invita a creare un viaggio, non apre il tuo.</p>
        {hint && <p className="text-sm font-bold" role="status">{hint}</p>}
      </div>}
    </dialog>
  );
}
