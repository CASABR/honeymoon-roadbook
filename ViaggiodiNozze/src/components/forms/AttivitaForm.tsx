import AttivitaTicketsModal from '../modals/AttivitaTicketsModal';
import ActivityCancellationDialog from '../modals/ActivityCancellationDialog';
import { refundStatusLabel } from '../../utils/activityCancellation';
import './ActivityEditor.css';
import ActivityQuickActions from '../common/ActivityQuickActions';
import { useDeviceRole } from '../../utils/useDeviceRole';
import BookingPlatformInput from '../common/BookingPlatformInput';
import { formatDraftBalance } from '../../utils/budgetDisplay';
import CurrencyAmountInput from '../common/CurrencyAmountInput';
import React, { useState, useEffect, useRef } from 'react';
import { usePresence } from '../../hooks/usePresence';
import { getCoordinatesFromAddress, extractMapsUrlFromText, isGoogleMapsUrl } from '../../utils/mapsHelper';
import { storageService } from '../../storage/storageService';
import type { Attivita, TransportAttachment, Coordinate, TipologiaPercorsoTrekking, FasciaLuceFotografica, Tappa, OpeningHoursInfo, TimeStatus } from '../../types';
import { processFileForAttachment, formatFileSize, openAttachmentInNewTab, checkStorageAvailability, isSupportedImageFile } from '../../utils/fileAttachment';
import PlaceAutocompleteInput from '../common/PlaceAutocompleteInput';
import DropZone from '../common/DropZone';
import type { PlaceSuggestion } from '../../services/photonService';
import { legacyPhotoSpotToTappa, isPhotoSpotActivity, isTrekkingActivity, isPasseggiataActivity, PHOTO_LIGHT_LABELS, TREKKING_ROUTE_LABELS, EXPERIENCE_ACTIVITY_SUBCATEGORIES, getExperienceActivityProfile } from '../../utils/activityType';
import TimeZoneInput from '../common/TimeZoneInput';
import TappaForm from './TappaForm';
import FormActionButtons from './FormActionButtons';
import CardBackSection from './CardBackSection';
import { CalendarDays, Wallet, Ticket, MapPin, Mountain, Camera, MessageSquare, Settings2, Footprints } from 'lucide-react';
import { useLiveFormSubmission, type LiveAfterSave } from '../../hooks/useLiveFormSubmission';
import TimePickerInput from '../common/TimePickerInput';
import OpeningHoursFields from '../common/OpeningHoursFields';
import { buildEurSavePatch } from '../../services/currencyService';
import { parseCostToNumber } from '../../utils/priceHelper';

interface AttivitaFormProps {
  days?: any[];
  selectedDayId?: string;
  defaultTime?: string;
  initialData?: Attivita | null;
  onSave: (data: Omit<Attivita, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: LiveAfterSave, typeOnly?: boolean) => void | Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}

function LegacyPhotoStopForm({ initialData, defaultTime, onSave, onCancel, onDelete }: AttivitaFormProps) {
  const activity = initialData as Attivita;
  const legacyTappa = legacyPhotoSpotToTappa(activity);

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
        Questo Spot è in Tappe. Foto, note e collegamenti LIVE esistenti restano associati.
      </div>
      <TappaForm
        initialData={legacyTappa}
        liveCardType="attivita"
        defaultTime={defaultTime}
        onCancel={onCancel}
        onDelete={onDelete}
        onSave={(tappa,afterSave) => {
          const nextTime = tappa.orario || tappa.time;
          const timeChanged = (nextTime || '') !== (legacyTappa.orario || '');
          const locationChanged = (tappa.indirizzo || '') !== (legacyTappa.indirizzo || '');
          return onSave({
            ...activity,
            id: activity.id,
            dayId: tappa.dayId || activity.dayId,
            date: tappa.data || tappa.date || activity.date,
            title: tappa.titolo,
            time: timeChanged ? nextTime : activity.time,
            orarioInizio: timeChanged ? nextTime : activity.orarioInizio,
            orarioRitrovo: timeChanged ? nextTime : activity.orarioRitrovo,
            timeStatus: (tappa.orario || tappa.time) ? (tappa.timeStatus || activity.timeStatus || 'indicativo') : undefined,
            location: locationChanged ? tappa.indirizzo || tappa.mapsUrl || tappa.titolo : activity.location,
            address: locationChanged ? tappa.indirizzo : activity.address,
            coordinate: tappa.coordinate,
            // The old Activity notes are not a separate field in the Spot editor.
            notes: activity.notes,
            noteCopilota: tappa.noteCopilota,
            copilota: tappa.copilota,
            completed: tappa.completed,
            openingHours: tappa.openingHours ?? activity.openingHours,
            attachments: tappa.attachments ?? activity.attachments,
            lightWindow: (tappa as any).lightWindow ?? activity.lightWindow,
            photoSubject: (tappa as any).photoSubject ?? activity.photoSubject,
            sottocategoria: 'Spot fotografico',
            category: activity.category || 'natura',
            status: activity.status || 'da_valutare'
          },afterSave);
        }}
      />
    </div>
  );
}

const ACTIVITY_FORM_SUBCATEGORIES: NonNullable<Attivita['sottocategoria']>[] = [
  'Trekking', 'Tour Guidato', 'Museo', 'Adrenalina', 'Passeggiata',
  ...EXPERIENCE_ACTIVITY_SUBCATEGORIES, 'Altro',
];

export default function AttivitaForm(props: AttivitaFormProps) {
  if (props.initialData && isPhotoSpotActivity(props.initialData)) {
    return <LegacyPhotoStopForm {...props} />;
  }
  return <StandardAttivitaForm {...props} />;
}

function StandardAttivitaForm({ selectedDayId, defaultTime, initialData, onSave, onCancel, onDelete }: AttivitaFormProps) {
  const { canEdit, canSeePrivateInfo } = useDeviceRole();
  const [cancellationEditorOpen, setCancellationEditorOpen] = useState(false);
  const [cancellationPatch, setCancellationPatch] = useState<Attivita | null>(null);
  const cancellationActivity = cancellationPatch?.id === initialData?.id && cancellationPatch &&
    cancellationPatch.updatedAt >= (initialData?.updatedAt || 0) ? cancellationPatch : initialData;
  const cancellation = cancellationActivity?.cancellation;
  const { isLockedByOther, lockedBy } = usePresence(initialData?.id);


  const [sottocategoria, setSottocategoria] = useState<Attivita['sottocategoria'] | ''>('');
  const experienceProfile = getExperienceActivityProfile(sottocategoria);
  const [title, setTitle] = useState('');
  const [customDate, setCustomDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [orarioRitrovo, setOrarioRitrovo] = useState('');
  const [showMeetingTime, setShowMeetingTime] = useState(false);
  const [showTicketEditor, setShowTicketEditor] = useState(false);
  const [orarioInizio, setOrarioInizio] = useState('');
  const [timeStatus, setTimeStatus] = useState<TimeStatus>(initialData?.timeStatus || 'indicativo');
  const [timeZone, setTimeZone] = useState('');
  const [duration, setDuration] = useState('');
  const [distanceKm, setDistanceKm] = useState('');
  const [elevationGainM, setElevationGainM] = useState('');
  const [hikingHours, setHikingHours] = useState('');
  const [hikingMinutes, setHikingMinutes] = useState('');
  const [routeType, setRouteType] = useState<TipologiaPercorsoTrekking | ''>('');
  const [currency, setCurrency] = useState('EUR');
  const [difficulty, setDifficulty] = useState('');
  const [lightWindow, setLightWindow] = useState<FasciaLuceFotografica>('qualsiasi');
  const [photoSubject, setPhotoSubject] = useState('');
  const [address, setAddress] = useState('');
  const [googleMapsUrl, setGoogleMapsUrl] = useState('');
  const [originLocation, setOriginLocation] = useState('');
  const [destinationLocation, setDestinationLocation] = useState('');
  const [isRoute, setIsRoute] = useState(false);
  const [childTappe, setChildTappe] = useState<Tappa[]>([]);
  const [availableTappeForDay, setAvailableTappeForDay] = useState<Tappa[]>([]);
  const [selectedTappaToLink, setSelectedTappaToLink] = useState('');
  const [coordinate, setCoordinate] = useState<Coordinate | undefined>(() => initialData?.coordinate);
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  
  const [cost, setCost] = useState('');
  const [acconto, setAcconto] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'saldato' | 'da_saldare'>('saldato');
  const [platform, setPlatform] = useState(() => initialData?.platform || '');
  const [link, setLink] = useState(''); 
  const [qrCode, setQrCode] = useState('');
  const [noteCopilota, setNoteCopilota] = useState('');
  const [status, setStatus] = useState<Attivita['status']>('prenotato');
  const [openingHours, setOpeningHours] = useState<OpeningHoursInfo | undefined>(() => initialData?.openingHours);

  // Gestione Allegati (PDF / QR Code / Immagini)
  const [attachments, setAttachments] = useState<TransportAttachment[]>([]);
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');
  const [storageWarning, setStorageWarning] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    checkStorageAvailability().then(res => {
      if (res.isLowSpace && res.message) {
        setStorageWarning(res.message);
      }
    }).catch(() => {});
  }, []);

  const [error, setError] = useState('');
  const [isGeocoding, setIsGeocoding] = useState(false);

  const initializedIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const currentId = initialData?.id || '__new__';
    if (initializedIdRef.current === currentId) {
      return;
    }
    initializedIdRef.current = currentId;
    setShowTicketEditor(false);

    if (initialData) {
      const mappedSub = initialData.sottocategoria === 'Escursione' ? 'Trekking' : (initialData.sottocategoria || '');
      setSottocategoria(mappedSub);
      setTitle(initialData.title);
      const dateVal = initialData.date || (initialData as any).data || (initialData.dayId.startsWith('day_') ? initialData.dayId.replace('day_', '') : '');
      setCustomDate(dateVal);
      setEndDate(initialData.endDate || '');
      const meeting = (initialData.orarioRitrovo || '').trim();
      const start = (initialData.orarioInizio || initialData.time || (initialData as any).orario || meeting).trim();
      const hasSeparateMeeting = Boolean(meeting && meeting !== start);
      setOrarioRitrovo(hasSeparateMeeting ? meeting : '');
      setShowMeetingTime(hasSeparateMeeting);
      setOrarioInizio(start);
      setTimeStatus(initialData.timeStatus || 'indicativo');
      setTimeZone(initialData.timeZone || '');
      setDuration(initialData.duration || '');
      setDistanceKm(initialData.distanceKm?.toString() || '');
      setElevationGainM(initialData.elevationGainM?.toString() || '');
      const walkingMinutes = initialData.hikingDurationMinutes || 0;
      setHikingHours(walkingMinutes ? Math.floor(walkingMinutes / 60).toString() : '');
      setHikingMinutes(walkingMinutes ? (walkingMinutes % 60).toString() : '');
      setRouteType(initialData.routeType || '');
      setCurrency((initialData as { originalCurrency?: string }).originalCurrency ? 'EUR' : initialData.currency || 'EUR');
      setDifficulty(initialData.difficulty || '');
      setLightWindow(initialData.lightWindow || 'qualsiasi');
      setPhotoSubject(initialData.photoSubject || '');
      setAddress(initialData.address || initialData.location || '');
      setGoogleMapsUrl(initialData.googleMapsUrl || (isGoogleMapsUrl(initialData.link) ? (initialData.link || '') : ''));
      setOriginLocation(initialData.originLocation || '');
      setDestinationLocation(initialData.destinationLocation || '');
      setIsRoute(Boolean(initialData.isRoute));
      setCoordinate(initialData.coordinate);
      setLatitude(initialData.coordinate?.lat?.toString() || '');
      setLongitude(initialData.coordinate?.lng?.toString() || '');
      
      setCost(initialData.cost || '');
      setAcconto(initialData.acconto || '');
      setPaymentStatus(initialData.paymentStatus || 'saldato');
      setPlatform(initialData.platform || '');
      setLink(initialData.link || '');
      setQrCode(initialData.qrCode || '');
      const existingNotes = [initialData.noteCopilota, initialData.notes].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('\n\n');
      setNoteCopilota(existingNotes);
      setStatus(initialData.status || 'prenotato');
      setOpeningHours(initialData.openingHours);
      setAttachments(initialData.attachments || []);

      if (initialData.id) {
        storageService.getTappe().then(allTappe => {
          setChildTappe(allTappe.filter(t => t.passeggiataId === initialData.id));
          setAvailableTappeForDay(allTappe.filter(t => (t.data === dateVal || t.date === dateVal) && (!t.passeggiataId || t.passeggiataId === initialData.id)));
        }).catch(() => {});
      }
    } else {
      if (selectedDayId && selectedDayId.startsWith('day_')) {
        setCustomDate(selectedDayId.replace('day_', ''));
      } else if (selectedDayId && selectedDayId !== 'tutte') {
        setCustomDate(selectedDayId);
      } else {
        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        setCustomDate(`${yyyy}-${mm}-${dd}`);
      }
      setEndDate('');
      setSottocategoria('');
      setTitle('');
      setOrarioRitrovo('');
      setShowMeetingTime(false);
      setOrarioInizio(defaultTime || '');
      setTimeStatus('indicativo');
      setTimeZone('');
      setDuration('');
      setDistanceKm('');
      setElevationGainM('');
      setHikingHours('');
      setHikingMinutes('');
      setRouteType('');
      setCurrency('EUR');
      setDifficulty('');
      setLightWindow('qualsiasi');
      setPhotoSubject('');
      setAddress('');
      setGoogleMapsUrl('');
      setOriginLocation('');
      setDestinationLocation('');
      setIsRoute(false);
      setChildTappe([]);
      setAvailableTappeForDay([]);
      setCoordinate(undefined);
      setLatitude('');
      setLongitude('');
      setCost('');
      setAcconto('');
      setPaymentStatus('da_saldare');
      setPlatform('');
      setLink('');
      setQrCode('');
      setNoteCopilota('');
      setStatus('prenotato');
      setOpeningHours(undefined);
      setAttachments([]);
    }
  }, [defaultTime, initialData, selectedDayId]);



  const handleFilesBatch = async (filesArray: File[], purpose?: TransportAttachment['purpose']) => {
    if (!filesArray || filesArray.length === 0) return;

    setAttachmentError('');
    setIsUploadingAttachment(true);

    try {
      const newAttachments: TransportAttachment[] = [];

      for (let i = 0; i < filesArray.length; i++) {
        const file = filesArray[i];
        const processed = await processFileForAttachment(file);
        newAttachments.push(purpose ? { ...processed, purpose } : processed);
      }

      setAttachments(current => [...current, ...newAttachments]);
    } catch (err: unknown) {
      console.error('Errore durante il caricamento del file:', err);
      const msg = err instanceof Error ? err.message : 'Errore durante il caricamento del file.';
      setAttachmentError(msg);
    } finally {
      setIsUploadingAttachment(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handlePhotoFilesBatch = async (filesArray: File[]) => {
    await handleFilesBatch(filesArray.filter(isSupportedImageFile), 'photo');
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    await handleFilesBatch(Array.from(files));
  };

  const handleRemoveAttachment = (id: string) => {
    setAttachments(prev => prev.filter(att => att.id !== id));
  };

  const handleSelectPlace = (place: PlaceSuggestion) => {
    setTitle(place.title);
    if (place.address) {
      setAddress(place.address);
    }
    if (place.coordinate) {
      setCoordinate(place.coordinate);
      setLatitude(place.coordinate.lat.toString());
      setLongitude(place.coordinate.lng.toString());
    }
    if (place.rawLocalItem) {
      const raw = place.rawLocalItem;
      const rawNotes = raw.noteCopilota || raw.notes;
      if (rawNotes && !noteCopilota) setNoteCopilota(rawNotes);
      if (raw.sottocategoria && !sottocategoria) setSottocategoria(raw.sottocategoria);
      if (raw.time && !orarioInizio) setOrarioInizio(raw.time);
      if (raw.cost && !cost) setCost(raw.cost);
    }
  };

  const handleOpenPdf = (dataUrl: string, fileName: string) => {
    openAttachmentInNewTab(dataUrl, fileName);
  };

  const {liveSubmissionRef,isLiveSaving,saveCard}=useLiveFormSubmission(onSave,data=>({title:data.title,date:data.date || data.dayId?.replace(/^day_/, '')}),setError);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const photoSpot = isPhotoSpot;
    if (photoSpot) {
      setError('Gli Spot fotografici si aggiungono da Tappe → Spot fotografico.');
      return;
    }
    if (!customDate || !title.trim() || (photoSpot && (!address.trim() || !photoSubject.trim()))) {
      setError(photoSpot ? 'Titolo, luogo, data e soggetto sono obbligatori.' : 'Titolo e data sono obbligatori.');
      return;
    }

    const hasManualCoordinates = latitude.trim() !== '' || longitude.trim() !== '';
    const parsedLatitude = Number(latitude.replace(',', '.'));
    const parsedLongitude = Number(longitude.replace(',', '.'));
    if (photoSpot && hasManualCoordinates && (!Number.isFinite(parsedLatitude) || !Number.isFinite(parsedLongitude) || parsedLatitude < -90 || parsedLatitude > 90 || parsedLongitude < -180 || parsedLongitude > 180)) {
      setError('Inserisci coordinate valide oppure lascia entrambi i campi vuoti.');
      return;
    }

    setError('');

    // Changing just the type must not run geocoding/FX or rewrite a whole stale
    // card. Compare every editable field against its initialized value; if
    // another field was edited, retain the normal full-record revision guard.
    const opened = initialData;
    if (opened && !liveSubmissionRef.current) {
      const initialType = opened.sottocategoria === 'Escursione' ? 'Trekking' : opened.sottocategoria || '';
      const meeting = (opened.orarioRitrovo || '').trim();
      const start = (opened.orarioInizio || opened.time || (opened as any).orario || meeting).trim();
      const walking = opened.hikingDurationMinutes || 0;
      const originalFields = [
        opened.title, opened.date || (opened as any).data || (opened.dayId.startsWith('day_') ? opened.dayId.replace('day_', '') : ''),
        opened.endDate || '', meeting && meeting !== start ? meeting : '', start, opened.timeStatus || 'indicativo',
        opened.timeZone || '', opened.duration || '', opened.distanceKm?.toString() || '', opened.elevationGainM?.toString() || '',
        walking ? Math.floor(walking / 60).toString() : '', walking ? (walking % 60).toString() : '',
        opened.routeType || '', (opened as {originalCurrency?:string}).originalCurrency ? 'EUR' : opened.currency || 'EUR',
        opened.difficulty || '', opened.lightWindow || 'qualsiasi', opened.photoSubject || '',
        opened.address || opened.location || '', opened.googleMapsUrl || (isGoogleMapsUrl(opened.link) ? opened.link || '' : ''),
        opened.originLocation || '', opened.destinationLocation || '', Boolean(opened.isRoute),
        opened.coordinate, opened.coordinate?.lat?.toString() || '', opened.coordinate?.lng?.toString() || '',
        opened.cost || '', opened.acconto || '', opened.paymentStatus || 'saldato', opened.platform || '',
        opened.link || '', opened.qrCode || '',
        [opened.noteCopilota, opened.notes].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join('\n\n'),
        opened.status || 'prenotato', opened.openingHours, opened.attachments || [],
      ];
      const draftFields = [
        title, customDate, endDate, orarioRitrovo, orarioInizio, timeStatus, timeZone, duration, distanceKm, elevationGainM,
        hikingHours, hikingMinutes, routeType, currency, difficulty, lightWindow, photoSubject, address, googleMapsUrl,
        originLocation, destinationLocation, isRoute, coordinate, latitude, longitude, cost, acconto, paymentStatus,
        platform, link, qrCode, noteCopilota, status, openingHours, attachments,
      ];
      if (initialType !== sottocategoria && JSON.stringify(originalFields) === JSON.stringify(draftFields)) {
        const nextCategory = isTrekking || isPasseggiata ? 'natura' : experienceProfile?.defaultCategory || opened.category || 'visita';
        await saveCard({ ...opened, sottocategoria: sottocategoria || undefined, category: nextCategory },
          (data, afterSave) => onSave(data, afterSave, true));
        return;
      }
    }

    setIsGeocoding(true);
    let finalCoord = initialData?.coordinate;

    if (address && address.trim()) {
      try {
        const coord = await getCoordinatesFromAddress(address);
        if (coord) finalCoord = coord;
      } catch {}
    }

    setIsGeocoding(false);

    const manualCoordinate = photoSpot && hasManualCoordinates
      ? { lat: parsedLatitude, lng: parsedLongitude }
      : undefined;
    const finalCoordToSave = manualCoordinate || coordinate || finalCoord;

    const parsedDistance = distanceKm ? Number(distanceKm.replace(',', '.')) : undefined;
    const parsedElevation = elevationGainM ? Number(elevationGainM) : undefined;
    const totalHikingMinutes = (Number(hikingHours) || 0) * 60 + (Number(hikingMinutes) || 0);
    const trekking = isTrekking;

    const effectiveTime = (orarioInizio || orarioRitrovo || initialData?.time || '').trim() || undefined;
    const finalRitrovo = (orarioRitrovo || orarioInizio || '').trim() || undefined;
    const finalInizio = (orarioInizio || orarioRitrovo || '').trim() || undefined;

    const costInput = trekking && cost.trim() && currency && currency !== 'EUR' && !/[a-zA-Z€$£¥₱]/.test(cost)
      ? `${cost.trim()} ${currency}`
      : (cost.trim() || undefined);
    const normalizedMoney = cancellation ? {} : await buildEurSavePatch({
      costRaw: costInput,
      depositRaw: acconto.trim() || undefined,
      existingItem: initialData
    });
    const { cost: normCost, depositPaid: normDep, acconto: normAcc, ...normMeta } = normalizedMoney;

    await saveCard({
      id: initialData?.id,
      dayId: `day_${customDate}`,
      date: customDate,
      endDate: endDate.trim() || undefined,
      title: title.trim(),
      sottocategoria: trekking ? 'Trekking' : (photoSpot ? 'Spot fotografico' : (isPasseggiata ? 'Passeggiata' : (sottocategoria || undefined))),
      category: trekking || photoSpot || isPasseggiata ? 'natura' : ((sottocategoria !== initialData?.sottocategoria ? experienceProfile?.defaultCategory : undefined) || initialData?.category || experienceProfile?.defaultCategory || 'visita'),
      orarioRitrovo: finalRitrovo,
      time: effectiveTime, // primary timeline time
      timeStatus: effectiveTime ? timeStatus : undefined,
      orarioInizio: finalInizio,
      timeZone: timeZone.trim() || undefined,
      duration: duration || undefined,
      distanceKm: trekking && parsedDistance && parsedDistance > 0 ? parsedDistance : initialData?.distanceKm,
      elevationGainM: trekking && parsedElevation && parsedElevation > 0 ? parsedElevation : initialData?.elevationGainM,
      hikingDurationMinutes: trekking && totalHikingMinutes > 0 ? totalHikingMinutes : initialData?.hikingDurationMinutes,
      routeType: trekking && routeType ? routeType : initialData?.routeType,
      routePreview: initialData?.routePreview,
      difficulty: trekking && difficulty.trim() ? difficulty.trim() : initialData?.difficulty,
      lightWindow: photoSpot ? lightWindow : initialData?.lightWindow,
      photoSubject: photoSpot && photoSubject.trim() ? photoSubject.trim() : initialData?.photoSubject,
      address: address.trim() || undefined,
      googleMapsUrl: googleMapsUrl.trim() || undefined,
      originLocation: originLocation.trim() || undefined,
      destinationLocation: destinationLocation.trim() || undefined,
      isRoute: Boolean(isRoute),
      location: address.trim() || title.trim(),
      coordinate: finalCoordToSave,
      ...(!cancellation ? {
        ...normMeta,
        currency: normMeta.originalCurrency ? 'EUR' : (trekking && cost.trim() ? currency : initialData?.currency),
        cost: normCost ?? (cost.trim() || undefined),
        acconto: normAcc ?? (acconto.trim() || undefined),
        depositPaid: normDep ?? (acconto.trim() || undefined),
        paymentStatus,
      } : {}),
      link: link.trim() || undefined,
      qrCode: qrCode.trim() || undefined,
      noteCopilota: noteCopilota.trim() || undefined,
      notes: noteCopilota.trim() || undefined,
      copilota: Boolean(noteCopilota.trim()) || initialData?.copilota || undefined,
      status,
      attachments: attachments.length > 0 ? attachments : undefined,
      platform: platform.trim() || undefined,
      openingHours
    } as any);
  };

  const calculateSaldo = () => {
    const c = parseCostToNumber(cost);
    const a = parseCostToNumber(acconto);
    return Math.max(0, c - a);
  };
  const saldo = calculateSaldo();
  const isTrekking = sottocategoria
    ? sottocategoria === 'Trekking'
    : Boolean(initialData && isTrekkingActivity(initialData));
  const isPhotoSpot = sottocategoria
    ? sottocategoria === 'Spot fotografico'
    : Boolean(initialData && isPhotoSpotActivity(initialData));
  const isPasseggiata = sottocategoria
    ? sottocategoria === 'Passeggiata'
    : Boolean(initialData && isPasseggiataActivity(initialData));

  const handleUnlinkChild = async (tappaId: string) => {
    await storageService.updateTappa(tappaId, { passeggiataId: undefined });
    setChildTappe(prev => prev.filter(t => t.id !== tappaId));
    window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'tappa', entityId: tappaId } }));
  };

  const handleLinkChild = async (tappaId: string) => {
    if (!initialData?.id || !tappaId) return;
    await storageService.updateTappa(tappaId, { passeggiataId: initialData.id });
    const allTappe = await storageService.getTappe();
    setChildTappe(allTappe.filter(t => t.passeggiataId === initialData.id));
    setSelectedTappaToLink('');
    window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'tappa', entityId: tappaId } }));
  };

  const compactEdit = Boolean(initialData?.id);
  const canManageCancellation = compactEdit && canEdit && canSeePrivateInfo && !isLockedByOther;
  const photoAttachments = attachments.filter((attachment) => attachment.type === 'image' && attachment.purpose === 'photo');

  const documentAttachments = compactEdit
    ? attachments.filter(attachment => !(attachment.type === 'image' && attachment.purpose === 'photo'))
    : attachments;
  const photoCount = photoAttachments.length === 1 ? '1 foto' : photoAttachments.length ? photoAttachments.length + ' foto' : undefined;
  const renderPhotoField = (titleText: string, subtitleText: string) => (
    <div className="space-y-3">
      <div>
        {!compactEdit && <span className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1.5">Foto</span>}
        <DropZone
          variant={photoAttachments.length > 0 ? 'compact' : 'hero'}
          accept="image/*"
          multiple
          onFilesSelected={handlePhotoFilesBatch}
          isUploading={isUploadingAttachment}
          title={titleText}
          subtitle={subtitleText}
        />
      </div>
      {compactEdit && attachmentError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{attachmentError}</p>}
      {photoAttachments.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {photoAttachments.map((attachment) => (
            <div key={attachment.id} className="relative aspect-[4/3] overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
              <img src={attachment.dataUrl} alt={attachment.name} className="h-full w-full object-cover" />
              <button
                type="button"
                onClick={() => handleRemoveAttachment(attachment.id)}
                className={'absolute right-1.5 top-1.5 rounded-full bg-slate-950/75 text-xs font-bold text-white backdrop-blur-sm '+(compactEdit?'h-11 w-11':'h-7 w-7')}
                aria-label={`Rimuovi ${attachment.name}`}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const meetingLabel = experienceProfile?.meetingTime || 'Ora di ritrovo';
  const meetingTimeField = showMeetingTime ? (
    <div className="space-y-1">
      <span className="block text-[11px] font-bold text-slate-700 dark:text-slate-300">{meetingLabel}</span>
      <TimePickerInput value={orarioRitrovo} onChange={setOrarioRitrovo} ariaLabel={meetingLabel} />
      <button type="button" className="min-h-11 text-xs font-semibold text-slate-600 underline dark:text-slate-300"
        onClick={() => { setOrarioRitrovo(''); setShowMeetingTime(false); }}>Rimuovi orario di ritrovo</button>
    </div>
  ) : (
    <button type="button" className="min-h-11 text-xs font-semibold text-slate-700 underline dark:text-slate-200"
      onClick={() => setShowMeetingTime(true)}>Aggiungi orario di ritrovo</button>
  );

  const regularNotes = !isTrekking && !isPhotoSpot && <CardBackSection title="Note Copilota" icon={MessageSquare} tone="notes" collapsible status={noteCopilota.trim()?(compactEdit?'1 nota':'Presenti'):(compactEdit?undefined:'Facoltative')} testId="activity-notes">
        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
          <span>🧭</span> Note per il Copilota (Istruzioni, Cosa portare, Promemoria)
        </label>
        <textarea
          rows={3}
          placeholder={experienceProfile?.notesPlaceholder || "es. Abbigliamento termico, ritrovo con la guida, snack, protezione solare..."}
          value={noteCopilota}
          onChange={(e) => setNoteCopilota(e.target.value)}
          className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400 resize-none"
        />
      </CardBackSection>;

  return (
    <form onSubmit={handleSubmit} className={'card-back-compact space-y-2.5 '+(compactEdit ? 'activity-editor' : 'pb-4')} data-testid="activity-back-layout">
      {(cancellation || canManageCancellation) && <div className="flex flex-wrap items-center gap-x-3 gap-y-0">
        {cancellation && <p className="text-sm font-semibold text-rose-700 dark:text-rose-300">
          Annullata{canSeePrivateInfo ? ' · ' + refundStatusLabel(cancellation) : ''}
        </p>}
        {canManageCancellation && <button
          type="button"
          className="ms-auto min-h-11 rounded-lg px-2 text-sm font-semibold text-slate-700 underline decoration-slate-400 underline-offset-2 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 dark:text-slate-200 dark:hover:text-white"
          disabled={isGeocoding || isLiveSaving || isUploadingAttachment}
          aria-haspopup="dialog"
          onClick={() => setCancellationEditorOpen(true)}
        >{cancellation ? 'Annullamento e rimborso' : 'Segna come annullata'}</button>}
      </div>}
      {isLockedByOther && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl font-bold flex gap-2 items-center animate-fade-in">
          <span className="text-base animate-pulse">⚠️</span>
          <span>Attenzione: il dispositivo "{lockedBy}" sta modificando questo elemento. Le modifiche potrebbero sovrascriversi.</span>
        </div>
      )}

      {error && (
        <div className="p-3 text-xs rounded-xl bg-rose-50 border border-rose-200 text-rose-700">
          {error}
        </div>
      )}
      


      <div className="card-back-identity grid grid-cols-[minmax(0,1fr)_minmax(6.5rem,0.65fr)] items-end gap-2">
        <div className="min-w-0"><PlaceAutocompleteInput
        value={title}
        onChange={setTitle}
        onSelectPlace={handleSelectPlace}
        biasDate={customDate}
        label={isTrekking ? 'Titolo del trekking' : isPhotoSpot ? 'Titolo dello spot' : 'Titolo Attività'}
        placeholder={isTrekking ? 'es. Sentiero panoramico' : isPhotoSpot ? 'es. Belvedere sul lago' : 'es. Museo, escursione, visita guidata...'}
        required
      /></div>
        <div className="min-w-0"><label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">Tipologia
          <select aria-label="Sottocategoria attività" value={sottocategoria} onChange={event=>setSottocategoria(event.target.value as typeof sottocategoria)} className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
            <option value="">Non specificata</option>
            {sottocategoria&&sottocategoria !== 'Escursione' && !ACTIVITY_FORM_SUBCATEGORIES.includes(sottocategoria)&&<option value={sottocategoria}>{sottocategoria}</option>}
            {ACTIVITY_FORM_SUBCATEGORIES.map(value=><option key={value} value={value}>{value}</option>)}
          </select></label></div>
      </div>

      {isTrekking && (<>
        <CardBackSection title="Percorso trekking" icon={Mountain} tone="itinerary" testId="activity-trekking">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
              <span className="block uppercase tracking-wider mb-1.5">Data *</span>
              <input type="date" value={customDate} onChange={(e) => setCustomDate(e.target.value)} required className="w-full h-11 px-3 hounigo-card-subtle rounded-xl text-sm" />
            </label>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">Ora di partenza</span>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setTimeStatus('confermato')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${timeStatus === 'confermato' ? 'bg-white dark:bg-slate-900 text-[#E11D48] dark:text-[#FF6B5F] shadow-xs font-extrabold' : 'text-slate-500 hover:text-slate-700'}`}
                  >✓ Confermato</button>
                  <button
                    type="button"
                    onClick={() => setTimeStatus('indicativo')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${timeStatus === 'indicativo' ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs' : 'text-slate-500 hover:text-slate-700'}`}
                  >~ Indicativo</button>
                </div>
              </div>
              <TimePickerInput value={orarioInizio} onChange={setOrarioInizio} ariaLabel="Ora di partenza trekking" />
              {meetingTimeField}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Distanza km</span><input type="number" min="0" step="0.1" inputMode="decimal" value={distanceKm} onChange={(e) => setDistanceKm(e.target.value)} placeholder="19,4" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Dislivello + m</span><input type="number" min="0" step="1" inputMode="numeric" value={elevationGainM} onChange={(e) => setElevationGainM(e.target.value)} placeholder="765" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Cammino ore</span><input type="number" min="0" step="1" inputMode="numeric" value={hikingHours} onChange={(e) => setHikingHours(e.target.value)} placeholder="7" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Minuti</span><input type="number" min="0" max="59" step="1" inputMode="numeric" value={hikingMinutes} onChange={(e) => setHikingMinutes(e.target.value)} placeholder="30" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
          </div>
          <div>
            <span className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1.5">Tipologia percorso</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(Object.entries(TREKKING_ROUTE_LABELS) as [TipologiaPercorsoTrekking, string][]).map(([value, label]) => (
                <button key={value} type="button" onClick={() => setRouteType(routeType === value ? '' : value)} className={`min-h-10 px-3 rounded-xl border text-xs font-semibold ${routeType === value ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900' : 'hounigo-card-subtle text-slate-700 dark:text-slate-200'}`}>{label}</button>
              ))}
            </div>
          </div>
          <label className="text-xs font-bold text-slate-700 dark:text-slate-200"><span className="block uppercase tracking-wider mb-1.5">Punto di partenza</span><input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Parcheggio, trailhead o indirizzo" className="w-full h-11 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
        </CardBackSection>
        <CardBackSection title="Quadro economico" icon={Wallet} tone="finance" testId="activity-trekking-finance">
          <fieldset disabled={Boolean(cancellation)} className="min-w-0">
          <div className={compactEdit?"grid grid-cols-1 gap-2":"grid grid-cols-[minmax(0,1fr)_7rem] gap-2"}>
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Prezzo</span><CurrencyAmountInput type="number" min="0" step="0.01" inputMode="decimal" value={cost} onValueChange={(value) => setCost(value)} placeholder="Facoltativo" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" uncertain={Boolean((initialData as { currencyUncertain?: boolean } | null | undefined)?.currencyUncertain)} currencyLabel="Valuta costo" currency={isTrekking ? currency : undefined} onCurrencyChange={isTrekking ? setCurrency : undefined} /></label>
            {!compactEdit && <p className="self-center text-[11px] text-slate-500">Scegli la valuta accanto al prezzo.</p>}
          </div>
          </fieldset>
        </CardBackSection>
        <CardBackSection title="Traccia e difficoltà" icon={MapPin} tone="itinerary" testId="activity-trekking-trace">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Link percorso o traccia</span><input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
            <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="block mb-1">Difficoltà</span><input type="text" value={difficulty} onChange={(e) => setDifficulty(e.target.value)} placeholder="Facile, media, impegnativa…" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" /></label>
          </div>
        </CardBackSection>
        <CardBackSection title="Note Copilota" icon={MessageSquare} tone="notes" collapsible status={noteCopilota.trim()?(compactEdit?'1 nota':'Presenti'):(compactEdit?undefined:'Facoltative')}>
          <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="flex items-center gap-1.5 mb-1"><span>🧭</span> Note per il Copilota</span><textarea rows={3} value={noteCopilota} onChange={(e) => setNoteCopilota(e.target.value)} placeholder="Indicazioni utili per la guida, sentiero, attrezzatura o meteo..." className="w-full p-3 hounigo-card-subtle rounded-xl text-sm resize-none" /></label>
        </CardBackSection>
        <CardBackSection title="Foto" icon={Camera} collapsible status={compactEdit?photoCount:photoAttachments.length?String(photoAttachments.length):'Facoltative'} testId="activity-photos">{renderPhotoField(compactEdit?'Aggiungi foto':'Foto facoltativa', compactEdit?'Nella card, non nel LIVE.':'Resta negli allegati e non sostituisce una traccia GPS del percorso.')}</CardBackSection>
      </>)}

      {isPhotoSpot && (<>
        <CardBackSection title="Spot fotografico" icon={Camera} tone="itinerary" testId="activity-photo-spot">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
              <span className="block uppercase tracking-wider mb-1.5">Data *</span>
              <input type="date" value={customDate} onChange={(e) => setCustomDate(e.target.value)} required className="w-full h-11 px-3 hounigo-card-subtle rounded-xl text-sm" />
            </label>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">Orario</span>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setTimeStatus('confermato')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${timeStatus === 'confermato' ? 'bg-white dark:bg-slate-900 text-[#E11D48] dark:text-[#FF6B5F] shadow-xs font-extrabold' : 'text-slate-500 hover:text-slate-700'}`}
                  >✓ Confermato</button>
                  <button
                    type="button"
                    onClick={() => setTimeStatus('indicativo')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${timeStatus === 'indicativo' ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs' : 'text-slate-500 hover:text-slate-700'}`}
                  >~ Indicativo</button>
                </div>
              </div>
              <TimePickerInput value={orarioInizio} onChange={setOrarioInizio} ariaLabel="Orario spot fotografico" />
            </div>
            <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
              <span className="block uppercase tracking-wider mb-1.5">Luogo *</span>
              <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} required placeholder="Belvedere, spiaggia o indirizzo" className="w-full h-11 px-3 hounigo-card-subtle rounded-xl text-sm" />
            </label>
          </div>
          <div>
            <span className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1.5">Fascia luce</span>
            <div className="flex flex-wrap gap-2">
              {(Object.entries(PHOTO_LIGHT_LABELS) as [FasciaLuceFotografica, string][]).map(([value, label]) => (
                <button key={value} type="button" onClick={() => setLightWindow(value)} className={`min-h-9 px-3 rounded-full border text-xs font-semibold ${lightWindow === value ? 'bg-[#FF6B5F] text-white border-[#FF6B5F]' : 'hounigo-card-subtle text-slate-700 dark:text-slate-200'}`}>{label}</button>
              ))}
            </div>
          </div>
          <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
            <span className="block uppercase tracking-wider mb-1.5">Soggetto *</span>
            <input type="text" value={photoSubject} onChange={(e) => setPhotoSubject(e.target.value)} required placeholder="Paesaggio, skyline, aurora, ritratto…" className="w-full h-11 px-3 hounigo-card-subtle rounded-xl text-sm" />
          </label>
        </CardBackSection>
        <CardBackSection title="Coordinate" icon={MapPin} collapsible status={latitude&&longitude?'Presenti':'Facoltative'}>
          <div>
            <span className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1.5">Coordinate facoltative</span>
            <div className="grid grid-cols-2 gap-3">
              <input type="text" inputMode="decimal" value={latitude} onChange={(e) => { setLatitude(e.target.value); setCoordinate(undefined); }} placeholder="Latitudine" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" aria-label="Latitudine" />
              <input type="text" inputMode="decimal" value={longitude} onChange={(e) => { setLongitude(e.target.value); setCoordinate(undefined); }} placeholder="Longitudine" className="w-full h-10 px-3 hounigo-card-subtle rounded-xl text-sm" aria-label="Longitudine" />
            </div>
          </div>
        </CardBackSection>
        <CardBackSection title="Note Copilota" icon={MessageSquare} tone="notes" collapsible status={noteCopilota.trim()?(compactEdit?'1 nota':'Presenti'):(compactEdit?undefined:'Facoltative')}>
          <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300"><span className="flex items-center gap-1.5 mb-1"><span>🧭</span> Note per il Copilota</span><textarea rows={3} value={noteCopilota} onChange={(e) => setNoteCopilota(e.target.value)} placeholder="Accesso, punto esatto, composizione, attrezzatura o meteo..." className="w-full p-3 hounigo-card-subtle rounded-xl text-sm resize-none" /></label>
        </CardBackSection>
        <CardBackSection title="Foto dello spot" icon={Camera} tone="itinerary">{renderPhotoField('Aggiungi foto dello spot', 'La prima foto diventa la copertina della card.')}</CardBackSection>
      </>)}

      {!isTrekking && !isPhotoSpot && <>
      <CardBackSection title={isPasseggiata?'Passeggiata':sottocategoria==='Museo'?'Visita al museo':sottocategoria==='Tour Guidato'?'Tour e ritrovo':sottocategoria==='Adrenalina'?'Avventura e ritrovo':(experienceProfile?.section || 'Programma')} icon={CalendarDays} tone="itinerary" testId="activity-program">
      <div className="card-back-date-pair grid grid-cols-2 gap-2 [&>div]:min-w-0">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Data Inizio *
          </label>
          <input
            type="date"
            value={customDate}
            onChange={(e) => setCustomDate(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] transition-colors"
            required
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Data Fine (Opzionale)
          </label>
          <input
            type="date"
            value={endDate}
            min={customDate || undefined}
            onChange={(e) => setEndDate(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] transition-colors"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">Orari Evento</span>
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-[10px] font-bold">
            <button
              type="button"
              onClick={() => setTimeStatus('confermato')}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${timeStatus === 'confermato' ? 'bg-white dark:bg-slate-900 text-[#E11D48] dark:text-[#FF6B5F] shadow-xs font-extrabold' : 'text-slate-500 hover:text-slate-700'}`}
            >✓ Confermato</button>
            <button
              type="button"
              onClick={() => setTimeStatus('indicativo')}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${timeStatus === 'indicativo' ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs' : 'text-slate-500 hover:text-slate-700'}`}
            >~ Indicativo</button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            {experienceProfile?.startTime || 'Ore Inizio'}
          </label>
          <TimePickerInput value={orarioInizio} onChange={setOrarioInizio} ariaLabel={experienceProfile?.startTime || "Ora inizio"} />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Durata (es. 2h)
          </label>
          <input
            type="text"
            placeholder="es. 2h 15m"
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F]"
          />
        </div>
      </div>
      {meetingTimeField}

      {/* Indirizzo e Link Maps separati */}
      <div className="space-y-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            {experienceProfile?.addressLabel || 'Punto di Ritrovo / Indirizzo leggibile'}
          </label>
          <input
            type="text"
            aria-label={experienceProfile?.addressLabel || "Punto di ritrovo"}
            placeholder={experienceProfile?.addressPlaceholder || "es. Molo 4, Marina Grande o Piazza Duomo"}
            value={address}
            onChange={(e) => {
              const extracted = extractMapsUrlFromText(e.target.value);
              if (extracted.mapsUrl) {
                setAddress(extracted.cleanText);
                setGoogleMapsUrl(extracted.mapsUrl);
                if (extracted.isRoute) {
                  setIsRoute(true);
                  if (extracted.origin) setOriginLocation(extracted.origin);
                  if (extracted.destination) setDestinationLocation(extracted.destination);
                }
              } else {
                setAddress(e.target.value);
              }
            }}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Link Google Maps (separato)
          </label>
          <input
            type="url"
            placeholder="es. https://maps.app.goo.gl/... o https://www.google.com/maps/..."
            value={googleMapsUrl}
            onChange={(e) => setGoogleMapsUrl(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400"
          />
        </div>
      </div>

      </CardBackSection>

      {/* Dettagli specifici per Passeggiata e Tappe subordinate */}
      {isPasseggiata && (
        <CardBackSection title="Percorso e tappe collegate" icon={Footprints} tone="itinerary" testId="activity-walk">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200 uppercase tracking-wider flex items-center gap-1.5">
              <span>🚶</span> Percorso Passeggiata
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs text-emerald-800 dark:text-emerald-300 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={isRoute}
                onChange={(e) => setIsRoute(e.target.checked)}
                className="rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>Percorso a piedi con indicazioni stradali (Directions)</span>
            </label>
          </div>

          {isRoute && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wider mb-1">
                  Origine / Partenza
                </label>
                <input
                  type="text"
                  placeholder="es. Bridge of Remembrance"
                  value={originLocation}
                  onChange={(e) => setOriginLocation(e.target.value)}
                  className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wider mb-1">
                  Destinazione / Arrivo
                </label>
                <input
                  type="text"
                  placeholder="es. New Regent Street"
                  value={destinationLocation}
                  onChange={(e) => setDestinationLocation(e.target.value)}
                  className="w-full h-10 px-3 bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800 rounded-xl text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:border-[#FF6B5F]"
                />
              </div>
            </div>
          )}

          {initialData?.id && (
            <div className="pt-2 border-t border-emerald-200/70 dark:border-emerald-800/50 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200 uppercase tracking-wider">
                  Tappe subordinate collegate ({childTappe.length})
                </span>
                <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  Ordinamento cronologico
                </span>
              </div>

              {childTappe.length > 0 ? (
                <div className="space-y-1.5">
                  {childTappe.map(t => (
                    <div key={t.id} className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-800 border border-emerald-100 dark:border-emerald-900/60 rounded-xl text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/40 px-1.5 py-0.5 rounded">
                          {t.orario || (t as any).time || '--:--'}
                        </span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">{t.titolo}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleUnlinkChild(t.id)}
                        className="px-2 py-1 text-[11px] font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors cursor-pointer"
                        title="Scollega da questa passeggiata (la tappa non verrà cancellata)"
                      >
                        Scollega
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500 italic">
                  Nessuna tappa subordinata collegata. Puoi associare tappe di questo giorno dal selettore qui sotto o dalla schermata della singola tappa.
                </p>
              )}

              {availableTappeForDay.filter(t => !t.passeggiataId).length > 0 && (
                <div className="flex gap-2 pt-1">
                  <select
                    value={selectedTappaToLink}
                    onChange={(e) => setSelectedTappaToLink(e.target.value)}
                    className="flex-1 h-9 px-2.5 bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800 rounded-lg text-xs"
                  >
                    <option value="">+ Collega una tappa del giorno a questa passeggiata...</option>
                    {availableTappeForDay.filter(t => !t.passeggiataId).map(t => (
                      <option key={t.id} value={t.id}>
                        {t.orario ? `${t.orario} · ` : ''}{t.titolo}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedTappaToLink}
                    onClick={() => handleLinkChild(selectedTappaToLink)}
                    className="px-3 h-9 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white rounded-lg text-xs font-bold transition-all cursor-pointer"
                  >
                    Collega
                  </button>
                </div>
              )}
            </div>
          )}
        </CardBackSection>
      )}

      <CardBackSection title="Quadro economico" icon={Wallet} tone="finance" testId="activity-finance">
      <fieldset disabled={Boolean(cancellation)} className="min-w-0">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Costo totale e valuta</label>
            <CurrencyAmountInput
              type="text"
              placeholder="es. 180"
              value={cost}
              onValueChange={(value) => setCost(value)}
              className="w-full h-10 px-3 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:border-[#FF6B5F]"
            uncertain={Boolean((initialData as { currencyUncertain?: boolean } | null | undefined)?.currencyUncertain)} currencyLabel="Valuta costo" currency={isTrekking ? currency : undefined} onCurrencyChange={isTrekking ? setCurrency : undefined} />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Acconto versato e valuta</label>
            <CurrencyAmountInput
              type="text"
              placeholder="es. 50"
              value={acconto}
              onValueChange={(value) => setAcconto(value)}
              className="w-full h-10 px-3 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:border-[#FF6B5F]"
            uncertain={Boolean((initialData as { currencyUncertain?: boolean } | null | undefined)?.currencyUncertain)} currencyLabel="Valuta acconto" />
          </div>
        </div>

        <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-200">
          <div className="text-xs font-semibold text-slate-600">
            {cancellation ? 'Saldo non più dovuto' : <>Saldo Rimanente: <span className={`font-bold ${saldo > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>{formatDraftBalance(cost, acconto)}</span></>}
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="saldato-toggle" className="text-xs font-bold text-slate-700 cursor-pointer">Saldato</label>
            <input
              id="saldato-toggle"
              type="checkbox"
              checked={paymentStatus === 'saldato'}
              onChange={(e) => {
            const checked = e.target.checked;
            setPaymentStatus(checked ? 'saldato' : 'da_saldare');
            if (checked && cost) {
                setAcconto(cost);
            } else {
                setAcconto('0');
            }
            setStatus(checked ? 'prenotato' : 'da_valutare'); // 'prenotato' in Attivita means confirmed basically. Or 'completato' if it exists.
        }}
              className="w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
            />
          </div>
        </div>
      </fieldset>
      </CardBackSection>

      {!compactEdit && (<CardBackSection title="Prenotazione e biglietti" icon={Ticket} collapsible status={platform||link||qrCode?'Presenti':compactEdit?undefined:'Facoltativi'} testId="activity-booking">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Piattaforma di prenotazione
          </label>
          <BookingPlatformInput
            type="text"
            value={platform}
            onValueChange={setPlatform}
            aria-label="Piattaforma di prenotazione"
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F]"
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Pass / Voucher URL
          </label>
          <input
            type="text"
            placeholder="Link o codice"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F]"
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            QR Code / PNR
          </label>
          <input
            type="text"
            placeholder="Codice a barre testuale"
            value={qrCode}
            onChange={(e) => setQrCode(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F]"
          />
        </div>
      </div>

      </CardBackSection>)}
      </>}

      {compactEdit && regularNotes}
      {compactEdit && !isTrekking && !isPhotoSpot && (
        <CardBackSection title="Foto" icon={Camera} collapsible status={photoCount} testId="activity-photos">
          {renderPhotoField('Aggiungi foto', 'Nella card, non nel LIVE.')}
        </CardBackSection>
      )}

      {/* Documenti accessibili anche nelle sottocategorie speciali. */}
      {!compactEdit && (<CardBackSection title="Allegati offline" icon={Ticket} collapsible status={documentAttachments.length?(compactEdit?documentAttachments.length+' file':String(documentAttachments.length)):compactEdit?undefined:'Nessuno'} testId="activity-attachments">
        <div className="flex items-center justify-between">
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
              📎 Biglietto PDF &amp; File QR Code
            </label>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Carica il documento originale ricevuto dall'organizzatore (PDF o immagine con QR). Disponibile 100% offline.
            </p>
          </div>
          <DropZone
            variant="button"
            onFilesSelected={handleFilesBatch}
            isUploading={isUploadingAttachment}
            title="+ Allega File"
            className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold border-none"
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

        {storageWarning && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <span>⚠️</span>
              <span>{storageWarning}</span>
            </span>
            <button
              type="button"
              onClick={() => setStorageWarning('')}
              className="text-amber-700 font-bold ml-2 hover:opacity-80"
            >
              ✕
            </button>
          </div>
        )}

        {attachmentError && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <span>🚫</span>
              <span>{attachmentError}</span>
            </span>
            <button
              type="button"
              onClick={() => setAttachmentError('')}
              className="text-rose-600 font-bold ml-2 hover:opacity-80"
            >
              ✕
            </button>
          </div>
        )}

        {documentAttachments.length > 0 ? (
          <div className="space-y-2">
            {documentAttachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-white border border-slate-200 shadow-2xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    onClick={() => handleOpenPdf(att.dataUrl, att.name)}
                    className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700 text-base shrink-0 cursor-pointer hover:bg-amber-100 transition-colors"
                    title="Tocca per aprire"
                  >
                    {att.type === 'pdf' ? '📄' : '🖼️'}
                  </div>
                  <div className="min-w-0">
                    <p
                      onClick={() => handleOpenPdf(att.dataUrl, att.name)}
                      className="text-xs font-bold text-slate-900 truncate cursor-pointer hover:text-amber-700"
                      title={att.name}
                    >
                      {att.name}
                    </p>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {formatFileSize(att.size)} • <span className="text-emerald-600 font-medium">Offline</span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleOpenPdf(att.dataUrl, att.name)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
                    title="Apri documento"
                  >
                    Apri ↗
                  </button>
                  <a
                    href={att.dataUrl}
                    download={att.name}
                    className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold transition-colors cursor-pointer"
                    title="Scarica file originale"
                  >
                    Scarica ↓
                  </a>
                  <button
                    type="button"
                    onClick={() => handleRemoveAttachment(att.id)}
                    className="w-7 h-7 rounded-lg text-rose-500 hover:bg-rose-50 flex items-center justify-center font-bold text-xs cursor-pointer"
                    title="Rimuovi allegato"
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}

            <DropZone
              variant="compact"
              onFilesSelected={handleFilesBatch}
              isUploading={isUploadingAttachment}
              title="Trascina qui altri biglietti o QR code"
              subtitle="oppure clicca per selezionare dalla cartella"
            />
          </div>
        ) : (
          <DropZone
            variant="hero"
            onFilesSelected={handleFilesBatch}
            isUploading={isUploadingAttachment}
            title="Trascina qui il tuo Biglietto, Pass o QR Code"
            subtitle="Rilascia direttamente dal desktop oppure clicca per sfogliare la cartella (PDF o immagini)."
          />
        )}
      </CardBackSection>)}

      <CardBackSection title={compactEdit ? "Impostazioni avanzate" : "Aperture e fuso orario"} icon={Settings2} collapsible status={compactEdit ? undefined : openingHours||timeZone?'Presenti':'Facoltativi'} testId="activity-details">
      <OpeningHoursFields value={openingHours} onChange={setOpeningHours} date={customDate} time={orarioInizio || orarioRitrovo} />

      <TimeZoneInput value={timeZone} onChange={setTimeZone} label="Fuso orario dell'attività" />
      {timeStatus === 'confermato' && (orarioInizio || orarioRitrovo).trim() && !timeZone.trim() && (
        <p className="text-[11px] text-slate-500 -mt-2">
          Per i promemoria Push, se la località non contiene una città riconosciuta o una tappa del giorno, seleziona qui il fuso IANA (es. Europe/Rome).
        </p>
      )}

      </CardBackSection>

      {!compactEdit && regularNotes}
      {initialData && !compactEdit && <ActivityQuickActions key={initialData.id} activity={initialData} canSeeTickets={canSeePrivateInfo} />}
      <FormActionButtons
        isEditing={Boolean(initialData)}
        compactEdit={compactEdit}
        quickActions={initialData && compactEdit ? <ActivityQuickActions key={initialData.id} activity={initialData} canSeeTickets={canSeePrivateInfo} compact onOpenTicketEditor={() => setShowTicketEditor(true)} /> : undefined}
          liveShare={initialData?.id && !cancellation ? { cardType: 'attivita', savedPhotos: attachments, cardId: String(initialData.id), title: initialData.title, date: initialData.date || initialData.dayId?.replace(/^day_/, '') } : undefined}
        isSubmitting={isGeocoding || isLiveSaving || isUploadingAttachment}
        liveSubmissionRef={liveSubmissionRef}
        submitLabel={initialData ? 'Aggiorna' : 'Crea Attività'}
        submittingLabel="Salvataggio in corso..."
        itemName={title.trim() || initialData?.title || 'questa attività'}
        onCancel={onCancel}
        onDelete={onDelete}
      />
      {cancellationEditorOpen && cancellationActivity && canManageCancellation && <ActivityCancellationDialog
        activity={cancellationActivity}
        onClose={() => setCancellationEditorOpen(false)}
        onSaved={(item) => { setCancellationPatch(item); setCancellationEditorOpen(false); }}
      />}
      {showTicketEditor && compactEdit && initialData && canSeePrivateInfo && <AttivitaTicketsModal
        isOpen
        onClose={() => setShowTicketEditor(false)}
        activity={{ ...initialData, title, qrCode, attachments: documentAttachments }}
        draft={{
          isUploading: isUploadingAttachment,
          error: attachmentError,
          storageWarning,
          onAddFiles: handleFilesBatch,
          onRemoveFile: handleRemoveAttachment,
          fields: <details className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <summary className="cursor-pointer font-semibold">Dati della prenotazione</summary>
            <div className="mt-3 space-y-3">
              <label className="block text-xs font-semibold">Piattaforma di prenotazione
                <BookingPlatformInput type="text" value={platform} onValueChange={setPlatform}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900" />
              </label>
              {!isTrekking && <label className="block text-xs font-semibold">Link voucher
                <input type="text" value={link} onChange={e => setLink(e.target.value)}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900" />
              </label>}
              <label className="block text-xs font-semibold">Codice QR o PNR
                <input type="text" value={qrCode} onChange={e => setQrCode(e.target.value)}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900" />
              </label>
            </div>
          </details>
        }}
      />}
    </form>
  );
}
