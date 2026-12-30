import React, { useState, useRef, useEffect } from 'react';
import type { Attivita, TransportAttachment } from '../../types';
import Modal from '../common/Modal';
import LocalQrCode from '../common/LocalQrCode';
import LightboxCarousel from '../common/LightboxCarousel';
import QRCodeModal from './QRCodeModal';
import DropZone from '../common/DropZone';
import AttachmentListRow from '../common/AttachmentListRow';
import { processFileForAttachment, openAttachmentInNewTab, attachmentAvailability } from '../../utils/fileAttachment';
import { storageService, type TicketAttachmentScope } from '../../storage/storageService';
import { getActiveTripId } from '../../storage/indexedDB';
import { auth } from '../../firebase';

interface AttivitaTicketsModalProps {
  isOpen: boolean;
  onClose: () => void;
  activity: Attivita | null;
  readOnly?: boolean;
  onUpdateActivity?: (updated: Attivita) => void;
  draft?: {
    fields: React.ReactNode;
    isUploading: boolean;
    error?: string;
    storageWarning?: string;
    onAddFiles: (files: File[]) => Promise<void>;
    onRemoveFile: (id: string) => void;
  };
}

export default function AttivitaTicketsModal({
  isOpen,
  onClose,
  activity,
  readOnly = false,
  onUpdateActivity,
  draft
}: AttivitaTicketsModalProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [zoomedIndex, setZoomedIndex] = useState<number | null>(null);
  const [isQRModalOpen, setIsQRModalOpen] = useState(false);
  const [isQRDragOver, setIsQRDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const tripId = getActiveTripId();
  const displayedKey = JSON.stringify([tripId,auth?.currentUser?.uid,activity?.id,isOpen,readOnly,Boolean(draft)]);
  const displayedKeyRef = useRef(displayedKey);
  displayedKeyRef.current = displayedKey;
  useEffect(() => { displayedKeyRef.current = displayedKey; return () => { displayedKeyRef.current = ''; }; }, [displayedKey]);
  if (!activity) return null;

  const attachments = activity.attachments || [];
  const uploading = draft?.isUploading ?? isUploading;
  const offlineCount = attachments.filter(item => attachmentAvailability(item.dataUrl) === 'offline').length;

  const handleFilesBatch = async (filesArray: File[]) => {
    if (!isOpen || readOnly || uploading || !filesArray || filesArray.length === 0) return;
    if (draft) return draft.onAddFiles(filesArray);

    setErrorMessage('');
    setIsUploading(true);
    setUploadProgressText(`Elaborazione di ${filesArray.length} ${filesArray.length === 1 ? 'file' : 'file'}...`);

    let edit: TicketAttachmentScope | undefined;
    try {
      edit = storageService.captureTicketAttachmentScope('attivita');
      if (edit.tripId !== tripId) throw new Error('Sessione cambiata. Riapri la card.');
      const newAttachments: TransportAttachment[] = [...attachments];

      for (let i = 0; i < filesArray.length; i++) {
        setUploadProgressText(`Elaborazione file ${i + 1} di ${filesArray.length}...`);
        const file = filesArray[i];
        const processed = await processFileForAttachment(file);
        newAttachments.push(processed);
      }

      const updatedActivity = await storageService.updateTicketAttachments('attivita',activity,newAttachments,edit);
      if (displayedKeyRef.current === displayedKey && edit.isCurrent()) onUpdateActivity?.(updatedActivity);
    } catch (err: unknown) {
      console.error('Errore durante il caricamento del file per attività:', err);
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
    if (!isOpen || readOnly || uploading) return;
    if (draft) return draft.onRemoveFile(attachmentId);
    if (!confirm('Vuoi eliminare questo biglietto / allegato?')) return;
    let edit: TicketAttachmentScope | undefined;
    try {
      edit = storageService.captureTicketAttachmentScope('attivita');
      if (edit.tripId !== tripId) throw new Error('Sessione cambiata. Riapri la card.');
      const updatedActivity = await storageService.updateTicketAttachments('attivita',activity,attachments.filter(att => att.id !== attachmentId),edit);
      if (displayedKeyRef.current === displayedKey && edit.isCurrent()) onUpdateActivity?.(updatedActivity);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Errore durante l’eliminazione.');
    } finally { edit?.dispose(); }
  };

  const handleOpenPdf = (dataUrl: string, fileName: string) => {
    openAttachmentInNewTab(dataUrl, fileName);
  };

  return (
    <>
      <Modal isOpen={isOpen}
        onClose={() => { if (!draft?.isUploading) onClose(); }}
        dismissOnBackdrop={!draft?.isUploading}
        title={draft ? 'Biglietti e QR' : 'Biglietti, Pass & QR Code'} accentVariant="amber"
        footer={draft && <div className="flex justify-end"><button type="button" disabled={uploading}
          onClick={onClose} className="min-h-11 rounded-xl bg-slate-900 px-4 font-bold text-white disabled:opacity-50">Fatto</button></div>}
      >
        <div className="space-y-4">
          {/* Header Sintetico con DropZone Button */}
          <div className="flex items-center justify-between gap-2 p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                {activity.title}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                {offlineCount === 0
                  ? 'Nessun file salvato offline'
                  : offlineCount === 1 ? '1 file salvato offline' : (offlineCount + ' file salvati offline')}
              </div>
            </div>

            {draft && <label className="relative inline-flex min-h-11 shrink-0 items-center rounded-xl bg-amber-100 px-3 text-xs font-bold text-amber-950 focus-within:ring-2 focus-within:ring-amber-600">
              <span>{uploading ? 'Caricamento…' : 'Allega file'}</span>
              <input ref={fileInputRef} type="file" aria-label="Allega file" accept="image/*,application/pdf"
                multiple disabled={uploading} className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                onChange={async event => { const input = event.currentTarget; await handleFileSelect(event); input.value = ''; }} />
            </label>}
            {!readOnly && !draft && <DropZone
              variant="button"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploading}
              uploadProgressText={uploadProgressText}
              title="+ Aggiungi File"
              className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold border-none shadow-amber-500/20"
            />}
            {!readOnly && !draft && <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelect}
              accept="image/*,application/pdf"
              multiple
              className="hidden"
            />}
          </div>

          {draft?.storageWarning && <p className="text-xs text-amber-800 dark:text-amber-300">{draft.storageWarning}</p>}
          {draft?.error && <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{draft.error}</p>}

          {/* QR Code Generato da Testo/Codice con supporto Drop diretto */}
          {activity.qrCode && (
            <div 
              onDragOver={readOnly ? undefined : (e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsQRDragOver(true);
              }}
              onDragLeave={readOnly ? undefined : (e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsQRDragOver(false);
              }}
              onDrop={readOnly ? undefined : (e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsQRDragOver(false);
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  handleFilesBatch(Array.from(e.dataTransfer.files));
                }
              }}
              className={`p-3.5 rounded-2xl transition-all flex items-center justify-between gap-3 ${
                isQRDragOver
                  ? 'bg-amber-100 dark:bg-amber-950/60 border-2 border-dashed border-amber-500 scale-[1.02] shadow-lg ring-2 ring-amber-400/50'
                  : 'bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/40'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 bg-white rounded-xl border border-amber-200 p-1 flex items-center justify-center shrink-0">
                  <LocalQrCode code={activity.qrCode} size={120} className="h-full w-full object-contain" />
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] uppercase font-bold text-amber-800 dark:text-amber-400 tracking-wider block">
                    {isQRDragOver ? '📥 Rilascia il file qui!' : 'QR Code Digitale'}
                  </span>
                  <p className="text-xs font-mono font-bold text-slate-900 dark:text-white truncate">
                    {activity.qrCode}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 hidden sm:block">
                    {isQRDragOver ? 'Carica subito il biglietto' : readOnly ? 'Tocca Ingrandisci' : 'Trascina qui il file o clicca Ingrandisci'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsQRModalOpen(true)}
                className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold rounded-xl shadow-xs transition-colors shrink-0 cursor-pointer"
              >
                Ingrandisci 🔍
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

          {/* Lista Biglietti / Allegati con supporto Drag & Drop */}
          {!readOnly && !draft && attachments.length === 0 && !activity.qrCode ? (
            <DropZone
              variant="hero"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploading}
              uploadProgressText={uploadProgressText}
              title="Trascina qui il tuo Biglietto, Pass o QR Code"
              subtitle="Rilascia direttamente dal desktop oppure clicca per sfogliare la cartella (PDF o immagini)."
            />
          ) : (
            <div className="space-y-2">
              {attachments.map((att, attIdx) => (
                <AttachmentListRow
                  key={att.id}
                  attachment={att}
                  onView={() => setZoomedIndex(attIdx)}
                  onOpenExternal={() => handleOpenPdf(att.dataUrl, att.name)}
                  onDelete={readOnly ? undefined : () => handleDeleteAttachment(att.id)}
                  accentClassName="text-amber-700 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-300"
                />
              ))}
            </div>
          )}

          {draft?.fields}

          {/* Se ci sono già allegati, mostra DropZone compatta per aggiungerne altri */}
          {!readOnly && !draft && attachments.length > 0 && (
            <DropZone
              variant="compact"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploading}
              uploadProgressText={uploadProgressText}
              title="Aggiungi biglietto o QR code"
              subtitle="PDF o immagini"
            />
          )}
        </div>
      </Modal>

      {/* Lightbox / Ingrandimento immagini e PDF sfogliabili */}
      <LightboxCarousel
        isOpen={zoomedIndex !== null}
        onClose={() => setZoomedIndex(null)}
        items={attachments}
        initialIndex={zoomedIndex || 0}
        title={activity.title || 'Pass & QR Code'}
      />

      {/* Modal QR Code Ingrandito con supporto Drag & Drop */}
      {activity.qrCode && (
        <QRCodeModal
          isOpen={isQRModalOpen}
          onClose={() => setIsQRModalOpen(false)}
          code={activity.qrCode}
          title={activity.title}
          onFilesSelected={readOnly ? undefined : handleFilesBatch}
          isUploading={uploading}
        />
      )}
    </>
  );
}
