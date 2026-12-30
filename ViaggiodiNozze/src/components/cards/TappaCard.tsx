import CardAtmosphere from './CardAtmosphere';
import { isTaskTappa } from '../../utils/taskTappa';
import TimelineItemDetailModal from '../modals/TimelineItemDetailModal';
import { Handshake, ListChecks, ChevronRight, CheckCircle2, Circle } from 'lucide-react';
import type { Tappa } from '../../types';
import { useState, useEffect, useRef } from 'react';
import UniversalCopilotaModal from '../modals/UniversalCopilotaModal';
import { storageService } from '../../storage/storageService';
import { resolveEntityMapUrl, hasReliableGeoDestination, getMapsActionLabel } from '../../utils/mapsHelper';
import GoogleMapsIcon from '../icons/GoogleMapsIcon';
import { formatDateIT } from '../../utils/tripDates';
import OpeningHoursBadge from '../common/OpeningHoursBadge';
import { PHOTO_LIGHT_LABELS } from '../../utils/activityType';
import { processFileForAttachment } from '../../utils/fileAttachment';
import { useDeviceRole } from '../../utils/useDeviceRole';
import CardHeaderTimeBadge from './CardHeaderTimeBadge';
import { confirmCardTime } from '../../utils/cardTimeConfirmation';
import Modal from '../common/Modal';
import { getActiveTripId } from '../../storage/indexedDB';
import { auth } from '../../firebase';
import { TripPhotoShareActions } from '../common/ShareTripPhotoButton';

interface TappaCardProps {
  tappa: Tappa;
  onEdit: () => void;
  onDelete?: () => void;
  onDetail?: () => void;
  onDuplicate?: () => void;
  onUpdate?: (updated: Tappa) => void;
  variant?: 'compact' | 'full';
  sequenceInfo?: { inSequence: boolean; sequenceIndex: number; sequenceTotal: number };
}

export default function TappaCard({ tappa, onEdit, onDetail, onDuplicate, onUpdate, variant = 'full', sequenceInfo }: TappaCardProps) {
  const { canEdit, canSeePrivateInfo } = useDeviceRole();
  const isTask = isTaskTappa(tappa);
  const [isTaskDetailOpen, setIsTaskDetailOpen] = useState(false);
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const initialCopilot = (tappa as any).noteCopilota || (tappa as any).nota || (tappa as any).notes || '';
  const [copilotNotes, setCopilotNotes] = useState<string>(initialCopilot);
  const [quickTime, setQuickTime] = useState<{ displayed: Tappa; value: string; tripId: string; uid: string | undefined } | null>(null);
  const [timeError, setTimeError] = useState('');
  const [timeSaving, setTimeSaving] = useState(false);
  const timeSavingRef = useRef(false);
  const [isDraggingPhoto, setIsDraggingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const handlePhotoDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingPhoto(false);
    const file = e.dataTransfer.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const processed = await processFileForAttachment(file);
      const photoAtt: any = { ...processed, purpose: 'photo' };
      const currentAtts = (tappa.attachments || []).filter(a => a.type !== 'image');
      const updated = {
        ...tappa,
        attachments: [...currentAtts, photoAtt],
        updatedAt: Date.now()
      };
      await storageService.saveTappa(updated);
      if (typeof onUpdate === 'function') onUpdate(updated);
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'tappe', data: updated } }));
    } catch (err) {
      console.error('Errore caricamento foto tappa drag-and-drop:', err);
    }
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const processed = await processFileForAttachment(file);
      const photoAtt: any = { ...processed, purpose: 'photo' };
      const currentAtts = (tappa.attachments || []).filter(a => a.type !== 'image');
      const updated = {
        ...tappa,
        attachments: [...currentAtts, photoAtt],
        updatedAt: Date.now()
      };
      await storageService.saveTappa(updated);
      if (typeof onUpdate === 'function') onUpdate(updated);
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'tappe', data: updated } }));
    } catch (err) {
      console.error('Errore selezione foto tappa:', err);
    }
  };

  useEffect(() => {
    const nextNotes = (tappa as any).noteCopilota || (tappa as any).nota || (tappa as any).notes || '';
    setCopilotNotes(nextNotes);
  }, [tappa]);

  const hasCopilotNotes = Boolean(copilotNotes.trim());
  const orario = tappa.orario || (tappa as any).time;
  const isCompact = variant === 'compact';

  const hasSubcategory = Boolean(tappa.sottocategoria && tappa.sottocategoria.trim() && tappa.sottocategoria !== 'Tappa');
  const isConfirmed = Boolean(orario) && tappa.timeStatus === 'confermato';
  const isWalking = (tappa.sottocategoria || '').toLowerCase() === 'passeggiata' || Boolean(sequenceInfo?.inSequence);
  const travelMode = isWalking ? 'walking' : undefined;
  const mapTarget = isTask
    ? undefined
    : resolveEntityMapUrl({
        coordinate: tappa.coordinate,
        mapsUrl: tappa.mapsUrl,
        indirizzo: tappa.indirizzo,
        titolo: tappa.titolo,
        travelmode: travelMode,
      });

  const headerTimeSummary = orario
    ? `Ore ${orario}`
    : (!isCompact && tappa.data ? formatDateIT(tappa.data) : '');

  const closeQuickTime = () => {
    if (!timeSavingRef.current) setQuickTime(null);
  };
  const saveQuickTime = async (event: React.FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!canEdit || !quickTime || timeSavingRef.current) return;
    timeSavingRef.current = true;
    setTimeSaving(true);
    setTimeError('');
    try {
      if (quickTime.tripId !== getActiveTripId() || quickTime.uid !== auth.currentUser?.uid) {
        throw new Error('Sessione cambiata. Chiudi e riapri la card.');
      }
      const updated = await storageService.rescheduleTappaTime(quickTime.displayed, quickTime.value);
      setQuickTime(null);
      onUpdate?.(updated);
    } catch (error) {
      setTimeError(error instanceof Error ? error.message : 'Orario non salvato. Riprova.');
    } finally {
      timeSavingRef.current = false;
      setTimeSaving(false);
    }
  };

  return (
    <>
    <div
      onClick={isTask ? () => setIsTaskDetailOpen(true) : (canEdit ? onEdit : onDetail)}
      data-task-card={isTask ? tappa.id : undefined}
      className="hounigo-ds-card hounigo-ds-cat-tappa cursor-pointer"
    >
      {/* 1. HEADER: TARGA CATEGORIA ROSA E CARTELLINO ORARIO CONFERMATO/INDICATIVO */}
      <div className="hounigo-ds-card-header hounigo-ds-header-tappa">
        <div className="hounigo-ds-header-top">
          <div className="hounigo-ds-header-cat">
            <span aria-hidden="true" className="text-xs">{isTask ? <ListChecks size={15} /> : '📍'}</span>
            <span>{isTask ? 'Task' : 'Tappa'}</span>
            {hasSubcategory && !isTask && (
              <>
                <span className="opacity-45">·</span>
                <span className="font-bold tracking-wide break-words">
                  {tappa.sottocategoria}
                </span>
            {sequenceInfo?.inSequence && (
              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-800 shrink-0 ml-1">
                Tappa {sequenceInfo.sequenceIndex}/{sequenceInfo.sequenceTotal}
              </span>
            )}
              </>
            )}
          </div>

          <CardHeaderTimeBadge
            onQuickEdit={canEdit && orario && !isConfirmed ? () => {
              setTimeError('');
              setQuickTime({ displayed: tappa, value: orario, tripId: getActiveTripId(), uid: auth.currentUser?.uid });
            } : undefined}
              onToggleStatus={canEdit && Boolean(orario) ? async target => {
                const updated = await confirmCardTime(tappa, () => storageService.getTappe(), item => storageService.saveTappa(item), item => (item.orario || item.time || ''), item => [item.orario,item.time].join('|'), target);
                onUpdate?.(updated);
                window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'tappe', data: updated } }));
              } : undefined}
            label={headerTimeSummary}
            status={orario ? (isConfirmed ? 'confermato' : 'indicativo') : undefined}
            title={orario ? (isConfirmed ? 'Orario confermato' : 'Orario indicativo') : undefined}
          />
        </div>
      </div>

      {/* 2. BODY: TITOLO, TRACCIATO LUOGO ED EVENTUALI ORARI/NOTE */}
      <div className="hounigo-ds-card-body">
          {!isTask && tappa.sottocategoria !== 'Spot fotografico' && tappa.sottocategoria !== 'Sosta fotografica' && <CardAtmosphere kind="explore" attachments={canSeePrivateInfo ? tappa.attachments : undefined} />}
        {isTask ? (
          <button type="button" className="hounigo-task-open" aria-label={`Apri task: ${tappa.titolo.replace(/^Task:\s*/i, '')}`} onClick={e => { e.stopPropagation(); setIsTaskDetailOpen(true); }}>
            {tappa.completed ? <CheckCircle2 className="hounigo-task-state is-done" size={21} aria-hidden="true" /> : <Circle className="hounigo-task-state" size={21} aria-hidden="true" />}
            <span className="min-w-0 flex-1">
              <span className="block font-extrabold text-slate-900 dark:text-white break-words">{tappa.titolo.replace(/^Task:\s*/i, '')}</span>
              <span className={`block text-[11px] font-semibold mt-0.5 ${tappa.completed ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}>{tappa.completed ? 'Completato' : 'Da fare'} · Dettagli</span>
            </span>
            <ChevronRight size={18} className="shrink-0 text-slate-400" aria-hidden="true" />
          </button>
        ) : <h3 className="font-extrabold text-base sm:text-[17px] leading-snug tracking-tight text-slate-900 dark:text-white break-words">{tappa.titolo}</h3>}

        {tappa.indirizzo && (
          <div className="hounigo-ds-route-track">
            <div className="hounigo-ds-route-stop hounigo-ds-route-stop-end">
              <span className="hounigo-ds-route-kicker">Luogo</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 break-words">
                {tappa.indirizzo}
              </span>
            </div>
          </div>
        )}

        {tappa.openingHours && tappa.openingHours.verifiedAt && tappa.openingHours.status !== 'unverified' && (
          <OpeningHoursBadge info={tappa.openingHours} date={tappa.data || tappa.date} time={orario} />
        )}

        {tappa.bookingCode && (
          <div className="hounigo-ds-spec-grid">
            <div className="hounigo-ds-spec-cell">
              <span className="hounigo-ds-spec-label">Codice ingresso</span>
              <span className="hounigo-ds-spec-value font-mono">{tappa.bookingCode}</span>
            </div>
          </div>
        )}

        {/* Spot fotografico: anteprima foto e finestra di luce con supporto drag-and-drop */}
        {(tappa.sottocategoria === 'Spot fotografico' || tappa.sottocategoria === 'Sosta fotografica') && (
          <div className="space-y-2 mt-2.5">
            {(() => {
              const photoImage = tappa.attachments?.find(a => a.type === 'image');
              return (
                <div
                  onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setIsDraggingPhoto(true); }}
                  onDragLeave={(e) => { e.preventDefault(); e.stopPropagation(); setIsDraggingPhoto(false); }}
                  onDrop={handlePhotoDrop}
                  onClick={(e) => { e.stopPropagation(); photoInputRef.current?.click(); }}
                  className={`relative rounded-xl overflow-hidden cursor-pointer transition ${
                    photoImage
                      ? 'h-32 sm:h-36 border border-slate-200 dark:border-slate-800'
                      : `p-3 border border-dashed text-center flex items-center justify-center gap-2 ${
                          isDraggingPhoto
                            ? 'border-[#FF6B5F] bg-rose-50/60 dark:bg-rose-950/40 text-[#FF6B5F]'
                            : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100 text-slate-500 dark:text-slate-400'
                        }`
                  }`}
                  title="Trascina una foto o tocca per caricarla"
                >
                  {photoImage ? (
                    <>
                      <img
                        src={photoImage.dataUrl}
                        alt={tappa.titolo}
                        className="h-full w-full object-cover"
                      />
                      {isDraggingPhoto && (
                        <div className="absolute inset-0 bg-[#172033]/70 flex items-center justify-center text-white text-xs font-bold">
                          Rilascia per sostituire la foto
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="text-base">📸</span>
                      <span className="text-xs font-semibold">
                        {isDraggingPhoto ? 'Rilascia la foto qui' : 'Trascina una foto o tocca per caricare'}
                      </span>
                    </>
                  )}
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handlePhotoSelect}
                  />
                </div>
              );
            })()}
            {canEdit && <TripPhotoShareActions attachments={tappa.attachments} source={{type:'tappa',id:String(tappa.id),title:tappa.titolo,date:tappa.date || tappa.data || tappa.dayId?.replace(/^day_/, '')}} />}
            {tappa.lightWindow && tappa.lightWindow !== 'qualsiasi' && (
              <div className="hounigo-ds-spec-grid">
                <div className="hounigo-ds-spec-cell">
                  <span className="hounigo-ds-spec-label">Finestra luce</span>
                  <span className="hounigo-ds-spec-value font-bold text-[#FF6B5F]">
                    {PHOTO_LIGHT_LABELS[tappa.lightWindow] || tappa.lightWindow}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {hasCopilotNotes && tappa.mostraNoteInCard && (
          <p className="hounigo-ds-note line-clamp-2">
            {copilotNotes.trim()}
          </p>
        )}
      </div>

      {/* 3. FOOTER: TAGLIANDO AZIONI EFFETTIVAMENTE DISPONIBILI */}
      <div className="hounigo-ds-card-footer">
        <div className="hounigo-ds-actions-group">
          {canEdit && !orario && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onEdit(); }}
              className="hounigo-ds-action-btn"
              title="Inserisci orario per questa tappa"
              aria-label="Inserisci orario"
            >
              <span aria-hidden="true">+ ⏰</span>
              <span className="hounigo-ds-btn-text">Orario</span>
            </button>
          )}

          {hasCopilotNotes && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsCopilotOpen(true); }}
              className={`hounigo-ds-action-btn ${hasCopilotNotes ? 'hounigo-ds-action-btn-active-green' : ''}`}
              title="Note per il Copilota"
              aria-label="Note Copilota"
            >
              <span className="relative inline-flex items-center">
                <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-500 ring-1.5 ring-white dark:ring-slate-900" />
              </span>
              <span className="hounigo-ds-btn-text">Copilota</span>
            </button>
          )}

          {onDuplicate && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onDuplicate(); }}
              className="hounigo-ds-action-btn hounigo-ds-duplicate-icon hidden md:inline-flex"
              title="Duplica questa tappa"
              aria-label="Duplica questa tappa"
            >
              <span aria-hidden="true">📄</span>
              
            </button>
          )}
          {mapTarget && (
            <a
              href={mapTarget}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="hounigo-ds-action-btn"
              title={
                isWalking
                  ? "Apri indicazioni a piedi su Google Maps"
                  : hasReliableGeoDestination(tappa)
                  ? "Avvia navigazione verso la destinazione"
                  : "Cerca il luogo per nome su Google Maps"
              }
              aria-label={isWalking ? "Apri percorso a piedi su Google Maps" : "Apri su Google Maps"}
            >
              {isWalking ? (
                <span className="text-xs" aria-hidden="true">🚶</span>
              ) : (
                <GoogleMapsIcon className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hounigo-ds-btn-text">
                {isWalking ? 'A piedi' : getMapsActionLabel(hasReliableGeoDestination(tappa))}
              </span>
              <span className="hounigo-ds-btn-arrow text-[10px] opacity-70">↗</span>
            </a>
          )}
        </div>
      </div>

      {isTask && <div onClick={e => e.stopPropagation()}>
        <TimelineItemDetailModal isOpen={isTaskDetailOpen} onClose={() => setIsTaskDetailOpen(false)}
          item={{ id: tappa.id, type: 'tappa', title: tappa.titolo, time: orario || '', location: '', categoryOrType: 'Task', completed: tappa.completed, originalData: tappa }}
          onEdit={() => { setIsTaskDetailOpen(false); if (canEdit) onEdit(); }}
          onDuplicate={canEdit && onDuplicate ? () => { setIsTaskDetailOpen(false); onDuplicate(); } : undefined} />
      </div>}
      <UniversalCopilotaModal
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        title={tappa.titolo || 'Dettaglio'}
        noteCopilota={copilotNotes}
        mostraNoteInCard={tappa.mostraNoteInCard}
        canEdit={canEdit}
        onSave={async (notes, showOnCard) => {
          try {
            const clean = notes.trim();
            setCopilotNotes(clean);
            const updated = {
              ...tappa,
              noteCopilota: clean,
              mostraNoteInCard: Boolean(showOnCard),
              updatedAt: Date.now()
            } as any;
            await storageService.saveTappa(updated);
            if (typeof onUpdate === 'function') onUpdate(updated);
            window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'tappe', data: updated } }));
            setIsCopilotOpen(false);
          } catch (e) { console.error(e); }
        }}
      />
    </div>
    <Modal isOpen={canEdit && Boolean(quickTime)} onClose={closeQuickTime} title="Cambia orario" accentVariant="rose" dismissOnBackdrop={false}>
      {quickTime && (
        <form className="space-y-4 pb-2" onSubmit={saveQuickTime}>
          <div>
            <p className="font-semibold">{quickTime.displayed.titolo}</p>
            <p className="text-sm text-slate-600 dark:text-slate-400">Cambia solo l’orario previsto. Il giorno resta lo stesso.</p>
          </div>
          <label className="block text-sm font-medium">
            Orario previsto
            <input type="time" required value={quickTime.value} disabled={timeSaving}
              onChange={event => setQuickTime({ ...quickTime, value: event.target.value })}
              className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-3 text-base dark:border-slate-600" />
          </label>
          {timeError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{timeError}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={timeSaving} onClick={closeQuickTime} className="min-h-11 px-4 text-sm font-semibold">Annulla</button>
            <button type="submit" disabled={timeSaving || !quickTime.value || quickTime.value === (quickTime.displayed.orario || quickTime.displayed.time)}
              className="min-h-11 rounded-xl bg-rose-700 px-4 font-semibold text-white disabled:opacity-50">
              {timeSaving ? 'Salvataggio…' : 'Salva orario'}
            </button>
          </div>
        </form>
      )}
    </Modal>
    </>
  );
}
