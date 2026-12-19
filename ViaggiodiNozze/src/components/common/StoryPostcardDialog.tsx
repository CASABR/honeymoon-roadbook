import { useEffect, useRef, useState } from 'react';
import { isManagedLivePhoto } from '../../services/liveStorageService';
import { IMAGE_FILE_ACCEPT, isSupportedImageFile } from '../../utils/fileAttachment';
import { hounigoStoryLink, renderStoryPostcard } from '../../utils/storyPostcard';

type Props = { tripTitle: string; livePhotoUrl?: string; onClose: () => void };
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

export default function StoryPostcardDialog({ tripTitle, livePhotoUrl, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const remote = useRef<AbortController | null>(null);
  const [title, setTitle] = useState(() => tripTitle.slice(0, 64));
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [art, setArt] = useState<{ file: File; url: string; title: string } | null>(null);
  const [loadingPhoto, setLoadingPhoto] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [showManualCopy, setShowManualCopy] = useState(false);
  const link = hounigoStoryLink();
  const ready = art?.title === title && !loadingPhoto ? art : null;

  useEffect(() => {
    dialog.current?.showModal();
    return () => { sequence.current++; remote.current?.abort(); };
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
        setArt({ file, url, title });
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
    sequence.current++; remote.current?.abort();
    setError(''); setHint(''); setArt(null); setLoadingPhoto(false); setPhoto(file);
  };

  const selectPublishedPhoto = async () => {
    if (!livePhotoUrl || !isManagedLivePhoto(livePhotoUrl)) return;
    const request = ++sequence.current;
    remote.current?.abort();
    const controller = new AbortController();
    remote.current = controller;
    setError(''); setHint(''); setArt(null); setPhoto(null); setLoadingPhoto(true);
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(livePhotoUrl, {
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (!blob.type.startsWith('image/') || !blob.size || blob.size > MAX_PHOTO_BYTES) throw new Error();
      if (sequence.current === request) setPhoto(blob);
    } catch {
      if (sequence.current === request) setError('La foto LIVE non è disponibile. Scegline una dal telefono.');
    } finally { clearTimeout(timeout); if (sequence.current === request) setLoadingPhoto(false); }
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
    setHint('Apri Instagram → Storia e scegli la cartolina che hai salvato.');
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
    <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }} aria-labelledby="story-title"
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto rounded-3xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-black/65 dark:bg-slate-900 dark:text-white">
      <div className="flex items-center justify-between gap-2">
        <h2 id="story-title" className="text-xl font-black">Crea cartolina</h2>
        <button type="button" className="min-h-11 min-w-11 rounded-full border border-slate-300 text-xl" onClick={onClose} aria-label="Chiudi cartolina">×</button>
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-300">Una foto, la firma HouniGo e spazio per lo sticker. Non pubblichiamo nulla noi.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input ref={input} aria-label="Foto per la cartolina" type="file" accept={IMAGE_FILE_ACCEPT} className="hidden"
          onChange={event => { chooseLocalPhoto(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
        <button type="button" className={soft} onClick={() => input.current?.click()}>Scegli foto</button>
        {livePhotoUrl && isManagedLivePhoto(livePhotoUrl) && <button type="button" className={soft} disabled={loadingPhoto} onClick={() => void selectPublishedPhoto()}>Usa foto LIVE</button>}
      </div>
      <label className="mt-3 block text-sm font-bold">Titolo della cartolina
        <input value={title} onChange={event => { setError(''); setArt(null); setTitle(event.target.value); }} maxLength={64}
          className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base font-normal dark:border-slate-600" />
      </label>
      {ready && <img src={ready.url} alt="Anteprima della cartolina HouniGo" className="mx-auto mt-3 max-h-[36dvh] max-w-full rounded-xl border border-slate-200 object-contain" />}
      {!ready && !error && (photo || loadingPhoto) && <p className="mt-3 text-sm" role="status">Preparo la cartolina…</p>}
      {error && <p className="mt-3 text-sm text-rose-700 dark:text-rose-300" role="alert">{error}</p>}
      {ready && <div className="mt-3 space-y-2">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-11 rounded-xl bg-[#172033] px-3 text-sm font-bold text-white dark:bg-white dark:text-slate-900" onClick={() => void copyLink()}>Copia link HouniGo</button>
          <button type="button" className={soft} onClick={() => void share()}>Condividi</button>
          <button type="button" className={soft} onClick={download}>Salva</button>
        </div>
        {showManualCopy && <input readOnly value={link} aria-label="Link HouniGo da copiare"
          onFocus={event => event.currentTarget.select()} className="min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-2 text-base" />}
        <p className="text-xs text-slate-600 dark:text-slate-300">In Instagram: nuova Storia → scegli la cartolina → sticker Link → incolla. Il link invita a creare un viaggio, non apre il tuo.</p>
        {hint && <p className="text-sm font-bold" role="status">{hint}</p>}
      </div>}
    </dialog>
  );
}
