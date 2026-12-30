import React, { useState, useRef, useEffect, useMemo } from 'react';
import type { Trasporto, TransportAttachment } from '../../types';
import Modal from '../common/Modal';
import LightboxCarousel from '../common/LightboxCarousel';
import DropZone from '../common/DropZone';
import AttachmentListRow from '../common/AttachmentListRow';
import { processFileForAttachment, openAttachmentInNewTab, attachmentAvailability, remoteAttachmentUrl } from '../../utils/fileAttachment';
import { auth } from '../../firebase';
import { getActiveTripId } from '../../storage/indexedDB';
import { readOfflineDayFiles } from '../../storage/offlineDayFilesCache';
import { getAuthorizedLocalEditorRole, useAuthIdentity } from '../../utils/useAuthIdentity';
import { collectOfflineDayFiles } from '../../utils/offlineDayFiles';
import { storageService, type TicketAttachmentScope } from '../../storage/storageService';

interface TrasportoTicketsModalProps {
  isOpen: boolean;
  onClose: () => void;
  transport: Trasporto | null;
  showPrivateTicketUrl?: boolean;
  onCopyBookingCode?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  bookingCodeCopied?: boolean;
  onUpdateTransport: (updated: Trasporto) => void;
}

export default function TrasportoTicketsModal({
  isOpen,
  onClose,
  transport,
  showPrivateTicketUrl = false,
  onCopyBookingCode,
  bookingCodeCopied = false,
  onUpdateTransport
}: TrasportoTicketsModalProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [zoomedIndex, setZoomedIndex] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const refresh = () => setOnline(navigator.onLine);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, []);


  const { currentUid, cloudRole } = useAuthIdentity();
  const tripId = getActiveTripId();
  const displayedKey = JSON.stringify([tripId,currentUid,transport?.id,isOpen,showPrivateTicketUrl]);
  const displayedKeyRef = useRef(displayedKey);
  displayedKeyRef.current = displayedKey;
  useEffect(() => { displayedKeyRef.current = displayedKey; return () => { displayedKeyRef.current = ''; }; }, [displayedKey]);
  const sourcesMissingOffline = useMemo(() => isOpen && showPrivateTicketUrl && transport
    ? collectOfflineDayFiles([{ type: 'trasporto', title: transport.carrier || '', originalData: transport }], [])
      .filter(source => attachmentAvailability(source.attachment?.dataUrl) !== 'offline')
    : [], [isOpen, showPrivateTicketUrl, transport]);
  const cacheScope = JSON.stringify([tripId, currentUid, transport?.id, sourcesMissingOffline.map(source => source.key)]);
  const [cachedTickets, setCachedTickets] = useState<{ scope: string;
    rows: TransportAttachment[]; links: Set<string> }>();
  const mayReadCache = Boolean(isOpen && showPrivateTicketUrl && currentUid && auth.currentUser?.uid === currentUid
    && getAuthorizedLocalEditorRole(tripId, currentUid));
  useEffect(() => {
    if (!mayReadCache || !currentUid || !transport) return;
    let alive = true;
    const scopeValid = () => alive && getActiveTripId() === tripId && auth.currentUser?.uid === currentUid
      && getAuthorizedLocalEditorRole(tripId, currentUid);
    if (!sourcesMissingOffline.length) return;
    void readOfflineDayFiles(tripId, currentUid, sourcesMissingOffline.map(source => source.key)).then(files => {
      if (!scopeValid()) return;
      const rows: TransportAttachment[] = [];
      const links = new Set<string>();
      for (const source of sourcesMissingOffline) {
        const file = files.get(source.key);
        if (file && attachmentAvailability(file.dataUrl) === 'offline') {
          rows.push({ ...file, id: 'offline:' + source.key });
          if (source.link) links.add(source.link);
        }
      }
      setCachedTickets({ scope: cacheScope, rows, links });
    }).catch(() => { if (scopeValid()) setCachedTickets(undefined); });
    return () => { alive = false; };
  }, [mayReadCache, transport, currentUid, tripId, cacheScope, cloudRole, sourcesMissingOffline]);

  useEffect(() => {
    // Never reopen a previous document after an account, trip or ticket change.
    setZoomedIndex(null);
  }, [isOpen, showPrivateTicketUrl, tripId, currentUid, transport?.id]);

  // A stale local transport can still contain private PDF bytes or booking links.
  // Closing the card entry point alone is insufficient if access changes while open.
  if (!transport || !showPrivateTicketUrl) return null;

  const attachments = transport.attachments || [];
  const privateTicket = showPrivateTicketUrl ? transport.ticketUrl?.trim() : undefined;
  const legacyEmbedded = privateTicket && attachmentAvailability(privateTicket) === 'offline'
    && !attachments.some(item => item.dataUrl === privateTicket)
    ? { id: '__transport_ticket_preview__', name: privateTicket.startsWith('data:image/') ? 'Biglietto salvato' : 'Biglietto salvato.pdf', type: privateTicket.startsWith('data:image/') ? 'image' as const : 'pdf' as const, dataUrl: privateTicket, size: Math.floor((privateTicket.length - privateTicket.indexOf(',') - 1) * 0.75), createdAt: '' }
    : undefined;
  const cached = mayReadCache && cachedTickets?.scope === cacheScope ? cachedTickets : undefined;
  const rows = [...attachments, ...(legacyEmbedded ? [legacyEmbedded] : []), ...(cached?.rows ?? [])];
  const offlineFiles = rows.filter(item => attachmentAvailability(item.dataUrl) === 'offline');
  const providerLink = remoteAttachmentUrl(privateTicket);
  const localRows = rows.filter(item => attachmentAvailability(item.dataUrl) !== 'online');
  const links = Array.from(new Map([
    ...(providerLink ? [[providerLink, 'Biglietto sul sito del fornitore'] as const] : []),
    ...attachments.flatMap(item => {
      const url = remoteAttachmentUrl(item.dataUrl);
      return url && url !== providerLink ? [[url, item.name] as const] : [];
    }),
  ]));


  const handleFilesBatch = async (filesArray: File[]) => {
    if (isUploading || !isOpen || !showPrivateTicketUrl || !filesArray || filesArray.length === 0) return;

    setErrorMessage('');
    setIsUploading(true);
    setUploadProgressText(`Elaborazione di ${filesArray.length} ${filesArray.length === 1 ? 'file' : 'file'}...`);

    let edit: TicketAttachmentScope | undefined;
    try {
      edit = storageService.captureTicketAttachmentScope('trasporti');
      if (edit.tripId !== tripId) throw new Error('Sessione cambiata. Riapri la card.');
      const newAttachments: TransportAttachment[] = [...attachments];

      for (let i = 0; i < filesArray.length; i++) {
        setUploadProgressText(`Elaborazione file ${i + 1} di ${filesArray.length}...`);
        const file = filesArray[i];
        const processed = await processFileForAttachment(file);
        newAttachments.push(processed);
      }

      const updatedTransport = await storageService.updateTicketAttachments('trasporti',transport,newAttachments,edit);
      if (displayedKeyRef.current === displayedKey && edit.isCurrent()) onUpdateTransport(updatedTransport);
    } catch (err: unknown) {
      console.error('Errore durante il caricamento del file:', err);
      const msg = err instanceof Error ? err.message : 'Errore imprevisto durante il caricamento del file.';
      setErrorMessage(msg);
    } finally {
      edit?.dispose();
      setIsUploading(false);
      setUploadProgressText('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    await handleFilesBatch(Array.from(files));
  };

  const handleDeleteAttachment = async (attachmentId: string) => {
    if (isUploading || !isOpen || !showPrivateTicketUrl || !confirm('Vuoi eliminare questo biglietto / allegato?')) return;
    let edit: TicketAttachmentScope | undefined;
    try {
      edit = storageService.captureTicketAttachmentScope('trasporti');
      if (edit.tripId !== tripId) throw new Error('Sessione cambiata. Riapri la card.');
      const updatedTransport = await storageService.updateTicketAttachments('trasporti',transport,attachments.filter(att => att.id !== attachmentId),edit);
      if (displayedKeyRef.current === displayedKey && edit.isCurrent()) onUpdateTransport(updatedTransport);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Errore durante l’eliminazione del file.');
    } finally { edit?.dispose(); }
  };

  const handleOpenPdf = (dataUrl: string, fileName: string) => {
    if (!dataUrl || !openAttachmentInNewTab(dataUrl, fileName)) setErrorMessage('File non disponibile: il riferimento non contiene il PDF. Nessun documento è stato sostituito.');
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} title="Biglietti, Pass & QR Code" accentVariant="sky">
        <div className="space-y-4">
          {/* Header Sintetico con DropZone Button */}
          <div className="flex items-center justify-between gap-2 p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                {transport.carrier || `${transport.departureLocation} ➔ ${transport.arrivalLocation}`}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                <span data-testid="transport-offline-ticket-count">
                  {offlineFiles.length === 0
                    ? 'Nessun file salvato offline'
                    : offlineFiles.length === 1 ? '1 file salvato offline' : (offlineFiles.length + ' file salvati offline')}
                </span>
              </div>
            </div>

            <DropZone
              variant="button"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploading}
              uploadProgressText={uploadProgressText}
              title="+ Aggiungi File"
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold border-none shadow-sky-500/20"
            />
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelect}
              accept="image/*,application/pdf"
              multiple
              className="hidden"
            />
          </div>

          {showPrivateTicketUrl && onCopyBookingCode && transport.bookingCode?.trim() && (
            <div className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 dark:border-slate-700">
              <div className="min-w-0 text-xs"><span className="block text-slate-500 dark:text-slate-400">Codice prenotazione</span>
                <span className="break-all font-mono font-semibold">{transport.bookingCode.trim()}</span>
              </div>
              <button type="button" aria-label="Copia codice prenotazione" onClick={onCopyBookingCode}
                className="min-h-11 shrink-0 px-2 text-xs font-bold text-sky-800 dark:text-sky-200">
                {bookingCodeCopied ? 'Copiato!' : 'Copia'}
              </button>
            </div>
          )}

          {/* Banner Errore */}
          {errorMessage && (
            <div className="p-3 text-xs rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-between gap-2">
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => setErrorMessage('')}
                className="text-rose-600 hover:text-rose-800 text-sm font-bold"
              >
                ✕
              </button>
            </div>
          )}

          {links.length > 0 && (
            <section aria-label="Biglietti online" className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
              {links.map(([href, label]) => online
                ? <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="block font-bold underline">{label}</a>
                : <p key={href} className="font-bold">{label}</p>)}
              <p>{links.every(([href]) => cached?.links.has(href))
                ? 'Copia disponibile offline qui sotto. Il link originale apre il sito del fornitore.'
                : online ? 'Richiede Internet per i link senza copia salvata. Per averli offline, aggiungi il PDF scaricato.'
                : 'Richiede Internet: ora sei offline.'}</p>
            </section>
          )}

          {offlineFiles.length === 0 && links.length === 0 && (
            <p data-testid="transport-empty-tickets" className="text-xs font-semibold text-slate-600 dark:text-slate-300">Nessun biglietto disponibile. Aggiungi un PDF o un’immagine.</p>
          )}

          {/* Lista Biglietti / Allegati con Drag & Drop */}
          {localRows.length === 0 ? (
            <DropZone
              variant="hero"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploading}
              uploadProgressText={uploadProgressText}
              title="Trascina qui Carte d'Imbarco, Biglietti o QR Code"
              subtitle="Rilascia direttamente dal desktop oppure clicca per sfogliare la cartella (PDF o immagini)."
            />
          ) : (
            <div className="space-y-2">
              {localRows.map((att) => (
                <AttachmentListRow
                  key={att.id}
                  attachment={att}
                  onView={() => { const index = offlineFiles.findIndex(item => item === att); if (index >= 0) setZoomedIndex(index); }}
                  onOpenExternal={() => handleOpenPdf(att.dataUrl, att.name)}
                  onDelete={att === legacyEmbedded || cached?.rows.includes(att) ? undefined : () => handleDeleteAttachment(att.id)}
                />
              ))}
            </div>
          )}

          {/* Se ci sono già allegati, mostra DropZone compatta per aggiungerne altri */}
          {localRows.length > 0 && (
            <DropZone
              variant="compact"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploading}
              uploadProgressText={uploadProgressText}
              title="Aggiungi biglietto o QR code"
              subtitle="PDF o immagini"
            />
          )}

          {/* Footer del Modal */}
          <div className="pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs transition-colors cursor-pointer"
            >
              Chiudi
            </button>
          </div>
        </div>
      </Modal>

      {/* CAROSELLO SFOGLIABILE A SCHERMO INTERO CON SUPPORTO TOUCH SWIPE */}
      <LightboxCarousel
        isOpen={isOpen && zoomedIndex !== null}
        onClose={() => setZoomedIndex(null)}
        items={offlineFiles}
        initialIndex={zoomedIndex ?? 0}
        title={transport.carrier || 'Pass & QR Code'}
      />
    </>
  );
}
