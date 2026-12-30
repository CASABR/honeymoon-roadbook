import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { auth } from '../../firebase';
import type { TimelineItem, TransportAttachment } from '../../types';
import { getAuthorizedLocalEditorRole, isCloudAuthorized, useAuthIdentity } from '../../utils/useAuthIdentity';
import { storageService } from '../../storage/storageService';
import { readOfflineDayFiles, saveOfflineDayFile } from '../../storage/offlineDayFilesCache';
import { getActiveTripId } from '../../storage/indexedDB';
import { attachmentAvailability, IMAGE_OR_PDF_FILE_ACCEPT, processFileForAttachment, verifyOfflineImage } from '../../utils/fileAttachment';
import { canFetchOfflineAttachment, collectOfflineDayFiles, type OfflineDayFile } from '../../utils/offlineDayFiles';

const LightboxCarousel = lazy(() => import('./LightboxCarousel'));
const MAX_LENGTH = 7_000_000;

function validLocalFile(file?: TransportAttachment): file is TransportAttachment {
  if (!file || file.dataUrl?.length > MAX_LENGTH || attachmentAvailability(file.dataUrl) !== 'offline') return false;
  const bytes = file.dataUrl.slice(file.dataUrl.indexOf(',') + 1);
  // Reject partial Base64 and HTTP responses masquerading as tickets.
  if (bytes.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(bytes)) return false;
  return file.type !== 'pdf' || bytes.startsWith('JVBERi0');
}

export default function OfflineDayReadiness({ date, online, timeline }: { date: string; online: boolean; timeline: TimelineItem[] }) {
  const tripId = getActiveTripId();
  const { currentUid, cloudRole } = useAuthIdentity();
  const eligible = Boolean(currentUid && getAuthorizedLocalEditorRole(tripId, currentUid));
  const scope = JSON.stringify([tripId, currentUid, date]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [inventory, setInventory] = useState<{ scope: string; files: OfflineDayFile[] }>();
  const [stored, setStored] = useState<{ scope: string; files: Map<string, TransportAttachment> }>();
  const [isOpen, setIsOpen] = useState(false);
  const [preview, setPreview] = useState<{ scope: string; file: TransportAttachment }>();
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const allowed = () => Boolean(currentUid && scopeRef.current === scope && getActiveTripId() === tripId
    && auth.currentUser?.uid === currentUid && getAuthorizedLocalEditorRole(tripId, currentUid));
  useEffect(() => {
    if (!eligible || !currentUid) return;
    let active = true;
    let sequence = 0;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const current = ++sequence;
      try {
        const docs = await storageService.getDocuments();
        if (!active || current !== sequence || !allowed()) return;
        const files = collectOfflineDayFiles(timeline, docs);
        const cached = await readOfflineDayFiles(tripId, currentUid,
          files.filter(row => !validLocalFile(row.attachment)).map(row => row.key)).catch(() => new Map<string, TransportAttachment>());
        if (!active || current !== sequence || !allowed()) return;
        setInventory({ scope, files });
        setStored(prev => ({ scope, files: new Map([...cached, ...(prev?.scope === scope ? prev.files.entries() : [])]) }));
      } catch {
        if (active && current === sequence && allowed()) setFeedback('Non riesco a leggere i documenti di questa giornata.');
      }
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 160);
    };
    void load();
    window.addEventListener('roadbook_data_mutated', refresh);
    window.addEventListener('roadbook_cloud_synced', refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('roadbook_data_mutated', refresh);
      window.removeEventListener('roadbook_cloud_synced', refresh);
    };
  // The trip and UID embedded in scope gate every asynchronous completion.
  }, [scope, eligible, cloudRole, timeline]);

  useEffect(() => { setIsOpen(false); setPreview(undefined); setFeedback(''); }, [scope, eligible]);
  const files = inventory?.scope === scope ? inventory.files : [];
  const cachedFiles = stored?.scope === scope ? stored.files : undefined;
  const fileFor = (row: OfflineDayFile) => {
    const cached = cachedFiles?.get(row.key);
    return validLocalFile(row.attachment) ? row.attachment : validLocalFile(cached) ? cached : undefined;
  };
  if (!eligible || !files.length) return null;
  const ready = files.filter(row => fileFor(row)).length;
  const downloadable = files.filter(row => !fileFor(row) && canFetchOfflineAttachment(row.attachment));
  const persist = async (row: OfflineDayFile, attachment: TransportAttachment) => {
    if (!currentUid || !allowed() || !validLocalFile(attachment)) throw new Error('Il file non è leggibile o non è più disponibile.');
    if (attachment.type === 'pdf') {
      try { await (await import('../../utils/verifyOfflinePdf')).verifyOfflinePdf(attachment.dataUrl); }
      catch { throw new Error('Il PDF non si apre. Nessuna copia precedente è stata modificata.'); }
    } else {
      try { await verifyOfflineImage(attachment.dataUrl); }
      catch { throw new Error('L’immagine non si apre. Nessuna copia precedente è stata modificata.'); }
    }
    if (!allowed()) throw new Error('Sessione cambiata: nessun file salvato.');
    await saveOfflineDayFile(tripId, currentUid, row.key, attachment, allowed);
    if (!allowed()) return;
    setStored(prev => ({ scope, files: new Map([...(prev?.scope === scope ? prev.files.entries() : []), [row.key, attachment]]) }));
  };
  const fetchMissing = async () => {
    if (inFlight.current || !allowed() || !navigator.onLine || !isCloudAuthorized(tripId)) {
      if (allowed()) setFeedback('Serve una connessione con la sessione verificata.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    let ok = 0;
    let failed = 0;
    try {
      const { downloadAttachmentFromChunks } = await import('../../storage/attachmentChunkService');
      for (const row of downloadable) {
        if (!allowed() || !navigator.onLine || !isCloudAuthorized(tripId)) break;
        const att = row.attachment;
        if (!canFetchOfflineAttachment(att)) continue;
        setFeedback(`Scarico ${ok + failed + 1} di ${downloadable.length}…`);
        try {
          const file = await downloadAttachmentFromChunks(tripId, {
            id: att.id, name: att.name, size: att.size, type: att.type, createdAt: att.createdAt, isChunked: true, totalChunks: att.totalChunks!,
          });
          if (!file || !isCloudAuthorized(tripId)) throw new Error('Download non completato.');
          await persist(row, file);
          ok++;
        } catch { failed++; }
      }
    } catch { /* No local success unless a file has completed its storage transaction. */ }
    finally {
      if (allowed()) setFeedback(ok === downloadable.length ? `${ok} ${ok === 1 ? 'file salvato' : 'file salvati'} sul dispositivo.`
        : `${ok} salvati, ${downloadable.length - ok} non scaricati. Puoi riprovare.`);
      inFlight.current = false;
      setBusy(false);
    }
  };
  const importCopy = async (row: OfflineDayFile, file?: File) => {
    if (!file || inFlight.current || !allowed()) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (file.size > 5_000_000) throw new Error('Scegli un PDF o un’immagine sotto 5 MB.');
      const attachment = await processFileForAttachment(file, { stripExif: true });
      await persist(row, attachment);
      if (allowed()) setFeedback('Copia salvata su questo dispositivo.');
    } catch (e) { if (allowed()) setFeedback(e instanceof Error ? e.message : 'File non salvato.'); }
    finally { inFlight.current = false; setBusy(false); }
  };

  return <section data-testid="offline-day-readiness" aria-label="Pronti offline" className="rounded-xl border border-slate-200 px-3 dark:border-slate-700">
    <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen(open => !open)} className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-xs font-bold">
      <span>Pronti offline</span>
      <span className={ready === files.length ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500'}>{ready}/{files.length} sul dispositivo {isOpen ? '−' : '+'}</span>
    </button>
    {isOpen && <div className="space-y-2 border-t border-slate-200 pb-2 dark:border-slate-700">
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {files.map(row => {
          const local = fileFor(row);
          return <li key={row.key} className="flex flex-wrap items-center justify-between gap-x-3 py-1.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-bold">{row.attachment?.name || 'Link al documento'}</p>
              <p className="truncate text-[11px] text-slate-500">{row.title} · {local ? 'Disponibile offline' : row.link ? 'Richiede Internet' : canFetchOfflineAttachment(row.attachment) ? 'Da scaricare' : 'File non disponibile'}</p>
            </div>
            {local ? <button type="button" className="min-h-10 rounded-lg px-2 text-xs font-bold text-blue-700 dark:text-blue-300" onClick={() => { if (allowed()) setPreview({ scope, file: local }); }}>Apri</button>
              : <div className="flex items-center gap-2">
                {online && row.link && <a href={row.link} target="_blank" rel="noopener noreferrer" className="py-2 text-xs font-bold text-blue-700 dark:text-blue-300">Apri link</a>}
                <label className="cursor-pointer rounded-lg border px-2 py-2 text-xs font-bold">Aggiungi copia<input className="sr-only" type="file" accept={IMAGE_OR_PDF_FILE_ACCEPT} disabled={busy}
                  onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void importCopy(row, file); }} /></label>
              </div>}
          </li>;
        })}
      </ul>
      {downloadable.length > 0 && <button type="button" disabled={busy || !online} onClick={() => void fetchMissing()} className="min-h-11 rounded-lg bg-blue-50 px-3 text-xs font-bold text-blue-700 disabled:opacity-50 dark:bg-blue-950 dark:text-blue-300">
        Scarica i mancanti ({downloadable.length})
      </button>}
      {feedback && <p role="status" className="text-xs text-slate-600 dark:text-slate-300">{feedback}</p>}
    </div>}
    {preview?.scope === scope && <Suspense fallback={<p role="status">Apro il file…</p>}><LightboxCarousel isOpen onClose={() => setPreview(undefined)} items={[preview.file]} title="Documento offline" /></Suspense>}
  </section>;
}
