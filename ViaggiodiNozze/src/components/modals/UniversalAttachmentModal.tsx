import { useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import type { TransportAttachment } from '../../types';
import Modal from '../common/Modal';
import LightboxCarousel from '../common/LightboxCarousel';
import DropZone from '../common/DropZone';
import { processFileForAttachment, openAttachmentInNewTab } from '../../utils/fileAttachment';
import AttachmentListRow from '../common/AttachmentListRow';
import { storageService, type TicketAttachmentEntity, type TicketAttachmentScope } from '../../storage/storageService';
import { getActiveTripId } from '../../storage/indexedDB';

interface UniversalAttachmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  attachments: TransportAttachment[];
  entity: TicketAttachmentEntity;
  onSave: (newAttachments: TransportAttachment[], edit: TicketAttachmentScope) => Promise<void>;
  canEdit?: boolean;
  allowCoverPhoto?: boolean;
}

export default function UniversalAttachmentModal({
  isOpen,
  onClose,
  title = "Pass / Biglietti",
  attachments,
  entity,
  onSave,
  canEdit = true,
  allowCoverPhoto = false
}: UniversalAttachmentModalProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const photoInput = useRef<HTMLInputElement>(null);
  const [zoomedIndex, setZoomedIndex] = useState<number | null>(null);
  const tripId = getActiveTripId();
  const startEdit = () => {
    if (!isOpen || !canEdit || getActiveTripId() !== tripId) throw new Error('Sessione o autorizzazione cambiata. Riapri la card.');
    const edit = storageService.captureTicketAttachmentScope(entity);
    if (edit.tripId !== tripId) { edit.dispose(); throw new Error('Sessione cambiata. Riapri la card.'); }
    return edit;
  };

  const handleFilesBatch = async (filesArray: File[]) => {
    if (!isOpen || !canEdit || isUploading || !filesArray || filesArray.length === 0) return;

    setErrorMessage('');
    setIsUploading(true);
    setUploadProgressText(`Elaborazione di ${filesArray.length} ${filesArray.length === 1 ? 'file' : 'file'}...`);

    let edit: TicketAttachmentScope | undefined;
    try {
      edit = startEdit();
      const newAttachments = [...attachments];
      for (let i = 0; i < filesArray.length; i++) {
        setUploadProgressText(`Elaborazione file ${i + 1} di ${filesArray.length}...`);
        const processed = await processFileForAttachment(filesArray[i]);
        newAttachments.push(processed);
      }
      await onSave(newAttachments,edit);
    } catch (err: any) {
      console.error('Errore:', err);
      setErrorMessage(err.message || 'Errore imprevisto durante il caricamento.');
    } finally {
      edit?.dispose();
      setIsUploading(false);
      setUploadProgressText('');
    }
  };

  const handleCover = async (file?: File) => {
    if (!file || !canEdit || !allowCoverPhoto || isUploading) return;
    setErrorMessage('');
    setIsUploading(true);
    setUploadProgressText('Preparazione copertina leggera…');
    let edit: TicketAttachmentScope | undefined;
    try {
      edit = startEdit();
      const photo = await processFileForAttachment(file, { stripExif: true, coverThumbnail: true });
      if (photo.type !== 'image' || !/^data:image\/(jpeg|png|webp);base64,/i.test(photo.dataUrl)) {
        throw new Error('Scegli una fotografia JPG, PNG o WebP.');
      }
      await onSave([...attachments, { ...photo, purpose: 'photo' }],edit);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Foto non salvata. Riprova.');
    } finally {
      edit?.dispose();
      setIsUploading(false);
      setUploadProgressText('');
    }
  };

  const handleDelete = async (id: string) => {
    if (!isOpen || !canEdit || isUploading || !confirm('Vuoi eliminare questo allegato?')) return;
    let edit: TicketAttachmentScope | undefined;
    try {
      edit = startEdit();
      await onSave(attachments.filter(a => a.id !== id),edit);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Errore durante l'eliminazione.");
    } finally { edit?.dispose(); }
  };

  const handleOpenPdf = (dataUrl: string, fileName: string) => {
    openAttachmentInNewTab(dataUrl, fileName);
  };

  const handleOpenAttachment = async (att: TransportAttachment, attIdx: number) => {
    setErrorMessage('');
    let effectiveDataUrl = att.dataUrl;

    if (!effectiveDataUrl && (att as any).isChunked) {
      setIsUploading(true);
      setUploadProgressText(`Ricomposizione di ${att.name}...`);
      let edit: TicketAttachmentScope | undefined;
      try {
        edit = startEdit();
        const { downloadAttachmentFromChunks } = await import('../../storage/attachmentChunkService');
        if (!edit.isCurrent()) throw new Error('Sessione cambiata. Riapri la card.');
        const reconstructed = await downloadAttachmentFromChunks(edit.tripId, att as any);
        if (reconstructed && reconstructed.dataUrl) {
          effectiveDataUrl = reconstructed.dataUrl;
          const nextAttachments = attachments.map(a => a.id === att.id ? { ...a, dataUrl: effectiveDataUrl } : a);
          await onSave(nextAttachments,edit);
          if (!edit.isCurrent()) throw new Error('Sessione cambiata. Riapri la card.');
        } else {
          setErrorMessage(`Impossibile scaricare "${att.name}": file protetto o sessione non autorizzata.`);
          return;
        }
      } catch (err: any) {
        setErrorMessage(err.message || `Errore durante il download di "${att.name}".`);
        return;
      } finally {
        edit?.dispose();
        setIsUploading(false);
        setUploadProgressText('');
      }
    }

    if (!effectiveDataUrl) {
      setErrorMessage(`Dati non disponibili per "${att.name}".`);
      return;
    }

    if (att.type === 'pdf') {
      handleOpenPdf(effectiveDataUrl, att.name);
    } else {
      setZoomedIndex(attIdx);
    }
  };

  const renderContent = () => {
    if (attachments.length === 0) {
      return (
        <DropZone
          variant="hero"
          onFilesSelected={handleFilesBatch}
          isUploading={isUploading}
          uploadProgressText={uploadProgressText}
          disabled={!canEdit}
          title="Trascina qui il tuo Voucher, Biglietto o QR Code"
          subtitle="Rilascia direttamente dal desktop o clicca per sfogliare (PDF o immagini)"
        />
      );
    }

    return (
      <div className="space-y-3">
        <div className="space-y-2">
          {attachments.map((att, attIdx) => (
            <AttachmentListRow
              key={att.id}
              attachment={att}
              onView={() => handleOpenAttachment(att, attIdx)}
              onOpenExternal={att.dataUrl ? () => handleOpenPdf(att.dataUrl, att.name) : undefined}
              onDelete={canEdit ? () => handleDelete(att.id) : undefined}
            />
          ))}
        </div>

        {canEdit && (
          <DropZone
            variant="compact"
            onFilesSelected={handleFilesBatch}
            isUploading={isUploading}
            uploadProgressText={uploadProgressText}
            title="Aggiungi voucher o QR code"
            subtitle="PDF o immagini"
          />
        )}
      </div>
    );
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} title={title} accentVariant="sky">
        {errorMessage && (
          <div className="p-3 mb-4 bg-rose-50 text-rose-700 rounded-xl text-sm border border-rose-200">
            {errorMessage}
          </div>
        )}

        {isUploading ? (
          <div className="flex flex-col items-center justify-center p-8 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700">
            <div className="w-12 h-12 border-4 border-slate-200 border-t-[#FF6B5F] rounded-full animate-spin mb-4"></div>
            <p className="font-bold text-[#172033] dark:text-white">Caricamento in corso...</p>
            <p className="text-sm text-slate-500 mt-1">{uploadProgressText}</p>
          </div>
        ) : (
          <>
            {allowCoverPhoto && canEdit && <div className="mb-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3">
              <button type="button" onClick={() => photoInput.current?.click()} className="flex items-center gap-2 min-h-11 text-sm font-bold text-teal-800 dark:text-teal-200">
                <ImagePlus size={19} aria-hidden="true" /> Aggiungi foto di copertina
              </button>
              <p className="text-xs text-slate-500">Foto della struttura, separata dai voucher. Verrà alleggerita automaticamente.</p>
              <input ref={photoInput} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; void handleCover(file); }} />
            </div>}
            {renderContent()}
          </>
        )}
      </Modal>

      {zoomedIndex !== null && attachments.length > 0 && (
        <LightboxCarousel
          isOpen={true}
          items={attachments}
          initialIndex={zoomedIndex}
          onClose={() => setZoomedIndex(null)}
          title={title}
        />
      )}
    </>
  );
}
