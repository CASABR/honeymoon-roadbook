import CardAtmosphere from './CardAtmosphere';
import { canQuickCancelActivity, cancellationPayment, refundStatusLabel } from '../../utils/activityCancellation';
import { Clock3, Footprints, Handshake, Mountain, Route, TrendingUp } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import UniversalCopilotaModal from '../modals/UniversalCopilotaModal';
import { storageService } from '../../storage/storageService';
import type { Attivita, Tappa } from '../../types';
import { resolveEntityMapUrl, hasReliableGeoDestination, getMapsActionLabel } from '../../utils/mapsHelper';
import GoogleMapsIcon from '../icons/GoogleMapsIcon';
import { formatRecordedCardPrice } from '../../utils/priceHelper';
import ActivityCancellationDialog from '../modals/ActivityCancellationDialog';
import CardRecordedPrice from './CardRecordedPrice';
import { useConfirmedPriceEntity } from './useConfirmedPriceEntity';
import AttivitaTicketsModal from '../modals/AttivitaTicketsModal';
import QRCodeModal from '../modals/QRCodeModal';
import { formatDateIT } from '../../utils/tripDates';
import { processFileForAttachment } from '../../utils/fileAttachment';
import { formatHikingDuration, isPhotoSpotActivity, isTrekkingActivity, isPasseggiataActivity, getDisplaySubcategory, PHOTO_LIGHT_LABELS, TREKKING_ROUTE_LABELS } from '../../utils/activityType';
import OpeningHoursBadge from '../common/OpeningHoursBadge';
import { useDeviceRole } from '../../utils/useDeviceRole';
import CardHeaderTimeBadge from './CardHeaderTimeBadge';
import { confirmCardTime } from '../../utils/cardTimeConfirmation';
import { TripPhotoShareActions } from '../common/ShareTripPhotoButton';

interface AttivitaCardProps {
  activity: Attivita;
  onEdit: () => void;
  onDelete?: () => void;
  onDetail?: () => void;
  onDuplicate?: () => void;
  onUpdate?: (updated: Attivita) => void;
  variant?: 'compact' | 'full';
}

function buildVerifiedRoutePath(activity: Attivita): string | null {
  const points = activity.routePreview?.verified
    ? activity.routePreview.coordinates.filter(point => Number.isFinite(point.lat) && Number.isFinite(point.lng))
    : [];
  if (points.length < 2) return null;

  const latitudes = points.map(point => point.lat);
  const longitudes = points.map(point => point.lng);
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  const minLng = Math.min(...longitudes);
  const maxLng = Math.max(...longitudes);
  const latRange = Math.max(maxLat - minLat, 0.000001);
  const lngRange = Math.max(maxLng - minLng, 0.000001);

  return points.map((point, index) => {
    const x = 12 + ((point.lng - minLng) / lngRange) * 216;
    const y = 68 - ((point.lat - minLat) / latRange) * 56;
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
}

function getTrekkingDistanceKm(activity: Attivita): number | null {
  if (activity.distanceKm != null && activity.distanceKm > 0) return activity.distanceKm;
  const legacyText = `${activity.notes || ''} ${activity.noteCopilota || ''}`;
  const match = legacyText.match(/\b(\d{1,3}(?:[.,]\d+)?)\s*km\b/i);
  if (!match) return null;
  const parsed = Number(match[1].replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export default function AttivitaCard({ activity, onEdit, onDetail, onDuplicate, onUpdate }: AttivitaCardProps) {
  const { canEdit, canSeePrivateInfo: deviceCanSeePrivate } = useDeviceRole();
  const isExternalLiveView = typeof window !== 'undefined' && (
    new URLSearchParams(window.location.search).get('live') === '1' ||
    new URLSearchParams(window.location.search).get('live') === 'true' ||
    new URLSearchParams(window.location.search).get('view') === 'live' ||
    (window.location.hash || '').toLowerCase().includes('live')
  );
  const canSeePrivateInfo = !isExternalLiveView && deviceCanSeePrivate;

  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const initialCopilot = (activity as any).noteCopilota || (activity as any).notes || '';
  const [copilotNotes, setCopilotNotes] = useState<string>(initialCopilot);
  const [isExpanded, setIsExpanded] = useState(false);
  const [childTappe, setChildTappe] = useState<Tappa[]>(activity.childTappe || []);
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
      const currentAtts = (activity.attachments || []).filter(a => a.purpose !== 'photo');
      const updated = {
        ...activity,
        attachments: [...currentAtts, photoAtt],
        updatedAt: Date.now()
      };
      await storageService.saveActivity(updated);
      if (typeof onUpdate === 'function') onUpdate(updated);
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'attivita', data: updated } }));
    } catch (err) {
      console.error('Errore caricamento foto drag-and-drop:', err);
    }
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const processed = await processFileForAttachment(file);
      const photoAtt: any = { ...processed, purpose: 'photo' };
      const currentAtts = (activity.attachments || []).filter(a => a.purpose !== 'photo');
      const updated = {
        ...activity,
        attachments: [...currentAtts, photoAtt],
        updatedAt: Date.now()
      };
      await storageService.saveActivity(updated);
      if (typeof onUpdate === 'function') onUpdate(updated);
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'attivita', data: updated } }));
    } catch (err) {
      console.error('Errore selezione foto:', err);
    }
  };

  useEffect(() => {
    const nextNotes = (activity as any).noteCopilota || (activity as any).notes || '';
    setCopilotNotes(nextNotes);
  }, [activity]);

  useEffect(() => {
    if (activity.childTappe) {
      setChildTappe(activity.childTappe);
    } else if (activity.id && (activity.sottocategoria === 'Passeggiata' || isPasseggiataActivity(activity))) {
      storageService.getTappe().then(tappe => {
        const linked = tappe.filter(t => t.passeggiataId === activity.id);
        setChildTappe(linked);
      }).catch(() => {});
    }
  }, [activity]);

  const hasCopilotNotes = Boolean(copilotNotes.trim());

  const [priceActivity,commitPriceActivity,isCurrentPriceScope,resetLocalPrice] = useConfirmedPriceEntity(activity, 'attivita');
  const paymentInfo = cancellationPayment(priceActivity);
  const [cancellationOpen, setCancellationOpen] = useState(false);
  const publishActivityUpdate = (updated: Attivita) => {
    commitPriceActivity(updated);
    onUpdate?.(updated);
    window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'attivita', data: updated } }));
  };
  const handleTogglePayment = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canEdit || !canSeePrivateInfo || priceActivity.cancellation) return;
    try { publishActivityUpdate(await storageService.toggleActivityPayment(priceActivity)); }
    catch (error) { resetLocalPrice(); throw error; }
  };
  const handleHoldPrice = async () => {
    if (!canEdit || !canSeePrivateInfo || priceActivity.cancellation) return;
    // Unpaid cards can be skipped in one gesture. Never infer a refund on paid or uncertain cards.
    if (!canQuickCancelActivity(priceActivity)) { setCancellationOpen(true); return; }
    try { publishActivityUpdate(await storageService.setActivityCancellation(priceActivity, { reason: 'viaggiatore', refundStatus: 'nessun_addebito' }, { requireUnpaid: true })); }
    catch (error) { resetLocalPrice(); throw error; }
  };

  const quickRestore = priceActivity.cancellation?.refundStatus === 'nessun_addebito' &&
    canQuickCancelActivity({ ...priceActivity, cancellation: null }) &&
    !priceActivity.cancellation.paidEurCents && !priceActivity.cancellation.refundEurCents;
  const handleRestorePrice = async () => {
    if (!canEdit || !canSeePrivateInfo || !priceActivity.cancellation) return;
    if (!quickRestore) { setCancellationOpen(true); return; }
    try { publishActivityUpdate(await storageService.setActivityCancellation(priceActivity, null, { restorePaid: true })); }
    catch (error) { resetLocalPrice(); throw error; }
  };

  const [isTicketsOpen, setIsTicketsOpen] = useState(false);
  const [isQRModalOpen, setIsQRModalOpen] = useState(false);

  const mapLink = resolveEntityMapUrl({
    coordinate: activity.coordinate,
    googleMapsUrl: activity.googleMapsUrl,
    link: activity.link,
    address: activity.address,
    location: activity.location,
    title: activity.title,
  });
  const startTime = activity.orarioInizio || activity.time;
  const meetingTime = activity.orarioRitrovo;
  const hasDistinctMeetingTime = Boolean(meetingTime && startTime && meetingTime.trim() !== startTime.trim());
  const displayTime = startTime || meetingTime;

  const isTrekking = isTrekkingActivity(activity);
  const isPhotoSpot = isPhotoSpotActivity(activity);
  const heroImage = activity.attachments?.find((attachment) => attachment.type === 'image' && attachment.purpose === 'photo');
  const hikingDuration = formatHikingDuration(activity.hikingDurationMinutes) || activity.duration || null;
  const trekkingDistanceKm = getTrekkingDistanceKm(activity);
  const verifiedRoutePath = buildVerifiedRoutePath(activity);
  const displayLocation = activity.address || activity.location;

  const isMeetingDiscrepancy = Boolean(
    activity.orarioRitrovo && activity.orarioInizio && activity.orarioRitrovo > activity.orarioInizio
  );

  const hasQrOrAttachment = Boolean(
    activity.qrCode?.trim() ||
    (activity as any).ticketUrl?.trim() ||
    activity.attachments?.some((attachment) => Boolean(attachment.dataUrl?.trim())) ||
    ((activity as any).tickets && (activity as any).tickets.length > 0)
  );

  const subcategoryLabel = isTrekking
    ? 'Trekking'
    : isPhotoSpot
    ? 'Spot fotografico'
    : (getDisplaySubcategory(activity.sottocategoria) || activity.category || '');

  const headerIcon = isTrekking ? '△' : isPhotoSpot ? '📸' : '📌';

  const isConfirmed = Boolean(displayTime) && activity.timeStatus === 'confermato';
  const headerTimeSummary = hasDistinctMeetingTime
    ? `${meetingTime} → ${startTime}`
    : displayTime
    ? `Ore ${displayTime}`
    : '';

  return (
    <>
      <div
        onClick={canEdit ? onEdit : onDetail}
        data-trekking-card={isTrekking ? 'true' : undefined}
        className={`hounigo-ds-card ${isPhotoSpot ? "hounigo-ds-cat-tappa" : "hounigo-ds-cat-attivita"} cursor-pointer`}
      >
        {/* 1. HEADER: TARGA CATEGORIA OTTANIO/TURCHESE E CARTELLINO ORARIO */}
        <div className={`hounigo-ds-card-header ${isPhotoSpot ? "hounigo-ds-header-tappa" : "hounigo-ds-header-attivita"}`}>
          <div className="hounigo-ds-header-top">
            <div className="hounigo-ds-header-cat">
              <span aria-hidden="true" className="text-xs">{headerIcon}</span>
              <span>{isPhotoSpot ? "Tappa" : "Attività"}</span>
              {subcategoryLabel && (
                <>
                  <span className="opacity-45">·</span>
                  <span className="font-bold tracking-wide break-words">
                    {subcategoryLabel}
                  </span>
                </>
              )}
              {activity.platform && (
                <>
                  <span className="opacity-45">·</span>
                  <span className="font-bold tracking-wide break-words">
                    {activity.platform}
                  </span>
                </>
              )}
            </div>

            <CardHeaderTimeBadge
              onToggleStatus={canEdit && Boolean(displayTime) ? async target => {
                const updated = await confirmCardTime(activity, () => storageService.getActivities(), item => storageService.saveActivity(item), item => (item.orarioInizio || item.time || item.orarioRitrovo || ''), item => [item.orarioInizio,item.time,item.orarioRitrovo].join('|'), target);
                onUpdate?.(updated);
                window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'attivita', data: updated } }));
              } : undefined}
              label={headerTimeSummary}
              status={displayTime ? (isConfirmed ? 'confermato' : 'indicativo') : undefined}
              title={displayTime ? (isConfirmed ? 'Orario confermato' : 'Orario indicativo') : undefined}
            />
          </div>

          {isMeetingDiscrepancy && (
            <div className="hounigo-ds-header-subrow text-amber-900 dark:text-amber-300">
              <span>
                ATTENZIONE: Ritrovo ({activity.orarioRitrovo}) successivo all&apos;inizio ({activity.orarioInizio}) — da verificare
              </span>
            </div>
          )}
        </div>

        {/* 2. BODY: TITOLO, TRACCIATO LUOGO/RITROVO E CASELLARIO OPERATIVO */}
        <div className="hounigo-ds-card-body">
          {!isPhotoSpot && <CardAtmosphere kind="explore" attachments={canSeePrivateInfo ? activity.attachments : undefined} />}
          <h3 className="font-extrabold text-base sm:text-[17px] leading-snug tracking-tight text-slate-900 dark:text-white break-words">
            {activity.title}
          </h3>

          {(displayLocation || (activity.originLocation && activity.destinationLocation)) && (
            <div className="hounigo-ds-route-track">
              {activity.originLocation && activity.destinationLocation ? (
                <>
                  <div className="hounigo-ds-route-stop">
                    <span className="hounigo-ds-route-kicker">Da</span>
                    <span className="font-bold text-slate-900 dark:text-white break-words">
                      {activity.originLocation}
                    </span>
                  </div>
                  <div className="hounigo-ds-route-stop hounigo-ds-route-stop-end">
                    <span className="hounigo-ds-route-kicker">A</span>
                    <span className="font-bold text-slate-900 dark:text-white break-words">
                      {activity.destinationLocation}
                    </span>
                  </div>
                </>
              ) : (
                <div className="hounigo-ds-route-stop hounigo-ds-route-stop-end">
                  <span className="hounigo-ds-route-kicker">
                    {hasDistinctMeetingTime ? 'Ritrovo' : 'Luogo'}
                  </span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200 break-words">
                    {displayLocation}
                  </span>
                </div>
              )}
            </div>
          )}

          {isTrekking && (
            <>
              {verifiedRoutePath && (
                <div data-trekking-route-preview className="relative h-16 overflow-hidden rounded-lg border border-emerald-200/80 bg-[#F4F1E8] dark:border-emerald-900/60 dark:bg-slate-900 mt-0.5">
                  <svg viewBox="0 0 240 80" className="h-full w-full" role="img" aria-label="Anteprima della traccia GPS verificata">
                    <path d={verifiedRoutePath} fill="none" stroke="#FF6B5F" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="absolute bottom-1.5 left-2 rounded bg-white/95 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-emerald-900 dark:bg-slate-950/90 dark:text-emerald-300">
                    Traccia GPS verificata
                  </span>
                </div>
              )}

              {(trekkingDistanceKm || (activity.elevationGainM != null && activity.elevationGainM > 0) || hikingDuration || activity.difficulty || activity.routeType) && (
                <ul data-testid="trekking-fast-facts" aria-label="Dettagli del trekking"
                  className="flex list-none flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg bg-teal-50/70 px-2 py-1.5 text-xs leading-snug text-teal-950 dark:bg-teal-950/40 dark:text-teal-100">
                  {trekkingDistanceKm && (
                    <li className="inline-flex items-center gap-1 whitespace-nowrap font-semibold">
                      <Footprints size={14} aria-hidden="true" /><span className="sr-only">Distanza:</span>
                      {trekkingDistanceKm.toLocaleString('it-IT')} km
                    </li>
                  )}
                  {hikingDuration && (
                    <li className="inline-flex items-center gap-1 font-semibold">
                      <Clock3 size={14} className="shrink-0" aria-hidden="true" /><span className="sr-only">Durata:</span>
                      {hikingDuration}
                    </li>
                  )}
                  {activity.elevationGainM != null && activity.elevationGainM > 0 && (
                    <li className="inline-flex items-center gap-1 whitespace-nowrap font-semibold">
                      <TrendingUp size={14} aria-hidden="true" /><span className="sr-only">Dislivello:</span>
                      +{activity.elevationGainM.toLocaleString('it-IT')} m
                    </li>
                  )}
                  {activity.difficulty && (
                    <li className="inline-flex min-w-0 items-center gap-1">
                      <Mountain size={14} className="shrink-0" aria-hidden="true" /><span className="sr-only">Difficoltà:</span>
                      <span className="break-words">{activity.difficulty}</span>
                    </li>
                  )}
                  {activity.routeType && (
                    <li className="inline-flex min-w-0 items-center gap-1">
                      <Route size={14} className="shrink-0" aria-hidden="true" /><span className="sr-only">Tracciato:</span>
                      <span className="break-words">{TREKKING_ROUTE_LABELS[activity.routeType]}</span>
                    </li>
                  )}
                </ul>
              )}
            </>
          )}

          {isPhotoSpot && (
            <div className="space-y-2 mt-1">
              <div
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setIsDraggingPhoto(true); }}
                onDragLeave={(e) => { e.preventDefault(); e.stopPropagation(); setIsDraggingPhoto(false); }}
                onDrop={handlePhotoDrop}
                onClick={(e) => { e.stopPropagation(); photoInputRef.current?.click(); }}
                className={`relative rounded-xl overflow-hidden cursor-pointer transition ${
                  heroImage
                    ? 'h-32 sm:h-36 border border-slate-200 dark:border-slate-800'
                    : `p-3 border border-dashed text-center flex items-center justify-center gap-2 ${
                        isDraggingPhoto
                          ? 'border-[#FF6B5F] bg-rose-50/60 dark:bg-rose-950/40 text-[#FF6B5F]'
                          : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100 text-slate-500 dark:text-slate-400'
                      }`
                }`}
                title="Trascina una foto o tocca per caricarla"
              >
                {heroImage ? (
                  <>
                    <img src={heroImage.dataUrl} alt={activity.title} className="h-full w-full object-cover" />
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

              {(activity.lightWindow || activity.photoSubject) && (
                <div className="hounigo-ds-spec-grid">
                  {activity.lightWindow && (
                    <div className="hounigo-ds-spec-cell">
                      <span className="hounigo-ds-spec-label">Finestra luce</span>
                      <span className="hounigo-ds-spec-value font-bold text-[#FF6B5F]">
                        {PHOTO_LIGHT_LABELS[activity.lightWindow] || activity.lightWindow}
                      </span>
                    </div>
                  )}
                  {activity.photoSubject && (
                    <div className="hounigo-ds-spec-cell">
                      <span className="hounigo-ds-spec-label">Soggetto</span>
                      <span className="hounigo-ds-spec-value">{activity.photoSubject}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {canEdit && <TripPhotoShareActions attachments={activity.attachments} source={{type:'attivita',id:String(activity.id),title:activity.title,date:activity.date || activity.dayId?.replace(/^day_/, '')}} />}

          {!isTrekking && !isPhotoSpot && (hasDistinctMeetingTime || activity.duration || activity.endDate) && (
            <div className="flex items-center gap-2 flex-wrap text-xs text-slate-700 dark:text-slate-300 py-0.5 px-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 font-mono">
              {hasDistinctMeetingTime && (
                <span className="inline-flex items-center gap-1">
                  <span className="text-[10px] font-sans font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Ritrovo</span>
                  <strong className={isConfirmed ? 'text-[#E11D48] dark:text-[#FF6B5F] font-black' : 'text-slate-900 dark:text-white'}>{meetingTime}</strong>
                </span>
              )}
              {hasDistinctMeetingTime && startTime && (
                <>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="text-[10px] font-sans font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Inizio</span>
                    <strong className={isConfirmed ? 'text-[#E11D48] dark:text-[#FF6B5F] font-black' : 'text-slate-900 dark:text-white'}>{startTime}</strong>
                  </span>
                </>
              )}
              {activity.duration && (
                <>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="text-[10px] font-sans font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Durata</span>
                    <strong className="text-slate-900 dark:text-white">{activity.duration}</strong>
                  </span>
                </>
              )}
              {activity.endDate && (
                <>
                  <span className="text-slate-300 dark:text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-sans text-slate-600 dark:text-slate-400">
                    Fino al {formatDateIT(activity.endDate)}
                  </span>
                </>
              )}
            </div>
          )}

          {activity.openingHours && activity.openingHours.verifiedAt && activity.openingHours.status !== 'unverified' && (
            <OpeningHoursBadge info={activity.openingHours} date={activity.date} time={displayTime} />
          )}

          {hasCopilotNotes && activity.mostraNoteInCard && (
            <p className="hounigo-ds-note line-clamp-2">
              {copilotNotes.trim()}
            </p>
          )}

          {childTappe.length > 0 && (
            <div
              className="pt-1.5 border-t border-slate-200/80 dark:border-slate-700/60"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                  {childTappe.length} {childTappe.length === 1 ? 'tappa nella passeggiata' : 'tappe nella passeggiata'}
                </span>
                <button
                  type="button"
                  onClick={() => setIsExpanded(!isExpanded)}
                  className="text-xs font-bold text-emerald-700 hover:underline dark:text-emerald-300 flex items-center gap-1 cursor-pointer"
                >
                  <span>{isExpanded ? 'Riduci' : 'Mostra tappe'}</span>
                  <span>{isExpanded ? '▲' : '▼'}</span>
                </button>
              </div>

              {isExpanded && (
                <div className="mt-1.5 space-y-1 pl-2.5 border-l-2 border-emerald-500 dark:border-emerald-600">
                  {childTappe.map(tappa => (
                    <div
                      key={tappa.id}
                      className="py-1 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="font-mono font-bold text-emerald-800 dark:text-emerald-300 mr-1.5">
                          {tappa.orario || (tappa as any).time || '--:--'}
                        </span>
                        <span className="font-bold text-slate-900 dark:text-slate-100">{tappa.titolo}</span>
                      </div>
                      {(tappa.coordinate || tappa.mapsUrl || tappa.indirizzo || tappa.titolo) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const url = resolveEntityMapUrl({
                              coordinate: tappa.coordinate,
                              mapsUrl: tappa.mapsUrl,
                              indirizzo: tappa.indirizzo,
                              titolo: tappa.titolo,
                            });
                            if (url) window.open(url, '_blank', 'noopener,noreferrer');
                          }}
                          className="text-xs font-bold text-slate-700 dark:text-slate-200 hover:underline shrink-0 cursor-pointer"
                        >
                          Maps ↗
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 3. FOOTER: TAGLIANDO STATO ECONOMICO & AZIONI OPERATIVE */}
        <div className="hounigo-ds-card-footer">
          <div className="flex items-center gap-1.5 flex-wrap">
            {priceActivity.cancellation && <span className="text-xs font-bold text-rose-700 dark:text-rose-300">Annullata{canSeePrivateInfo && priceActivity.cancellation.refundStatus !== 'non_previsto' ? ' · ' + refundStatusLabel(priceActivity.cancellation) : ''}</span>}
            {canSeePrivateInfo && <CardRecordedPrice raw={activity.cost} paymentInfo={paymentInfo} isCurrentScope={isCurrentPriceScope}
              displayPrice={priceActivity.cancellation?.refundStatus === 'nessun_addebito' ? formatRecordedCardPrice(activity.cost, paymentInfo) || '€0' : undefined}
              onTogglePayment={canEdit && !isPhotoSpot && !priceActivity.cancellation ? handleTogglePayment : undefined}
              onLongPress={canEdit && !isPhotoSpot && !priceActivity.cancellation && !paymentInfo.isFree && !paymentInfo.isPackageIncluded ? handleHoldPrice : undefined}
              showFree={!isPhotoSpot} cancelled={Boolean(priceActivity.cancellation)} cancelledNoCharge={priceActivity.cancellation?.refundStatus === 'nessun_addebito'}
              quickRestore={quickRestore} onOpenCancellation={canEdit && priceActivity.cancellation ? handleRestorePrice : undefined} />}
          </div>

          <div className="hounigo-ds-actions-group">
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

            {!isPhotoSpot && canSeePrivateInfo && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsTicketsOpen(true);
                }}
                className={`hounigo-ds-action-btn ${hasQrOrAttachment ? 'hounigo-ds-action-btn-highlight' : ''}`}
                title="Biglietti e QR / Voucher"
                aria-label="Biglietti e QR"
              >
                <span aria-hidden="true">🎟️</span>
                <span className="hounigo-ds-btn-text">Biglietti</span>
              </button>
            )}

            {activity.link && (
              <a
                href={activity.link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="hounigo-ds-action-btn"
                title={isTrekking ? 'Apri traccia GPS' : 'Sito ufficiale / Prenotazione'}
                aria-label={isTrekking ? 'Traccia GPS' : 'Sito ufficiale'}
              >
                <span aria-hidden="true">🌐</span>
                <span className="hounigo-ds-btn-text">{isTrekking ? 'Traccia' : 'Sito'}</span>
                <span className="hounigo-ds-btn-arrow text-[10px] opacity-70">↗</span>
              </a>
            )}

            {onDuplicate && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onDuplicate(); }}
                className="hounigo-ds-action-btn hounigo-ds-duplicate-icon hidden md:inline-flex"
                title="Duplica questa attività"
                aria-label="Duplica attività"
              >
                <span aria-hidden="true">📄</span>
                
              </button>
            )}

            {mapLink && (
              <a
                href={mapLink}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="hounigo-ds-action-btn"
                title={hasReliableGeoDestination(activity) ? 'Avvia navigazione verso la destinazione' : 'Cerca il luogo per nome su Google Maps'}
                aria-label="Apri su Google Maps"
              >
                <GoogleMapsIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="hounigo-ds-btn-text">{getMapsActionLabel(hasReliableGeoDestination(activity))}</span>
                <span className="hounigo-ds-btn-arrow text-[10px] opacity-70">↗</span>
              </a>
            )}
          </div>
        </div>
      </div>

      <UniversalCopilotaModal
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        title={activity.title || 'Dettaglio'}
        noteCopilota={copilotNotes}
        mostraNoteInCard={activity.mostraNoteInCard}
        canEdit={true}
        onSave={async (notes, showOnCard) => {
          try {
            const clean = notes.trim();
            setCopilotNotes(clean);
            const updated = {
              ...activity,
              noteCopilota: clean,
              mostraNoteInCard: Boolean(showOnCard),
              updatedAt: Date.now()
            } as any;
            await storageService.saveActivity(updated);
            if (typeof onUpdate === 'function') onUpdate(updated);
            window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'attivita', data: updated } }));
            setIsCopilotOpen(false);
          } catch (e) { console.error(e); }
        }}
      />
      {canSeePrivateInfo && isTicketsOpen && <AttivitaTicketsModal
        isOpen
        onClose={() => setIsTicketsOpen(false)}
        activity={activity}
        onUpdateActivity={onUpdate}
      />}
      {activity.qrCode && canSeePrivateInfo && (
        <QRCodeModal
          isOpen={isQRModalOpen}
          onClose={() => setIsQRModalOpen(false)}
          code={activity.qrCode}
          title={activity.title}
          subtitle="Pass / Biglietto"
          onFilesSelected={async (files) => {
            try {
              const currentAtts = activity.attachments || [];
              const added = [];
              for (const f of files) {
                added.push(await processFileForAttachment(f));
              }
              const updated = {
                ...activity,
                attachments: [...currentAtts, ...added],
                updatedAt: Date.now()
              };
              await storageService.saveActivity(updated);
              if (typeof onUpdate === 'function') onUpdate(updated);
              window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
                detail: { action: 'update', entityType: 'attivita', data: updated }
              }));
            } catch (e) {
              console.error('Errore drop file su QR code in AttivitaCard:', e);
            }
          }}
        />
      )}
      {cancellationOpen && canEdit && canSeePrivateInfo && <ActivityCancellationDialog activity={priceActivity}
        onClose={() => setCancellationOpen(false)}
        onSaved={updated => { publishActivityUpdate(updated); setCancellationOpen(false); }} />}
    </>
  );
}
