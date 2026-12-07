import { Camera, CalendarDays, MapPin, MessageSquare } from 'lucide-react';
import { isTaskTappa, getTaskLink } from '../../utils/taskTappa';
import React, { useState, useEffect, useId, useRef } from 'react';
import { usePresence } from '../../hooks/usePresence';
import { getCoordinatesFromAddress, extractMapsUrlFromText } from '../../utils/mapsHelper';
import { storageService } from '../../storage/storageService';
import { isPasseggiataActivity } from '../../utils/activityType';
import DestinationSearchModal from '../modals/DestinationSearchModal';
import DropZone from '../common/DropZone';
import { processFileForAttachment } from '../../utils/fileAttachment';
import { PHOTO_LIGHT_LABELS } from '../../utils/activityType';
import type { TransportAttachment, FasciaLuceFotografica } from '../../types';
import type { Tappa, Attivita, Coordinate, OpeningHoursInfo, TimeStatus } from '../../types';
import PlaceAutocompleteInput from '../common/PlaceAutocompleteInput';
import type { PlaceSuggestion } from '../../services/photonService';
import TimePickerInput from '../common/TimePickerInput';
import FormActionButtons from './FormActionButtons';
import CardBackSection from './CardBackSection';
import { useLiveFormSubmission, type LiveAfterSave } from '../../hooks/useLiveFormSubmission';
import OpeningHoursFields from '../common/OpeningHoursFields';

interface TappaFormProps {
  initialData?: Tappa | null;
  liveCardType?: 'tappa' | 'attivita';
  defaultDate?: string;
  defaultTime?: string;
  onSave: (data: Omit<Tappa, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: LiveAfterSave) => void | Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}

export const SOTTOCATEGORIE_TAPPA: { value: string; label: string; icon: string }[] = [
  { value: 'Task', label: 'Task', icon: '\u2611' },
  { value: 'Tappa', label: '📍 Tappa', icon: '📍' },
  { value: 'Sosta panoramica', label: '⛰️ Sosta panoramica', icon: '⛰️' },
  { value: 'Spot fotografico', label: '📸 Spot fotografico', icon: '📸' },
  { value: 'Sosta tecnica', label: '☕ Sosta tecnica / Pausa', icon: '☕' }
];

const savedTappaNotes = (tappa: Tappa) => isTaskTappa(tappa)
  ? tappa.noteCopilota || ''
  : [...new Set([tappa.noteCopilota, tappa.nota, tappa.notes].filter(Boolean))].join('\n\n');

export default function TappaForm({ liveCardType = 'tappa', initialData, defaultDate, defaultTime, onSave, onCancel, onDelete }: TappaFormProps) {
  const { isLockedByOther, lockedBy } = usePresence(initialData?.id);
  const spotLightId = useId();
  const spotSubjectId = useId();

  const [data, setData] = useState(() => initialData?.data || (initialData as any)?.date || defaultDate || new Date().toISOString().split('T')[0]);
  const [sottocategoria, setSottocategoria] = useState(() => initialData?.sottocategoria || 'Tappa');
  const isTask = isTaskTappa({ sottocategoria });
  const [taskLink, setTaskLink] = useState(initialData?.link || '');
  const [taskNotes, setTaskNotes] = useState(initialData?.nota || initialData?.notes || '');
  const [completed, setCompleted] = useState(Boolean(initialData?.completed));
  const [attachments, setAttachments] = useState<TransportAttachment[]>(() => initialData?.attachments || []);
  const [lightWindow, setLightWindow] = useState<FasciaLuceFotografica>(() => (initialData as any)?.lightWindow || 'qualsiasi');
  const [photoSubject, setPhotoSubject] = useState(() => (initialData as any)?.photoSubject || '');
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [passeggiataId, setPasseggiataId] = useState<string | undefined>(() => initialData?.passeggiataId);
  const [availablePasseggiate, setAvailablePasseggiate] = useState<Attivita[]>([]);
  const [titolo, setTitolo] = useState(initialData?.titolo || '');
  const [orario, setOrario] = useState(initialData?.orario || initialData?.time || defaultTime || '');
  const [timeStatus, setTimeStatus] = useState<TimeStatus>(initialData?.timeStatus || 'indicativo');
  const [indirizzo, setIndirizzo] = useState(initialData?.indirizzo || '');
  const [mapsUrl, setMapsUrl] = useState(initialData?.mapsUrl || '');
  const [coordinate, setCoordinate] = useState<Coordinate | undefined>(() => initialData?.coordinate);
  const [noteCopilota, setNoteCopilota] = useState(() => initialData ? savedTappaNotes(initialData) : '');
  const [openingHours, setOpeningHours] = useState<OpeningHoursInfo | undefined>(() => initialData?.openingHours);
  const [error, setError] = useState('');
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);

  useEffect(() => {
    storageService.getActivities().then(activities => {
      const list = activities.filter(a => {
        const matchesDate = a.date === data || a.dayId === `day_${data}`;
        return matchesDate && isPasseggiataActivity(a);
      });
      setAvailablePasseggiate(list);
    }).catch(() => {});
  }, [data]);

  const initializedIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const currentId = initialData?.id || '__new__';
    if (initializedIdRef.current === currentId) {
      return;
    }
    initializedIdRef.current = currentId;

    if (initialData) {
      setData(initialData.data || (initialData as any)?.date || defaultDate || new Date().toISOString().split('T')[0]);
      setSottocategoria(initialData.sottocategoria || 'Tappa');
      setPasseggiataId(initialData.passeggiataId);
      setTaskLink(initialData.link || '');
      setTaskNotes(initialData.nota || initialData.notes || '');
      setCompleted(Boolean(initialData.completed));
      setTitolo(initialData.titolo || '');
      setOrario(initialData.orario || (initialData as any).time || '');
      setTimeStatus(initialData.timeStatus || 'indicativo');
      setIndirizzo(initialData.indirizzo || '');
      setMapsUrl(initialData.mapsUrl || '');
      setNoteCopilota(savedTappaNotes(initialData));
      setCoordinate(initialData.coordinate);
      setOpeningHours(initialData.openingHours);
      setAttachments(initialData.attachments || []);
      setLightWindow((initialData as any).lightWindow || 'qualsiasi');
      setPhotoSubject((initialData as any).photoSubject || '');
    } else {
      setData(defaultDate || new Date().toISOString().split('T')[0]);
      setSottocategoria('Tappa');
      setPasseggiataId(undefined);
      setTitolo('');
      setOrario(defaultTime || '');
      setTimeStatus('indicativo');
      setIndirizzo('');
      setMapsUrl('');
      setNoteCopilota('');
      setOpeningHours(undefined);
      setCoordinate(undefined);
    }
  }, [defaultDate, defaultTime, initialData]);

  const handleSelectPlace = (place: PlaceSuggestion) => {
    setTitolo(place.title);
    if (place.address) {
      setIndirizzo(place.address);
    }
    if (place.coordinate) {
      setCoordinate(place.coordinate);
    }
    if (place.rawLocalItem) {
      const raw = place.rawLocalItem;
      const rawNotes = raw.noteCopilota || raw.nota || raw.notes;
      if (rawNotes && !noteCopilota) setNoteCopilota(rawNotes);
    }
  };

  
  const isPhotoSpot = sottocategoria === 'Spot fotografico' || sottocategoria === 'Sosta fotografica';

  const spotAttachmentStatus = isUploadingPhoto ? 'Preparazione…' : attachments.length > 0
    ? `${attachments.length} ${attachments.every(attachment => attachment.type === 'image')
      ? 'foto' : attachments.length === 1 ? 'allegato' : 'allegati'}`
    : undefined;

  const handlePhotoFilesBatch = async (filesArray: File[]) => {
    if (!filesArray || filesArray.length === 0) return;
    setIsUploadingPhoto(true);
    try {
      const newAttachments: TransportAttachment[] = [];
      for (let i = 0; i < filesArray.length; i++) {
        const file = filesArray[i];
        const processed = await processFileForAttachment(file);
        newAttachments.push({ ...processed, purpose: 'photo' });
      }
      setAttachments(current => [...current, ...newAttachments]);
    } catch (err: any) {
      console.error('Errore caricamento foto tappa:', err);
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  const removePhotoAttachment = (indexToRemove: number) => {
    setAttachments(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const {liveSubmissionRef,isLiveSaving,saveCard}=useLiveFormSubmission(onSave,data=>({title:data.titolo,date:data.date || data.data}),setError);

  const processSave = async () => {
    setError('');
    setIsGeocoding(true);

    let finalCoord = isTask ? undefined : (coordinate || initialData?.coordinate);
    
    // Geocoding basato sull'indirizzo se fornito
    if (!isTask && indirizzo && indirizzo.trim()) {
      try {
        const coord = await getCoordinatesFromAddress(indirizzo);
        if (coord) {
          finalCoord = coord;
        } else if (!finalCoord && titolo.trim()) {
          const fallbackCoord = await getCoordinatesFromAddress(titolo);
          if (fallbackCoord) finalCoord = fallbackCoord;
        }
      } catch (e) {
        console.error("Geocoding fallito", e);
      }
    } else if (!isTask && titolo.trim() && !finalCoord) {
       try {
         const coord = await getCoordinatesFromAddress(titolo);
         if (coord) finalCoord = coord;
       } catch(e) {}
    }

    setIsGeocoding(false);
    
    // Auto-imposta copilota se ci sono note copilota
    const hasCopilotaNotes = (noteCopilota || '').trim().length > 0;
    const dateClean = data.trim() || undefined;

    await saveCard({
      id: initialData?.id,
      titolo: titolo.trim(),
      sottocategoria: (sottocategoria === 'Sosta fotografica' ? 'Spot fotografico' : (sottocategoria.trim() || 'Tappa')),
      passeggiataId: isTask ? undefined : (passeggiataId || undefined),
      orario: orario.trim() || undefined,
      time: orario.trim() || undefined,
      timeStatus: orario.trim() ? timeStatus : undefined,
      indirizzo: isTask ? undefined : (indirizzo.trim() || undefined),
      mapsUrl: isTask ? undefined : (mapsUrl.trim() || undefined),
      link: isTask ? (getTaskLink(taskLink) || '') : initialData?.link,
      coordinate: finalCoord,
      noteCopilota: noteCopilota.trim() || undefined,
      nota: isTask ? taskNotes.trim() : (noteCopilota.trim() || undefined),
      notes: isTask ? taskNotes.trim() : (noteCopilota.trim() || undefined),
      copilota: hasCopilotaNotes || initialData?.copilota || undefined,
      data: dateClean,
      date: dateClean,
      dayId: dateClean ? `day_${dateClean}` : initialData?.dayId,
      completed: isTask ? completed : initialData?.completed,
      openingHours: isTask ? undefined : openingHours,
      lightWindow: isPhotoSpot ? lightWindow : undefined,
      photoSubject: isPhotoSpot ? (photoSubject.trim() || undefined) : undefined,
      order: initialData?.order,
      bookingCode: initialData?.bookingCode,
      qrCode: initialData?.qrCode,
      ticketUrl: initialData?.ticketUrl,
      linkedBookingId: initialData?.linkedBookingId,
      linkedDocumentId: initialData?.linkedDocumentId,
      linkedDocumentIds: initialData?.linkedDocumentIds,
      publicDocumentIds: initialData?.publicDocumentIds,
      mostraNoteInCard: initialData?.mostraNoteInCard,
      attachments: attachments.length > 0 ? attachments : undefined,
    });
  };

  const validateTappa = () => {
    if (!titolo.trim()) return 'Inserisci il nome della tappa.';
    if (isTask && !/^([01]\d|2[0-3]):[0-5]\d$/.test(orario.trim())) return 'Inserisci un orario valido per il Task (HH:mm).';
    if (isTask && taskLink.trim() && !getTaskLink(taskLink)) return 'Inserisci un link HTTP o HTTPS valido.';
    return null;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isUploadingPhoto) return;
    const problem = validateTappa();
    if (problem) { setError(problem); return; }
    void processSave();
  };

  // Compare editable values to the same defaults used to load a saved card.
  // Legacy values may be invalid in today's inputs without being user edits.
  const shareSavedTappaDirectly = Boolean(initialData?.id
    && titolo === (initialData.titolo || '')
    && data === (initialData.data || initialData.date || defaultDate || new Date().toISOString().split('T')[0])
    && orario === (initialData.orario || initialData.time || '')
    && timeStatus === (initialData.timeStatus || 'indicativo')
    && sottocategoria === (initialData.sottocategoria || 'Tappa')
    && passeggiataId === initialData.passeggiataId
    && taskLink === (initialData.link || '')
    && taskNotes === (initialData.nota || initialData.notes || '')
    && completed === Boolean(initialData.completed)
    && indirizzo === (initialData.indirizzo || '')
    && mapsUrl === (initialData.mapsUrl || '')
    && coordinate === initialData.coordinate
    && openingHours === initialData.openingHours
    && noteCopilota === savedTappaNotes(initialData)
    && lightWindow === (initialData.lightWindow || 'qualsiasi')
    && photoSubject === (initialData.photoSubject || '')
    && attachments.length === (initialData.attachments?.length ?? 0)
    && attachments.every((attachment, index) => attachment === initialData.attachments?.[index]));

  return (
    <form onSubmit={handleSubmit} className="space-y-3 card-back-compact" data-testid={isPhotoSpot ? "spot-back-layout" : "tappa-back-layout"}>

      {isLockedByOther && (
        <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs rounded-xl font-bold flex gap-2 items-center animate-fade-in">
          <span className="text-base animate-pulse">⚠️</span>
          <span>Attenzione: il dispositivo "{lockedBy}" sta già modificando questo elemento in tempo reale. Le tue modifiche potrebbero sovrascriversi.</span>
        </div>
      )}

      {error && (
        <div className="p-3 text-xs rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <CardBackSection title={isTask ? "Programma task" : "Quando"} icon={CalendarDays} tone="itinerary" testId="tappa-schedule">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="min-w-0">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
            📅 Data
          </label>
          <input
            type="date"
            aria-label="Data"
            value={data}
            onChange={(e) => setData(e.target.value)}
            className="w-full h-11 px-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
            required
          />
        </div>

        <div className="min-w-0">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
            Categoria Sosta
          </label>
          <select
            aria-label="Categoria tappa"
            value={sottocategoria === 'Sosta fotografica' ? 'Spot fotografico' : (sottocategoria || 'Tappa')}
            onChange={(e) => setSottocategoria(e.target.value)}
            className="w-full h-11 px-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
          >
            {sottocategoria && !['Sosta fotografica', 'Passeggiata'].includes(sottocategoria)
              && !SOTTOCATEGORIE_TAPPA.some(({value}) => value === sottocategoria)
              && <option value={sottocategoria}>{sottocategoria}</option>}
            <option value="Task">Task</option>
            <option value="Tappa">📍 Tappa</option>
            <option value="Passeggiata">🚶 Passeggiata</option>
            <option value="Sosta panoramica">⛰️ Sosta panoramica</option>
            <option value="Spot fotografico">📸 Spot fotografico</option>
            <option value="Sosta tecnica">☕ Sosta tecnica / Pausa</option>
          </select>
        </div>


        <div className="sm:col-span-2 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
              {sottocategoria === 'Passeggiata' ? '⏰ Ora inizio' : '⏰ Orario (HH:mm)'}
            </label>
            <div className="inline-flex shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-[10px] font-bold">
              <button
                type="button"
                onClick={() => setTimeStatus('confermato')}
                className={`px-2 py-0.5 rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  timeStatus === 'confermato'
                    ? 'bg-white dark:bg-slate-900 text-[#E11D48] dark:text-[#FF6B5F] shadow-xs font-extrabold'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                ✓ Confermato
              </button>
              <button
                type="button"
                onClick={() => setTimeStatus('indicativo')}
                className={`px-2 py-0.5 rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  timeStatus === 'indicativo'
                    ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                ~ Indicativo
              </button>
            </div>
          </div>
          <TimePickerInput value={orario} onChange={setOrario} required={isTask} ariaLabel={isTask ? "Orario Task" : "Orario tappa"} />
        </div>
      </div>
      </CardBackSection>

      {isTask && (
        <div className="space-y-3">
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">Nome Task *
            <input value={titolo} onChange={e => setTitolo(e.target.value)} aria-label="Nome del Task" required placeholder="es. Check-in online" className="w-full h-11 px-3 mt-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
          </label>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">Link URL (facoltativo)
            <input type="url" value={taskLink} onChange={e => setTaskLink(e.target.value)} placeholder="https://..." className="w-full h-11 px-3 mt-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm" />
          </label>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">Stato
            <select value={completed ? 'completed' : 'todo'} onChange={e => setCompleted(e.target.value === 'completed')} className="w-full h-11 px-3 mt-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm"><option value="todo">Da fare</option><option value="completed">Completato</option></select>
          </label>
        </div>
      )}
      {!isTask && <>
      <CardBackSection title={isPhotoSpot ? "Dove scattare" : "Luogo"} icon={MapPin} tone="itinerary" testId="tappa-location">
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
            Cerca o digita luogo
          </span>
          <button
            type="button"
            onClick={() => setIsSearchModalOpen(true)}
            className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 flex items-center gap-1 cursor-pointer"
          >
            <span>🔍</span>
            <span>Ricerca Avanzata &amp; Confronto</span>
          </button>
        </div>
        <PlaceAutocompleteInput
          value={titolo}
          onChange={setTitolo}
          onSelectPlace={handleSelectPlace}
          biasDate={data}
          label="Nome / Punto di Interesse"
          placeholder="es. Lake Pukaki Viewpoint, Cape Reinga..."
          required
        />
      </div>

      {/* 3. Indirizzo e Link Maps separati */}
      <div className="space-y-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
            Indirizzo / Luogo leggibile
          </label>
          <input
            type="text"
            placeholder="es. Bridge of Remembrance, Oxford Terrace"
            value={indirizzo}
            onChange={(e) => {
              const extracted = extractMapsUrlFromText(e.target.value);
              setCoordinate(undefined);
              if (extracted.mapsUrl) {
                setIndirizzo(extracted.cleanText);
                setMapsUrl(extracted.mapsUrl);
              } else {
                setIndirizzo(e.target.value);
              }
            }}
            className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:bg-slate-100 dark:focus:bg-slate-750 focus:border-[#FF6B5F] transition-colors"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
            Link Google Maps (separato)
          </label>
          <input
            type="url"
            placeholder="es. https://maps.app.goo.gl/... o https://www.google.com/maps/..."
            value={mapsUrl}
            onChange={(e) => setMapsUrl(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:bg-slate-100 dark:focus:bg-slate-750 focus:border-[#FF6B5F] transition-colors"
          />
        </div>
      </div>
      </CardBackSection>
        {isPhotoSpot && (
          <>
            <CardBackSection title="Luce e inquadratura" icon={Camera} tone="technical" testId="spot-photo-details">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={spotLightId} className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    🌅 Fascia di luce consigliata
                  </label>
                  <select
                    id={spotLightId}
                    value={lightWindow}
                    onChange={(e) => setLightWindow(e.target.value as FasciaLuceFotografica)}
                    className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
                  >
                    {Object.entries(PHOTO_LIGHT_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>{label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor={spotSubjectId} className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    🎯 Soggetto / Inquadratura
                  </label>
                  <input
                    type="text"
                    id={spotSubjectId}
                    value={photoSubject}
                    onChange={(e) => setPhotoSubject(e.target.value)}
                    placeholder="Es. Scorcio al tramonto, reflex su cavalletto"
                    className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
                  />
                </div>
              </div>
            </CardBackSection>

            <CardBackSection title="Aggiungi foto" icon={Camera} tone="technical" collapsible status={spotAttachmentStatus} testId="spot-attachments">
              <DropZone
                variant="compact"
                onFilesSelected={handlePhotoFilesBatch}
                accept="image/*"
                multiple
                isUploading={isUploadingPhoto}
                title="Scegli foto"
                disabled={isUploadingPhoto}
              />
              {isUploadingPhoto && (
                <p role="status" className="text-xs text-rose-600 dark:text-rose-400">
                  Elaborazione immagini…
                </p>
              )}

              {attachments.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {attachments.map((att, idx) => (
                    <div key={att.id || idx} className="relative overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 aspect-video bg-slate-100 dark:bg-slate-800">
                      {att.type === 'image' ? (
                        <img src={att.dataUrl} alt={att.name || 'Foto spot'} loading="lazy" className="w-full h-full object-cover" />
                      ) : (
                        <p title={att.name} className="truncate px-1.5 pb-1 pt-6 text-[10px]">{att.name}</p>
                      )}
                      <button
                        type="button"
                        onClick={() => removePhotoAttachment(idx)}
                        className="absolute top-0 right-0 min-w-8 min-h-8 rounded-bl-lg bg-black/70 text-white text-xs"
                        aria-label={`Rimuovi ${att.name || 'foto'}`}
                        title={att.type === 'image' ? 'Rimuovi foto' : 'Rimuovi allegato'}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </CardBackSection>
          </>
        )}

      {/* Collegamento a Passeggiata contenitore (opzionale) */}
      {availablePasseggiate.length > 0 && (
        <div className="p-3 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 rounded-xl">
          <label className="block text-xs font-bold text-emerald-900 dark:text-emerald-200 uppercase tracking-wider mb-1.5">
            🚶 Collega a Passeggiata del giorno (facoltativo)
          </label>
          <select
            value={passeggiataId || ''}
            onChange={(e) => setPasseggiataId(e.target.value || undefined)}
            className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800 rounded-lg text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
          >
            <option value="">Nessuna (Tappa indipendente)</option>
            {availablePasseggiate.map(p => (
              <option key={p.id} value={p.id}>🚶 {p.title} {p.time ? `(${p.time})` : ''}</option>
            ))}
          </select>
          <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 mt-1">
            Se collegata, questa tappa viene inclusa nella card della Passeggiata ed evitata come duplicato nella timeline.
          </p>
        </div>
      )}

      <OpeningHoursFields value={openingHours} onChange={setOpeningHours} date={data} time={orario} />
      </>}
      <CardBackSection title={isTask ? "Note operative" : "Note Copilota"} icon={MessageSquare} tone="notes" collapsible={!isTask} status={noteCopilota.trim() ? "Presenti" : undefined} testId="tappa-notes">
        <textarea aria-label={isTask ? "Note operative" : "Note Copilota"}
          rows={3}
          placeholder={isTask ? "es. Aprire il sito della compagnia e completare il check-in." : "es. Parcheggio gratuito a sinistra dopo il ponte. Attenzione al fondo sterrato."}
          value={isTask ? taskNotes : noteCopilota}
          onChange={(e) => isTask ? setTaskNotes(e.target.value) : setNoteCopilota(e.target.value)}
          className="w-full p-3 bg-white dark:bg-slate-900 border border-[#DDF4F5] dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F] resize-none"
        />
      </CardBackSection>

      {/* Azioni finali */}
      <FormActionButtons
        isEditing={Boolean(initialData)}
          liveShare={initialData?.id ? { cardType: liveCardType, savedPhotos: attachments, cardId: String(initialData.id), title: initialData.titolo, date: initialData.date || initialData.data || initialData.dayId?.replace(/^day_/, '') } : undefined}
        isSubmitting={isGeocoding || isLiveSaving || isUploadingPhoto}
        liveSubmissionRef={liveSubmissionRef}
        shareSavedDirectly={shareSavedTappaDirectly}
        validateBeforeLiveSave={validateTappa}
        submitLabel={initialData ? 'Aggiorna' : isTask ? 'Crea Task' : 'Crea Tappa'}
        submittingLabel={isUploadingPhoto ? 'Preparazione foto…' : 'Salvataggio...'}
        itemName={titolo.trim() || initialData?.titolo || 'questa tappa'}
        onCancel={onCancel}
        onDelete={onDelete}
      />

      {/* Modale Ricerca Meta Gratuita OpenStreetMap */}
      <DestinationSearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        entityType="tappa"
        initialQuery={titolo || indirizzo}
        currentValues={{
          name: titolo,
          address: indirizzo,
          coordinate: coordinate
        }}
        onApply={(applied) => {
          if (applied.name) setTitolo(applied.name);
          if (applied.address) setIndirizzo(applied.address);
          if (applied.coordinate) setCoordinate(applied.coordinate);
        }}
      />

    </form>
  );
}
