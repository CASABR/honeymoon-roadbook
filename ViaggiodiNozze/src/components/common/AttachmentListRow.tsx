import { Eye, ExternalLink, FileText, Trash2 } from 'lucide-react';
import type { TransportAttachment } from '../../types';
import { attachmentAvailability, formatFileSize } from '../../utils/fileAttachment';

interface AttachmentListRowProps {
  attachment: TransportAttachment;
  onView: () => void;
  onOpenExternal?: () => void;
  onDelete?: () => void;
  accentClassName?: string;
}

/**
 * Riga compatta e uniforme per file allegati (immagini, QR, PDF) nelle modali allegati.
 */
export default function AttachmentListRow({
  attachment,
  onView,
  onOpenExternal,
  onDelete,
  accentClassName = 'text-sky-700 bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60',
}: AttachmentListRowProps) {
  const availability = attachmentAvailability(attachment.dataUrl);
  const isPdf =
    attachment.type === 'pdf' ||
    attachment.name?.toLowerCase().endsWith('.pdf') ||
    attachment.dataUrl?.startsWith('data:application/pdf');

  return (
    <div className="flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl bg-white dark:bg-[#1E293B] border border-slate-200 dark:border-slate-700 shadow-2xs hover:border-slate-300 dark:hover:border-slate-600 transition-colors">
      <button
        type="button"
        onClick={availability === 'online' && onOpenExternal ? onOpenExternal : onView}
        disabled={availability === 'missing'}
        className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer group"
        title={isPdf && onOpenExternal ? `Apri ${attachment.name}` : `Visualizza ${attachment.name}`}
      >
        <div className="w-11 h-11 rounded-lg shrink-0 overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-center">
          {!isPdf && availability === 'offline' ? (
            <img
              src={attachment.dataUrl}
              alt={attachment.name}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-rose-50 dark:bg-rose-950/40 flex flex-col items-center justify-center text-rose-600 dark:text-rose-400">
              <FileText className="w-4 h-4" />
              <span className="text-[9px] font-mono font-bold uppercase leading-none mt-0.5">
                {isPdf ? 'PDF' : 'IMG'}
              </span>
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <p className="text-[13px] font-semibold text-slate-900 dark:text-white truncate leading-snug group-hover:text-slate-700 dark:group-hover:text-slate-200">
            {attachment.name}
          </p>
          <div className="flex items-center gap-1.5 mt-0.5">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
              {formatFileSize(attachment.size)}
            </span>
            {attachment.purpose === 'photo' && <span className="text-[10px] font-semibold text-teal-700 dark:text-teal-300">Foto</span>}
            <span className={`inline-flex items-center px-1.5 py-0.2 rounded-md text-[10px] font-medium ${availability === 'offline' ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'}`}>
              {availability === 'offline' ? 'Offline' : availability === 'online' ? 'Richiede Internet' : 'Non salvato qui'}
            </span>
          </div>
        </div>
      </button>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onView}
          disabled={availability !== 'offline'}
          className={`h-8 px-2.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${accentClassName}`}
          title="Visualizza a schermo intero"
          aria-label={`Visualizza ${attachment.name}`}
        >
          <Eye className="w-3.5 h-3.5" />
          <span className="hidden xs:inline sm:inline">Visualizza</span>
        </button>

        {onOpenExternal && availability !== 'missing' && (
          <button
            type="button"
            onClick={onOpenExternal}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors cursor-pointer"
            title="Apri in nuova scheda"
            aria-label={`Apri ${attachment.name}`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        )}

        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-rose-500 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
            title="Elimina allegato"
            aria-label={`Elimina ${attachment.name}`}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
