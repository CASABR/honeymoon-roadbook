import React, { useRef, useState } from 'react';
import type { TransportAttachment } from '../../types';
import { IMAGE_OR_PDF_FILE_ACCEPT, processFileForAttachment, attachmentAvailability, remoteAttachmentUrl } from '../../utils/fileAttachment';

interface AttachmentUploaderProps {
  attachments: TransportAttachment[];
  onChange: (attachments: TransportAttachment[]) => void;
  maxSizeMB?: number;
  onBusyChange?: (busy: boolean) => void;
}

export default function AttachmentUploader({ attachments = [], onChange, maxSizeMB = 10, onBusyChange }: AttachmentUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragCounterRef = useRef(0);
  const processing = useRef(false);

  const processFiles = async (files: File[]) => {
    if (!files.length || processing.current) return;
    processing.current = true;
    setError(null);
    setIsUploading(true);
    onBusyChange?.(true);
    const addedAttachments: TransportAttachment[] = [];
    const errors: string[] = [];
    try {
      for (const file of files) {
        if (file.size > maxSizeMB * 1024 * 1024) {
          errors.push(`"${file.name}" supera il limite di ${maxSizeMB}MB.`);
          continue;
        }
        try {
          addedAttachments.push(await processFileForAttachment(file));
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : 'File non leggibile.'}`);
        }
      }
      if (addedAttachments.length) onChange([...attachments, ...addedAttachments]);
      if (errors.length) setError(errors.slice(0,2).join(' '));
    } finally {
      processing.current = false;
      setIsUploading(false);
      onBusyChange?.(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (!files.length) return;
    await processFiles(files);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragOver(true);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragOver(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragOver(false);

    if (processing.current) return;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processFiles(Array.from(e.dataTransfer.files));
    }
  };

  const handleRemove = (id: string) => {
    if (!processing.current) onChange(attachments.filter(a => a.id !== id));
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  return (
    <div className="space-y-3">
      {/* Zona di Drop / Pulsante con supporto Drag & Drop desktop */}
      <div 
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={() => { if (!processing.current) fileInputRef.current?.click(); }}
        className={`w-full border-2 border-dashed rounded-2xl transition-all p-5 flex flex-col items-center justify-center cursor-pointer text-center group select-none ${
          isDragOver
            ? 'border-indigo-500 bg-indigo-50/80 scale-[1.02] shadow-lg ring-2 ring-indigo-400/50'
            : 'border-slate-300 rounded-xl bg-slate-50 hover:bg-slate-100 hover:border-indigo-400'
        }`}
      >
        <span className="text-2xl mb-1 group-hover:scale-110 transition-transform">
          {isDragOver ? '📥' : '📤'}
        </span>
        <p className="text-xs font-bold text-slate-700">
          {isDragOver ? 'Rilascia il file qui!' : 'Trascina qui il file o clicca per caricare'}
        </p>
        <p className="text-[10px] text-slate-400 mt-0.5">
          Foto (anche HEIC/HEIF) o PDF (max {maxSizeMB} MB) • Offline
        </p>
        
        {isUploading && (
          <div className="mt-2 text-[10px] text-indigo-600 font-bold animate-pulse">
            Salvataggio in corso...
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="p-2 rounded-lg bg-rose-50 text-rose-700 text-[11px] font-medium border border-rose-200">
          ⚠️ {error}
        </div>
      )}

      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept={IMAGE_OR_PDF_FILE_ACCEPT}
        multiple disabled={isUploading}
        className="hidden"
      />

      {/* Lista Allegati */}
      {attachments.length > 0 && (
        <div className="space-y-2">
          {attachments.map((att) => (
            <div key={att.id} className="flex items-center justify-between p-2 rounded-xl bg-white border border-slate-200 shadow-xs">
              <div className="flex items-center gap-3 overflow-hidden">
                {/* Anteprima */}
                {att.type === 'image' && attachmentAvailability(att.dataUrl) === 'offline' ? (
                  <img src={att.dataUrl} alt={att.name} className="w-10 h-10 object-cover rounded-lg bg-slate-100 shrink-0 border border-slate-200/60" />
                ) : (
                  <div className="w-10 h-10 flex items-center justify-center bg-rose-50 text-rose-500 rounded-lg shrink-0 border border-rose-100">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"></path></svg>
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 truncate">{att.name}</p>
                  <p className="text-[10px] text-slate-400 uppercase tracking-wider">{att.type} • {formatSize(att.size)}{attachmentAvailability(att.dataUrl) === 'missing' ? ' · Non salvato qui' : ''}</p>
                </div>
              </div>
              
              <div className="flex items-center gap-1 shrink-0 ml-2">
                {attachmentAvailability(att.dataUrl) !== 'missing' && <a
                  href={remoteAttachmentUrl(att.dataUrl) || att.dataUrl}
                  download={att.name} target="_blank" rel="noopener noreferrer"
                  className="w-8 h-8 flex items-center justify-center rounded-full text-indigo-600 hover:bg-indigo-50 transition-colors"
                  title="Scarica"
                >
                  ↓
                </a>}
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); handleRemove(att.id); }} disabled={isUploading}
                  className="w-8 h-8 flex items-center justify-center rounded-full text-rose-500 hover:bg-rose-50 transition-colors"
                  title="Elimina"
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
