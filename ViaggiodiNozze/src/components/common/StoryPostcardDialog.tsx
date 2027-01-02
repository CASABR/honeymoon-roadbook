import { useEffect, useRef, useState } from 'react';
import { Move, Check } from 'lucide-react';
import InstagramIcon from '../icons/InstagramIcon';
import { isManagedLivePhoto } from '../../services/liveStorageService';
import { IMAGE_FILE_ACCEPT, isSupportedImageFile } from '../../utils/fileAttachment';
import { CENTER_STORY_CROP, clampStoryCrop, clampStoryZoom, STORY_WIDTH, STORY_HEIGHT, STORY_PHOTO_FRAME, STORY_THEMES, storyCropGeometry, hounigoStoryLink, renderStoryPostcard, type StoryCrop, type StoryTheme } from '../../utils/storyPostcard';

export type StoryPhoto = { id: string; url: string };
type Props = { tripTitle: string; livePhotos: StoryPhoto[]; initialPhotoId?: string; onClose: () => void };
const photoPath = /^\/v1\/live-photos\/[\w-]+\/[a-f0-9]{48}$/;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

export default function StoryPostcardDialog({ tripTitle, livePhotos, initialPhotoId, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [cropMode, setCropMode] = useState(false);
  const [crop, setCrop] = useState(CENTER_STORY_CROP);
  const [theme, setTheme] = useState<StoryTheme>('salvia');
  const [dragging, setDragging] = useState(false);
  const cropDrag = useRef<{ pointerId:number; x:number; y:number; start:StoryCrop; excessX:number; excessY:number; factor:number } | null>(null);
  const nudgedCrop = (dx:number, dy:number) => setCrop(current => ({
    ...current, x:clampStoryCrop(current.x - dx), y:clampStoryCrop(current.y - dy),
  }));
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [selectedId, setSelectedId] = useState(() => initialPhotoId ?? livePhotos[0]?.id);
  const [localPhoto, setLocalPhoto] = useState<File | null>(null);
  const [attempt, setAttempt] = useState(0);
  const selectedIndex = Math.max(0, livePhotos.findIndex(item => item.id === selectedId));
  const livePhotoUrl = livePhotos[selectedIndex]?.url;
  const sourceKey = localPhoto ?? livePhotoUrl;
  const [title, setTitle] = useState(() => /^viaggio originale$/iu.test(tripTitle.trim()) ? 'Saluti dal viaggio' : tripTitle.slice(0, 64));
  const [remotePhoto, setRemotePhoto] = useState<{ url: string; blob: Blob } | null>(null);
  const photo = localPhoto || (remotePhoto?.url === livePhotoUrl ? remotePhoto?.blob : null);
  const [art, setArt] = useState<{ file: File; url: string; title: string; photo: Blob; crop: StoryCrop; theme: StoryTheme } | null>(null);
  const [sourcePreview, setSourcePreview] = useState<{ photo: Blob; url: string; width: number; height: number } | null>(null);
  const previewSource = sourcePreview?.photo === photo ? sourcePreview : null;
  const [loadingPhoto, setLoadingPhoto] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [showManualCopy, setShowManualCopy] = useState(false);
  const link = hounigoStoryLink();
  const composite = art?.photo === photo && !loadingPhoto ? art : null;
  const ready = composite?.title === title && composite?.crop === crop && composite.theme === theme && !dragging ? composite : null;
  const geometry = previewSource ? storyCropGeometry(previewSource.width, previewSource.height, crop) : null;

  useEffect(() => {
    setSourcePreview(null);
    if (!photo || !cropMode) return;
    let active = true;
    const url = URL.createObjectURL(photo);
    const image = new Image();
    image.src = url;
    void image.decode().then(() => {
      if (active && image.naturalWidth && image.naturalHeight) setSourcePreview({photo, url, width:image.naturalWidth, height:image.naturalHeight});
    }).catch(() => {});
    return () => { active = false; URL.revokeObjectURL(url); };
  }, [photo, cropMode]);

  // Keep the preceding composite visible while a new crop is being rendered;
  // revoke only after it is replaced (or the editor closes).
  useEffect(() => {
    const url = art?.url;
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [art?.url]);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!photo || dragging) return;
    let live = true;
    // A short debounce keeps text editing responsive on phones.
    const wait = setTimeout(() => {
      void renderStoryPostcard(photo, title, crop, theme).then(blob => {
        if (!live) return;
        const file = new File([blob], 'cartolina-hounigo.jpg', { type: 'image/jpeg' });
        const url = URL.createObjectURL(file);
        setArt({ file, url, title, photo, crop, theme });
      }).catch(() => {
        if (live) { setArt(null); setError('Non riesco a leggere questa foto. Prova con un’altra immagine.'); }
      });
    }, 140);
    return () => { live = false; clearTimeout(wait); };
  }, [photo, title, crop, theme, dragging]);

  const chooseLocalPhoto = (file?: File) => {
    if (!file) return;
    if (!isSupportedImageFile(file) || file.size > MAX_PHOTO_BYTES) {
      setError('Scegli una foto di massimo 15 MB.'); return;
    }
    setError(''); setHint(''); setArt(null); setLoadingPhoto(false); cropDrag.current=null; setDragging(false); setCrop(CENTER_STORY_CROP); setCropMode(false); setLocalPhoto(file);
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
    setError(''); setArt(null); setLocalPhoto(null); cropDrag.current=null; setDragging(false); setCrop(CENTER_STORY_CROP); setCropMode(false); setSelectedId(next.id);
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
    try {
      await navigator.share({ files: [ready.file] });
      setHint('Per rendere la storia cliccabile, aggiungi in Instagram lo sticker Link con il link HouniGo.');
    }
    catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setHint('Instagram non compare? Usa «Salva» e apri una nuova Storia.');
    }
  };

  const soft = 'min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-bold dark:border-slate-600';
  return (
    <dialog ref={dialog} onCancel={event => { event.preventDefault(); onClose(); }} aria-labelledby="story-title" data-story-postcard-dialog
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto rounded-3xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-black/65 dark:bg-slate-900 dark:text-white">
      <div className="flex items-center justify-between gap-2">
        <h2 id="story-title" className="text-xl font-black flex items-center gap-2"><InstagramIcon size={20}/> Cartolina per Instagram</h2>
        <button type="button" className="min-h-11 min-w-11 rounded-full border border-slate-300 text-xl" onClick={onClose} aria-label="Chiudi cartolina">×</button>
      </div>
      <div className="mt-2">
        <input ref={input} aria-label="Foto per la cartolina" type="file" accept={IMAGE_FILE_ACCEPT} className="hidden"
          onChange={event => { chooseLocalPhoto(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
        {sourceKey && <div className={`relative mx-auto flex min-h-40 items-center justify-center rounded-xl bg-slate-100 dark:bg-slate-800 ${cropMode ? 'touch-none cursor-grab active:cursor-grabbing' : 'touch-pan-y'}`}
          data-testid="story-photo-preview"
          onPointerDown={event => {
            if (!cropMode || !event.isPrimary || event.button !== 0 || !composite || !previewSource || !geometry) return;
            const frame = event.currentTarget.querySelector('[data-postcard-art]')?.getBoundingClientRect();
            if (!frame) return;
            const factor=frame.width / STORY_WIDTH;
            cropDrag.current = {pointerId:event.pointerId,x:event.clientX,y:event.clientY,start:crop,
              excessX:Math.max(0,previewSource.width*geometry.scale-STORY_PHOTO_FRAME.width),
              excessY:Math.max(0,previewSource.height*geometry.scale-STORY_PHOTO_FRAME.height),factor};
            setDragging(true);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const start=cropDrag.current;
            if (!start || start.pointerId!==event.pointerId) return;
            setCrop({...start.start,
              x:start.excessX>0.01 ? clampStoryCrop(start.start.x-(event.clientX-start.x)/(start.factor*start.excessX)) : start.start.x,
              y:start.excessY>0.01 ? clampStoryCrop(start.start.y-(event.clientY-start.y)/(start.factor*start.excessY)) : start.start.y,
            });
          }}
          onPointerCancel={() => { cropDrag.current = null; setDragging(false); }}
          onLostPointerCapture={() => { cropDrag.current = null; setDragging(false); }}
          onPointerUp={event => {
            if (cropDrag.current?.pointerId !== event.pointerId) return;
            cropDrag.current = null; setDragging(false);
          }}
          onTouchStart={event => {
            if (cropMode) return;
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
          {composite && <div data-postcard-art className="relative select-none overflow-hidden rounded-xl" style={{width:cropMode?'min(100%, 27dvh)':'min(100%, 20.25dvh)',aspectRatio:'9 / 16'}}>
            <img src={composite.url} alt={ready ? 'Anteprima della cartolina HouniGo' : 'Cartolina in aggiornamento'} draggable={false} className="block h-full w-full" />
            {cropMode && previewSource && geometry && <div aria-hidden="true" data-testid="postcard-crop-live" className="absolute overflow-hidden pointer-events-none"
              style={{left:`${STORY_PHOTO_FRAME.x/STORY_WIDTH*100}%`,top:`${STORY_PHOTO_FRAME.y/STORY_HEIGHT*100}%`,
                width:`${STORY_PHOTO_FRAME.width/STORY_WIDTH*100}%`,height:`${STORY_PHOTO_FRAME.height/STORY_HEIGHT*100}%`}}>
              <img src={previewSource.url} alt="" draggable={false} className="absolute max-w-none"
                style={{width:`${previewSource.width/geometry.sw*100}%`,height:`${previewSource.height/geometry.sh*100}%`,
                  left:`${-geometry.sx/geometry.sw*100}%`,top:`${-geometry.sy/geometry.sh*100}%`}} />
            </div>}
          </div>}
          {!composite && !error && <p className="p-3 text-center text-sm" role="status">Preparo la cartolina…</p>}
          {livePhotos.length > 1 && !localPhoto && !cropMode && <>
            <button type="button" className="absolute left-1 min-h-11 min-w-11 rounded-full bg-white text-xl text-slate-900 shadow disabled:opacity-40"
              aria-label="Foto precedente" disabled={selectedIndex === 0} onClick={() => movePhoto(-1)}>‹</button>
            <button type="button" className="absolute right-1 min-h-11 min-w-11 rounded-full bg-white text-xl text-slate-900 shadow disabled:opacity-40"
              aria-label="Foto successiva" disabled={selectedIndex === livePhotos.length - 1} onClick={() => movePhoto(1)}>›</button>
          </>}
        </div>}
        {(composite || cropMode) && <div className="flex flex-wrap items-center gap-x-2">
          <button type="button" className="min-h-11 px-3 text-xs font-bold rounded-full inline-flex items-center gap-1.5 border border-slate-300 dark:border-slate-600" aria-pressed={cropMode}
            onClick={() => { cropDrag.current=null; setDragging(false); touchStart.current=null; setCropMode(value=>!value); }}>{cropMode ? <Check size={15}/> : <Move size={15}/>} {cropMode ? 'Fatto' : 'Sposta foto'}</button>
          {cropMode && <>
            <span className="text-xs text-slate-600 dark:text-slate-300">Trascina la foto per inquadrarla</span>
            <button type="button" className="ml-auto min-h-11 px-1 text-xs font-bold underline" onClick={()=>setCrop(CENTER_STORY_CROP)}>Ricentra</button>
            <label className="flex min-h-11 w-full items-center gap-3 text-xs font-bold">Zoom
              <input aria-label="Zoom foto" type="range" min="1" max="2.5" step="0.05" value={crop.zoom}
                onChange={event=>setCrop(current=>({...current,zoom:clampStoryZoom(Number(event.target.value))}))} className="min-w-0 flex-1 accent-[#496154]" />
              <span className="tabular-nums">{Math.round(crop.zoom*100)}%</span>
            </label>
            <div className="flex w-full justify-center gap-1" role="group" aria-label="Regola inquadratura della foto">
              {([['sinistra','←',-.15,0],['su','↑',0,-.15],['giù','↓',0,.15],['destra','→',.15,0]] as const).map(([label,symbol,dx,dy])=>
                <button key={label} type="button" aria-label={`Sposta foto: ${label}`} className="min-h-11 min-w-11 rounded-lg bg-slate-100 dark:bg-slate-800"
                  onClick={()=>nudgedCrop(dx,dy)}>{symbol}</button>)}
            </div>
          </>}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          {livePhotos.length > 0 && !localPhoto && <p className="text-xs text-slate-600 dark:text-slate-300" aria-live="polite">
            {selectedIndex + 1} / {livePhotos.length}{livePhotos.length > 1 && !cropMode ? ' · Scorri per cambiare foto' : ''}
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
        <input value={title} onChange={event => { if (photo) setError(''); setTitle(event.target.value); }} maxLength={64}
          className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base font-normal dark:border-slate-600" />
      </label>
      <fieldset className="mt-2">
        <legend className="text-xs font-bold">Sfondo</legend>
        <div className="mt-1 grid grid-cols-3 gap-1.5">
          {(Object.keys(STORY_THEMES) as StoryTheme[]).map(key=><button key={key} type="button" aria-pressed={theme===key}
            onClick={()=>{setTheme(key); if(photo)setError('');}} className={`min-h-11 rounded-xl border px-1 text-xs font-bold flex items-center justify-center gap-1.5 ${theme===key?'border-[#496154] ring-1 ring-[#496154]':'border-slate-200 dark:border-slate-600'}`}>
            <span aria-hidden="true" className="h-4 w-4 rounded-full border border-black/10" style={{background:STORY_THEMES[key].colors[1]}} />{STORY_THEMES[key].label}
          </button>)}
        </div>
      </fieldset>
      {composite && <div className="mt-3 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={soft} onClick={() => void copyLink()}>Copia link HouniGo</button>
          <button type="button" className={soft + ' disabled:opacity-50'} disabled={!ready} onClick={download}>Salva</button>
          <button type="button" className="col-span-2 min-h-11 rounded-xl bg-[#172033] px-3 text-sm font-bold text-white dark:bg-white dark:text-slate-900 flex items-center justify-center gap-2 disabled:opacity-50" disabled={!ready} onClick={() => void share()}><InstagramIcon size={17}/> Condividi cartolina per Instagram</button>
        </div>
        <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Su Instagram: copia il link, condividi la cartolina e aggiungi lo sticker Link.</p>
        {showManualCopy && <input readOnly value={link} aria-label="Link HouniGo da copiare"
          onFocus={event => event.currentTarget.select()} className="min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-2 text-base" />}
        <p className="text-xs text-slate-600 dark:text-slate-300">Il link è pubblico e apre HouniGo per creare un nuovo viaggio, non il tuo. La foto da sola non è cliccabile.</p>
        {hint && <p className="text-sm font-bold" role="status">{hint}</p>}
      </div>}
    </dialog>
  );
}
