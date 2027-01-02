import InstagramIcon from '../../components/icons/InstagramIcon';
import { withTimeout } from '../../utils/withTimeout';
import LiveInsightsPanel from '../../components/common/LiveInsightsPanel';
import LivePhotoImage from '../../components/common/LivePhotoImage';
import LiveCaptionField from '../../components/common/LiveCaptionField';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { reactionFeedback } from '../../utils/liveReactionFeedback';
import { MapPin, Camera, BookOpen, MessageCircle, Compass, Clock, Radio, MapPinOff, Reply, SmilePlus, Users, X } from 'lucide-react';
import { liveService, type LiveUpdate, type LiveGuestMessage, type LiveReplyTarget, type LiveDiaryWindow } from '../../services/liveService';
import type { LiveOfflineQueueItem } from '../../utils/liveOfflineQueue';
import { GPS_STALE_THRESHOLD_MS, type LiveGpsDevice, type LiveGpsLease, type LiveGpsLocation } from '../../services/liveGpsService';
import type { LiveIntelligenceState } from '../../utils/liveIntelligenceHelper';
import type { PublicNextTransportInfo } from '../../utils/liveNextTransport';
import {
  buildLiveDualClockViewModel,
  formatGpsPositionAge,
  parseSafeGpsDate,
  resolveLiveTravelTimeZone,
  type LiveTravelTimeZoneResolution,
} from '../../utils/liveTimeClock';
import LiveNextTransportCard from './LiveNextTransportCard';
import { readGuestName, rememberGuestName, cleanGuestName, GUEST_NAME_STORAGE_KEY } from '../../utils/liveGuestIdentity';
import ExpandableLiveText from '../../components/common/ExpandableLiveText';
import { useLivePhoneViewport } from '../../hooks/useLivePhoneViewport';
import { useSectionReveal, useSlidingMenuIndicator } from '../../hooks/useNavigationMotion';
import { useLiveDiaryCardPhotos } from '../../hooks/useLiveDiaryCardPhotos';
import { useLiveDiaryHistory } from '../../hooks/useLiveDiaryHistory';
import { useLiveLoadOnScroll } from '../../hooks/useLiveLoadOnScroll';
import { usePublicDayPlan } from '../../hooks/useLiveDayPlan';
import { isSharedItineraryCard, isExplicitSharedCard, sharedCardCaption, sharedCardDate, upcomingSharedCards, unifiedDiaryEntries, MAX_SHARED_CARD_CAPTION, sharedCardPhotos, isDiaryUpdate, explicitLivePhotoCaption, MAX_LIVE_PHOTO_CAPTION, canAttachExistingLivePhoto, canEditLivePhotoCaption, editablePhotoCaption, photoCaptionLimit } from '../../utils/liveSharedCards';
import { getTripConfig } from '../../utils/tripConfig';
import { groupLiveThreads } from '../../utils/liveThreads';
import { publicPhotoCaption, isTripPhotoOrigin } from '../../utils/livePhotoOrigin';
import { isManagedLivePhoto } from '../../services/liveStorageService';
import { IMAGE_FILE_ACCEPT, isSupportedImageFile } from '../../utils/fileAttachment';

const StoryPostcardDialog = lazy(() => import('../../components/common/StoryPostcardDialog'));

export interface LiveGalleryPhotoItem {
  id: string;
  url: string;
  caption?: string;
  explicitCaption?: string;
  location?: string;
  timestamp: number;
  isCustom?: boolean;
  pendingSync?: boolean;
  liveUpdateId?: string;
  sharedCardId?: string;
  sharedCardTitle?: string;
  syncBlockedReason?: 'card_unavailable';
  inheritedFromTrip?: boolean;
  tripId?: string;
  userId?: string;
}

export interface LivePhotoComment {
  id: string;
  photoId: string;
  authorName: string;
  text: string;
  createdAt: number;
  replyToId?: string;
  replyToAuthor?: string;
  replyToPreview?: string;
}

const MESSAGE_THREADS_PER_PAGE = 6;

function LiveMapTiles({ grid }: { grid: NonNullable<LiveEditorialExperienceProps['tileGrid']> }) {
  const [failedSlots, setFailedSlots] = useState<number[]>([]);
  const [attempt, setAttempt] = useState(0);
  const allFailed = grid.tiles.length > 0 && failedSlots.length === grid.tiles.length;
  return <>
    <div key={attempt} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      <div className="absolute left-1/2 top-1/2 grid h-[768px] w-[768px] -translate-x-1/2 -translate-y-1/2 grid-cols-3 grid-rows-3 bg-slate-200 dark:bg-slate-800"
        style={{ marginLeft: -grid.pixelOffset.x, marginTop: -grid.pixelOffset.y }}>
        {grid.tiles.map((tile, slot) => <img key={slot + ':' + tile.key} src={tile.url} alt="" decoding="async"
          className={`h-64 w-64 object-cover ${failedSlots.includes(slot) ? 'invisible' : ''}`}
          onError={() => setFailedSlots(slots => slots.includes(slot) ? slots : [...slots, slot])} />)}
      </div>
    </div>
    {allFailed && <div className="absolute inset-0 z-20 grid place-content-center justify-items-center gap-1 bg-slate-100/95 px-2 text-center dark:bg-slate-800">
      <span role="status" className="text-sm font-bold">Mappa non caricata</span>
      <button type="button" className="min-h-11 rounded-full bg-white px-4 text-sm font-bold text-slate-800" onClick={() => {
        setFailedSlots([]);
        setAttempt(n => n + 1);
      }}>Riprova mappa</button>
    </div>}
  </>;
}

export interface LiveEditorialExperienceProps {
  guestFooter?: React.ReactNode;
  guestTripOffer?: React.ReactNode;
  isExternal: boolean;
  activeTripId?: string | null;
  onBack?: () => void;
  location: any;
  realLocation: any;
  mapSearchUrl: string;
  tileGrid: { tiles: { key: string; url: string }[]; pixelOffset: { x: number; y: number } } | null;
  mapZoom?: number;
  onChangeMapZoom?: (step: number) => void;
  gpsError: string | null;
  gpsFeedback?: string | null;
  gpsStage?: 'acquiring' | 'publishing' | null;
  gpsStopPending?: boolean;
  gpsStopNotice?: string | null;
  onRetryGpsStop?: () => void;
  isDetectingGps: boolean;
  isOnline?: boolean;
  canControlGps: boolean;
  deviceLabel: string;
  onDetectGps?: () => void;
  remoteGpsLease?: LiveGpsLease | null;
  remoteGpsLocation?: LiveGpsLocation | null;
  lastKnownLocation?: LiveGpsLocation | null;
  isGpsHolder?: boolean;
  isDesignatedGuide?: boolean;
  isOwner?: boolean;
  insightScope?: { tripId: string; uid: string };
  isCopilota?: boolean;
  gpsDevices?: LiveGpsDevice[];
  tripMembers?: { uid: string; name: string; role: string }[];
  membersMap?: Record<string, string>;
  ownerName?: string;
  ownerUid?: string;
  onStartGps?: () => void;
  onPauseGps?: () => void;
  onResumeGps?: () => void;
  onStopGps?: () => void;
  onTransferGps?: (uid: string, deviceId?: string) => Promise<void> | void;
  onRevokeGps?: () => Promise<void> | void;
  liveIntelligence?: LiveIntelligenceState | null;
  nextImportantTransport?: PublicNextTransportInfo | null;
  upcomingTransports?: PublicNextTransportInfo[] | null;
  travelTimeZoneResolution?: LiveTravelTimeZoneResolution | null;
  nowMs?: number;
  mapCenterMode?: 'both' | 'real' | 'planned';
  isUsingPlannedFallback?: boolean;
  onChangeMapCenterMode?: (mode: 'both' | 'real' | 'planned') => void;
  realMarkerOffset?: { dx: number; dy: number } | null;
  plannedMarkerOffset?: { dx: number; dy: number } | null;
  statusMessage: string;
  statusUpdatedAt: string | Date;
  statusTimestamp?: number;
  canPublish: boolean;
  isEditingStatus: boolean;
  tempStatus: string;
  onTempStatusChange: (value: string) => void;
  onToggleStatusEdit: () => void;
  onSaveStatus: () => void;
  liveTextMessage: string;
  onLiveTextChange: (value: string) => void;
  onSendMessage: (event: React.FormEvent) => void;
  isSendingMessage: boolean;
  messageError: string | null;
  messageSuccess: string | null;
  updates: LiveUpdate[];
  enableDiaryHistory?: boolean;
  diaryHead?: LiveDiaryWindow;
  diaryHeadFailed?: boolean;
  onRetryDiaryHead?: () => void;
  diaryIncludesUnreviewed?: boolean;
  olderReactionCounts?: Record<string, LiveUpdate['reactionCounts']>;
  olderDiaryCaptions?: Record<string, string>;
  hidePreTripAutomaticUpdatesBefore?: number;
  reactions: Record<string, string>;
  pendingReactions?: Record<string,string>;
  reactionErrors?: Record<string,string>;
  onReaction: (updateId: string, emoji: string, authorName?: string, target?: 'message') => void;
  organizerReactionName?: string;
  reactionError?: string | null;
  onShare: () => void;
  copiedLink: boolean;
  online: boolean;
  canWriteOffline?: boolean;
  offlineQueueItems?: LiveOfflineQueueItem[];
  onCancelOfflineItem?: (id: string) => void;
  galleryPhotos?: LiveGalleryPhotoItem[];
  canStagePhotos?: boolean;
  photoSyncPhase?: 'sending' | 'limit' | 'retry' | 'waiting';
  onRetryPhotoUploads?: () => void;
  onPhotosStaged?: () => void;
  onUploadPhoto?: (file: File, caption?: string, publicLocation?: string) => Promise<void>;
  onSuggestPhotoLocation?: (file: File) => Promise<string>;
  onEditDiaryLocation?: (update: LiveUpdate, place: string) => Promise<string>;
  onDeletePhoto?: (photoId: string) => Promise<boolean>;
  onEditPhotoCaption?: (update: LiveUpdate, caption: string) => Promise<string>;
  onEditSharedCardCaption?: (update: LiveUpdate, caption: string) => Promise<void>;
  onAttachSharedCardPhoto?: (update: LiveUpdate, file: File) => Promise<void>;
  onAttachExistingLivePhoto?: (update: LiveUpdate, photo: LiveUpdate) => Promise<string>;
  onDeleteUpdate?: (updateId: string) => Promise<void>;
  guestMessages?: LiveGuestMessage[];
  guestHistoryHasMore?: boolean;
  guestHistoryStatus?: 'loading' | 'ready' | 'error';
  onLoadOlderGuestMessages?: () => void;
  onSendGuestMessage?: (authorName: string, message: string, replyTo?: LiveReplyTarget | null) => Promise<void>;
  onModerateGuestMessage?: (messageId: string, action: 'hide' | 'unhide' | 'delete') => Promise<void>;
  photoComments?: Record<string, LivePhotoComment[]>;
  onSubscribePhotoComments?: (photoId: string, pages: number, onHistory: (status: {hasMore: boolean; error?: boolean}) => void) => (() => void) | void;
  onAddPhotoComment?: (photoId: string, authorName: string, text: string, replyTo?: LiveReplyTarget | null) => Promise<void>;
  onDeletePhotoComment?: (photoId: string, commentId: string) => Promise<void>;
}

const REACTIONS = ['❤️', '😍', '😂', '👋'];
const GPS_LIVE_BADGE_MS = 90_000;

export function parseSafeDate(date: any): Date | null {
  return parseSafeGpsDate(date);
}

export function formatLastDetectedTimestamp(date: any): string | null {
  const parsed = parseSafeDate(date);
  if (!parsed) return null;
  const time = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' }).format(parsed);
  const day = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' }).format(parsed);
  return `Aggiornata ${time} · ${day}`;
}

function formatUpdateDate(timestamp: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat('it-IT', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone
    }).format(new Date(timestamp));
  } catch {
    return '';
  }
}

function formatRelativeTime(date: Date, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((nowMs - date.getTime()) / 1000));
  if (seconds < 20) return 'ora';
  if (seconds < 60) return `${seconds}s fa`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min fa`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h fa`;
  return `${Math.floor(hours / 24)}g fa`;
}

export default function LiveEditorialExperience(props: LiveEditorialExperienceProps) {
  const [internalNowMs, setInternalNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (typeof props.nowMs === 'number') return;
    const timer = setInterval(() => setInternalNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [props.nowMs]);
  const effectiveNowMs = typeof props.nowMs === 'number' ? props.nowMs : internalNowMs;

  const tripConfig = getTripConfig();
  const publicTripId = props.isExternal && typeof window !== 'undefined' ? (new URLSearchParams(window.location.search).get('tripId') || new URLSearchParams(window.location.search).get('trip')) : null;
  const publicDayPlan = usePublicDayPlan(publicTripId, props.isExternal);
  const tripTitle = props.isExternal
    ? 'Il nostro viaggio'
    : tripConfig?.title || props.location?.city || 'Il nostro viaggio';
  const isOnline = props.isOnline ?? (typeof navigator === 'undefined' || navigator.onLine);
  // Rispetta la scelta dell'utente: se la condivisione è interrotta manualmente (stopped), non mostrare alcuna posizione
  const isStopped = Boolean(
    props.remoteGpsLease?.status === 'stopped' ||
    props.remoteGpsLocation?.status === 'stopped' ||
    props.lastKnownLocation?.status === 'stopped'
  );

  // Posizione da visualizzare: se interrotta manualmente è null, altrimenti usa la posizione remota o l'ultima nota autorizzata
  const displayLocation = isStopped || props.gpsStopPending || props.remoteGpsLease?.status === 'paused'
    ? null : (props.remoteGpsLocation || props.lastKnownLocation || null);

  const lastDetectedDate = displayLocation?.updatedAt
    ? parseSafeDate(displayLocation.updatedAt)
    : null;
  const ageMs = lastDetectedDate ? Math.max(0, effectiveNowMs - lastDetectedDate.getTime()) : Number.POSITIVE_INFINITY;

  // Per gli ospiti la lease non è accessibile direttamente (protetta da Firestore rules),
  // ma la presenza di remoteGpsLocation attiva certifica che la lease è valida lato server.
  const rawLeaseActive = props.remoteGpsLease
    ? props.remoteGpsLease.status === 'active'
    : (displayLocation?.status === 'active');
  const isLeaseExpired = props.remoteGpsLease
    ? Boolean(props.remoteGpsLease.expiresAt.getTime() <= effectiveNowMs)
    : (ageMs >= GPS_STALE_THRESHOLD_MS);
  const isLeaseActive = Boolean(rawLeaseActive && !isLeaseExpired);
  const isLeasePaused = props.remoteGpsLease?.status === 'paused';
  const isLeaseStopped = isStopped;

  // Public display remains conservative even while the server may authorize a historical last fix.
  const isFreshGps = Boolean(
    isOnline &&
    isLeaseActive &&
    lastDetectedDate &&
    ageMs < GPS_LIVE_BADGE_MS &&
    displayLocation?.status === 'active'
  );

  // A coordinate can remain useful offline, but must not be labelled in diretta.
  const isStaleGps = Boolean(
    !isStopped &&
    lastDetectedDate &&
    displayLocation &&
    !isFreshGps
  );

  // Mostra coordinate reali se live o come ultima posizione nota
  const hasRealLocation = Boolean((isFreshGps || isStaleGps) && displayLocation);
  const positionAgeLabel = hasRealLocation && lastDetectedDate
    ? formatGpsPositionAge(lastDetectedDate, effectiveNowMs)?.replace(/^Posizione aggiornata/, 'Segnale ricevuto').replace('0 min fa', 'adesso')
    : null;

  const effectiveClockResolution = useMemo<LiveTravelTimeZoneResolution>(() => {
    if (props.travelTimeZoneResolution) return props.travelTimeZoneResolution;
    return resolveLiveTravelTimeZone({
      isExternal: props.isExternal,
      realLocation:
        !isStopped && displayLocation
          ? {
            lat: displayLocation.lat,
            lng: displayLocation.lng,
            city: displayLocation.city,
            country: displayLocation.country,
          }
          : null,
      plannedLocation: props.isExternal ? null : props.liveIntelligence?.plannedLocation,
      tripStatus: props.liveIntelligence?.tripStatus,
    });
  }, [props.travelTimeZoneResolution, props.isExternal, isStopped, displayLocation, props.liveIntelligence]);

  const dualClock = useMemo(
    () => buildLiveDualClockViewModel(effectiveNowMs, effectiveClockResolution),
    [effectiveNowMs, effectiveClockResolution]
  );
  const plannedLocation = props.liveIntelligence?.plannedLocation || null;
  const plannedCoords = plannedLocation?.coords;
  const hasPlannedLocation = Boolean(plannedCoords && Number.isFinite(plannedCoords.lat)
    && Math.abs(plannedCoords.lat) <= 90 && Number.isFinite(plannedCoords.lng) && Math.abs(plannedCoords.lng) <= 180);
  const displayMapMode = props.mapCenterMode === 'planned' && !hasPlannedLocation && hasRealLocation
    ? 'real' : props.mapCenterMode ?? 'both';
  const selectedMapMode = displayMapMode === 'both' && !(hasRealLocation && hasPlannedLocation)
    ? hasRealLocation ? 'real' : hasPlannedLocation ? 'planned' : 'both'
    : displayMapMode;
  const showRealMarker = hasRealLocation && displayMapMode !== 'planned';
  const showPlannedMarker = hasPlannedMarkerCheck(hasPlannedLocation, displayMapMode);
  const permissionDenied = Boolean(props.gpsError && /permess|denied|negat|autorizzat|attiva la posizione/i.test(props.gpsError));

  function hasPlannedMarkerCheck(hasPlanned: boolean, mode?: 'both' | 'real' | 'planned') {
    return hasPlanned && mode !== 'real';
  }

  const gpsVisualState = useMemo(() => {
    if (props.gpsStopPending) {
      return { label: 'Stop da confermare', tone: 'text-amber-700 dark:text-amber-300', dot: 'bg-amber-500' };
    }
    if (!isOnline || permissionDenied) {
      return { label: permissionDenied ? 'Permesso GPS negato' : isStaleGps ? 'Ultima posizione conosciuta' : 'Offline', tone: 'text-rose-700 dark:text-rose-300', dot: 'bg-rose-500' };
    }
    if (props.isDetectingGps) {
      return { label: props.gpsStage === 'publishing' ? 'Invio posizione…' : 'Rilevamento…', tone: 'text-sky-700 dark:text-sky-300', dot: 'bg-sky-500 motion-safe:animate-pulse' };
    }
    if (isFreshGps) {
      return { label: 'GPS LIVE attivo', tone: 'text-emerald-700 dark:text-emerald-300', dot: 'bg-emerald-500 animate-pulse' };
    }
    if (isStaleGps) {
      return { label: 'Ultima posizione conosciuta', tone: 'text-amber-700 dark:text-amber-300', dot: 'bg-amber-500' };
    }
    if (isLeasePaused) {
      return { label: 'GPS in pausa', tone: 'text-amber-700 dark:text-amber-300', dot: 'bg-amber-500' };
    }
    if (isStopped || isLeaseStopped) {
      return { label: 'Condivisione non attiva', tone: 'text-slate-600 dark:text-slate-400', dot: 'bg-slate-400' };
    }
    if (props.isExternal) {
      return { label: 'Posizione non condivisa', tone: 'text-slate-600 dark:text-slate-400', dot: 'bg-slate-400' };
    }
    return { label: 'Condivisione non attiva', tone: 'text-slate-600 dark:text-slate-400', dot: 'bg-slate-400' };
  }, [isOnline, permissionDenied, props.isDetectingGps, props.gpsStopPending, props.gpsStage, isFreshGps, isStaleGps, isLeasePaused, isStopped, isLeaseStopped, props.isExternal]);

  const currentGuideName = useMemo(() => {
    const holderUid = props.remoteGpsLease?.holderUid;
    if (!holderUid) return props.ownerName || 'Organizzatore';
    if (props.membersMap?.[holderUid]) return props.membersMap[holderUid];
    if (holderUid === props.ownerUid) return props.ownerName || 'Organizzatore';
    return props.tripMembers?.find(member => member.uid === holderUid)?.name || 'Copilota';
  }, [props.remoteGpsLease?.holderUid, props.membersMap, props.ownerUid, props.ownerName, props.tripMembers]);

  const copilots = useMemo(() => {
    const candidates = new Map<string, { uid: string; name: string; deviceId?: string }>();
    props.tripMembers?.forEach(member => {
      if (member.role === 'copilota' && member.uid !== props.ownerUid) {
        candidates.set(member.uid, { uid: member.uid, name: member.name || 'Copilota' });
      }
    });
    props.gpsDevices?.forEach(device => {
      if (device.role !== 'copilota' || !device.uid || device.uid === props.ownerUid) return;
      const current = candidates.get(device.uid);
      candidates.set(device.uid, {
        uid: device.uid,
        name: current?.name || props.membersMap?.[device.uid] || device.label || 'Copilota',
        deviceId: device.deviceId
      });
    });
    return [...candidates.values()];
  }, [props.tripMembers, props.gpsDevices, props.ownerUid, props.membersMap]);

  type LiveSectionTab = 'mappa' | 'foto' | 'diario' | 'messaggi';
  const [activeTab, setActiveTab] = useState<LiveSectionTab>('mappa');
  const [diaryPage, setDiaryPage] = useState(1);
  const [diaryExtraPages, setDiaryExtraPages] = useState(0);
  const diaryScrollRevision = useRef(0);
  const diaryAdvanceBusy = useRef(false);
  const [diaryOrder, setDiaryOrder] = useState<'newest' | 'oldest'>('newest');
  const diaryHistory = useLiveDiaryHistory({
    tripId: props.activeTripId, enabled: Boolean(props.enableDiaryHistory), order: diaryOrder,
    head: props.diaryHead, recent: props.updates, includeUnreviewed: Boolean(props.diaryIncludesUnreviewed),
  });
  // The recent feed can be full of messages but contain only a handful of photos.
  // Keep the gallery cursor independent of the diary's selected order and page.
  const [linkedPhotoId, setLinkedPhotoId] = useState<string | null>(null);
  const photoHistory = useLiveDiaryHistory({
    tripId: props.activeTripId, enabled: Boolean(props.enableDiaryHistory && (!props.diaryIncludesUnreviewed || linkedPhotoId)),
    order: 'newest', head: props.diaryHead, recent: props.updates, includeUnreviewed: false, photosOnly: true,
  });
  const [existingPhotoPicker, setExistingPhotoPicker] = useState<{ parentId: string; selectedId?: string; busy?: boolean; error?: string } | null>(null);
  const [localDiaryLocations,setLocalDiaryLocations] = useState<Record<string,{before:string;after:string}>>({});
  const [photoAttachmentTexts, setPhotoAttachmentTexts] = useState<Record<string, { before: string[]; after: string }>>({});
  const [photoCaptionEdit, setPhotoCaptionEdit] = useState<{id: string; draft: string; before: string; busy?: boolean; error?: string} | null>(null);
  const photoCaptionBusy = useRef(false);
  const applyPhotoEdit = useCallback((update: LiveUpdate) => {
    const patch = photoAttachmentTexts[update.id];
    const location = localDiaryLocations[update.id];
    return {
      ...update,
      text: patch && patch.before.includes(update.text || '') ? patch.after : update.text,
      locationName: location && (update.locationName || '')===location.before ? location.after : update.locationName,
    };
  },[photoAttachmentTexts,localDiaryLocations]);
  const existingPhotoBusy = useRef(false);
  const recordPhotoText = (id: string, before: string, after: string) => {
    setPhotoAttachmentTexts(prev => ({
      ...prev, [id]: {before: prev[id]?.after === before ? [...prev[id].before, before] : [before], after},
    }));
  };
  useEffect(() => {
    setPhotoAttachmentTexts(prev => {
      const confirmed = props.updates.filter(update => prev[update.id]?.after === (update.text || ''));
      if (!confirmed.length) return prev;
      const next = {...prev};
      for (const update of confirmed) delete next[update.id];
      return next;
    });
  }, [props.updates, photoAttachmentTexts]);
  useEffect(() => {
    setExistingPhotoPicker(null);
    setPhotoAttachmentTexts({});
    setLocalDiaryLocations({});
    setPhotoCaptionEdit(null);
  }, [props.activeTripId]);
  const diaryTombstones = useMemo(() => {
    const removed = props.activeTripId ? liveService.getLocalUpdateTombstones(props.activeTripId) : new Set<string>();
    for (const id of diaryHistory.removedIds) removed.add(id);
    return removed;
  }, [props.activeTripId, props.updates, diaryHistory.updates, diaryHistory.removedIds]);
  const effectiveStatusTimestamp = props.statusTimestamp ?? 0;
  const includeDiaryStatus = !props.enableDiaryHistory || !diaryHistory.hasMore || (!diaryHistory.findingOldest && diaryHistory.boundary != null
    && (diaryOrder === 'newest' ? effectiveStatusTimestamp >= diaryHistory.boundary : effectiveStatusTimestamp <= diaryHistory.boundary));
  const diaryUpdates = useMemo(() => unifiedDiaryEntries(diaryHistory.updates.filter(update => !diaryTombstones.has(update.id)).map(update => ({
    ...applyPhotoEdit(update), text: props.olderDiaryCaptions?.[update.id] ?? applyPhotoEdit(update).text,
    reactionCounts: props.olderReactionCounts?.[update.id] ?? update.reactionCounts,
  })), diaryOrder, includeDiaryStatus ? { message: props.statusMessage, timestamp: props.statusTimestamp } : undefined),
  [diaryHistory.updates, diaryTombstones, applyPhotoEdit, props.olderDiaryCaptions, props.olderReactionCounts, diaryOrder,
    includeDiaryStatus, props.statusMessage, props.statusTimestamp]);
  const diaryPageSize = diaryHistory.pageSize;
  const totalDiaryPages = Math.max(1, Math.ceil(diaryUpdates.length / diaryPageSize));
  const currentDiaryPage = Math.min(diaryPage, totalDiaryPages);
  const diaryEndPage = Math.min(totalDiaryPages, currentDiaryPage + diaryExtraPages);
  const paginatedUpdates = useMemo(() => {
    const start = (currentDiaryPage - 1) * diaryPageSize;
    return diaryUpdates.slice(start, diaryEndPage * diaryPageSize);
  }, [diaryUpdates, currentDiaryPage, diaryEndPage, diaryPageSize]);
  const diaryCardIds = useMemo(() => paginatedUpdates.flatMap(entry =>
    entry.kind === 'update' && isExplicitSharedCard(entry.update) ? [entry.update.id] : []), [paginatedUpdates]);
  const linkedPhotos = useLiveDiaryCardPhotos({
    tripId: props.activeTripId, cardIds: diaryCardIds, head: props.diaryHead,
    enabled: activeTab === 'diario' && isOnline && Boolean(props.enableDiaryHistory && props.diaryHead?.hasMore),
  });
  const archivedMedia = useMemo(() => {
    const base = [...photoHistory.updates, ...diaryHistory.updates, ...props.updates];
    const rows = linkedPhotos.indexed ? [...base, ...linkedPhotos.rows] : [...linkedPhotos.rows, ...base];
    return [...new Map(rows.map(update => [update.id, update])).values()]
      .filter(update => !diaryTombstones.has(update.id) && !linkedPhotos.removed.has(update.id) && !photoHistory.removedIds.has(update.id))
      .map(applyPhotoEdit);
  }, [photoHistory.updates, photoHistory.removedIds, diaryHistory.updates, props.updates, diaryTombstones, linkedPhotos, applyPhotoEdit]);
  const displayPhotos = useMemo<LiveGalleryPhotoItem[]>(() => {
    const photos = new Map((props.galleryPhotos ?? []).map(photo => [photo.id, photo]));
    const knownUrls = new Set([...photos.values()].map(photo => photo.url));
    for (const update of archivedMedia) {
      if (!update.photoUrl) continue;
      const existing = photos.get(update.id);
      if (existing) {
        if (!existing.isCustom && !existing.pendingSync) photos.set(update.id, {
          ...existing, caption: publicPhotoCaption(update, 'Scatto dal viaggio'), location: update.locationName ?? existing.location,
        });
        continue;
      }
      if (knownUrls.has(update.photoUrl) && update.id !== linkedPhotoId) continue;
      photos.set(update.id, {
        id: update.id, url: update.photoUrl, caption: publicPhotoCaption(update, 'Scatto dal viaggio'),
        location: update.locationName, timestamp: update.timestamp || Date.now(), isCustom: false,
        inheritedFromTrip: isTripPhotoOrigin(update)
      });
      knownUrls.add(update.photoUrl);
    }
    return [...photos.values()].filter(photo => !diaryTombstones.has(photo.id) && !linkedPhotos.removed.has(photo.id) && !photoHistory.removedIds.has(photo.id)).sort((a, b) => b.timestamp - a.timestamp);
  }, [props.galleryPhotos, archivedMedia, diaryTombstones, linkedPhotos.removed, photoHistory.removedIds, linkedPhotoId]);

  const sortedUpdates = useMemo(
    () => [...props.updates].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)),
    [props.updates]
  );
  const reactionTotal = useMemo(
    () => sortedUpdates.reduce((total, update) => total + Object.values(update.reactionCounts || {}).reduce((sum, count) => sum + count, 0), 0),
    [sortedUpdates]
  );

  // The feed can insert a newer photo while a comment is loading. Pin the
  // open photo by identity so its thread never changes with the sort order.
  const [openPhotoId, setOpenPhotoId] = useState<string | null>(null);
  useEffect(() => { setOpenPhotoId(null); }, [props.activeTripId]);
  useEffect(() => {
    if (openPhotoId && (diaryTombstones.has(openPhotoId) || linkedPhotos.removed.has(openPhotoId))) setOpenPhotoId(null);
  }, [diaryTombstones, linkedPhotos.removed, openPhotoId]);
  const openPhotoIndex = displayPhotos.findIndex(photo => photo.id === openPhotoId);
  const activeLightboxIndex = openPhotoIndex < 0 ? null : openPhotoIndex;
  const setActiveLightboxIndex = useCallback((next: number | null | ((index: number | null) => number | null)) => {
    setOpenPhotoId(current => {
      const currentIndex = displayPhotos.findIndex(photo => photo.id === current);
      const nextIndex = typeof next === 'function' ? next(currentIndex < 0 ? null : currentIndex) : next;
      return nextIndex === null ? null : (displayPhotos[nextIndex]?.id || null);
    });
  }, [displayPhotos]);
  const [advanceAfterLoad, setAdvanceAfterLoad] = useState<{ tripId?: string | null; photoId: string } | null>(null);
  const loadOlderPhotos = () => {
    if (!isOnline || !photoHistory.hasMore || photoHistory.loading) return;
    void photoHistory.load(displayPhotos.length + 1);
  };
  const nextGalleryPhoto = () => {
    if (activeLightboxIndex === null) return;
    if (activeLightboxIndex < displayPhotos.length - 1) {
      setActiveLightboxIndex(activeLightboxIndex + 1);
    } else if (isOnline && photoHistory.hasMore && !photoHistory.loading && openPhotoId) {
      setAdvanceAfterLoad({ tripId: props.activeTripId, photoId: openPhotoId });
      loadOlderPhotos();
    }
  };
  useEffect(() => {
    if (!advanceAfterLoad) return;
    if (advanceAfterLoad.tripId !== props.activeTripId || advanceAfterLoad.photoId !== openPhotoId) {
      setAdvanceAfterLoad(null);
    } else if (!photoHistory.loading) {
      if (openPhotoIndex >= 0 && openPhotoIndex < displayPhotos.length - 1) setActiveLightboxIndex(openPhotoIndex + 1);
      setAdvanceAfterLoad(null);
    }
  }, [advanceAfterLoad, props.activeTripId, openPhotoId, openPhotoIndex, photoHistory.loading, displayPhotos.length, setActiveLightboxIndex]);
  const [deletingPhotoId, setDeletingPhotoId] = useState<string | null>(null);
  const deletePhotoBusy = useRef(false);
  const removePhoto = async (photo: LiveGalleryPhotoItem, closeLightbox = false) => {
    if (!props.onDeletePhoto || deletePhotoBusy.current) return;
    if (!window.confirm('Rimuovere questa foto dal LIVE? La foto originale nelle tappe del viaggio non verrà eliminata.')) return;
    deletePhotoBusy.current = true;
    setDeletingPhotoId(photo.id);
    try {
      if (await props.onDeletePhoto(photo.id) && closeLightbox) setActiveLightboxIndex(null);
    } finally {
      deletePhotoBusy.current = false;
      setDeletingPhotoId(null);
    }
  };

  const photoTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [isGuideControlsOpen, setIsGuideControlsOpen] = useState(false);
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [isHandoverLoading, setIsHandoverLoading] = useState(false);
  const [handoverFeedback, setHandoverFeedback] = useState<string | null>(null);
  const fileUploadInputRef = useRef<HTMLInputElement | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [pendingUploadItems, setPendingUploadItems] = useState<Array<{ id: string; file: File; preview: string; name: string; place?: string; placeEdited?: boolean; locating?: boolean }>>([]);
  const pendingPreviewUrls = useRef(new Set<string>());
  useEffect(() => () => {
    pendingPreviewUrls.current.forEach(url => URL.revokeObjectURL(url));
    pendingPreviewUrls.current.clear();
  }, []);
  const releasePreview = (url: string) => {
    URL.revokeObjectURL(url);
    pendingPreviewUrls.current.delete(url);
  };
  const [pendingCaptionInput, setPendingCaptionInput] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [photoRevealVersion, setPhotoRevealVersion] = useState(0);
  const [diaryReactionIntent, setDiaryReactionIntent] = useState<{ updateId: string; emoji: string; target?: 'message' } | null>(null);
  const [diaryReactionName, setDiaryReactionName] = useState('');
  const diaryReactionTrigger = useRef<HTMLButtonElement | null>(null);
  const [guestAuthorInput, setGuestAuthorInput] = useState(readGuestName);
  const organizerName = !props.isExternal ? cleanGuestName(props.organizerReactionName) : '';
  const interactionName = organizerName || cleanGuestName(guestAuthorInput);
  useEffect(() => {
    const syncName = (event: StorageEvent) => {
      if (event.key === GUEST_NAME_STORAGE_KEY) setGuestAuthorInput(readGuestName());
    };
    window.addEventListener('storage', syncName);
    return () => window.removeEventListener('storage', syncName);
  }, []);
  const commitGuestName = () => {
    setGuestAuthorInput(rememberGuestName(guestAuthorInput));
  };
  const [guestMessageInput, setGuestMessageInput] = useState('');
  const [isSendingGuestMsg, setIsSendingGuestMsg] = useState(false);
  const guestSubmitBusy = useRef(false);
  const [guestMsgError, setGuestMsgError] = useState<string | null>(null);
  const [guestMsgSuccess, setGuestMsgSuccess] = useState<string | null>(null);
  const [photoTools, setPhotoTools] = useState<{ id: string; mode: 'comments' | 'reactions' } | null>(null);
  const [photoDrafts, setPhotoDrafts] = useState(() => new Map<string, string>());
  const photoCommentNameRef = useRef<HTMLInputElement | null>(null);
  const photoViewerRef = useRef<HTMLDivElement | null>(null);
  const [isSendingPhotoComment, setIsSendingPhotoComment] = useState(false);
  const photoCommentSubmitBusy = useRef(false);
  const [photoCommentError, setPhotoCommentError] = useState<string | null>(null);
  const [replyingToGuestMsg, setReplyingToGuestMsg] = useState<LiveReplyTarget | null>(null);
  useEffect(() => {
    if (replyingToGuestMsg && props.guestMessages &&
        !props.guestMessages.some(message => message.id === replyingToGuestMsg.id && !message.hidden && !message.deleted)) {
      setReplyingToGuestMsg(null);
      setGuestMsgError('Il messaggio originale non è più visibile. La tua bozza è ancora qui.');
    }
  }, [replyingToGuestMsg, props.guestMessages]);
  const [replyingToPhotoComment, setReplyingToPhotoComment] = useState<LiveReplyTarget | null>(null);
  const photoCommentInputRef = useRef<HTMLInputElement | null>(null);

  const phoneFrame = useRef<HTMLDivElement>(null);
  const tabPanel = useRef<HTMLDivElement>(null);
  const liveMotion = useSlidingMenuIndicator('live:'+props.activeTripId,activeTab);
  useSectionReveal(tabPanel,activeTab,'live:'+props.activeTripId);
  const [liveDetailsOpen, setLiveDetailsOpen] = useState(false);
  useLivePhoneViewport(phoneFrame);
  const [pendingDeepLinkPhotoId, setPendingDeepLinkPhotoId] = useState<string | null>(null);
  const [pendingMessageTarget, setPendingMessageTarget] = useState<string | null>(null);
  const [messagesNewestFirst, setMessagesNewestFirst] = useState(true);
  const [messageThreadLimit, setMessageThreadLimit] = useState(MESSAGE_THREADS_PER_PAGE);
  const [expandedMessageReplies, setExpandedMessageReplies] = useState<Set<string>>(() => new Set());
  const messageThreads = useMemo(() => groupLiveThreads((props.isExternal
    ? (props.guestMessages || []).filter(message => !message.hidden)
    : props.guestMessages) || [], messagesNewestFirst), [props.guestMessages, props.isExternal, messagesNewestFirst]);
  useEffect(() => {
    setMessageThreadLimit(MESSAGE_THREADS_PER_PAGE);
    setExpandedMessageReplies(new Set());
    setMessagesNewestFirst(true);
  }, [props.activeTripId]);
  const [pendingCommentTarget, setPendingCommentTarget] = useState<{photoId: string; commentId: string} | null>(null);
  type LinkTargetKind = 'photo' | 'message' | 'comment';
  const linkBudget = useRef({photo: 0, message: 0, comment: 0});
  const [linkRetry, setLinkRetry] = useState(0);
  const [headWaitExpired, setHeadWaitExpired] = useState(false);
  const retryLink = (kind: LinkTargetKind) => {
    linkBudget.current[kind] = 0;
    if (kind === 'photo' && (props.diaryHeadFailed || headWaitExpired)) {
      setHeadWaitExpired(false);
      props.onRetryDiaryHead?.();
    }
    setLinkNotice(null);
    setLinkRetry(n => n + 1);
  };
  const [linkNotice, setLinkNotice] = useState<{kind: LinkTargetKind; reason: 'missing' | 'paused' | 'error'} | null>(null);
  const linkRead = (kind: LinkTargetKind, more: boolean, read?: () => void, error = false) => {
    if (!more || !read) {
      setLinkNotice({kind, reason: 'missing'});
    } else if (error && linkBudget.current[kind] !== 0) {
      setLinkNotice({kind, reason: 'error'});
    } else if (linkBudget.current[kind] >= 3) {
      // Only scan in short bursts; regular LIVE visits never trigger a history scan.
      setLinkNotice({kind, reason: 'paused'});
    } else {
      linkBudget.current[kind] += 1;
      read();
    }
  };
  const [highlightedTarget, setHighlightedTarget] = useState<string | null>(null);
  const seenStorageKey = 'hounigo_live_seen_tabs_v1';
  const [seenSignals, setSeenSignals] = useState<Partial<Record<LiveSectionTab, string>>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      return JSON.parse(localStorage.getItem(seenStorageKey) || '{}') || {};
    } catch {
      return {};
    }
  });

  const handleGuestMessageSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!props.onSendGuestMessage || guestSubmitBusy.current) return;
    guestSubmitBusy.current = true;
    setGuestMsgError(null);
    setGuestMsgSuccess(null);
    setIsSendingGuestMsg(true);
    try {
      const cleanAuthor = organizerName || rememberGuestName(guestAuthorInput);
      const cleanMsg = guestMessageInput.trim();
      await props.onSendGuestMessage(cleanAuthor, cleanMsg, replyingToGuestMsg);
      if (!organizerName) setGuestAuthorInput(cleanAuthor);
      setGuestMessageInput('');
      setReplyingToGuestMsg(null);
      setGuestMsgSuccess(
        !isOnline && props.canWriteOffline
          ? '🕒 In attesa di invio: verrà inviato al ritorno online.'
          : organizerName ? 'Messaggio pubblicato nel LIVE.' : 'Messaggio inviato! ❤️'
      );
    } catch (err: any) {
      setGuestMsgError(err?.message || 'Impossibile inviare il messaggio. Riprova.');
    } finally {
      guestSubmitBusy.current = false;
      setIsSendingGuestMsg(false);
    }
  };
  const previousRealMarkerOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
  const currentRealMarkerDx = props.realMarkerOffset?.dx;
  const currentRealMarkerDy = props.realMarkerOffset?.dy;
  const shouldSmoothRealMarker = Boolean(
    showRealMarker &&
    currentRealMarkerDx !== undefined &&
    currentRealMarkerDy !== undefined &&
    previousRealMarkerOffsetRef.current &&
    (props.remoteGpsLocation?.accuracy ?? Number.POSITIVE_INFINITY) <= 100 &&
    Math.hypot(
      currentRealMarkerDx - previousRealMarkerOffsetRef.current.dx,
      currentRealMarkerDy - previousRealMarkerOffsetRef.current.dy
    ) <= 120
  );

  useEffect(() => {
    if (showRealMarker && currentRealMarkerDx !== undefined && currentRealMarkerDy !== undefined) {
      previousRealMarkerOffsetRef.current = { dx: currentRealMarkerDx, dy: currentRealMarkerDy };
    }
  }, [showRealMarker, currentRealMarkerDx, currentRealMarkerDy]);

  const [locationEdit,setLocationEdit] = useState<{id:string; tripId?:string; text:string; expected:string; busy:boolean; error?:string} | null>(null);
  const locationEditBusy = useRef(false);
  const [captionEdit, setCaptionEdit] = useState<{id:string; tripId?:string; text:string; expectedText?:string; busy:boolean; error?:string} | null>(null);
  const captionEditBusy = useRef(false);
  const diaryTrip = props.activeTripId || tripConfig?.id;
  const activeDiaryTripRef = useRef(diaryTrip);
  activeDiaryTripRef.current = diaryTrip;
  useEffect(() => {setCaptionEdit(null);setLocationEdit(null);}, [diaryTrip]);
  const saveDiaryLocation = async (update:LiveUpdate) => {
    const edit = locationEdit;
    if (!edit || edit.id!==update.id || edit.tripId!==diaryTrip || locationEditBusy.current || !props.onEditDiaryLocation || !isOnline || props.isExternal || !props.canPublish) return;
    locationEditBusy.current=true;
    setLocationEdit({...edit,busy:true,error:undefined});
    try {
      const after = await props.onEditDiaryLocation({...update,locationName:edit.expected},edit.text);
      if (activeDiaryTripRef.current!==edit.tripId) return;
      setLocalDiaryLocations(prev=>({...prev,[update.id]:{before:prev[update.id]?.before ?? edit.expected,after}}));
      setLocationEdit(null);
    } catch (error) {
      if (activeDiaryTripRef.current===edit.tripId) setLocationEdit({...edit,busy:false,error:error instanceof Error ? error.message : 'Posizione non salvata.'});
    } finally {locationEditBusy.current=false;}
  };
  const saveDiaryCaption = async (update: LiveUpdate) => {
    const isPhoto = canEditLivePhotoCaption(update);
    const save = isPhoto ? props.onEditPhotoCaption : props.onEditSharedCardCaption;
    if (!captionEdit || captionEdit.id !== update.id || captionEdit.tripId !== diaryTrip || captionEditBusy.current || !save || !isOnline || !props.canPublish || props.isExternal) return;
    captionEditBusy.current = true;
    setCaptionEdit({...captionEdit, busy:true, error:undefined});
    try {
      const text = await save({...update, text:captionEdit.expectedText}, captionEdit.text);
      if (isPhoto && typeof text === 'string' && activeDiaryTripRef.current === (props.activeTripId || tripConfig?.id)) {
        recordPhotoText(update.id, captionEdit.expectedText || '', text);
      }
      setCaptionEdit(current => current?.tripId === captionEdit.tripId && current?.id === captionEdit.id ? null : current);
    } catch (error) {
      setCaptionEdit(current => current && current.tripId === captionEdit.tripId && current.id === captionEdit.id
        ? {...current,busy:false,error:error instanceof Error ? error.message : 'Modifica non riuscita.'} : current);
    } finally { captionEditBusy.current = false; }
  };
  const [attachmentUploadId, setAttachmentUploadId] = useState<string | null>(null);
  const [attachmentFailures, setAttachmentFailures] = useState<Record<string, {remaining: File[]; error: string}>>({});
  const clearAttachmentFailure = (id: string) => setAttachmentFailures(previous => {
    const next = { ...previous };
    delete next[id];
    return next;
  });
  const attachmentBusy = useRef(false);
  const attachPhotos = async (update: LiveUpdate, files: File[]) => {
    if (!files.length || attachmentBusy.current || !props.onAttachSharedCardPhoto || !(props.canStagePhotos ?? props.canPublish) || props.isExternal) return;
    attachmentBusy.current = true;
    setAttachmentUploadId(update.id);
    const remaining: File[] = [];
    let error = '';
    try {
      for (const file of files) {
        try {
          if (!isSupportedImageFile(file) || file.size > 15 * 1024 * 1024) throw new Error('Scegli immagini supportate fino a 15 MB.');
          await props.onAttachSharedCardPhoto(update, file);
        } catch (reason) {
          remaining.push(file);
          error ||= reason instanceof Error ? reason.message : 'Foto non salvata. Riprova.';
        }
      }
      if (remaining.length < files.length) props.onPhotosStaged?.();
      if (remaining.length) setAttachmentFailures(previous => ({ ...previous, [update.id]: { error, remaining } }));
      else clearAttachmentFailure(update.id);
    } finally { attachmentBusy.current = false; setAttachmentUploadId(null); }
  };
  const sharedCardUpdates = useMemo(() => sortedUpdates.filter(isSharedItineraryCard), [sortedUpdates]);
  const upcomingPublicCards = useMemo(() => upcomingSharedCards(sharedCardUpdates, dualClock.travel?.isoDate), [sharedCardUpdates, dualClock.travel?.isoDate]);
  const hasGuestMapSidebar = Boolean(props.nextImportantTransport || props.upcomingTransports?.length || publicTripId === '0000'
    || upcomingPublicCards.length || (hasPlannedLocation && displayMapMode !== 'planned'));
  const canSeeMessageReactionReport = !props.isExternal && Boolean(props.isOwner || props.isCopilota);
  const canSeeInteractionReport = canSeeMessageReactionReport || (!props.isExternal && Boolean(props.canPublish));
  const reactionTripId = props.activeTripId || tripConfig?.id;
  const [reactionDetail,setReactionDetail] = useState<{emoji:string; title:string; loading:boolean; names:Array<{name:string;source:string}>; truncated:boolean; error?:string; retry?:()=>void; filters?: Array<{emoji:string; count:number}>; selectEmoji?: (emoji:string)=>void}|null>(null);
  const reactionDetailRequest = useRef(0);
  const reactionDetailAbort = useRef<AbortController | null>(null);
  const closeReactionDetail = () => {
    reactionDetailRequest.current++;
    reactionDetailAbort.current?.abort();
    reactionDetailAbort.current = null;
    setReactionDetail(null);
  };
  useEffect(() => {
    closeReactionDetail();
    return () => { reactionDetailRequest.current++; reactionDetailAbort.current?.abort(); };
  },[canSeeInteractionReport,canSeeMessageReactionReport,reactionTripId]);
  const openReactionDetail = async (update: LiveUpdate,emoji:string,target?: 'message') => {
    if(target==='message' ? !canSeeMessageReactionReport : !canSeeInteractionReport)return;
    const filters = target === 'message' ? REACTIONS.flatMap(value => {
      const count = update.reactionCounts?.[value] ?? 0;
      return count > 0 ? [{emoji:value,count}] : [];
    }) : undefined;
    const selectEmoji = target === 'message' ? (value:string) => void openReactionDetail(update,value,target) : undefined;
    if(!reactionTripId){setReactionDetail({emoji,title:update.title,filters,selectEmoji,loading:false,names:[],truncated:false,error:'Viaggio non disponibile. Riapri il LIVE.'});return;}
    const seq=++reactionDetailRequest.current;
    reactionDetailAbort.current?.abort();
    const controller = new AbortController();
    reactionDetailAbort.current = controller;
    const pending={emoji,title:update.title,filters,selectEmoji,loading:true,names:[],truncated:false};
    setReactionDetail(pending);
    try {
      const result=await liveService.getReactionNames(reactionTripId,update.id,emoji,update.reactionCounts?.[emoji] || 0,target,controller.signal);
      if(seq===reactionDetailRequest.current)setReactionDetail({...pending,...result,loading:false});
    } catch (error) {
      if(seq===reactionDetailRequest.current)setReactionDetail({...pending,loading:false,error:error instanceof Error?error.message:'Elenco non disponibile.',retry:()=>void openReactionDetail(update,emoji,target)});
    }
  };
  // The actual first image on the current diary page may be attached to a
  // shared card. Do not warm any diary images while the map is open.
  const diaryPageMedia = useMemo(() => {
    const attachments = new Map<string, LiveUpdate[]>();
    let first: { entryId: string; attachmentId?: string } | undefined;
    if (activeTab === 'diario') {
      for (const entry of paginatedUpdates) {
        if (entry.kind !== 'update') continue;
        const update = entry.update;
        const photos = isExplicitSharedCard(update) ? sharedCardPhotos(archivedMedia, update.id).sort((a,b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id)) : [];
        if (photos.length) attachments.set(update.id, photos);
        if (!first && update.photoUrl?.trim()) first = { entryId: update.id };
        else if (!first && photos.length) first = { entryId: update.id, attachmentId: photos[0].id };
      }
    }
    return { attachments, first };
  }, [activeTab, paginatedUpdates, archivedMedia]);

  useEffect(() => { setDiaryPage(page => Math.min(page, totalDiaryPages)); }, [totalDiaryPages]);
  const resetDiaryScroll = useCallback(() => { diaryScrollRevision.current++; setDiaryExtraPages(0); }, []);
  useEffect(() => { setDiaryPage(1); resetDiaryScroll(); }, [props.activeTripId, props.diaryIncludesUnreviewed, resetDiaryScroll]);
  useEffect(() => { diaryScrollRevision.current++; }, [activeTab]);
  useEffect(() => {
    if (activeTab !== 'diario' || !isOnline || !diaryHistory.hasMore || diaryHistory.loading
        || diaryHistory.started || diaryUpdates.length >= diaryPageSize) return;
    void diaryHistory.load(diaryPageSize);
  }, [activeTab, isOnline, diaryHistory.hasMore, diaryHistory.loading, diaryHistory.started, diaryUpdates.length,
    diaryPageSize, props.activeTripId, diaryOrder, props.diaryIncludesUnreviewed, diaryHistory.load]);
  const moveDiaryPage = (page: number) => {
    resetDiaryScroll();
    setDiaryPage(page);
    document.getElementById('live-diary')?.scrollIntoView({ block: 'start' });
  };
  const advanceDiary = async (append = false) => {
    if (diaryHistory.loading || diaryAdvanceBusy.current) return;
    const page = append ? diaryEndPage : currentDiaryPage;
    const reveal = () => append ? setDiaryExtraPages(n => n + 1) : moveDiaryPage(page + 1);
    if (page < totalDiaryPages) { reveal(); return; }
    if (!isOnline || !diaryHistory.hasMore) return;
    const revision = diaryScrollRevision.current;
    const visibleBefore = diaryUpdates.length;
    diaryAdvanceBusy.current = true;
    try {
      const count = await diaryHistory.load((page + 1) * diaryPageSize);
      // Fill a partial page before extending the list.
      if (revision === diaryScrollRevision.current && visibleBefore >= page * diaryPageSize && count > page * diaryPageSize) reveal();
    } finally { diaryAdvanceBusy.current = false; }
  };
  const showDiaryMore = diaryEndPage < totalDiaryPages || diaryHistory.hasMore;
  const diaryScroll = useLiveLoadOnScroll(activeTab === 'diario' && showDiaryMore && !diaryHistory.loading &&
    !diaryHistory.error && (diaryEndPage < totalDiaryPages || isOnline), JSON.stringify([props.activeTripId, diaryOrder, currentDiaryPage]), () => { void advanceDiary(true); });

  const showMessageMore = messageThreads.length > messageThreadLimit || Boolean(props.guestHistoryHasMore);
  const canLoadMessages = messageThreads.length > messageThreadLimit || Boolean(isOnline && props.onLoadOlderGuestMessages &&
    props.guestHistoryStatus !== 'loading');
  const advanceMessages = () => {
    if (!showMessageMore || !canLoadMessages) return;
    if (props.guestHistoryStatus === 'error') {
      // Retry the actual failed page. On the first load retain the
      // regular page size; an archive retry can reveal further threads.
      if (isOnline) {
        if (messageThreadLimit > MESSAGE_THREADS_PER_PAGE) setMessageThreadLimit(n => n + MESSAGE_THREADS_PER_PAGE);
        props.onLoadOlderGuestMessages?.();
      } else if (messageThreads.length > messageThreadLimit) {
        setMessageThreadLimit(n => n + MESSAGE_THREADS_PER_PAGE);
      }
      return;
    }
    setMessageThreadLimit(n => n + MESSAGE_THREADS_PER_PAGE);
    if (messageThreads.length <= messageThreadLimit) props.onLoadOlderGuestMessages?.();
  };
  const messageScroll = useLiveLoadOnScroll(activeTab === 'messaggi' && messageThreads.length > 0 && showMessageMore && canLoadMessages &&
    props.guestHistoryStatus !== 'error' && props.guestHistoryStatus !== 'loading', props.activeTripId ?? '', advanceMessages);

  useEffect(() => {
    if (activeLightboxIndex === null && pendingUploadItems.length === 0) return;
    const prevOverflow = typeof document !== 'undefined' ? document.body.style.overflow : '';
    if (typeof document !== 'undefined') {
      document.body.style.overflow = 'hidden';
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (activeLightboxIndex === null || (event.target instanceof Element && event.target.closest('[data-story-postcard-dialog]'))) return;
      if (event.key === 'Escape') {
        setPendingCommentTarget(null);
        setActiveLightboxIndex(null);
        return;
      }
      if (event.target instanceof HTMLElement && (event.target.closest('input, textarea, [contenteditable="true"]'))) return;
      if (event.key === 'ArrowLeft') setActiveLightboxIndex(index => index !== null && index > 0 ? index - 1 : index);
      if (event.key === 'ArrowRight') nextGalleryPhoto();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (typeof document !== 'undefined') {
        document.body.style.overflow = prevOverflow;
      }
    };
  }, [activeLightboxIndex, displayPhotos.length, pendingUploadItems.length, setActiveLightboxIndex, nextGalleryPhoto]);

  // A full image should not compete with the first preview or the image being opened.
  // Load the next full image on demand when the viewer swipes.

  const activeLightboxPhoto = activeLightboxIndex !== null ? displayPhotos[activeLightboxIndex] || null : null;
  const photoViewerOpen = Boolean(activeLightboxPhoto);
  useEffect(() => {
    const node = photoViewerRef.current;
    const viewport = window.visualViewport;
    if (!photoViewerOpen || !node || !viewport) return;
    const fitKeyboard = () => {
      const field = document.activeElement;
      const editing = field && node.contains(field) && field.matches('input, textarea');
      if (editing && viewport.scale === 1 && window.innerHeight - viewport.height > 100) {
        node.style.setProperty('--live-photo-viewport', Math.floor(viewport.height) + 'px');
        node.style.top = Math.round(viewport.offsetTop) + 'px';
      } else {
        node.style.removeProperty('--live-photo-viewport');
        node.style.removeProperty('top');
      }
    };
    const afterBlur = () => queueMicrotask(fitKeyboard);
    fitKeyboard();
    node.addEventListener('focusin', fitKeyboard);
    node.addEventListener('focusout', afterBlur);
    viewport.addEventListener('resize', fitKeyboard);
    viewport.addEventListener('scroll', fitKeyboard);
    return () => {
      node.removeEventListener('focusin', fitKeyboard);
      node.removeEventListener('focusout', afterBlur);
      viewport.removeEventListener('resize', fitKeyboard);
      viewport.removeEventListener('scroll', fitKeyboard);
    };
  }, [photoViewerOpen]);
  const activeLightboxPhotoId = activeLightboxPhoto?.id || null;
  const activeLightboxIsPublic = Boolean(activeLightboxPhoto && !activeLightboxPhoto.isCustom && !activeLightboxPhoto.pendingSync);
  const activeCommentPanel = Boolean(activeLightboxPhotoId && photoTools?.id === activeLightboxPhotoId && photoTools.mode === 'comments');
  const activeReactionPanel = Boolean(activeLightboxPhotoId && photoTools?.id === activeLightboxPhotoId && photoTools.mode === 'reactions');
  const activePhotoInteractionUpdate = activeLightboxIsPublic && activeLightboxPhoto
    ? archivedMedia.find(u => u.id === (activeLightboxPhoto.liveUpdateId || activeLightboxPhotoId) || u.photoUrl === activeLightboxPhoto.url)
    : undefined;
  const photoCommentKey = JSON.stringify([props.activeTripId, activeLightboxPhotoId]);
  const [commentArchive, setCommentArchive] = useState<{ key: string; pages: number; retry: number; state: 'loading' | 'ready' | 'error'; hasMore: boolean } | null>(null);
  const commentPageCount = commentArchive?.key === photoCommentKey ? commentArchive.pages : 1;
  const commentRetry = commentArchive?.key === photoCommentKey ? commentArchive.retry : 0;
  const commentArchiveState = commentArchive?.key === photoCommentKey ? commentArchive.state : 'ready';
  const morePhotoComments = commentArchive?.key === photoCommentKey && commentArchive.hasMore;
  const loadOlderPhotoComments = () => {
    if (!morePhotoComments || commentArchiveState === 'loading' || !isOnline) return;
    setCommentArchive({ key: photoCommentKey, pages: commentArchiveState === 'error' ? commentPageCount : commentPageCount + 1,
      retry: commentRetry + 1, state: 'loading', hasMore: true });
  };
  const activePhotoCommentCount = activeLightboxPhotoId ? props.photoComments?.[activeLightboxPhotoId]?.length || 0 : 0;
  const activePhotoScope = activeLightboxPhotoId ? JSON.stringify([props.activeTripId, activeLightboxPhotoId]) : null;
  const photoCommentInput = activePhotoScope ? photoDrafts.get(activePhotoScope) || '' : '';
  const activePhotoScopeRef = useRef(activePhotoScope);
  activePhotoScopeRef.current = activePhotoScope;
  useEffect(() => {
    setPhotoDrafts(new Map());
    setPhotoTools(null);
  }, [props.activeTripId]);
  useEffect(() => {
    setPhotoTools(previous => previous?.id === activeLightboxPhotoId ? previous : null);
  }, [activeLightboxPhotoId]);
  useEffect(() => {
    if (!pendingCommentTarget || pendingDeepLinkPhotoId) return;
    if (activeLightboxPhotoId === pendingCommentTarget.photoId || activeLightboxPhoto?.liveUpdateId === pendingCommentTarget.photoId) return;
    setPendingCommentTarget(null);
    setLinkNotice(previous => previous?.kind === 'comment' ? null : previous);
  }, [activeLightboxPhotoId, activeLightboxPhoto?.liveUpdateId, pendingCommentTarget, pendingDeepLinkPhotoId]);
  const captionTarget = activeLightboxIsPublic && activeLightboxPhoto
    ? archivedMedia.find(update => update.id === (activeLightboxPhoto.liveUpdateId || activeLightboxPhoto.id) && update.photoUrl === activeLightboxPhoto.url)
    : undefined;
  const mayEditPhotoCaption = Boolean(!props.isExternal && props.canPublish && props.onEditPhotoCaption && captionTarget && canEditLivePhotoCaption(captionTarget));

  const onSubscribePhotoCommentsRef = useRef(props.onSubscribePhotoComments);
  onSubscribePhotoCommentsRef.current = props.onSubscribePhotoComments;

  useEffect(() => {
    setPhotoCommentError(null);
    setReplyingToPhotoComment(null);
    setPhotoCaptionEdit(null);
    if (!activeLightboxPhotoId || !activeLightboxIsPublic || !onSubscribePhotoCommentsRef.current) return;
    let active = true;
    const unsub = onSubscribePhotoCommentsRef.current(activeLightboxPhotoId, commentPageCount, history => {
      if (active) setCommentArchive({ key: photoCommentKey, pages: commentPageCount, retry: commentRetry,
        state: history.error ? 'error' : 'ready', hasMore: history.hasMore });
    });
    return () => {
      active = false;
      if (typeof unsub === 'function') unsub();
    };
  }, [activeLightboxPhotoId, activeLightboxIsPublic, photoCommentKey, commentPageCount, commentRetry]);

  const previousLinkTrip = useRef(props.activeTripId);
  useEffect(() => {
    if (previousLinkTrip.current === props.activeTripId) return;
    const previous = previousLinkTrip.current;
    previousLinkTrip.current = props.activeTripId;
    if (!previous) return; // Bootstrap may resolve the trip after consuming the link.
    setPendingDeepLinkPhotoId(null);
    setLinkedPhotoId(null);
    setPendingMessageTarget(null);
    setPendingCommentTarget(null);
    setLinkNotice(null);
  }, [props.activeTripId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const applyDeepLink = (detail?: { liveTab?: string; photoId?: string; messageId?: string; commentId?: string; tripId?: string } | null) => {
      if (!detail || (detail.tripId && detail.tripId !== props.activeTripId)) return;
      linkBudget.current = {photo: 0, message: 0, comment: 0};
      setLinkNotice(null);
      setHeadWaitExpired(false);
      setLinkRetry(n => n + 1);
      if (tabPanel.current) tabPanel.current.scrollTop = 0;
      setPendingMessageTarget(detail.liveTab === 'messaggi' ? (detail.messageId || 'latest') : null);
      setPendingCommentTarget(detail.photoId && detail.commentId ? {photoId: detail.photoId, commentId: detail.commentId} : null);
      setHighlightedTarget(null);
      setPendingDeepLinkPhotoId(null);
      setLinkedPhotoId(detail.photoId || null);
      setOpenPhotoId(null);
      if (detail.liveTab === 'messaggi' || detail.liveTab === 'foto' || detail.liveTab === 'diario' || detail.liveTab === 'mappa') {
        setActiveTab(detail.liveTab);
      }
      if (detail.photoId) {
        setActiveTab('foto');
        setPendingDeepLinkPhotoId(detail.photoId);
      }
    };
    try {
      const raw = sessionStorage.getItem('hounigo_live_deeplink');
      if (raw) {
        sessionStorage.removeItem('hounigo_live_deeplink');
        const parsed = JSON.parse(raw);
        if (parsed && (!parsed.tripId || parsed.tripId === props.activeTripId) && Date.now() - Number(parsed.ts || 0) < 60_000) {
          applyDeepLink(parsed);
        }
      }
    } catch {}
    const onDeepLink = (e: Event) => {
      // A warm delivery has already reached its consumer; do not replay it on remount.
      try { sessionStorage.removeItem('hounigo_live_deeplink'); } catch {}
      applyDeepLink((e as CustomEvent)?.detail);
    };
    window.addEventListener('hounigo_live_deeplink', onDeepLink);
    return () => window.removeEventListener('hounigo_live_deeplink', onDeepLink);
  }, []);

  const waitingForPhotoHead = Boolean(pendingDeepLinkPhotoId && activeTab === 'foto' && isOnline
    && (!props.diaryHead || props.diaryHead.fromCache) && !props.diaryHeadFailed);
  useEffect(() => {
    if (!waitingForPhotoHead) return;
    const timeout = window.setTimeout(() => setHeadWaitExpired(true), 10_000);
    return () => window.clearTimeout(timeout);
  }, [waitingForPhotoHead, pendingDeepLinkPhotoId, props.activeTripId, linkRetry]);

  useEffect(() => {
    if (!pendingDeepLinkPhotoId || activeTab !== 'foto') return;
    const idx = displayPhotos.findIndex(p => p.id === pendingDeepLinkPhotoId || p.liveUpdateId === pendingDeepLinkPhotoId);
    if (idx >= 0) {
      setActiveLightboxIndex(idx);
      setPendingDeepLinkPhotoId(null);
      setLinkNotice(null);
      return;
    }
    if (!isOnline || photoHistory.loading) return;
    if (props.diaryHeadFailed || (waitingForPhotoHead && headWaitExpired)) {
      setLinkNotice({kind: 'photo', reason: 'error'});
      return;
    }
    if (waitingForPhotoHead || !props.diaryHead) return;
    setLinkNotice(previous => previous?.kind === 'photo' && previous.reason === 'error'
      && !photoHistory.error ? null : previous);
    const removed = photoHistory.removedIds.has(pendingDeepLinkPhotoId) || diaryTombstones.has(pendingDeepLinkPhotoId);
    linkRead('photo', !removed && photoHistory.hasMore, () => { void photoHistory.load(Infinity, pendingDeepLinkPhotoId); }, Boolean(photoHistory.error));
  }, [pendingDeepLinkPhotoId, activeTab, displayPhotos, setActiveLightboxIndex, isOnline, props.diaryHead, photoHistory.loading, photoHistory.hasMore, photoHistory.error, photoHistory.removedIds, diaryTombstones, props.diaryHeadFailed, waitingForPhotoHead, headWaitExpired, linkRetry]);

  useEffect(() => {
    if (!pendingMessageTarget || activeTab !== 'messaggi') return;
    const messages = (props.guestMessages || []).filter(m => !m.hidden && !m.deleted);
    const target = pendingMessageTarget === 'latest' ? [...messages].sort((a,b) => b.createdAt - a.createdAt)[0]?.id : pendingMessageTarget;
    if (!target || !messages.some(m => m.id === target)) {
      if (isOnline && props.guestHistoryStatus && props.guestHistoryStatus !== 'loading') {
        linkRead('message', pendingMessageTarget !== 'latest' && Boolean(props.guestHistoryHasMore), props.onLoadOlderGuestMessages, props.guestHistoryStatus === 'error');
      }
      return;
    }
    const threadIndex = messageThreads.findIndex(thread => thread.some(row => row.item.id === target));
    if (threadIndex < 0) return;
    if (threadIndex >= messageThreadLimit) {
      setMessageThreadLimit(Math.ceil((threadIndex + 1) / MESSAGE_THREADS_PER_PAGE) * MESSAGE_THREADS_PER_PAGE);
    }
    const thread = messageThreads[threadIndex];
    if (thread.findIndex(row => row.item.id === target) > 1 && !expandedMessageReplies.has(thread[0].item.id)) {
      setExpandedMessageReplies(previous => new Set(previous).add(thread[0].item.id));
    }
    const el = document.getElementById(`live-msg-${target}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    setHighlightedTarget(`msg-${target}`);
    setPendingMessageTarget(null);
    setLinkNotice(null);
  }, [pendingMessageTarget, activeTab, props.guestMessages, messageThreads, messageThreadLimit, expandedMessageReplies,
    isOnline, props.guestHistoryStatus, props.guestHistoryHasMore, linkRetry]);

  useEffect(() => {
    if (!pendingCommentTarget || pendingDeepLinkPhotoId || !activeLightboxPhotoId) return;
    if (pendingCommentTarget.photoId !== activeLightboxPhotoId && pendingCommentTarget.photoId !== activeLightboxPhoto?.liveUpdateId) return;
    if (!activeCommentPanel) {
      setPhotoTools({id: activeLightboxPhotoId, mode: 'comments'});
      return;
    }
    const comments = props.photoComments?.[activeLightboxPhotoId] || [];
    const target = pendingCommentTarget.commentId === 'latest' ? [...comments].sort((a,b) => b.createdAt - a.createdAt)[0]?.id : pendingCommentTarget.commentId;
    if (!target || !comments.some(c => c.id === target)) {
      if (isOnline && commentArchive?.key === photoCommentKey && commentArchiveState !== 'loading') {
        linkRead('comment', pendingCommentTarget.commentId !== 'latest' && morePhotoComments, loadOlderPhotoComments, commentArchiveState === 'error');
      }
      return;
    }
    const el = document.getElementById(`live-comment-${target}`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    setHighlightedTarget(`comment-${target}`);
    setPendingCommentTarget(null);
    setLinkNotice(null);
  }, [pendingCommentTarget, pendingDeepLinkPhotoId, activeLightboxPhotoId, activeLightboxPhoto?.liveUpdateId, activeCommentPanel, props.photoComments,
    isOnline, commentArchive?.key, photoCommentKey, commentArchiveState, morePhotoComments, linkRetry]);

  const renderLinkStatus = (kind: LinkTargetKind) => {
    const notice = linkNotice?.kind === kind ? linkNotice : null;
    const pending = kind === 'photo' ? pendingDeepLinkPhotoId : kind === 'message' ? pendingMessageTarget : pendingCommentTarget;
    if (!pending && !notice) return null;
    const label = kind === 'photo' ? 'Foto' : kind === 'message' ? 'Messaggio' : 'Commento';
    return <div className="mb-2 rounded-xl bg-slate-500/10 px-3 py-2 text-sm">
      <span role="status">{notice?.reason === 'missing' ? `${label} non disponibile nel LIVE.` :
        !isOnline ? 'Torna online per aprire il contenuto della notifica.' :
        notice?.reason === 'error' ? 'Non riesco a caricare il contenuto.' :
        notice?.reason === 'paused' ? 'Il contenuto è più indietro nello storico.' : 'Cerco il contenuto della notifica…'}</span>
      {notice && notice.reason !== 'missing' && isOnline && <button type="button" className="ml-2 min-h-10 font-bold underline"
        onClick={() => retryLink(kind)}>{notice.reason === 'paused' ? 'Continua la ricerca' : 'Riprova'}</button>}
    </div>;
  };

  const handlePhotoCommentSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeLightboxPhotoId || !activeLightboxIsPublic || !props.onAddPhotoComment || photoCommentSubmitBusy.current) return;
    const cleanAuthor = organizerName || rememberGuestName(guestAuthorInput);
    const cleanText = photoCommentInput.trim();
    if (!cleanAuthor || !cleanText) {
      setPhotoCommentError('Inserisci il tuo nome e un commento.');
      return;
    }
    setPhotoCommentError(null);
    photoCommentSubmitBusy.current = true;
    setIsSendingPhotoComment(true);
    try {
      await props.onAddPhotoComment(activeLightboxPhotoId, cleanAuthor, cleanText, replyingToPhotoComment);
      if (!organizerName) setGuestAuthorInput(cleanAuthor);
      setPhotoDrafts(previous => {
        if (!activePhotoScope || previous.get(activePhotoScope) !== photoCommentInput) return previous;
        const next = new Map(previous);
        next.delete(activePhotoScope);
        return next;
      });
      if (activePhotoScopeRef.current === activePhotoScope) setReplyingToPhotoComment(null);
    } catch (err: any) {
      if (activePhotoScopeRef.current === activePhotoScope) setPhotoCommentError(err?.message || 'Impossibile inviare il commento.');
    } finally {
      photoCommentSubmitBusy.current = false;
      setIsSendingPhotoComment(false);
    }
  };

  useEffect(() => {
    if (props.messageSuccess) setIsComposerOpen(false);
  }, [props.messageSuccess]);

  const handlePhotoFileSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    const valid: Array<{ id: string; file: File; preview: string; name: string; place?: string; placeEdited?: boolean; locating?: boolean }> = [];
    const rejected: string[] = [];
    const availableSlots = Math.max(0, 5 - pendingUploadItems.length);
    files.forEach(file => {
      if (valid.length >= availableSlots || !isSupportedImageFile(file) || file.size > 15 * 1024 * 1024) {
        rejected.push(file.name);
        return;
      }
      const preview = URL.createObjectURL(file);
      pendingPreviewUrls.current.add(preview);
      valid.push({
        id: `pending_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        preview,
        name: file.name, locating: Boolean(props.onSuggestPhotoLocation)
      });
    });
    setUploadError(rejected.length ? `Non posso usare: ${rejected.slice(0, 2).join(', ')}. Scegli fino a 5 immagini per volta, massimo 15 MB ciascuna.` : null);
    setPendingUploadItems(current => [...current, ...valid]);
    for (const item of valid) {
      if (!props.onSuggestPhotoLocation) break;
      void withTimeout(props.onSuggestPhotoLocation(item.file),1500,'').catch(()=>'').then(place=>{
        setPendingUploadItems(current=>current.map(photo=>photo.id!==item.id ? photo : {
          ...photo, locating:false, place:photo.placeEdited ? photo.place : place,
        }));
      });
    }
    event.target.value = '';
  };

  const clearPendingPhotos = () => {
    pendingUploadItems.forEach(item => releasePreview(item.preview));
    setPendingUploadItems([]);
    setPendingCaptionInput('');
    setUploadError(null);
  };

  const photoConfirmBusy = useRef(false);
  const handleConfirmPhotoUpload = async () => {
    if (photoConfirmBusy.current || !pendingUploadItems.length || pendingUploadItems.some(item=>item.locating) || !props.onUploadPhoto) return;
    photoConfirmBusy.current = true;
    setIsUploadingPhoto(true);
    setUploadError(null);
    const remaining = [];
    let errorMessage = '';
    try {
      for (const item of pendingUploadItems) {
        try {
          await props.onUploadPhoto(item.file, pendingCaptionInput.trim() || undefined, item.place ?? '');
          releasePreview(item.preview);
        } catch (error) {
          remaining.push(item);
          errorMessage ||= error instanceof Error ? error.message : 'Foto non salvata. Riprova.';
        }
      }
      if (remaining.length < pendingUploadItems.length) props.onPhotosStaged?.();
      setPendingUploadItems(remaining);
      if (remaining.length === 0) setPendingCaptionInput('');
      setPreviewPhotoId(null);
      setPreviewAdvanceAfterLoad(null);
      setPhotoRevealVersion(version => version + 1);
      setUploadError(errorMessage || null);
    } finally {
      photoConfirmBusy.current = false;
      setIsUploadingPhoto(false);
    }
  };

  const runHandover = async (action: () => Promise<void> | void, success: string) => {
    setIsHandoverLoading(true);
    setHandoverFeedback(null);
    try {
      await action();
      setHandoverFeedback(success);
    } catch (error) {
      setHandoverFeedback(error instanceof Error ? error.message : 'Operazione non riuscita.');
    } finally {
      setIsHandoverLoading(false);
    }
  };

  const latestPhoto = displayPhotos[0] || null;
  const [previewPhotoId,setPreviewPhotoId] = useState<string | null>(null);
  const [previewAdvanceAfterLoad,setPreviewAdvanceAfterLoad] = useState<{tripId?:string | null;photoId:string} | null>(null);
  const previewTouch = useRef<{id:number;x:number;y:number} | null>(null);
  const previewSwipeAt = useRef(0);
  const previewIndex = Math.max(0,displayPhotos.findIndex(photo=>photo.id===previewPhotoId));
  const previewPhoto = displayPhotos[previewIndex] ?? null;
  useEffect(() => {setPreviewPhotoId(null);setPreviewAdvanceAfterLoad(null);},[props.activeTripId]);
  useEffect(() => {
    if (!previewAdvanceAfterLoad) return;
    if (previewAdvanceAfterLoad.tripId !== props.activeTripId || previewAdvanceAfterLoad.photoId !== previewPhoto?.id) {
      setPreviewAdvanceAfterLoad(null);
    } else if (!photoHistory.loading) {
      const next = displayPhotos[previewIndex+1];
      if (next) setPreviewPhotoId(next.id);
      setPreviewAdvanceAfterLoad(null);
    }
  },[previewAdvanceAfterLoad,props.activeTripId,previewPhoto?.id,previewIndex,displayPhotos,photoHistory.loading]);
  const movePreview = (direction:number) => {
    const next = displayPhotos[previewIndex+direction];
    if (next) {setPreviewAdvanceAfterLoad(null);setPreviewPhotoId(next.id);return;}
    if (direction > 0 && previewPhoto && photoHistory.hasMore && isOnline && !photoHistory.loading && !previewAdvanceAfterLoad) {
      setPreviewAdvanceAfterLoad({tripId:props.activeTripId,photoId:previewPhoto.id});
      loadOlderPhotos();
    }
  };
  const queuedPhotoCount = props.isExternal ? 0 : displayPhotos.filter(photo => photo.pendingSync && !photo.syncBlockedReason).length;
  const queuedPhotoStatus = !isOnline ? 'Invio quando torna la connessione, con il LIVE aperto.'
    : props.photoSyncPhase === 'sending' ? 'Invio in corso.'
    : props.photoSyncPhase === 'limit' ? 'Limite di invio raggiunto. Riprovo tra poco.'
    : props.photoSyncPhase === 'retry' ? 'Invio interrotto. Riprovo tra poco.'
    : 'In attesa di invio.';
  const visibleGuestMessages = useMemo(
    () => (props.guestMessages || []).filter(m => !m.hidden),
    [props.guestMessages]
  );

  const latestSignals = useMemo<Record<LiveSectionTab, string>>(() => ({
    mappa: lastDetectedDate ? String(lastDetectedDate.getTime()) : '',
    foto: latestPhoto ? `${latestPhoto.id}:${latestPhoto.timestamp}` : '',
    diario: sortedUpdates.find(isDiaryUpdate) ? `${sortedUpdates.find(isDiaryUpdate)?.id}:${sortedUpdates.find(isDiaryUpdate)?.timestamp || 0}` : '',
    messaggi: visibleGuestMessages[0] ? `${visibleGuestMessages[0].id}:${visibleGuestMessages[0].createdAt || 0}` : ''
  }), [lastDetectedDate, latestPhoto, sortedUpdates, visibleGuestMessages]);

  const markTabSeen = (tab: LiveSectionTab) => {
    const latest = latestSignals[tab];
    if (!latest) return;
    setSeenSignals(prev => {
      if (prev[tab] === latest) return prev;
      const next = { ...prev, [tab]: latest };
      try {
        localStorage.setItem(seenStorageKey, JSON.stringify(next));
      } catch { }
      return next;
    });
  };

  useEffect(() => {
    const latest = latestSignals[activeTab];
    if (!latest || seenSignals[activeTab] === latest) return;
    markTabSeen(activeTab);
  }, [activeTab, latestSignals, seenSignals]);

  const handleSelectTab = (tab: LiveSectionTab) => {
    setLinkNotice(null);
    setLinkedPhotoId(null);
    setPendingMessageTarget(null);
    setPendingCommentTarget(null);
    setPendingDeepLinkPhotoId(null);
    setHighlightedTarget(null);
    if (tab !== activeTab) {
      if (tabPanel.current) tabPanel.current.scrollTop = 0;
      if (props.isExternal && typeof window !== 'undefined'
          && getComputedStyle(tabPanel.current ?? document.body).overflowY !== 'auto') {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    }
    setDiaryReactionIntent(null);
    setActiveTab(tab);
    markTabSeen(tab);
  };

  const tabSwipeStart = useRef<{ id: number; x: number; y: number; axis?: 'horizontal' | 'vertical' } | null>(null);
  useEffect(() => {
    const frame = phoneFrame.current;
    if (!frame) return;
    const trackSwipe = (event: TouchEvent) => {
      const start = tabSwipeStart.current;
      if (!start) return;
      if (event.touches.length !== 1 || event.touches[0].identifier !== start.id) {
        tabSwipeStart.current = null;
        return;
      }
      const dx = Math.abs(event.touches[0].clientX - start.x);
      const dy = Math.abs(event.touches[0].clientY - start.y);
      if (!start.axis) {
        if (dx >= 14 && dx > dy * 1.4) start.axis = 'horizontal';
        else if (dy >= 14 && dy >= dx) start.axis = 'vertical';
      }
      // Claim only a clearly lateral gesture. Vertical scrolling and pinch stay native.
      if (start.axis === 'horizontal' && event.cancelable) event.preventDefault();
    };
    frame.addEventListener('touchmove', trackSwipe, { passive: false });
    return () => frame.removeEventListener('touchmove', trackSwipe);
  }, []);
  const tabSwipeBlocked = (target: EventTarget | null) => !(target instanceof Element) || Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [aria-modal="true"], dialog, [data-live-tab-swipe="ignore"], .leaflet-container, [class*="overflow-x-auto"], [class*="overflow-x-scroll"]'),
  );

  const hasTabNovelty = (tab: LiveSectionTab) =>
    tab !== activeTab && Boolean(latestSignals[tab]) && seenSignals[tab] !== latestSignals[tab];

  const renderReactionButtons = (update:LiveUpdate, inPhoto=false, inMessage=false, compactDiary=false, inlineAction?: React.ReactNode) => (
    <div className={compactDiary && !inMessage ? 'live-diary-actions-bar mt-2 flex flex-wrap items-center gap-x-0.5 border-t border-slate-100 dark:border-slate-800' : inMessage?'live-message-actions flex flex-wrap items-center':inPhoto?'mt-2 flex flex-wrap gap-1.5':'mt-2 flex flex-wrap items-center gap-x-1 border-t border-slate-100 pt-1 dark:border-slate-800'} aria-label="Reazioni">
      {!compactDiary && !organizerName && <label className="w-full text-xs">Nome per reagire <input aria-required="true" aria-label="Nome per le reazioni" type="text" maxLength={40} autoComplete="nickname" value={guestAuthorInput} onChange={e=>setGuestAuthorInput(e.target.value)} onBlur={commitGuestName} placeholder="Il tuo nome" className={inPhoto?'ml-1 rounded-lg bg-white/15 px-2 py-1 text-white':'ml-1 rounded-lg border border-slate-200 bg-transparent px-2 py-1'} /></label>}
      {!compactDiary && !interactionName && <p className="w-full text-[11px]" role="status">Inserisci il tuo nome per lasciare una reazione. Verrà ricordato per le prossime.</p>}
      {REACTIONS.map(emoji=>{
        const count=update.reactionCounts?.[emoji]||0;
        const {selected,pending,sending}=reactionFeedback(props.reactions,props.pendingReactions||{},update.id,emoji);
        const target = inMessage ? 'message' as const : undefined;
        return <span key={emoji} className="inline-flex items-center gap-0.5">
          <button type="button" disabled={!isOnline||pending||(!compactDiary&&!interactionName)} aria-busy={sending} onClick={event=>{
            event.stopPropagation();
            if (!interactionName) {
              if (compactDiary) {
                if (!diaryReactionIntent) setDiaryReactionName('');
                diaryReactionTrigger.current = event.currentTarget;
                setDiaryReactionIntent({ updateId: update.id, emoji, target });
              }
              return;
            }
            setDiaryReactionIntent(null);
            if (!organizerName) setGuestAuthorInput(rememberGuestName(interactionName));
            if (target) props.onReaction(update.id,emoji,interactionName,target);
            else props.onReaction(update.id,emoji,interactionName);
          }} aria-label={`Reazione ${emoji}${(inMessage || compactDiary || !canSeeInteractionReport)&&count?' '+count:''}${organizerName?', come '+organizerName:''}`} aria-pressed={selected} className={`${compactDiary && !inMessage ? 'live-diary-reaction ' : inMessage ? 'live-message-reaction ' : ''}min-h-11 min-w-11 rounded-full border ${compactDiary ? 'px-1.5' : 'px-3'} text-sm disabled:opacity-40 ${inPhoto?'border-white/30 text-white': 'border-slate-200 dark:border-slate-700'} ${selected?'bg-[#FF6B5F]/20 border-[#FF6B5F]':''}`}>{inMessage ? <span className="relative inline-flex items-center leading-none" aria-hidden="true">
              {emoji}
              {count > 0 && <span data-testid="live-message-reaction-count" className="absolute -right-2 -top-1.5 min-w-3 rounded-full bg-[#172033] px-px text-center text-[8px] font-bold leading-3 text-white tabular-nums ring-1 ring-white dark:bg-slate-200 dark:text-slate-900 dark:ring-slate-900">{count > 99 ? '99+' : count}</span>}
            </span> : emoji}{!inMessage && ((compactDiary && !inMessage) || !canSeeInteractionReport) && count > 0 && (
            compactDiary && !inMessage ? <span className="ml-0.5 text-[10px] font-bold tabular-nums" aria-hidden="true">{count > 99 ? '99+' : count}</span> : ' '+count
          )}{sending&&<span className="ml-1 inline-block h-2.5 w-2.5 animate-spin rounded-full border border-current border-r-transparent" aria-hidden="true"/>}</button>
          {!compactDiary&&!inMessage&&canSeeInteractionReport&&count>0&&<button type="button" disabled={!isOnline} onClick={event=>{event.stopPropagation();void openReactionDetail(update,emoji,target);}} aria-label={`Vedi chi ha reagito ${emoji}, ${count}`} className={`min-h-11 min-w-8 rounded-full px-1 text-xs font-bold disabled:opacity-40 ${inPhoto?'text-white':'text-slate-600 dark:text-slate-300'}`}>{count}</button>}
        </span>;
      })}
      {inlineAction}
      {compactDiary && diaryReactionIntent?.updateId === update.id && (
        <form className="flex w-full flex-wrap items-end gap-2 pt-1" onSubmit={event => {
          event.preventDefault();
          const name = cleanGuestName(diaryReactionName);
          if (!name || !isOnline || props.pendingReactions?.[update.id]) return;
          setGuestAuthorInput(rememberGuestName(name));
          if (diaryReactionIntent.target) props.onReaction(update.id, diaryReactionIntent.emoji, name, diaryReactionIntent.target);
          else props.onReaction(update.id, diaryReactionIntent.emoji, name);
          setDiaryReactionIntent(null);
          requestAnimationFrame(() => diaryReactionTrigger.current?.focus({ preventScroll: true }));
        }}>
          <label className="min-w-[9rem] flex-1 text-xs font-semibold">
            Il tuo nome
            <input autoFocus aria-label="Nome per le reazioni" type="text" required maxLength={40}
              autoComplete="nickname" value={diaryReactionName} onChange={event => setDiaryReactionName(event.target.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-transparent px-2 text-base dark:border-slate-700" />
          </label>
          <button type="submit" disabled={!isOnline || !cleanGuestName(diaryReactionName) || !!props.pendingReactions?.[update.id]}
            className="min-h-11 rounded-lg bg-[#172033] px-3 text-xs font-bold text-white disabled:opacity-40 dark:bg-white dark:text-[#172033]">
            Invia {diaryReactionIntent.emoji}
          </button>
          <button type="button" onClick={() => {
            setDiaryReactionIntent(null);
            diaryReactionTrigger.current?.focus({ preventScroll: true });
          }} className="min-h-11 px-2 text-xs font-semibold">Annulla</button>
        </form>
      )}
      {props.pendingReactions?.[update.id]&&<p role="status" className="w-full text-[10px]">Invio reazione…</p>}
      {props.reactionErrors?.[update.id]&&<p role="alert" className="w-full text-xs font-semibold text-rose-500">{props.reactionErrors[update.id]}</p>}
    </div>
  );

  const renderGuestComposer = () => (
    <form data-testid={replyingToGuestMsg ? "live-inline-reply" : "live-message-composer"} onSubmit={handleGuestMessageSubmit} className="space-y-2 rounded-2xl border border-slate-200/80 bg-white p-2.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
                {replyingToGuestMsg && (
                  <div
                    data-testid="live-guest-reply-preview"
                    className="flex items-start justify-between gap-2 rounded-xl border-l-3 border-[#FF6B5F] bg-slate-100/90 px-3 py-2 text-xs dark:bg-slate-800/80"
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold text-[#FF6B5F]">Risposta a {replyingToGuestMsg.authorName}</p>
                      <p className="truncate text-[11px] text-slate-600 dark:text-slate-300">{replyingToGuestMsg.preview}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingToGuestMsg(null)}
                      aria-label="Annulla risposta"
                      className="shrink-0 rounded-full p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
                {organizerName ? <p className="text-xs text-slate-600 dark:text-slate-300">Come {organizerName}</p> : <div className="flex items-center gap-2">
                  <label htmlFor="live-guest-name" className="shrink-0 text-xs font-bold text-slate-600 dark:text-slate-300">Nome</label>
                  <input
                    id="live-guest-name"
                    type="text"
                    maxLength={40}
                    required
                    value={guestAuthorInput}
                    onChange={(e) => setGuestAuthorInput(e.target.value)}
                    onBlur={commitGuestName}
                    autoComplete="nickname"
                    placeholder="Il tuo nome"
                    className="min-h-10 min-w-0 flex-1 rounded-xl border border-slate-200 bg-[#F8F7F3] px-2.5 text-base sm:text-sm text-[#172033] focus:border-[#FF6B5F] focus:outline-none dark:border-slate-700 dark:bg-[#172033] dark:text-white"
                  />
                </div>}

                <div className="flex items-center gap-2">
                  <label htmlFor="live-guest-message" className="sr-only">Messaggio</label>
                  <input
                    id="live-guest-message"
                    type="text"
                    maxLength={280}
                    required
                    value={guestMessageInput}
                    onChange={(e) => setGuestMessageInput(e.target.value)}
                    placeholder={replyingToGuestMsg ? `Rispondi a ${replyingToGuestMsg.authorName}…` : 'Scrivi un messaggio…'}
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-[#F8F7F3] px-2.5 text-base sm:text-sm text-[#172033] focus:border-[#FF6B5F] focus:outline-none dark:border-slate-700 dark:bg-[#172033] dark:text-white"
                  />
                  <button
                    type="submit"
                    disabled={isSendingGuestMsg || (!isOnline && !props.canWriteOffline) || !interactionName || !guestMessageInput.trim()}
                    className="min-h-11 shrink-0 rounded-full bg-[#FF6B5F] px-3 text-xs font-bold text-white transition hover:bg-[#e85c50] disabled:opacity-40"
                  >
                    {isSendingGuestMsg ? 'Invio…' : 'Invia'}
                  </button>
                </div>
                {guestMessageInput.length > 0 && <p className="text-right text-[10px] text-slate-500">{guestMessageInput.length}/280</p>}
                {guestMsgError && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400" role="alert">{guestMsgError}</p>}
                {guestMsgSuccess && <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400" role="status">{guestMsgSuccess}</p>}
              </form>
  );

  const renderDiaryPagination = () => (
    <nav aria-label="Paginazione diario in basso" className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-2 text-xs dark:border-slate-700">
      <button type="button" disabled={currentDiaryPage === 1 || diaryHistory.loading} onClick={() => moveDiaryPage(currentDiaryPage - 1)} className="min-h-10 px-2 font-bold disabled:opacity-30">← Prima</button>
      <span className="text-slate-500 tabular-nums">{diaryEndPage > currentDiaryPage ? `Pagine ${currentDiaryPage}–${diaryEndPage}` : `Pagina ${currentDiaryPage}`}{!diaryHistory.hasMore && ' / ' + totalDiaryPages}</span>
      <button type="button" disabled={diaryHistory.loading || (currentDiaryPage === totalDiaryPages && (!diaryHistory.hasMore || !isOnline))} onClick={() => void advanceDiary()} className="min-h-10 px-2 font-bold disabled:opacity-30">
        {diaryHistory.loading ? 'Caricamento…' : currentDiaryPage < totalDiaryPages ? 'Dopo →' : diaryHistory.hasMore ? 'Carica altri →' : 'Dopo →'}
      </button>
    </nav>
  );
  const renderDiaryStatus = () => (
    <article key="diary-status" data-testid="live-diary-status" className="rounded-2xl border border-slate-200 border-l-[3px] border-l-[#FF6B5F] bg-white p-3.5 dark:border-slate-800 dark:border-l-[#FF6B5F] dark:bg-slate-900/70">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] font-bold text-slate-400">Dagli organizzatori</p>
                {props.canPublish && !props.isExternal && <button type="button" onClick={props.onToggleStatusEdit} className="min-h-9 text-xs font-bold text-[#FF6B5F]">{props.isEditingStatus ? 'Annulla' : 'Modifica'}</button>}
              </div>
              {props.isEditingStatus ? (
                <div className="mt-1.5">
                  <textarea rows={2} value={props.tempStatus} onChange={event => props.onTempStatusChange(event.target.value)} className="w-full rounded-2xl border border-slate-300 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900" />
                  <button type="button" onClick={props.onSaveStatus} className="mt-2 min-h-10 rounded-full bg-[#172033] px-4 text-xs font-bold text-white dark:bg-white dark:text-[#172033]">Salva</button>
                </div>
              ) : (
                <>
                  <p className="mt-1 break-words text-sm sm:text-base font-semibold leading-relaxed text-[#172033] dark:text-white">{props.statusMessage}</p>
                  <time className="mt-1 block text-[11px] text-slate-400">
                    {props.statusTimestamp ? 'Aggiornato il ' + formatUpdateDate(props.statusTimestamp, effectiveClockResolution.timeZone || undefined) : 'Data non disponibile'}
                  </time>
                </>
              )}
            </article>
  );

  const renderUpdateCard = (update: LiveUpdate) => {
    const picker = existingPhotoPicker?.parentId === update.id ? existingPhotoPicker : null;
    const photoCandidates = picker ? archivedMedia.filter(canAttachExistingLivePhoto)
      .sort((a,b) => Math.abs(a.timestamp - update.timestamp) - Math.abs(b.timestamp - update.timestamp)).slice(0,12) : [];
    const selectedExistingPhoto = photoCandidates.find(photo => photo.id === picker?.selectedId);
    const cardPhotos = diaryPageMedia.attachments.get(update.id) ?? [];
    const imagePriority = (attachmentId?: string) =>
      diaryPageMedia.first?.entryId === update.id && diaryPageMedia.first.attachmentId === attachmentId
        ? { loading: 'eager', fetchPriority: 'high' } as const
        : { loading: 'lazy', fetchPriority: 'low', deferUntilVisible: true } as const;
    const openArchivePhoto = (photo: LiveUpdate) => {
      const index = displayPhotos.findIndex(item => item.id === photo.id || item.url === photo.photoUrl);
      if (index >= 0) setActiveLightboxIndex(index);
    };
    const editPhoto = canEditLivePhotoCaption(update);
    const editCard = isExplicitSharedCard(update) || (update.publicSchemaVersion === 2 && isSharedItineraryCard(update));
    const canEditCaption = props.canPublish && !props.isExternal &&
      Boolean(editPhoto ? props.onEditPhotoCaption : editCard && props.onEditSharedCardCaption);
    const canAddPhoto = isExplicitSharedCard(update) && (props.canStagePhotos ?? props.canPublish) && !props.isExternal && Boolean(props.onAttachSharedCardPhoto);
    const deleteAction = props.canPublish && !props.isExternal && props.onDeleteUpdate ? (
      <button type="button" aria-label="Elimina ricordo"
        onClick={() => window.confirm('Rimuovere questo ricordo dal diario pubblico?') && props.onDeleteUpdate?.(update.id)}
        className="min-h-11 px-2 text-left text-xs font-bold text-rose-600 hover:text-rose-700">Elimina</button>
    ) : null;
    const editingCaption = captionEdit?.id === update.id && captionEdit.tripId === diaryTrip;
    const mayEditLocation = Boolean(!props.isExternal && props.canPublish && props.onEditDiaryLocation && update.publicSchemaVersion===2);
    const editingLocation = locationEdit?.id===update.id && locationEdit.tripId===diaryTrip;
    const reportedEmojis = canSeeInteractionReport ? REACTIONS.filter(emoji => (update.reactionCounts?.[emoji] ?? 0) > 0) : [];
    const actions = (canEditCaption || mayEditLocation || canAddPhoto || deleteAction || reportedEmojis.length > 0) ? <details data-testid="live-diary-actions" className="group">
      <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-0.5 rounded-lg px-1 text-[11px] font-bold text-[#C83E31] hover:bg-slate-50 [&::-webkit-details-marker]:hidden dark:text-[#FF8C82] dark:hover:bg-slate-800">
        Azioni <span aria-hidden="true" className="group-open:rotate-180">⌄</span>
      </summary>
      <div className="flex flex-wrap gap-x-1 rounded-xl border border-slate-200 px-1 dark:border-slate-700">
        {canEditCaption && !editingCaption && <button type="button" disabled={!isOnline || captionEdit?.busy} onClick={() => setCaptionEdit({id:update.id,tripId:diaryTrip,text:editPhoto ? editablePhotoCaption(update.text) : sharedCardCaption(update),expectedText:update.text,busy:false})} className="min-h-11 px-2 text-left text-xs font-bold text-[#C83E31] dark:text-[#FF8C82]">Modifica didascalia</button>}
        {mayEditLocation && !editingLocation && <button type="button" disabled={!isOnline || locationEdit?.busy}
          onClick={()=>setLocationEdit({id:update.id,tripId:diaryTrip,text:update.locationName||'',expected:update.locationName||'',busy:false})}
          className="min-h-11 px-2 text-left text-xs font-bold text-[#C83E31] dark:text-[#FF8C82]">Modifica posizione</button>}
        {canAddPhoto && <>
          <label className={`inline-flex min-h-11 items-center gap-1.5 px-2 text-xs font-bold text-[#C83E31] dark:text-[#FF8C82] ${attachmentUploadId || attachmentFailures[update.id] ? 'opacity-50' : 'cursor-pointer'}`}>
            <Camera className="h-4 w-4" aria-hidden="true" />
            {attachmentUploadId === update.id ? 'Salvataggio…' : 'Aggiungi foto'}
            <input type="file" accept={IMAGE_FILE_ACCEPT} multiple aria-label="Aggiungi foto alla card LIVE" className="sr-only" disabled={Boolean(attachmentUploadId || attachmentFailures[update.id])} onChange={event => {
              const files = Array.from(event.currentTarget.files || []);
              event.currentTarget.value = '';
              void attachPhotos(update, files);
            }} />
          </label>
          {props.onAttachExistingLivePhoto && props.canPublish && isOnline && <button type="button" aria-expanded={Boolean(picker)}
            onClick={() => setExistingPhotoPicker(picker ? null : {parentId:update.id})} disabled={Boolean(existingPhotoPicker?.busy)}
            className="min-h-11 px-2 text-left text-xs font-bold text-[#C83E31] dark:text-[#FF8C82]">Scegli una foto già nel LIVE</button>}
        </>}
        {reportedEmojis.length > 0 && <div className="flex w-full flex-wrap items-center gap-x-1 border-b border-slate-100 dark:border-slate-800">
          <span className="px-1 text-xs font-semibold text-slate-600 dark:text-slate-300">Chi ha reagito</span>
          {reportedEmojis.map(emoji => <button key={emoji} type="button" disabled={!isOnline}
            className="min-h-11 min-w-11 rounded-lg px-1 text-xs font-bold disabled:opacity-40"
            aria-label={`Vedi chi ha reagito ${emoji}, ${update.reactionCounts?.[emoji]}`}
            onClick={() => void openReactionDetail(update, emoji)}>{emoji} {update.reactionCounts?.[emoji]}</button>)}
        </div>}
        {deleteAction}
      </div>
    </details> : null;
    return <article key={update.id} data-testid="live-diary-entry" data-update-id={update.id} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-2xs dark:border-slate-800 dark:bg-slate-900/70 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <time className="text-xs font-medium text-slate-500 dark:text-slate-400">{formatUpdateDate(update.timestamp, effectiveClockResolution.timeZone || undefined)}</time>
          {isSharedItineraryCard(update) && <span className="ml-2 text-[10px] font-bold text-[#C83E31] dark:text-[#FF8C82]">Dall’itinerario</span>}
          <h3 className="mt-0.5 text-base font-extrabold leading-snug text-[#172033] dark:text-white">{update.title}</h3>
          {update.locationName && <p className="mt-1 break-words text-xs font-semibold text-[#C83E31] dark:text-[#FF8C82]">⌖ {update.locationName}</p>}
        </div>
      </div>
      {isSharedItineraryCard(update) ? (
        <>
          {sharedCardDate(update) && <p className="mt-1 text-xs font-semibold text-slate-600 dark:text-slate-300">Data prevista: {sharedCardDate(update)?.split('-').reverse().join('/')}</p>}
          {sharedCardCaption(update) && <ExpandableLiveText key={update.id + sharedCardCaption(update)} text={sharedCardCaption(update)} limit={120} className="mt-1 whitespace-pre-wrap text-sm leading-snug text-slate-700 dark:text-slate-200" />}
        </>
      ) : update.text && <ExpandableLiveText key={update.id} text={explicitLivePhotoCaption(update.text) || update.text} limit={120} className="mt-3 text-sm leading-6 text-slate-700 dark:text-slate-200" />}
      {mayEditLocation && locationEdit && editingLocation && <div className="mt-2 space-y-2">
        <label className="block text-xs font-bold">Posizione pubblica
          <input value={locationEdit.text} maxLength={120} disabled={locationEdit.busy} placeholder="Località dello scatto"
            onChange={event=>setLocationEdit(current=>current ? {...current,text:event.target.value} : current)}
            className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-transparent px-2 text-base" />
        </label>
        {locationEdit.error && <p role="alert" className="text-xs text-rose-600">{locationEdit.error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={locationEdit.busy} onClick={()=>setLocationEdit(null)} className="min-h-11 rounded-xl border border-slate-300 px-3 text-xs font-bold">Annulla</button>
          <button type="button" disabled={locationEdit.busy || !isOnline} onClick={()=>void saveDiaryLocation(update)} className="min-h-11 rounded-xl bg-[#C83E31] px-3 text-xs font-bold text-white disabled:opacity-50">Salva posizione</button>
        </div>
      </div>}
      {canEditCaption && captionEdit && editingCaption && (
              <div className="mt-2 space-y-2">
                <label className="block text-xs font-bold">Didascalia pubblica
                  <textarea rows={3} maxLength={editPhoto ? photoCaptionLimit(update.text) : MAX_SHARED_CARD_CAPTION} value={captionEdit.text} disabled={captionEdit.busy} onChange={event => setCaptionEdit(current => current ? {...current,text:event.target.value} : null)} className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent p-2 text-sm dark:border-slate-700" />
                </label>
                {captionEdit.error && <p role="alert" className="text-xs text-rose-600">{captionEdit.error}</p>}
                <div className="flex gap-2">
                  <button type="button" disabled={captionEdit.busy} onClick={() => setCaptionEdit(null)} className="min-h-11 flex-1 rounded-xl border border-slate-300 text-xs font-bold">Annulla</button>
                  <button type="button" disabled={!isOnline || captionEdit.busy} onClick={() => void saveDiaryCaption(update)} className="min-h-11 flex-1 rounded-xl bg-[#C83E31] text-xs font-bold text-white disabled:opacity-50">{captionEdit.busy ? 'Salvataggio…' : 'Salva didascalia'}</button>
                </div>
              </div>

          )}
      {update.photoUrl && (
        <button
          type="button"
          onClick={() => {
            const index = displayPhotos.findIndex(photo => photo.url === update.photoUrl || photo.id === update.id);
            if (index >= 0) setActiveLightboxIndex(index);
          }}
          className="mt-2.5 block w-full overflow-hidden rounded-2xl bg-slate-100 dark:bg-slate-900"
        >
          <LivePhotoImage preview src={update.photoUrl} alt={update.title} className="h-40 w-full object-cover sm:h-52" {...imagePriority()} decoding="async" />
        </button>
      )}
      {isExplicitSharedCard(update) && (
        <>
          {cardPhotos.length > 0 && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {cardPhotos.slice(0, 3).map(photo => (
                <button key={photo.id} type="button" aria-label="Apri foto della card" className="self-start overflow-hidden rounded-xl bg-slate-100 dark:bg-slate-900" onClick={() => openArchivePhoto(photo)}>
                  <LivePhotoImage preview src={photo.photoUrl ?? ''} alt={update.title} {...imagePriority(photo.id)} decoding="async" className="h-24 w-full object-cover sm:h-36" />
                  {editablePhotoCaption(photo.text) && <span className="block truncate px-2 py-1 text-left text-xs">{editablePhotoCaption(photo.text)}</span>}
                </button>
              ))}
              {cardPhotos.length > 3 && <button type="button" onClick={() => openArchivePhoto(cardPhotos[3])}
                className="min-h-12 rounded-xl border border-slate-200 text-sm font-bold dark:border-slate-700">
                +{cardPhotos.length - 3} foto
              </button>}
            </div>
          )}
          {canAddPhoto && (
            <div className={picker || attachmentFailures[update.id] ? "mt-1" : undefined}>
              {props.onAttachExistingLivePhoto && props.canPublish && isOnline && (
                <>
                  {picker && (
                    <div className="space-y-2 rounded-xl border border-slate-200 p-2 dark:border-slate-700">
                      <p className="text-xs text-slate-600 dark:text-slate-300">La foto resta in Foto e compare anche qui. Non viene caricata di nuovo.</p>
                      {photoCandidates.length === 0 && <p className="text-xs text-slate-500">Nessuna foto recente disponibile da collegare.</p>}
                      <div className="grid grid-cols-3 gap-1.5">
                        {photoCandidates.map((photo,index) => (
                          <button key={photo.id} type="button" disabled={picker.busy} aria-pressed={picker.selectedId === photo.id}
                            aria-label={'Foto ' + (index + 1) + ', ' + formatUpdateDate(photo.timestamp,effectiveClockResolution.timeZone ?? undefined)}
                            onClick={() => setExistingPhotoPicker({parentId:update.id,selectedId:photo.id})}
                            className={'rounded-lg border-2 p-1 text-[10px] ' + (picker.selectedId === photo.id ? 'border-[#C83E31]' : 'border-transparent')}>
                            <LivePhotoImage preview src={photo.photoUrl!} alt="" loading="lazy" decoding="async" className="h-16 w-full rounded-md object-cover" />
                            {formatUpdateDate(photo.timestamp,effectiveClockResolution.timeZone ?? undefined)}
                          </button>
                        ))}
                      </div>
                      <button type="button" disabled={!selectedExistingPhoto || picker.busy} onClick={async () => {
                        if (!selectedExistingPhoto || !props.onAttachExistingLivePhoto || existingPhotoBusy.current) return;
                        existingPhotoBusy.current = true;
                        setExistingPhotoPicker({...picker,busy:true,error:undefined});
                        try {
                          const text = await props.onAttachExistingLivePhoto(update,selectedExistingPhoto);
                          recordPhotoText(selectedExistingPhoto.id,selectedExistingPhoto.text || '',text);
                          setExistingPhotoPicker(null);
                        } catch (error) {
                          setExistingPhotoPicker({...picker,busy:false,error:error instanceof Error ? error.message : 'Non sono riuscito a collegare la foto.'});
                        } finally { existingPhotoBusy.current = false; }
                      }} className="min-h-11 rounded-lg bg-[#172033] px-3 text-xs font-bold text-white disabled:opacity-40 dark:bg-white dark:text-[#172033]">
                        {picker.busy ? 'Collegamento…' : 'Collega al Diario'}
                      </button>
                      {picker.error && <p role="alert" className="text-xs font-bold text-rose-600">{picker.error}</p>}
                    </div>
                  )}
                </>
              )}
              {displayPhotos.some(photo => photo.sharedCardId === update.id && photo.pendingSync && !photo.syncBlockedReason) && (
                <p role="status" className="text-xs text-slate-500">Foto in attesa di invio.{isOnline && props.onRetryPhotoUploads && (
                  <button type="button" className="ml-1 min-h-10 font-semibold" onClick={props.onRetryPhotoUploads}>Riprova l’invio</button>
                )}</p>
              )}
              {attachmentFailures[update.id] && (
                <div>
                  <p role="alert" className="text-xs text-rose-600">{attachmentFailures[update.id].error}</p>
                  <button type="button" className="mr-3 min-h-10 text-xs font-semibold" disabled={Boolean(attachmentUploadId)} onClick={() => void attachPhotos(update, attachmentFailures[update.id].remaining)}>Riprova a salvare</button>
                  <button type="button" className="min-h-10 text-xs font-semibold" disabled={Boolean(attachmentUploadId)} onClick={() => clearAttachmentFailure(update.id)}>Scarta selezione</button>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {renderReactionButtons(update, false, false, true, actions ? <div className="ml-auto [&:has(details[open])]:w-full">{actions}</div> : null)}

    </article>;
  };

  const [storySelection, setStorySelection] = useState<{ photoId?: string } | null>(null);
  const storyPhotos = useMemo(() => displayPhotos.filter(photo => !photo.isCustom && !photo.pendingSync && isManagedLivePhoto(photo.url)), [displayPhotos]);
  const hasDepartureWithin24Hours = [
    ...(props.upcomingTransports || []),
    ...(props.nextImportantTransport ? [props.nextImportantTransport] : []),
  ].some(transport => transport.departureUtcMs > effectiveNowMs &&
    transport.departureUtcMs - effectiveNowMs <= 24 * 60 * 60_000);

  return (
    <div ref={phoneFrame} data-swipe-navigation="ignore"
      onTouchStart={event => {
        tabSwipeStart.current = null;
        if (event.touches.length !== 1 || tabSwipeBlocked(event.target)) return;
        const t = event.touches[0];
        // Preserve the iPhone's own edge/back gesture.
        if (t.clientX <= 18 || t.clientX >= window.innerWidth - 18) return;
        tabSwipeStart.current = { id: t.identifier, x: t.clientX, y: t.clientY };
      }}
      onTouchCancel={() => { tabSwipeStart.current = null; }}
      onTouchEnd={event => {
        const start = tabSwipeStart.current;
        tabSwipeStart.current = null;
        if (!start || start.axis === 'vertical' || event.touches.length || tabSwipeBlocked(event.target)) return;
        const end = Array.from(event.changedTouches).find(touch => touch.identifier === start.id);
        if (!end) return;
        const dx = end.clientX - start.x, dy = end.clientY - start.y;
        if (Math.abs(dx) < 46 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        const tabs: LiveSectionTab[] = ['mappa', 'foto', 'diario', 'messaggi'];
        const tab = tabs[tabs.indexOf(activeTab) + (dx < 0 ? 1 : -1)];
        if (tab) handleSelectTab(tab);
      }}
      className={`hounigo-live-entry live-phone-frame mx-auto flex min-h-[100dvh] w-full max-w-5xl lg:max-w-7xl flex-col ${props.isExternal ? 'overflow-x-clip live-guest-content' : 'overflow-x-hidden'} px-3 pb-[calc(env(safe-area-inset-bottom,0px)+5.5rem)] sm:pb-[calc(env(safe-area-inset-bottom,0px)+2rem)] text-slate-900 dark:text-slate-100 sm:px-6`}>
      {/* A. INTESTAZIONE ESSENZIALE + ORARI ITALIA / LOCALE */}
      <header
        data-testid="live-section-header"
        className="border-b border-slate-200 pb-2 dark:border-slate-800"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {!props.isExternal && props.onBack && (
              <button type="button" onClick={props.onBack} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-base dark:bg-slate-800 cursor-pointer" aria-label="Torna ad Altro">←</button>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-[11px] font-black tracking-[0.18em] text-[#FF6B5F]">LIVE</span>
                <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${gpsVisualState.tone}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${gpsVisualState.dot}`} />
                  {gpsVisualState.label}
                </span>
              </div>
              <h1 className="mt-0.5 truncate text-lg font-black leading-tight tracking-tight text-[#172033] dark:text-white sm:text-xl">{tripTitle}</h1>
            </div>
          </div>
          <button type="button" onClick={props.onShare} className="min-h-11 shrink-0 rounded-full bg-[#172033] px-3 text-xs font-bold text-white dark:bg-white dark:text-[#172033] cursor-pointer">
            {props.copiedLink ? 'Copiato ✓' : 'Condividi'}
          </button>
        </div>

        {/* Orari compatti: evita duplicazione se il fuso è identico a quello italiano */}
        {(activeTab === 'mappa' || activeTab === 'foto') && <div
          data-testid="live-dual-clock"
          className="mt-2 grid grid-cols-2 gap-2 sm:max-w-lg"
          aria-label="Orario locale del viaggio e orario italiano"
        >
          <div
            data-testid="live-clock-travel"
            className="flex flex-col min-w-0 rounded-xl border border-slate-200/80 bg-white px-2.5 py-1.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/70"
          >
            {dualClock.travel && (!dualClock.offsetLabel || dualClock.offsetLabel === '0h') ? (
              <>
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Stato viaggio
                  </span>
                  <Compass className="w-3 h-3 shrink-0 text-[#FF6B5F]" aria-hidden="true" />
                </div>
                <p className="mt-0.5 truncate text-sm font-black leading-tight text-[#172033] dark:text-white">
                  {props.liveIntelligence?.tripStatus === 'pre_trip'
                    ? 'In preparazione'
                    : props.liveIntelligence?.tripStatus === 'in_trip'
                      ? 'In viaggio'
                      : props.liveIntelligence?.tripStatus === 'post_trip'
                        ? 'Viaggio concluso'
                        : 'Stato non disponibile'}
                </p>
                <p className="truncate text-[10px] font-medium text-slate-500 dark:text-slate-400">
                  {plannedLocation?.title || 'Stesso fuso dell’Italia'}
                </p>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                  <span className="min-w-0 basis-full break-words text-[10px] font-bold leading-tight text-slate-600 dark:text-slate-300" title={dualClock.travelLabel}>
                    {dualClock.travelLabel}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {(dualClock.travelSource === 'gps' || dualClock.travelSource === 'planned' || dualClock.travelSource === 'header') && (
                      <span
                        data-testid="live-clock-travel-source"
                        title={dualClock.travelSource === 'gps' ? 'Fuso da posizione GPS reale' : 'Fuso da tappa programmata'}
                        className={`rounded px-1 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                          dualClock.travelSource === 'gps'
                            ? (isStaleGps ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300')
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {dualClock.travelSource === 'gps' ? (isStaleGps ? 'Ultimo GPS' : 'GPS') : 'Programma'}
                      </span>
                    )}
                    {dualClock.travel && (
                      <span
                        data-testid="live-clock-travel-period"
                        className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400"
                        title={dualClock.travel.dayNightLabel}
                      >
                        <span aria-hidden="true">{dualClock.travel.dayNightIcon}</span>
                        <span>{dualClock.travel.dayNightLabel}</span>
                      </span>
                    )}
                  </div>
                </div>
                {dualClock.travel ? (
                  <>
                    <p
                      data-testid="live-clock-travel-time"
                      className="mt-auto pt-0.5 font-mono text-base font-black leading-tight tracking-tight text-[#172033] tabular-nums dark:text-white sm:text-lg"
                    >
                      {dualClock.travel.timeStr}
                    </p>
                    <p
                      data-testid="live-clock-travel-date"
                      className="truncate text-[10px] font-medium text-slate-500 dark:text-slate-400"
                    >
                      <span className="capitalize">{dualClock.travel.dateStr}</span>
                      {dualClock.offsetLabel && dualClock.offsetLabel !== '0h' ? (
                        <span className={dualClock.isDifferentDate ? ' font-bold text-[#C83E31] dark:text-[#FF8C82]' : ''}>
                          {` · ${dualClock.offsetLabel}${dualClock.dayDiff !== 0 ? ` (${dualClock.dayDiff > 0 ? `+${dualClock.dayDiff}g` : `${dualClock.dayDiff}g`})` : ''}`}
                        </span>
                      ) : null}
                    </p>
                  </>
                ) : (
                  <p
                    data-testid="live-clock-travel-fallback"
                    className="mt-0.5 text-[11px] font-semibold leading-snug text-slate-500 dark:text-slate-400"
                  >
                    Fuso disponibile con posizione condivisa
                  </p>
                )}
              </>
            )}
          </div>

          <div
            data-testid="live-clock-italy"
            className="flex flex-col min-w-0 rounded-xl border border-slate-200/80 bg-white px-2.5 py-1.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/70"
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-[10px] font-bold text-slate-500 dark:text-slate-400">
                🇮🇹 Italia
              </span>
              <span
                data-testid="live-clock-italy-period"
                className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400"
                title={dualClock.italy.dayNightLabel}
              >
                <span aria-hidden="true">{dualClock.italy.dayNightIcon}</span>
                <span>{dualClock.italy.dayNightLabel}</span>
              </span>
            </div>
            <p
              data-testid="live-clock-italy-time"
              className="mt-auto pt-0.5 font-mono text-base font-black leading-tight tracking-tight text-[#172033] tabular-nums dark:text-white sm:text-lg"
            >
              {dualClock.italy.timeStr}
            </p>
            <p
              data-testid="live-clock-italy-date"
              className="truncate text-[10px] font-medium capitalize text-slate-500 dark:text-slate-400"
            >
              {dualClock.italy.dateStr}
            </p>
          </div>
        </div>}
      </header>

      {!props.isExternal && props.isOwner && props.insightScope && <LiveInsightsPanel
        key={JSON.stringify(props.insightScope)} tripId={props.insightScope.tripId} uid={props.insightScope.uid}
      />}

      {/* Navigazione principale a 4 tab: Mappa | Foto | Diario | Messaggi */}
      <nav
        ref={el=>{liveMotion.container.current=el}}
        className={`hounigo-sliding-menu hounigo-sliding-menu-live mt-2 grid grid-cols-4 gap-1 rounded-2xl border border-slate-200/80 bg-white p-1 shadow-2xs dark:border-slate-800 dark:bg-slate-900 ${props.isExternal && activeTab !== 'mappa' ? 'lg:mx-auto lg:w-full lg:max-w-3xl' : 'lg:max-w-2xl'} ${props.isExternal ? 'live-guest-tabs sticky top-[calc(var(--app-safe-top)+0.25rem)] z-30' : ''}`}
        role="tablist"
        aria-label="Sezioni LIVE"
      >
        <span ref={liveMotion.indicator} className="hounigo-menu-indicator" aria-hidden="true" />
        {([
          { id: 'mappa', Icon: MapPin, label: 'Mappa' },
          { id: 'foto', Icon: Camera, label: 'Foto' },
          { id: 'diario', Icon: BookOpen, label: 'Diario' },
          { id: 'messaggi', Icon: MessageCircle, label: 'Messaggi' }
        ] as const).map(tab => {
          const isActive = activeTab === tab.id;
          const showDot = hasTabNovelty(tab.id);
          const TabIcon = tab.Icon;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-menu-selected={isActive}
              data-testid={`live-tab-${tab.id}`}
              onClick={() => handleSelectTab(tab.id)}
              className={`relative flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition cursor-pointer ${isActive
                ? 'bg-[#172033] text-white shadow-xs dark:bg-white dark:text-[#172033]'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
            >
              <TabIcon className="hounigo-menu-icon w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap text-[11px] sm:text-xs font-bold leading-tight">{tab.label}</span>
              {showDot && (
                <span
                  data-testid={`live-tab-dot-${tab.id}`}
                  className="hounigo-live-tab-dot absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#FF6B5F]"
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </nav>

      {!isOnline && (
        <div className="mt-2.5 flex items-center gap-2 border-l-2 border-amber-500 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 dark:bg-amber-950/30 dark:text-amber-200" role="status">
          <span>Offline.</span><span>Diario disponibile; LIVE in pausa.</span>
        </div>
      )}

      <div ref={tabPanel} data-testid="live-tab-panel" data-live-swipe-tab={activeTab} className="live-tab-panel">
        {props.isExternal && props.guestTripOffer && <div className="mx-auto mt-2 w-full max-w-3xl" data-live-tab-swipe="ignore">{props.guestTripOffer}</div>}
        {activeTab === 'foto' && renderLinkStatus('photo')}
        {activeTab === 'messaggi' && renderLinkStatus('message')}
      {/* B. TAB MAPPA (Mappa protagonista + Trasporti accessibili + Controlli GPS) */}
      {activeTab === 'mappa' && (
        <div data-testid="live-map-layout" className={`mt-2 space-y-2.5 ${props.isExternal
          ? hasGuestMapSidebar ? 'lg:grid lg:grid-cols-[minmax(0,1.65fr)_minmax(17rem,1fr)] lg:gap-4 lg:space-y-0 lg:items-start' : 'lg:mx-auto lg:w-full lg:max-w-4xl'
          : 'flex-1 lg:grid lg:grid-cols-12 lg:gap-4 lg:space-y-0 lg:items-start xl:block xl:space-y-4'}`}>
          <div className={`min-w-0 ${props.isExternal ? '' : 'lg:col-span-7'}`}>
            <section id="live-position" data-testid="live-section-position" aria-labelledby="live-position-title" className="scroll-mt-20 md:scroll-mt-4">
              <div className="mb-2 flex items-end justify-between gap-2">
                <div>
                  <p className="live-map-eyebrow text-xs font-bold text-[#FF6B5F]">Posizione</p>
                  <h2 id="live-position-title" className="text-xl sm:text-2xl font-black tracking-tight text-[#172033] dark:text-white">Dove siamo</h2>
                </div>
                {!props.isExternal && !props.gpsStopPending && (isLeaseActive || isLeasePaused)
                  && (props.isOwner || props.isGpsHolder || props.isDesignatedGuide) && props.onStopGps && (
                  <button type="button" onClick={props.onStopGps} className="min-h-11 rounded-full border border-rose-300 px-3 text-xs font-bold text-rose-700 dark:border-rose-800 dark:text-rose-300">
                    Ferma GPS
                  </button>
                )}
              </div>
              {!props.isExternal && props.gpsStopNotice && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-1 text-xs dark:border-slate-700" data-testid="live-gps-stop-status">
                  <p role="status">{props.gpsStopNotice}</p>
                  {props.onRetryGpsStop && <button type="button" className="min-h-11 shrink-0 font-bold underline" onClick={props.onRetryGpsStop}>Riprova</button>}
                </div>
              )}
              {props.isUsingPlannedFallback && <p role="status" className="mb-2 text-xs text-slate-600 dark:text-slate-300">GPS non disponibile. Mostriamo la posizione da programma.</p>}

                    <div className="relative mb-2 grid grid-cols-3 gap-1 rounded-full bg-[#172033]/90 p-1 text-[10px] font-bold text-white backdrop-blur" role="group" aria-label="Centra mappa" aria-describedby={!hasPlannedLocation ? 'live-map-mode-note' : undefined}>
                      {(['both', 'real', 'planned'] as const).map(mode => {
                        const available = mode === 'both' ? hasRealLocation && hasPlannedLocation : mode === 'real' ? hasRealLocation : hasPlannedLocation;
                        return <button
                          key={mode}
                          type="button"
                          onClick={() => { if (available) props.onChangeMapCenterMode?.(mode); }}
                          disabled={!available}
                          className={`min-h-11 rounded-full px-2 disabled:opacity-35 ${available && selectedMapMode === mode ? 'bg-[#FF6B5F] text-white' : 'text-white/75'}`}
                          aria-pressed={available && selectedMapMode === mode}
                        >
                          {mode === 'both' ? 'GPS + Programma' : mode === 'real' ? 'GPS' : 'Programma'}
                        </button>;
                      })}
                    </div>

              {!props.isExternal && !props.gpsStopPending && (props.isOwner || props.isDesignatedGuide) && !isFreshGps && (
                <div data-testid="live-gps-recovery" className="mb-2 rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <p className="text-xs font-bold text-[#172033] dark:text-white">{isLeasePaused ? 'Condivisione in pausa.' : isLeaseStopped ? 'Condivisione interrotta.' : isLeaseActive || isStaleGps ? 'Segnale non recente. Il GPS prova a riprendere automaticamente con l’app aperta.' : 'Attiva la condivisione una sola volta per aggiornare automaticamente il LIVE.'}</p>
                  <button type="button" onClick={props.onStartGps} disabled={props.isDetectingGps || props.gpsStopPending || !isOnline} className="mt-2 min-h-10 w-full rounded-full bg-[#FF6B5F] px-3 text-xs font-bold text-white disabled:opacity-40">
                    {props.isDetectingGps ? (props.gpsStage === 'publishing' ? 'Posizione trovata, invio…' : 'Acquisizione GPS…') : isLeasePaused ? 'Riprendi GPS' : isLeaseStopped ? 'Condividi GPS' : isLeaseActive || isStaleGps ? 'Aggiorna GPS ora' : 'Condividi GPS'}
                  </button>
                  {!isOnline && <p role="status" className="mt-1 text-xs text-slate-500">Connessione assente: riprova quando sei online.</p>}
                  {props.gpsError && <p role="alert" className="mt-1 text-xs font-semibold text-rose-700 dark:text-rose-300">{props.gpsError}</p>}
                </div>
              )}

              {!hasPlannedLocation && (
                <p id="live-map-mode-note" role="status" className="mb-1.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">Programma non disponibile.{hasRealLocation ? ' Il GPS resta visibile.' : ''}</p>
              )}
              {displayMapMode === 'planned' && !hasPlannedLocation ? (
                <div role="status" data-testid="live-planned-unavailable" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
                  <p className="font-bold">Posizione programmata non disponibile</p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">In attesa di una posizione indicativa condivisa dall'organizzatore. Il GPS non sostituisce il programma.</p>
                </div>
              ) : props.tileGrid && (hasRealLocation || hasPlannedLocation) ? (
                <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
                  <div data-testid="live-map-canvas" data-live-tab-swipe="ignore" className={`live-phone-map relative isolate min-h-[260px] overflow-hidden bg-slate-200 dark:bg-slate-800 sm:min-h-[420px] lg:min-h-[340px] lg:h-[calc(100dvh-16rem)] lg:max-h-[430px] ${props.isExternal ? 'xl:h-[clamp(340px,42vh,480px)] xl:max-h-[480px]' : 'xl:h-auto xl:min-h-[460px] xl:max-h-none'}`}>
                    <LiveMapTiles key={props.tileGrid.tiles.map(tile => tile.key).join('|')} grid={props.tileGrid} />

                  {props.onChangeMapZoom && props.mapZoom !== undefined && (
                    <div className="absolute right-2 top-2 z-30 flex flex-col divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-300 bg-white text-slate-900 shadow-sm" role="group" aria-label="Zoom mappa">
                      <button type="button" aria-label="Ingrandisci mappa" disabled={props.mapZoom >= 16} onClick={() => props.onChangeMapZoom?.(1)} className="h-11 w-11 touch-manipulation text-2xl leading-none disabled:opacity-35">+</button>
                      <button type="button" aria-label="Riduci mappa" disabled={props.mapZoom <= 2} onClick={() => props.onChangeMapZoom?.(-1)} className="h-11 w-11 touch-manipulation text-2xl leading-none disabled:opacity-35">−</button>
                    </div>
                  )}

                  {showRealMarker && (
                    <div className={`pointer-events-none absolute left-1/2 top-1/2 z-10 flex flex-col items-center ${shouldSmoothRealMarker ? 'hounigo-live-marker-transition' : ''}`} style={{ transform: props.realMarkerOffset ? `translate(calc(-50% + ${props.realMarkerOffset.dx}px), calc(-50% + ${props.realMarkerOffset.dy}px))` : 'translate(-50%, -50%)' }}>
                      {isFreshGps ? (
                        <>
                          <span key={lastDetectedDate?.getTime()} className="hounigo-live-gps-confirmed absolute h-14 w-14 rounded-full bg-[#FF6B5F]/30" />
                          <span className="relative h-5 w-5 rounded-full border-3 border-white bg-[#FF6B5F] shadow-lg" />
                          <span className="mt-2 flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#FF6B5F] px-2.5 py-0.5 text-[10px] font-black text-white shadow-lg tracking-wide uppercase">
                            <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                            Dove siamo · LIVE
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="relative h-5 w-5 rounded-full border-3 border-white bg-amber-500 shadow-lg" />
                          <span className="mt-2 flex items-center gap-1 whitespace-nowrap rounded-full bg-amber-600 px-2.5 py-0.5 text-[10px] font-bold text-white shadow-lg">
                            <span>⏱️</span> Ultima posizione nota
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {showPlannedMarker && (
                    <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 flex flex-col items-center" style={{ transform: props.plannedMarkerOffset ? `translate(calc(-50% + ${props.plannedMarkerOffset.dx}px), calc(-50% + ${props.plannedMarkerOffset.dy}px))` : 'translate(-50%, -50%)' }}>
                      <span className="h-5 w-5 rotate-45 rounded-[4px] border-2 border-white bg-[#172033] shadow-lg" />
                      <span className="mt-2 whitespace-nowrap rounded-full bg-[#172033] px-2.5 py-1 text-[10px] font-bold text-white shadow-lg border border-white/20">Programma</span>
                    </div>
                  )}

                                    <span className="pointer-events-none absolute bottom-1 right-2 rounded bg-white/90 px-1 text-[9px] text-slate-800">Mappa © Esri</span>
                  </div>
                  <div data-testid="live-map-summary" className="flex items-center justify-between gap-2 rounded-b-2xl bg-slate-900 px-3 py-1.5 text-white">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 mb-0.5">
                        {displayMapMode === 'planned' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-500/30 text-slate-200 text-[10px] font-bold uppercase tracking-wider">
                            Programma
                          </span>
                        ) : isFreshGps ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/25 text-emerald-300 text-[10px] font-black uppercase tracking-wider">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            GPS LIVE
                          </span>
                        ) : isStaleGps ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/25 text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                            <span>⏱️</span> Ultima posizione nota
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-500/20 text-slate-300 text-[10px] font-bold uppercase tracking-wider">
                            Programma
                          </span>
                        )}
                      </div>
                      <p className="truncate text-sm sm:text-base font-black tracking-tight text-white">
                        {displayMapMode === 'planned'
                          ? plannedLocation?.title || 'Programma non disponibile'
                          : hasRealLocation
                            ? displayLocation?.city || 'Posizione condivisa'
                            : plannedLocation?.title || 'GPS non condiviso'}
                      </p>
                      {hasRealLocation && displayLocation && displayLocation.accuracy >= 100 && displayMapMode !== 'planned' && (
                        <p className="text-[10px] text-white/85">Precisione stimata: {Math.round(displayLocation.accuracy)} m</p>
                      )}
                      {hasRealLocation && lastDetectedDate && displayMapMode !== 'planned' && (
                        <p data-testid="live-gps-card-age" className="mt-0.5 text-[10px] leading-tight text-white/85">
                          <time data-testid="live-gps-updated-ago">{positionAgeLabel}</time> · {formatLastDetectedTimestamp(lastDetectedDate)?.replace('Aggiornata ', '')}
                        </p>
                      )}
                    </div>
                    {(hasRealLocation || hasPlannedLocation) && (
                      <a
                        href={props.mapSearchUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="min-h-11 shrink-0 flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-xs font-bold text-white transition backdrop-blur-sm border border-white/20 cursor-pointer"
                      >
                        <span>Apri mappa</span>
                        <span className="text-[10px]">↗</span>
                      </a>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  data-testid="live-map-empty-state"
                  className="flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/70"
                >
                  <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${isFreshGps
                    ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400'
                    : isStaleGps
                      ? 'bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400'
                      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                    }`}>
                    {isFreshGps ? (
                      <Radio className="w-5 h-5" aria-hidden="true" />
                    ) : isStaleGps ? (
                      <Clock className="w-5 h-5" aria-hidden="true" />
                    ) : (
                      <MapPinOff className="w-5 h-5" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-extrabold text-[#172033] dark:text-white">
                      {isFreshGps
                        ? `GPS LIVE attivo${displayLocation?.city ? ` · ${displayLocation.city}` : ''}`
                        : isStaleGps
                          ? `Ultima posizione nota · ${displayLocation?.city || 'Posizione salvata'}`
                          : 'Posizione assente'}
                     </p>
                     <p data-testid="live-gps-card-age" className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                       {hasRealLocation && lastDetectedDate
                         ? <><time data-testid="live-gps-updated-ago">{positionAgeLabel}</time> · {formatLastDetectedTimestamp(lastDetectedDate)} · Mappa non disponibile</>
                         : plannedLocation?.title
                           ? `Nessuna coordinata GPS condivisa · In programma: ${plannedLocation.title}`
                           : 'Nessuna coordinata disponibile.'}
                    </p>
                  </div>
                </div>
              )}


            </section>
          </div>
          <div className={`min-w-0 space-y-2 ${props.isExternal ? hasGuestMapSidebar ? '' : 'hidden' : 'lg:col-span-5'}`}>
            <div className="flex flex-col gap-2">
             {(props.nextImportantTransport || Boolean(props.upcomingTransports?.length)) && (
               <div aria-label="Prossimi trasporti"
                 className={`space-y-1 ${hasDepartureWithin24Hours ? '-order-1 rounded-2xl border border-[#FF6B5F]/35 bg-[#FFF2EF] p-2 dark:bg-[#38262a]' : 'order-1'}`}>
                 <div className="flex flex-wrap items-center justify-between gap-1">
                   <h2 className="text-sm font-extrabold text-[#172033] dark:text-white">Prossimi trasporti</h2>
                   {hasDepartureWithin24Hours && <span data-testid="live-departure-soon"
                     className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[#9A3126] dark:bg-[#201a20] dark:text-[#FFAE9F]">Partenza entro 24 ore</span>}
                 </div>
                 <LiveNextTransportCard item={props.nextImportantTransport} items={props.upcomingTransports} nowMs={effectiveNowMs} />
               </div>
             )}

          {!props.isExternal && props.liveIntelligence && (
            <div className="grid gap-2 rounded-2xl border border-slate-200/80 bg-white/80 p-3 dark:border-slate-800 dark:bg-slate-900/60 sm:grid-cols-2">
              <div>
                <p className="text-[11px] font-bold text-[#FF6B5F]">Adesso</p>
                <p className="mt-0.5 text-sm font-extrabold">{props.liveIntelligence.currentEvent?.title || (props.liveIntelligence.tripStatus === 'pre_trip' ? 'In attesa della partenza' : props.liveIntelligence.tripStatus === 'post_trip' ? 'Viaggio concluso' : 'Tempo libero')}</p>
                {props.liveIntelligence.currentEvent?.timeRange && <p className="mt-0.5 text-xs text-slate-500">{props.liveIntelligence.currentEvent.timeRange}</p>}
              </div>
              <div>
                <p className="text-[11px] font-bold text-slate-400">Prossima tappa</p>
                <p className="mt-0.5 text-sm font-extrabold">{props.liveIntelligence.nextEvent?.title || 'Nessun altro appuntamento'}</p>
                {props.liveIntelligence.nextEvent && <p className="mt-0.5 text-xs text-slate-500">{props.liveIntelligence.nextEvent.time}{props.liveIntelligence.nextEvent.locationName ? ` · ${props.liveIntelligence.nextEvent.locationName}` : ''}</p>}
              </div>
            </div>
          )}
            {props.isExternal && publicTripId === '0000' && (
              <section className="rounded-2xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900" aria-label="Prossimo appuntamento di oggi">
                <h2 className="text-xs font-bold text-[#C83E31] dark:text-[#FF8C82]">Oggi · Prossimo appuntamento</h2>
                {publicDayPlan && publicDayPlan.expiresAt > effectiveNowMs ? (
                  publicDayPlan.next && (publicDayPlan.next.startAt === null || publicDayPlan.next.startAt >= effectiveNowMs) ? (
                    <div className="mt-1">
                      <p className="break-words text-sm font-extrabold">{publicDayPlan.next.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{publicDayPlan.next.kind} · {publicDayPlan.next.time ? (publicDayPlan.next.approximate ? 'Verso le ' : 'Ore ') + publicDayPlan.next.time + ' locali' : 'Orario da definire'} · Da programma</p>
                    </div>
                  ) : <p className="mt-1 text-xs text-slate-500">Nessun altro appuntamento con orario disponibile.</p>
                ) : <p className="mt-1 text-xs text-slate-500">In attesa del programma aggiornato.</p>}
              </section>
            )}
            </div>
            {props.isExternal && upcomingPublicCards.length > 0 && (
              <section className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900" aria-label="Prossime attività condivise">
                <h2 className="text-base font-extrabold text-[#172033] dark:text-white">Prossime attività condivise</h2>
                {upcomingPublicCards.slice(0,3).map(u => (
                  <div key={u.id} className="mt-1.5 flex items-baseline gap-2 border-t border-slate-200 pt-1.5 dark:border-slate-800">
                    <p className="shrink-0 text-xs font-semibold text-slate-500">{sharedCardDate(u)?.split('-').reverse().join('/')}</p>
                    <p className="min-w-0 break-words text-sm font-bold">{u.title}</p>
                  </div>
                ))}
              </section>
            )}
            {hasPlannedLocation && displayMapMode !== 'planned' && (
              <div className="flex items-start gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-800">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="font-bold">{plannedLocation?.title || 'Posizione da itinerario'}</p>
                  <p className="text-slate-500 dark:text-slate-400">Da programma, non GPS</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* C. TAB FOTO (Solo ultima foto pubblicata, cliccabile per galleria a schermo intero) */}
      {activeTab === 'foto' && (
        <section data-testid="live-section-photos" aria-labelledby="live-photos-title" className={`mt-3 flex-1 space-y-4 ${props.isExternal ? 'lg:mx-auto lg:w-full lg:max-w-3xl' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="live-map-eyebrow text-xs font-bold text-[#FF6B5F]">Fotografie</p>
              <h2 id="live-photos-title" className="text-xl sm:text-2xl font-black tracking-tight text-[#172033] dark:text-white">
                {displayPhotos.length ? `Ultimo scatto (${displayPhotos.length}${photoHistory.hasMore ? '+' : ''})` : 'Galleria del viaggio'}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {displayPhotos.length > 0 && (
                <button
                  type="button"
                  data-testid="live-open-gallery-btn"
                  onClick={() => setActiveLightboxIndex(previewIndex)}
                  className="min-h-10 rounded-full bg-[#172033] px-3.5 text-xs font-bold text-white dark:bg-white dark:text-[#172033] cursor-pointer"
                >
                  Apri galleria ({displayPhotos.length}{photoHistory.hasMore ? '+' : ''})
                </button>
              )}
              {!props.isExternal && (props.isOwner || props.isCopilota) && (
                <button type="button" onClick={() => setStorySelection({photoId:previewPhoto?.id})} className="min-h-10 rounded-full border border-slate-300 px-3 text-xs font-bold dark:border-slate-600 flex items-center gap-1.5">
                  <InstagramIcon/> Cartolina per Instagram
                </button>
              )}
              {(props.canStagePhotos ?? props.canPublish) && !props.isExternal && props.onUploadPhoto && (
                <>
                  <input ref={fileUploadInputRef} type="file" accept={IMAGE_FILE_ACCEPT} multiple className="hidden" onChange={handlePhotoFileSelected} />
                  <button type="button" onClick={() => fileUploadInputRef.current?.click()} className="min-h-10 rounded-full bg-[#FF6B5F] px-3.5 text-xs font-bold text-white cursor-pointer">
                    Aggiungi foto
                  </button>
                </>
              )}
              {isOnline && !props.isExternal && props.onRetryPhotoUploads && queuedPhotoCount > 0 && props.photoSyncPhase !== 'sending' && props.photoSyncPhase !== 'limit' && (
                <button type="button" onClick={props.onRetryPhotoUploads} className="min-h-10 rounded-full border border-amber-400 px-3 text-xs font-bold">
                  Riprova invio
                </button>
              )}
            </div>
          </div>

          {queuedPhotoCount > 0 && (
            <p role="status" data-testid="live-photo-queue-status" className="text-xs leading-5 text-slate-600 dark:text-slate-300">
              <strong>{queuedPhotoCount === 1 ? '1 foto salvata' : `${queuedPhotoCount} foto salvate`} sul dispositivo.</strong>{' '}{queuedPhotoStatus}
            </p>
          )}
          {previewPhoto ? (
            <figure
              key={`latest-photo-${photoRevealVersion}`}
              className={`mx-auto max-w-3xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 ${photoRevealVersion > 0 ? 'hounigo-photo-saved-reveal' : ''}`}
            >
              <div data-live-tab-swipe="ignore" className="live-phone-gallery-hero relative aspect-[4/3] max-h-[58vh] w-full bg-slate-100 dark:bg-slate-950">
                
                <button
                  type="button"
                  data-testid="live-latest-photo-trigger"
                  onClick={event => {
                    if (event.detail > 0 && Date.now() - previewSwipeAt.current < 400) return;
                    setActiveLightboxIndex(previewIndex);
                  }}
                  style={{touchAction:'pan-y pinch-zoom'}}
                  onTouchStart={event => {
                    const touch = event.touches[0];
                    previewTouch.current = event.touches.length===1 && touch && touch.clientX>18 && touch.clientX<window.innerWidth-18
                      ? {id:touch.identifier,x:touch.clientX,y:touch.clientY} : null;
                  }}
                  onTouchCancel={() => {previewTouch.current=null;}}
                  onTouchEnd={event => {
                    const start=previewTouch.current;
                    previewTouch.current=null;
                    if (!start || event.touches.length) return;
                    const touch=Array.from(event.changedTouches).find(value=>value.identifier===start.id);
                    if (!touch) return;
                    const dx=touch.clientX-start.x,dy=touch.clientY-start.y;
                    if (Math.abs(dx)<38 || Math.abs(dx)<=Math.abs(dy)*1.4) return;
                    previewSwipeAt.current=Date.now();
                    event.stopPropagation();
                    movePreview(dx<0 ? 1 : -1);
                  }}
                  className="h-full w-full cursor-pointer"
                  aria-label="Apri galleria fotografica a schermo intero"
                >
                  <LivePhotoImage
                    preview
                    src={previewPhoto.url}
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    alt={previewPhoto.caption || 'Ultima foto del viaggio'}
                    className="h-full w-full object-cover"
                  />
                </button>
                {previewPhoto.inheritedFromTrip && !previewPhoto.pendingSync && (
                  <span data-testid="live-trip-photo-origin" title="Foto proveniente dal viaggio" aria-label="Foto proveniente dal viaggio" className="absolute left-3 top-3 flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1.5 text-xs font-bold text-white">
                    <MapPin className="h-4 w-4" aria-hidden="true" /> Dal viaggio
                  </span>
                )}
                {previewPhoto.pendingSync && !props.isExternal && (
                  <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-amber-500/90 px-2.5 py-1 text-[11px] font-bold text-white shadow-xs">
                    {previewPhoto.syncBlockedReason ? 'Solo sul dispositivo · card rimossa' : 'Solo sul dispositivo · in attesa di invio'}
                  </span>
                )}
                {props.canPublish && !props.isExternal && props.onDeletePhoto && (
                  <button
                    type="button"
                    disabled={deletingPhotoId !== null}
                    onClick={() => void removePhoto(previewPhoto)}
                    className="absolute right-3 top-3 min-h-9 rounded-full bg-black/65 px-3 text-xs font-bold text-white cursor-pointer"
                    aria-label="Elimina foto"
                  >
                    {deletingPhotoId === previewPhoto.id ? 'Rimozione…' : 'Elimina'}
                  </button>
                )}
                <span className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-black/70 px-3 py-1 text-[11px] font-bold text-white backdrop-blur-xs">
                  {displayPhotos.length > 1 || photoHistory.hasMore ? `Scorri · ${previewIndex + 1}/${displayPhotos.length}${photoHistory.hasMore ? '+' : ''}` : 'Tocca per ingrandire'}
                </span>
              </div>
              <figcaption className="p-3.5 sm:p-4">
                <ExpandableLiveText key={previewPhoto.id + (previewPhoto.caption || '')} text={previewPhoto.caption || 'Momento dal viaggio'} limit={100} className="break-words text-sm font-semibold leading-snug text-[#172033] dark:text-white" />
                <p className="mt-1 break-words text-xs text-slate-500 dark:text-slate-400">
                  {previewPhoto.location ? `${previewPhoto.location} · ` : ''}
                  <time title={formatUpdateDate(previewPhoto.timestamp)}>{formatRelativeTime(new Date(previewPhoto.timestamp), effectiveNowMs)}</time>
                </p>
              </figcaption>
            </figure>
          ) : (
            <div className="rounded-3xl border border-dashed border-slate-300 py-12 text-center dark:border-slate-700">
              <p className="text-base font-bold">Nessuno scatto ancora.</p>
              {props.canPublish && <p className="mt-1 text-xs text-slate-500">Puoi aggiungerne quando vuoi con il pulsante in alto.</p>}
            </div>
          )}

          {photoHistory.hasMore && (
            <div className="text-center">
              <button type="button" className="min-h-11 rounded-full border border-slate-300 px-4 text-sm font-bold disabled:opacity-50"
                onClick={loadOlderPhotos} disabled={!isOnline || photoHistory.loading}>
                {photoHistory.loading ? 'Caricamento…' : 'Carica foto precedenti'}
              </button>
              {(!isOnline || photoHistory.error) && <p role="status" className="mt-1 text-xs">{!isOnline ? 'Torna online per caricare altre foto.' : 'Caricamento non riuscito. Riprova.'}</p>}
            </div>
          )}

          {props.canPublish && !props.isExternal && (
            <div className="mx-auto max-w-3xl rounded-xl border border-slate-200/60 bg-slate-50 px-3 py-2 text-[11px] leading-snug text-slate-500 dark:border-slate-700/60 dark:bg-slate-800/60 dark:text-slate-400">
              📷 Foto salvate sul dispositivo locale. La condivisione su cloud storage non è attiva in questa versione.
            </div>
          )}
        </section>
      )}

      {/* D. TAB DIARIO DI VIAGGIO */}
      {activeTab === 'diario' && (
        <div data-testid="live-section-diary-interactions" className={`mt-2 flex-1 space-y-4 ${props.isExternal ? 'lg:mx-auto lg:w-full lg:max-w-3xl' : ''}`}>
          <section id="live-diary" data-testid="live-section-diary" aria-labelledby="live-diary-title">
            <div className="flex flex-wrap items-center gap-x-1">
              <h2 id="live-diary-title" className="mr-auto text-base font-black tracking-tight text-[#172033] dark:text-white sm:text-2xl">Diario di viaggio</h2>
              <button type="button" aria-label="Inverti ordine cronologico del diario" onClick={() => {setDiaryReactionIntent(null);setDiaryOrder(order => order === 'newest' ? 'oldest' : 'newest');resetDiaryScroll();setDiaryPage(1);}}
                className="min-h-11 rounded-lg px-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                {diaryOrder === 'newest' ? 'Più recenti ↓' : 'Meno recenti ↑'}
              </button>
              {(props.canPublish || (!isOnline && props.canWriteOffline)) && !props.isExternal && <button type="button" aria-expanded={isComposerOpen} onClick={() => setIsComposerOpen(open => !open)} className="min-h-11 shrink-0 rounded-full bg-[#FF6B5F] px-2.5 text-xs font-bold text-[#172033] cursor-pointer">Nuovo ricordo</button>}
            </div>

            {isComposerOpen && (props.canPublish || (!isOnline && props.canWriteOffline)) && !props.isExternal && (
              <form onSubmit={props.onSendMessage} className="mt-3.5 rounded-2xl bg-white p-3.5 dark:bg-slate-900">
                <div className="flex items-center justify-between gap-2"><label className="text-sm font-extrabold">Nuovo ricordo</label><span className="text-[11px] text-slate-400">{props.liveTextMessage.length}/500</span></div>
                <textarea rows={3} maxLength={500} autoFocus value={props.liveTextMessage} onChange={event => props.onLiveTextChange(event.target.value)} placeholder="Racconta un momento…" className="mt-2 w-full resize-none rounded-2xl border border-slate-300 bg-[#F8F7F3] p-2.5 text-sm dark:border-slate-700 dark:bg-[#172033]" />
                {props.messageError && <p className="mt-2 text-xs font-semibold text-rose-600">{props.messageError}</p>}
                {props.messageSuccess && <p className="mt-2 text-xs font-semibold text-emerald-600">{props.messageSuccess}</p>}
                <div className="mt-2.5 flex justify-end gap-2"><button type="button" onClick={() => setIsComposerOpen(false)} className="min-h-10 px-3 text-xs font-bold text-slate-500">Annulla</button><button type="submit" disabled={props.isSendingMessage || !props.liveTextMessage.trim() || (!isOnline && !props.canWriteOffline)} className="min-h-10 rounded-full bg-[#FF6B5F] px-4 text-xs font-bold text-white disabled:opacity-40">{props.isSendingMessage ? 'Pubblicazione…' : 'Pubblica'}</button></div>
              </form>
            )}

            <div className="mt-1 space-y-3">
              {(props.offlineQueueItems || []).filter(q => q.kind === 'diary_message').map(qItem => (
                <div
                  key={qItem.id}
                  data-testid="live-offline-pending-diary"
                  className="rounded-2xl border border-amber-300/80 bg-amber-50/70 p-3 dark:border-amber-800/70 dark:bg-amber-950/30"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-900/70 dark:text-amber-200">
                        🕒 In attesa di invio
                      </span>
                      <p className="mt-1 text-sm font-bold text-[#172033] dark:text-white">{qItem.authorName}</p>
                      <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-slate-700 dark:text-slate-200">{qItem.text}</p>
                    </div>
                    {props.onCancelOfflineItem && (
                      <button
                        type="button"
                        onClick={() => props.onCancelOfflineItem?.(qItem.id)}
                        className="min-h-9 shrink-0 rounded-lg border border-amber-300 px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 cursor-pointer"
                      >
                        Annulla
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {diaryUpdates.length === 0 && (props.offlineQueueItems || []).filter(q => q.kind === 'diary_message').length === 0 && !diaryHistory.loading && !diaryHistory.hasMore &&
                <div className="py-5 text-center"><p className="text-sm font-bold">Nessun nuovo ricordo pubblicato.</p><p className="mt-0.5 text-xs text-slate-500">Gli aggiornamenti condivisi dagli organizzatori compariranno qui.</p></div>}
              {paginatedUpdates.map(entry => entry.kind === 'status' ? renderDiaryStatus() : renderUpdateCard(entry.update))}
              {diaryHistory.findingOldest && <p role="status" className="text-xs text-slate-500">Ricerca dei primi ricordi nel Diario.</p>}
              {diaryHistory.error && <p role="status" className="text-xs text-rose-600">{diaryHistory.error}</p>}
              {diaryHistory.hasMore && totalDiaryPages === currentDiaryPage && !isOnline && <p role="status" className="text-xs text-slate-500">Torna online per caricare altri ricordi.</p>}
              {(totalDiaryPages > 1 || diaryHistory.hasMore) && renderDiaryPagination()}
              {showDiaryMore && (diaryEndPage < totalDiaryPages || isOnline) && !diaryHistory.error && (
                <div ref={diaryScroll} data-testid="live-diary-scroll-more" className="text-center text-[11px] text-slate-500">
                  {diaryHistory.loading ? 'Caricamento…' : diaryOrder === 'newest' ? 'Scorri per vedere i ricordi precedenti' : 'Scorri per continuare'}
                </div>
              )}

            </div>
          </section>
          {canSeeInteractionReport && (
            <details className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900" data-testid="live-private-interaction-report">
              <summary className="cursor-pointer text-sm font-bold">Riepilogo interazioni · Solo organizzatori</summary>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                <div><p className="text-lg font-black">{reactionTotal}</p><p className="text-xs text-slate-500">Reazioni</p></div>
                <div><p className="text-lg font-black">{diaryUpdates.length}</p><p className="text-xs text-slate-500">Post pubblicati</p></div>
                <div><p className="text-lg font-black">{visibleGuestMessages.length}</p><p className="text-xs text-slate-500">Messaggi</p></div>
              </div>
            </details>
          )}
        </div>
      )}

      {/* E. TAB MESSAGGI E INTERAZIONI */}
      {activeTab === 'messaggi' && (
        <section id="live-interactions" data-swipe-navigation="ignore" data-testid="live-section-messages" aria-labelledby="live-interactions-title" className={`mt-3 flex-1 space-y-4 ${props.isExternal ? 'lg:mx-auto lg:w-full lg:max-w-3xl' : ''}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="live-interactions-title" className="text-xl sm:text-2xl font-black tracking-tight text-[#172033] dark:text-white">Messaggi</h2>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500">{visibleGuestMessages.length || (!props.guestHistoryStatus || props.guestHistoryStatus === 'ready' ? 0 : '—')}{visibleGuestMessages.length > 0 && props.guestHistoryHasMore ? '+' : ''} messaggi</span>
              <button type="button" aria-label="Inverti ordine cronologico dei messaggi" className="min-h-11 rounded-lg px-1.5 text-xs font-bold text-[#C83E31] dark:text-[#FF8C82]"
                onClick={() => setMessagesNewestFirst(value => !value)}>
                {messagesNewestFirst ? 'Più recenti ↓' : 'Più vecchi ↑'}
              </button>
            </div>
          </div>

          {!messagesNewestFirst && props.guestHistoryHasMore && <p className="text-xs text-slate-500">Ordine dei messaggi caricati. Scorri per recuperare lo storico.</p>}

          {/* Guestbook / Messaggi dagli Ospiti */}
          <div className="space-y-2">
            {props.onSendGuestMessage ? (
              replyingToGuestMsg ? null : renderGuestComposer()
            ) : (
              <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                <div className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-200">
                  <span>🛡️</span>
                  <span>Bacheca Pensieri dal Pubblico (Sola Lettura)</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  L'invio diretto di messaggi pubblici dal browser non è attualmente attivo. Qui trovi quelli approvati.
                </p>
              </div>
            )}

            {/* Coda locale offline (solo Owner e Copiloti) */}
            {(props.offlineQueueItems || []).filter(q => q.kind === 'guest_message').map(qItem => (
              <div
                key={qItem.id}
                data-testid="live-offline-pending-guest-message"
                className="rounded-2xl border border-amber-300/80 bg-amber-50/70 p-3 dark:border-amber-800/70 dark:bg-amber-950/30"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-xs font-extrabold text-[#172033] dark:text-white">{qItem.authorName}</span>
                      <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-900/70 dark:text-amber-200">
                        🕒 In attesa di invio
                      </span>
                    </div>
                    {qItem.replyTo?.authorName && (
                      <div className="mt-1.5 rounded-lg border-l-2 border-[#FF6B5F] bg-white/70 px-2.5 py-1 text-[11px] dark:bg-slate-900/60">
                        <p className="font-bold text-[#FF6B5F]">{qItem.replyTo.authorName}</p>
                        <p className="truncate text-slate-600 dark:text-slate-300">{qItem.replyTo.preview}</p>
                      </div>
                    )}
                    <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                      {qItem.text}
                    </p>
                  </div>
                  {props.onCancelOfflineItem && (
                    <button
                      type="button"
                      onClick={() => props.onCancelOfflineItem?.(qItem.id)}
                      className="min-h-9 shrink-0 rounded-lg border border-amber-300 px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 cursor-pointer"
                    >
                      Annulla
                    </button>
                  )}
                </div>
              </div>
            ))}

            {/* Lista messaggi ospiti */}
            {messageThreads.length > 0 || showMessageMore ? (
              <div className="space-y-2">
                {props.guestHistoryStatus === 'error' && <p role="status" className="text-xs text-slate-500">Caricamento non riuscito. Riprova quando torna la connessione.</p>}
                {!messageThreads.length && props.guestHistoryStatus !== 'error' && <p className="text-xs text-slate-500">Ci sono ancora messaggi da cercare nello storico.</p>}
                {messageThreads.slice(0, messageThreadLimit).map(thread => {
                  const rootId = thread[0].item.id;
                  const expanded = expandedMessageReplies.has(rootId) || thread.some(row => row.item.id === replyingToGuestMsg?.id);
                  return <div key={rootId} className="rounded-2xl border border-slate-200/80 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900" data-testid="live-message-thread">
                  {(expanded ? thread : thread.slice(0, 2)).map(({ item: msg, depth }) => {
                    const countedReactions = REACTIONS.filter(emoji => (msg.reactionCounts?.[emoji] ?? 0) > 0);
                    const showReactionDetails = canSeeMessageReactionReport && !msg.hidden && !msg.deleted && countedReactions.length > 0;
                    const canModerate = !props.isExternal && (props.isOwner || props.isCopilota) && props.onModerateGuestMessage;
                    const hasMessageOptions = canModerate;
                    const messageUpdate = {id:msg.id,title:msg.authorName,timestamp:msg.createdAt,reactionCounts:msg.reactionCounts};
                    const reactionReportAction = showReactionDetails ? (
                      <button type="button" disabled={!isOnline} aria-label="Chi ha reagito" title="Chi ha reagito" onClick={() => void openReactionDetail(messageUpdate,countedReactions[0],'message')}
                        className="absolute right-0 top-0 z-[1] flex min-h-6 min-w-11 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-800" style={canModerate ? { right: 44 } : undefined}>
                        <Users className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ) : null;
                    const replyAction = props.onSendGuestMessage && !msg.hidden && !msg.deleted ? (
                      <button type="button" onClick={event => {
                        event.stopPropagation();
                        setGuestMsgError(null);
                        setGuestMsgSuccess(null);
                        setReplyingToGuestMsg({id:msg.id,authorName:msg.authorName,preview:msg.message.slice(0,100)});
                      }} aria-label="Rispondi" title="Rispondi" className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-[#C83E31] hover:bg-[#FF6B5F]/10 dark:text-[#FF8C82]">
                        <Reply className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ) : null;
                    return <div key={msg.id} id={`live-msg-${msg.id}`} className={`${highlightedTarget === `msg-${msg.id}` ? 'rounded-lg ring-2 ring-[#FF6B5F] bg-[#FF6B5F]/10' : ''} ${depth ? 'mt-2 border-l-2 border-[#FF6B5F]/40 pl-2 pt-1' : ''} ${depth === 2 ? 'ml-3' : ''} ${msg.hidden ? 'opacity-60' : ''}`}>
                    <div className="relative">
                      <div className="min-w-0">
                        <div className={`flex flex-wrap content-center items-center gap-x-2 gap-y-0.5 ${showReactionDetails && hasMessageOptions ? 'min-h-6 pr-[88px]' : (showReactionDetails || hasMessageOptions) ? 'min-h-6 pr-11' : ''}`}>
                          <span className="text-xs font-extrabold text-[#172033] dark:text-white">{msg.authorName}</span>
                          <span className="text-[10px] text-slate-400">{formatUpdateDate(msg.createdAt)}</span>
                          {msg.hidden && (
                            <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                              Nascosto
                            </span>
                          )}
                        </div>
                        {depth === 0 && msg.replyToId && <p className="mt-1 text-[10px] text-slate-500">Risposta a un messaggio non disponibile</p>}
                        <ExpandableLiveText text={msg.message} limit={72} className="mt-0.5 w-full break-words text-sm leading-snug text-slate-700 dark:text-slate-200" />
                        {!msg.hidden && !msg.deleted && (canSeeInteractionReport || /^d1_[a-f0-9]{32}$/.test(msg.id))
                          ? renderReactionButtons(messageUpdate,false,true,true,replyAction)
                          : replyAction}
                      </div>
                      {reactionReportAction}
                      {hasMessageOptions && (
                        <details className="absolute right-0 top-0 z-10">
                          <summary aria-label="Opzioni messaggio" className="flex min-h-6 min-w-11 cursor-pointer list-none items-center justify-center rounded-full text-xl font-black text-slate-600 hover:bg-slate-100 [&::-webkit-details-marker]:hidden dark:text-slate-300 dark:hover:bg-slate-800">···</summary>
                          <div className="absolute right-0 mt-1 flex min-w-32 flex-col rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                          <button
                            type="button"
                            onClick={event => {
                              event.currentTarget.closest('details')?.removeAttribute('open');
                              props.onModerateGuestMessage?.(msg.id, msg.hidden ? 'unhide' : 'hide');
                            }}
                            className="min-h-11 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            {msg.hidden ? 'Mostra' : 'Nascondi'}
                          </button>
                          <button
                            type="button"
                            onClick={event => {
                              event.currentTarget.closest('details')?.removeAttribute('open');
                              if (window.confirm(`Eliminare il messaggio di "${msg.authorName}"?`)) {
                                props.onModerateGuestMessage?.(msg.id, 'delete');
                              }
                            }}
                            className="min-h-11 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-bold text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                          >
                            Elimina
                          </button>
                          </div>
                        </details>
                      )}
                    </div>
                    {replyingToGuestMsg?.id === msg.id && <div className="mt-2">{renderGuestComposer()}</div>}
                  </div>;
                  })}
                  {thread.length > 2 && <button type="button" aria-expanded={expanded}
                    className="min-h-11 px-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                    onClick={() => setExpandedMessageReplies(previous => {
                      const next = new Set(previous);
                      if (next.has(rootId)) next.delete(rootId); else next.add(rootId);
                      return next;
                    })}>{expanded ? 'Mostra meno risposte' : thread.length === 3 ? 'Mostra un’altra risposta' : `Mostra altre ${thread.length - 2} risposte`}</button>}
                  </div>;
                })}
                {showMessageMore && <button type="button"
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  disabled={!canLoadMessages}
                  onClick={advanceMessages}>
                  {props.guestHistoryStatus === 'loading' ? 'Caricamento…' : props.guestHistoryStatus === 'error' ? 'Riprova a caricare' : 'Carica altri messaggi'}
                </button>}
                {showMessageMore && canLoadMessages && props.guestHistoryStatus !== 'error' && (
                  <div ref={messageScroll} data-testid="live-message-scroll-more" className="text-center text-[11px] text-slate-500">
                    {messagesNewestFirst ? 'Scorri per vedere i messaggi precedenti' : 'Scorri per caricare altri messaggi'}
                  </div>
                )}
                {props.guestHistoryHasMore && !isOnline && messageThreads.length <= messageThreadLimit &&
                  <p role="status" className="text-xs text-slate-500">Torna online per leggere i precedenti.</p>}
              </div>
            ) : (
              <p role="status" className="text-xs text-slate-500">{props.guestHistoryStatus === 'loading' ? (isOnline ? 'Caricamento dei messaggi…' : 'Torna online per caricare i messaggi.') : 'Nessun messaggio dagli ospiti per ora.'}</p>
            )}
          </div>
        </section>
      )}

      {/* E. INFORMAZIONI SECONDARIE E CONTROLLI LIVE (visibile nel tab Mappa) */}
      {activeTab === 'mappa' && (
        <section
          data-testid="live-section-secondary"
          aria-label="Informazioni secondarie e controlli LIVE"
          className="mt-3 space-y-2.5 border-t border-slate-200 pt-3 dark:border-slate-800"
        >
          <button type="button" className="live-phone-details-toggle min-h-11 w-full rounded-xl border border-slate-200 px-3 text-left text-xs font-bold dark:border-slate-700"
            aria-expanded={liveDetailsOpen} aria-controls="live-secondary-content" onClick={() => setLiveDetailsOpen(open => !open)}>
            {props.isExternal ? 'Dettagli del LIVE' : 'Controlli GPS e dettagli'} <span aria-hidden="true">{liveDetailsOpen ? '−' : '+'}</span>
          </button>
          <div id="live-secondary-content" className="live-secondary-content space-y-2.5" data-live-open={liveDetailsOpen}>

          {!props.isExternal && (props.isOwner || props.isCopilota) && (
            <div className="rounded-2xl border border-slate-200/80 bg-white/85 p-3.5 dark:border-slate-800 dark:bg-slate-900/65">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-0.5">
                    Guida GPS
                  </p>
                  <p className={`flex items-center gap-2 text-sm font-extrabold ${gpsVisualState.tone}`}>
                    <span className={`h-2 w-2 rounded-full ${gpsVisualState.dot}`} />
                    {isFreshGps ? `Ora ${currentGuideName} condivide la posizione` : gpsVisualState.label}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                    Organizzatore: <strong>{props.ownerName || 'Organizzatore'}</strong> · Guida: <strong>{currentGuideName}</strong>
                  </p>
                  {lastDetectedDate && (
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {positionAgeLabel} · {formatLastDetectedTimestamp(lastDetectedDate)?.replace('Aggiornata ', '')}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {(props.isOwner || props.isDesignatedGuide) && (
                    <button type="button" onClick={props.onStartGps} disabled={props.isDetectingGps || props.gpsStopPending || !isOnline} className="min-h-10 rounded-full bg-[#FF6B5F] px-3.5 text-xs font-bold text-white disabled:opacity-40 cursor-pointer">
                      {isLeasePaused ? 'Riprendi GPS' : isLeaseStopped ? 'Condividi GPS' : permissionDenied || isLeaseActive || isStaleGps ? 'Aggiorna GPS ora' : 'Condividi GPS'}
                    </button>
                  )}
                  {isLeaseActive && (props.isGpsHolder || props.isDesignatedGuide) && (
                    <>
                      <button type="button" onClick={props.onPauseGps} disabled={props.gpsStopPending} className="min-h-10 rounded-full border border-amber-300 px-3.5 text-xs font-bold text-amber-800 dark:border-amber-800 dark:text-amber-200 cursor-pointer">Pausa</button>
                      <button type="button" onClick={props.onStopGps} disabled={props.gpsStopPending} className="min-h-10 rounded-full border border-rose-300 px-3.5 text-xs font-bold text-rose-700 dark:border-rose-800 dark:text-rose-300 cursor-pointer">Ferma</button>
                    </>
                  )}
                  {isLeaseActive && props.isOwner && !props.isGpsHolder && !props.isDesignatedGuide && (
                    <>
                      <button type="button" onClick={props.onRevokeGps} disabled={!isOnline || props.gpsStopPending} className="min-h-10 rounded-full bg-[#172033] px-3.5 text-xs font-bold text-white dark:bg-white dark:text-[#172033] cursor-pointer">Riprendi guida</button>
                      <button type="button" onClick={props.onStopGps} disabled={props.gpsStopPending} className="min-h-10 rounded-full border border-rose-300 px-3.5 text-xs font-bold text-rose-700 dark:border-rose-800 dark:text-rose-300 cursor-pointer">Ferma</button>
                    </>
                  )}
                  {isLeasePaused && (props.isOwner || props.isDesignatedGuide) && (
                    <>
                      <button type="button" onClick={props.onResumeGps} disabled={!isOnline || props.gpsStopPending} className="min-h-10 rounded-full bg-[#FF6B5F] px-3.5 text-xs font-bold text-white cursor-pointer">Riprendi GPS</button>
                      <button type="button" onClick={props.onStopGps} disabled={props.gpsStopPending} className="min-h-10 rounded-full border border-rose-300 px-3.5 text-xs font-bold text-rose-700 dark:border-rose-800 dark:text-rose-300 cursor-pointer">Interrompi</button>
                    </>
                  )}
                </div>
              </div>
              {props.gpsFeedback && <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300" role="status">✓ {props.gpsFeedback}</p>}
              {props.gpsError && <p className="mt-2 text-xs font-semibold text-rose-700 dark:text-rose-300" role="alert">{props.gpsError}</p>}
              <p className="mt-2 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                Aggiornamento automatico ad app aperta. Il pulsante forza un nuovo rilevamento; iOS può sospendere il GPS a schermo bloccato.
              </p>
              <button type="button" onClick={() => setIsGuideControlsOpen(open => !open)} className="mt-2 min-h-9 text-xs font-bold text-slate-600 underline underline-offset-4 dark:text-slate-300 cursor-pointer" aria-expanded={isGuideControlsOpen}>Delega guida GPS {isGuideControlsOpen ? '−' : '+'}</button>

              {isGuideControlsOpen && (
                <div className="mt-2 space-y-2.5 rounded-2xl bg-slate-50 p-3 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
                  <p className="text-xs leading-5 text-slate-600 dark:text-slate-300">
                    Trasmette un dispositivo alla volta. L&apos;<strong>Organizzatore ({props.ownerName || 'Owner'})</strong> può passare o riprendere la guida.
                  </p>
                  {props.isOwner && (
                    <div className="space-y-2">
                      {props.remoteGpsLease?.holderUid && props.remoteGpsLease.holderUid !== props.ownerUid && (
                        <button type="button" disabled={isHandoverLoading || props.gpsStopPending || !isOnline} onClick={() => props.onRevokeGps && runHandover(props.onRevokeGps, 'Guida GPS riportata all’Organizzatore.')} className="min-h-10 rounded-full border border-slate-300 px-3.5 text-xs font-bold dark:border-slate-700 cursor-pointer">Riprendi la guida</button>
                      )}
                      {copilots.map(copilot => {
                        const isCurrent = props.remoteGpsLease?.holderUid === copilot.uid;
                        return (
                          <div key={copilot.uid} className="flex items-center justify-between gap-3 border-t border-slate-100 pt-2 dark:border-slate-800">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-bold">{copilot.name}</p>
                              <p className="text-[11px] text-slate-500">
                                {isCurrent ? '🟢 Guida attiva' : copilot.deviceId ? 'Dispositivo registrato' : 'Copilota verificato'}
                              </p>
                            </div>
                            {!isCurrent && (
                              <button
                                type="button"
                                disabled={isHandoverLoading || props.gpsStopPending || !isOnline}
                                onClick={() => props.onTransferGps && runHandover(() => props.onTransferGps?.(copilot.uid, copilot.deviceId), `Ora ${copilot.name} condivide la posizione.`)}
                                aria-label={`Delega Guida GPS a ${copilot.name}`}
                                title="Delega Guida GPS"
                                className="min-h-9 shrink-0 rounded-full bg-[#172033] px-3 text-[11px] font-bold text-white disabled:opacity-35 dark:bg-white dark:text-[#172033] cursor-pointer"
                              >
                                Passa a {copilot.name}
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {!copilots.length && <p className="text-xs text-slate-500">Nessun copilota disponibile.</p>}
                    </div>
                  )}
                  {props.isCopilota && (
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                      {props.isDesignatedGuide
                        ? '🟢 Hai la guida GPS attiva su questo telefono.'
                        : 'L’Organizzatore può delegarti la guida GPS.'}
                    </p>
                  )}
                  {handoverFeedback && <p className="text-xs font-semibold text-slate-700 dark:text-slate-200" role="status">{handoverFeedback}</p>}
                </div>
              )}
            </div>
          )}

          {/* Banner riepilogativo desktop per vista ospiti (posizionato in E per non spingere in basso mappa e diario) */}
          {props.isExternal && (
            <div data-testid="desktop-live-banner" className="hidden lg:block rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#172033] p-4 shadow-xs relative overflow-hidden">
              <div className="relative z-10">
                <div className="flex items-start justify-between gap-6">
                  <div className="min-w-0 max-w-2xl">
                    <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full bg-[#FFF0ED] dark:bg-[#FF6B5F]/20 text-[#FF6B5F] text-[11px] font-black uppercase tracking-widest mb-1">
                      <span className="w-2 h-2 rounded-full bg-[#FF6B5F]" />
                      Segui il viaggio in diretta
                    </div>
                    <h2 className="text-lg xl:text-xl font-black text-[#172033] dark:text-white tracking-tight">
                      {tripTitle}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                      Tappe, posizione e ricordi del viaggio in tempo reale.
                    </p>
                  </div>


                </div>

                <div className="grid grid-cols-3 gap-3 mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80">
                  <div className="rounded-2xl p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span className={`w-2 h-2 rounded-full ${hasRealLocation && !isStaleGps ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-400">
                          Posizione Attuale
                        </p>
                      </div>
                      <p className="text-sm font-extrabold text-[#172033] dark:text-white truncate">
                        {hasRealLocation && !isStaleGps
                          ? (props.remoteGpsLocation?.city || 'In diretta')
                          : 'Non attiva'}
                      </p>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {hasRealLocation && !isStaleGps && positionAgeLabel ? positionAgeLabel : 'Posizione non in diretta'}
                    </p>
                  </div>

                  <div className="rounded-2xl p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span className="w-2 h-2 rounded-full bg-amber-500" />
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-400">
                          Ultima Posizione Nota
                        </p>
                      </div>
                      <p className="text-sm font-extrabold text-[#172033] dark:text-white truncate">
                        {hasRealLocation
                          ? (props.remoteGpsLocation?.city || 'Posizione salvata')
                          : 'Nessun segnale'}
                      </p>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {hasRealLocation && lastDetectedDate
                        ? (positionAgeLabel || formatLastDetectedTimestamp(lastDetectedDate))
                        : 'Nessun rilevamento recente'}
                    </p>
                  </div>

                  <div className="rounded-2xl p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-700/60 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span className="w-2 h-2 rounded-full bg-sky-500" />
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-400">
                          Itinerario Previsto
                        </p>
                      </div>
                      <p className="text-sm font-extrabold text-[#172033] dark:text-white truncate">
                        {plannedLocation?.title || 'Da itinerario'}
                      </p>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {plannedLocation?.coords ? 'Da programma' : 'Da itinerario'}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5 text-xs">
              {props.isExternal && (
                <details>
                  <summary className="min-h-9 cursor-pointer py-1 font-bold text-slate-700 dark:text-slate-200">Privacy posizione</summary>
                  <p className="max-w-xl leading-5 text-slate-500">Vedi solo la posizione condivisa dai viaggiatori; quando termina, il marker scompare.</p>
                </details>
              )}
              {!props.isExternal && <details>
                <summary className="min-h-9 cursor-pointer py-1 font-bold text-slate-700 dark:text-slate-200">Cosa vedono gli ospiti</summary>
                <p className="max-w-xl leading-5 text-slate-500">Posizione condivisa, ricordi pubblici, reazioni e auguri. Itinerario, documenti, spese e contatti restano privati.</p>
              </details>}
            </div>

          </div>
          </div>
        </section>
      )}

      {props.isExternal && props.guestFooter && <footer data-testid="live-guest-footer" className="mt-2 border-t border-slate-200 dark:border-slate-800">{props.guestFooter}</footer>}
      </div>

      {canSeeInteractionReport && reactionDetail && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[10010] flex items-end justify-center bg-black/50 p-3 sm:items-center" onClick={closeReactionDetail}>
          <section role="dialog" aria-modal="true" aria-label="Chi ha reagito" className="max-h-[70dvh] w-full max-w-md overflow-y-auto rounded-3xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] text-[#172033] dark:bg-slate-900 dark:text-white" onClick={e=>e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3"><div><h2 className="text-lg font-black">{reactionDetail.emoji} Chi ha reagito</h2><p className="text-xs text-slate-500 break-words">{reactionDetail.title}</p></div><button type="button" className="min-h-10 min-w-10" aria-label="Chiudi elenco reazioni" onClick={closeReactionDetail}><X className="h-5 w-5"/></button></div>
            {(reactionDetail.filters?.length ?? 0) > 1 && <div role="group" aria-label="Filtra per reazione" className="mt-2 flex flex-wrap gap-1">
              {reactionDetail.filters?.map(({emoji,count}) => <button key={emoji} type="button" aria-pressed={reactionDetail.emoji === emoji}
                aria-label={`Mostra ${emoji}, ${count}`} disabled={!isOnline}
                className="min-h-11 min-w-11 rounded-lg px-2 text-sm font-bold aria-pressed:bg-[#FF6B5F]/15 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
                onClick={() => { if (reactionDetail.emoji !== emoji) reactionDetail.selectEmoji?.(emoji); }}>{emoji} {count}</button>)}
            </div>}
            {reactionDetail.loading?<p className="mt-3 text-sm">Caricamento…</p>:reactionDetail.error?<div className="mt-3 space-y-2"><p role="alert" className="text-sm text-rose-600">{reactionDetail.error}</p>{reactionDetail.retry&&<button type="button" onClick={reactionDetail.retry} className="min-h-11 rounded-xl border border-slate-300 px-3 text-sm font-bold">Riprova</button>}</div>:reactionDetail.names.length===0?<p className="mt-3 text-sm">Nessun nominativo disponibile per questa reazione.</p>:<div className="mt-3 space-y-2">{reactionDetail.names.map((r,i)=><div key={i} className="border-t border-slate-200 pt-2 dark:border-slate-700"><p className="text-sm font-bold">{r.name||'Nome non registrato'}</p>{r.source==='same_browser'&&<p className="text-[10px] text-slate-500">Nome dai messaggi dello stesso browser</p>}</div>)}</div>}
            {reactionDetail.truncated&&<p className="mt-2 text-xs text-slate-500">Elenco parziale.</p>}
            <p className="mt-3 text-[10px] text-slate-500">Nomi visibili solo agli organizzatori. I nomi dichiarati dagli ospiti non sono verificati.</p>
          </section>
        </div>,document.body
      )}
      {storySelection && !props.isExternal && (props.isOwner || props.isCopilota) && typeof document !== 'undefined' && createPortal(
        <Suspense fallback={null}><StoryPostcardDialog key={props.activeTripId} tripTitle={tripTitle}
          livePhotos={storyPhotos} initialPhotoId={storySelection.photoId}
          onClose={() => setStorySelection(null)} /></Suspense>, document.body
      )}
      {pendingUploadItems.length > 0 && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[9998] flex items-end justify-center bg-black/70 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="Aggiungi fotografie">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-[1.75rem] bg-white p-5 text-[#172033] dark:bg-[#172033] dark:text-white">
            <div className="flex items-center justify-between"><h3 className="text-lg font-black">Aggiungi {pendingUploadItems.length === 1 ? 'foto' : `${pendingUploadItems.length} foto`}</h3><button type="button" onClick={clearPendingPhotos} disabled={isUploadingPhoto} className="h-11 w-11 rounded-full text-xl" aria-label="Chiudi">×</button></div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {pendingUploadItems.map(item => <div key={item.id} className="min-w-0">
                <div className="relative aspect-square overflow-hidden rounded-xl bg-slate-100">
                  <img src={item.preview} alt={item.name} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                  <button type="button" disabled={isUploadingPhoto} onClick={() => { releasePreview(item.preview); setPendingUploadItems(items => items.filter(current => current.id !== item.id)); }} className="absolute right-1 top-1 h-8 w-8 rounded-full bg-black/70 text-white" aria-label={`Rimuovi ${item.name}`}>×</button>
                </div>
                {props.onSuggestPhotoLocation && <label className="mt-1 block text-xs font-semibold">Località pubblica
                  <input aria-label={`Località pubblica: ${item.name}`} disabled={isUploadingPhoto} maxLength={120} value={item.place ?? ''}
                    placeholder={item.locating ? 'Cerco nella foto…' : 'Facoltativa'}
                    className="mt-0.5 min-h-11 w-full rounded-lg border border-slate-300 bg-transparent px-1.5 text-base"
                    onChange={event=>{const place=event.target.value;setPendingUploadItems(items=>items.map(photo=>photo.id===item.id ? {...photo,place,placeEdited:true,locating:false} : photo));}} />
                </label>}
              </div>)}
            </div>
            <div className="mt-4"><LiveCaptionField value={pendingCaptionInput} onChange={setPendingCaptionInput} disabled={isUploadingPhoto} maxLength={MAX_LIVE_PHOTO_CAPTION}/></div>
            <p className="mt-3 text-[11px] leading-5 text-slate-500">Le foto saranno visibili agli ospiti dopo la pubblicazione. Se manca la connessione, verranno conservate sul dispositivo in attesa di invio.</p>
            {uploadError && <p className="mt-2 text-xs font-semibold text-rose-600">{uploadError}</p>}
            <div className="mt-4 flex gap-2"><button type="button" onClick={clearPendingPhotos} disabled={isUploadingPhoto} className="min-h-11 flex-1 rounded-full border border-slate-300 text-xs font-bold dark:border-slate-700">Annulla</button><button type="button" onClick={handleConfirmPhotoUpload} disabled={isUploadingPhoto || !pendingUploadItems.length || pendingUploadItems.some(item=>item.locating)} className="min-h-11 flex-1 rounded-full bg-[#FF6B5F] text-xs font-bold text-white disabled:opacity-40">{isUploadingPhoto ? 'Salvataggio…' : 'Pubblica nel LIVE'}</button></div>
          </div>
        </div>,
        document.body
      )}

      {activeLightboxIndex !== null && displayPhotos[activeLightboxIndex] && typeof document !== 'undefined' && createPortal(
        <div
          ref={photoViewerRef}
          style={{ height: 'var(--live-photo-viewport, 100dvh)' }}
          className="app-lightbox-overlay fixed inset-0 z-[9999] flex flex-col justify-between bg-black/95 backdrop-blur-md text-white select-none"
          role="dialog"
          aria-modal="true"
          aria-label="Foto a schermo intero"
          data-swipe-navigation="ignore"
          onClick={() => setActiveLightboxIndex(null)}
        >
          <div className="relative z-10 flex shrink-0 items-center justify-between" onClick={event => event.stopPropagation()}>
            <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold tabular-nums">{activeLightboxIndex + 1} / {displayPhotos.length}{photoHistory.hasMore ? '+' : ''}</span>
            <div className="flex items-center gap-2">
              {!props.isExternal && (props.isOwner || props.isCopilota) && storyPhotos.some(photo => photo.id === openPhotoId) && (
                <button type="button" onClick={() => setStorySelection({photoId:openPhotoId ?? undefined})}
                  className="min-h-11 rounded-full bg-white/15 px-3 text-xs font-bold hover:bg-white/25 flex items-center gap-1.5"><InstagramIcon/> Cartolina per Instagram</button>
              )}
              {props.canPublish && !props.isExternal && props.onDeletePhoto && (
                <button
                  type="button"
                  disabled={deletingPhotoId !== null}
                  onClick={() => void removePhoto(displayPhotos[activeLightboxIndex], true)}
                  className="min-h-11 rounded-full bg-rose-500/20 px-3.5 text-xs font-bold text-rose-300 hover:bg-rose-500/30"
                >
                  {deletingPhotoId === displayPhotos[activeLightboxIndex].id ? 'Rimozione…' : 'Elimina'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveLightboxIndex(null)}
                className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-xl hover:bg-white/25"
                aria-label="Chiudi"
              >
                ×
              </button>
            </div>
          </div>

          <div className="relative my-2 flex min-h-0 flex-1 w-full items-center justify-center overflow-hidden touch-pan-y"
            onTouchStart={event => {
              const touch = event.touches[0];
              photoTouchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
            }}
            onTouchCancel={() => { photoTouchStartRef.current = null; }}
            onTouchEnd={event => {
              const start = photoTouchStartRef.current;
              photoTouchStartRef.current = null;
              const touch = event.changedTouches[0];
              if (!start || !touch) return;
              const dx = touch.clientX - start.x;
              const dy = touch.clientY - start.y;
              if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy)) return;
              if (dx < 0) nextGalleryPhoto();
              else setActiveLightboxIndex(index => index === null ? null : Math.max(0, index - 1));
            }}>
            <button
              type="button"
              disabled={activeLightboxIndex === 0}
              onClick={event => {
                event.stopPropagation();
                setActiveLightboxIndex(index => index === null ? index : Math.max(0, index - 1));
              }}
              className="absolute left-1 sm:left-4 top-1/2 -translate-y-1/2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/55 border border-white/15 text-xl text-white backdrop-blur-sm hover:bg-black/75 disabled:opacity-20"
              aria-label="Foto precedente"
            >
              ‹
            </button>

            <LivePhotoImage
              src={displayPhotos[activeLightboxIndex].url}
              revealOnLoad
              loading="eager"
              fetchPriority="high"
              decoding="async"
              alt={displayPhotos[activeLightboxIndex].caption || 'Foto del viaggio'}
              onClick={event => event.stopPropagation()}
              className="block h-auto w-auto max-h-full max-w-[calc(100vw-1.5rem)] sm:max-w-[calc(100vw-8rem)] mx-auto my-auto object-contain rounded-xl shadow-2xl"
            />

            <button
              type="button"
              disabled={activeLightboxIndex === displayPhotos.length - 1 && (!photoHistory.hasMore || !isOnline || photoHistory.loading)}
              onClick={event => {
                event.stopPropagation();
                nextGalleryPhoto();
              }}
              className="absolute right-1 sm:right-4 top-1/2 -translate-y-1/2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/55 border border-white/15 text-xl text-white backdrop-blur-sm hover:bg-black/75 disabled:opacity-20"
              aria-label="Foto successiva"
            >
              {activeLightboxIndex === displayPhotos.length - 1 && photoHistory.loading ? '…' : '›'}
            </button>
            {activeLightboxIndex === displayPhotos.length - 1 && photoHistory.hasMore && (!isOnline || photoHistory.error) && (
              <span role="status" className="pointer-events-none absolute bottom-1 max-w-[85%] rounded-full bg-black/75 px-3 py-1 text-xs">
                {!isOnline ? 'Torna online per caricare altre foto.' : 'Foto non caricate. Riprova con la freccia.'}
              </span>
            )}
          </div>

          <div className="relative z-10 shrink-0 mx-auto w-full max-w-xl px-4 pb-3" onClick={event => event.stopPropagation()}>
            <div className="text-center">
              <div className="flex items-start justify-center gap-1.5 text-sm font-semibold">
                {displayPhotos[activeLightboxIndex].inheritedFromTrip && <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#FF9A90]" aria-label="Foto proveniente dal viaggio" />}
                <ExpandableLiveText key={displayPhotos[activeLightboxIndex].id + (displayPhotos[activeLightboxIndex].caption || '')} text={displayPhotos[activeLightboxIndex].caption || 'Momento dal viaggio'} limit={100} className="min-w-0 max-h-[20dvh] overflow-y-auto leading-snug" />
              </div>
              {displayPhotos[activeLightboxIndex].location && (
                <p className="mt-0.5 text-xs text-white/65">{displayPhotos[activeLightboxIndex].location}</p>
              )}
            </div>

            {mayEditPhotoCaption && captionTarget && (
              photoCaptionEdit?.id === captionTarget.id ? (
                <form className="mt-2 space-y-2 rounded-xl bg-white/10 p-2" onSubmit={async event => {
                  event.preventDefault();
                  const edit = photoCaptionEdit;
                  if (!isOnline || !props.onEditPhotoCaption || photoCaptionBusy.current) return;
                  photoCaptionBusy.current = true;
                  setPhotoCaptionEdit({...edit,busy:true,error:undefined});
                  try {
                    const text = await props.onEditPhotoCaption({...captionTarget,text:edit.before},edit.draft);
                    recordPhotoText(edit.id,edit.before,text);
                    setPhotoCaptionEdit(prev => prev?.id === edit.id ? null : prev);
                  } catch (error) {
                    setPhotoCaptionEdit(prev => prev?.id === edit.id ? {...edit,busy:false,error:error instanceof Error ? error.message : 'Didascalia non salvata.'} : prev);
                  } finally { photoCaptionBusy.current = false; }
                }}>
                  <label className="block text-xs font-semibold">Didascalia pubblica della foto
                    <textarea rows={2} maxLength={photoCaptionLimit(captionTarget.text)} disabled={photoCaptionEdit.busy}
                      value={photoCaptionEdit.draft} onChange={event => setPhotoCaptionEdit(prev => prev ? {...prev,draft:event.target.value} : prev)}
                      className="mt-1 w-full resize-none rounded-lg border border-white/30 bg-transparent p-2 text-base text-white" />
                  </label>
                  {photoCaptionEdit.error && <p role="alert" className="text-xs text-rose-200">{photoCaptionEdit.error}</p>}
                  <div className="flex justify-end gap-2">
                    <button type="button" disabled={photoCaptionEdit.busy} className="min-h-11 px-2 text-sm" onClick={()=>setPhotoCaptionEdit(null)}>Annulla</button>
                    <button type="submit" disabled={!isOnline || photoCaptionEdit.busy} className="min-h-11 rounded-lg bg-white px-3 text-sm font-bold text-slate-950 disabled:opacity-50">Salva didascalia</button>
                  </div>
                </form>
              ) : (
                <button type="button" disabled={!isOnline} onClick={() => setPhotoCaptionEdit({id:captionTarget.id,draft:editablePhotoCaption(captionTarget.text),before:captionTarget.text || ''})}
                  className="min-h-11 px-2 text-xs font-bold text-[#FF9A90] disabled:opacity-50">
                  Modifica didascalia foto
                </button>
              )
            )}

            {activeLightboxIsPublic && activeLightboxPhotoId && (props.onAddPhotoComment || activePhotoInteractionUpdate) && (
              <div className="mt-2 flex items-center gap-1 rounded-full bg-white/10 p-1" aria-label="Interazioni della foto">
                {props.onAddPhotoComment && (
                  <button
                    type="button"
                    aria-expanded={activeCommentPanel}
                    aria-controls={activeCommentPanel ? 'live-photo-comments' : undefined}
                    onClick={() => {
                      if (activeCommentPanel) {
                        setPendingCommentTarget(null);
                        setPhotoTools(null);
                        return;
                      }
                      flushSync(() => setPhotoTools({id: activeLightboxPhotoId, mode: 'comments'}));
                      (interactionName ? photoCommentInputRef : photoCommentNameRef).current?.focus({ preventScroll: true });
                    }}
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-full px-3 text-left text-sm font-semibold text-white hover:bg-white/10"
                  >
                    <MessageCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">Commenta…</span>
                    {activePhotoCommentCount > 0 && <span className="ml-auto shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-xs tabular-nums" aria-label={activePhotoCommentCount === 1 ? '1 commento' : `${activePhotoCommentCount} commenti`}>{activePhotoCommentCount}{morePhotoComments ? '+' : ''}</span>}
                  </button>
                )}
                {activePhotoInteractionUpdate && (
                  <button
                    type="button"
                    aria-label="Reazioni alla foto"
                    aria-expanded={activeReactionPanel}
                    aria-controls={activeReactionPanel ? 'live-photo-reactions' : undefined}
                    onClick={() => setPhotoTools(activeReactionPanel ? null : {id: activeLightboxPhotoId, mode: 'reactions'})}
                    className="flex h-11 min-w-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10"
                  >
                    <SmilePlus className="h-5 w-5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {activeLightboxIsPublic && activeReactionPanel && activePhotoInteractionUpdate && (
              <div id="live-photo-reactions">{renderReactionButtons(activePhotoInteractionUpdate,true)}</div>
            )}
            {activeLightboxIsPublic && activeCommentPanel && props.onAddPhotoComment && (
              <div id="live-photo-comments" data-testid="live-photo-comments-panel" className="mt-2 max-h-[calc(var(--live-photo-viewport,100dvh)*0.45)] overflow-y-auto overscroll-contain rounded-2xl bg-white/10 p-2.5 backdrop-blur-md">
                {renderLinkStatus('comment')}
                <div className="max-h-28 space-y-1.5 overflow-y-auto pr-1 text-left">
                  {morePhotoComments && (
                    <button type="button" onClick={loadOlderPhotoComments} disabled={!isOnline || commentArchiveState === 'loading'}
                      className="min-h-10 w-full rounded-xl bg-white/10 px-2 text-xs font-bold disabled:opacity-50">
                      {!isOnline ? 'Torna online per leggere i precedenti' : commentArchiveState === 'loading' ? 'Caricamento…' :
                        commentArchiveState === 'error' ? 'Riprova a caricare' : 'Carica commenti precedenti'}
                    </button>
                  )}
                  {(props.offlineQueueItems || [])
                    .filter(q => q.kind === 'photo_comment' && q.photoId === displayPhotos[activeLightboxIndex].id)
                    .map(qItem => (
                      <div
                        key={qItem.id}
                        data-testid="live-offline-pending-photo-comment"
                        className="flex items-start justify-between gap-2 rounded-xl border border-amber-400/50 bg-amber-500/20 px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="mr-1.5 inline-block rounded bg-amber-400/30 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                            🕒 In attesa di invio
                          </span>
                          {qItem.replyTo?.authorName && (
                            <span className="mr-1 text-[10px] text-white/75">↳ {qItem.replyTo.authorName}:</span>
                          )}
                          <span className="font-bold text-white">{qItem.authorName}: </span>
                          <span className="break-words text-white/90">{qItem.text}</span>
                        </div>
                        {props.onCancelOfflineItem && (
                          <button
                            type="button"
                            onClick={() => props.onCancelOfflineItem?.(qItem.id)}
                            className="shrink-0 text-[11px] font-bold text-amber-200 hover:text-white cursor-pointer"
                          >
                            Annulla
                          </button>
                        )}
                      </div>
                    ))}
                  {(props.photoComments?.[displayPhotos[activeLightboxIndex].id] || []).length === 0 &&
                  (props.offlineQueueItems || []).filter(q => q.kind === 'photo_comment' && q.photoId === displayPhotos[activeLightboxIndex].id).length === 0 ? (
                    <p className="text-[11px] text-white/60">Nessun commento ancora su questa foto.</p>
                  ) : (
                    groupLiveThreads(props.photoComments?.[displayPhotos[activeLightboxIndex].id] || [], false).map(thread => (
                      <div key={thread[0].item.id} className="rounded-xl bg-black/30 px-2.5 py-1.5 text-xs" data-testid="live-photo-comment-thread">
                      {thread.map(({ item: comment, depth }) => (
                      <div key={comment.id} id={`live-comment-${comment.id}`} className={`${highlightedTarget === `comment-${comment.id}` ? 'rounded-lg ring-2 ring-[#FF6B5F]' : ''} flex items-start justify-between gap-2 ${depth ? 'mt-1.5 border-l-2 border-[#FF6B5F]/40 pl-2' : ''} ${depth === 2 ? 'ml-2' : ''}`}>
                        <div className="min-w-0 flex-1">
                          {depth === 0 && comment.replyToId && <p className="text-[10px] text-white/60">Risposta a un commento non disponibile</p>}
                          <div>
                            <span className="font-bold text-white">{comment.authorName}: </span>
                            <ExpandableLiveText text={comment.text} limit={100} className="text-white/90" />
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToPhotoComment({
                                id: comment.id,
                                authorName: comment.authorName,
                                preview: comment.text.slice(0, 100),
                              });
                              photoCommentInputRef.current?.focus();
                            }}
                            className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-bold text-[#FF8C82] hover:text-white cursor-pointer"
                          >
                            <Reply className="w-2.5 h-2.5" aria-hidden="true" />
                            <span>Rispondi</span>
                          </button>
                        </div>
                        {!props.isExternal && (props.isOwner || props.isCopilota || props.canPublish) && props.onDeletePhotoComment && (
                          <button
                            type="button"
                            onClick={() => props.onDeletePhotoComment?.(displayPhotos[activeLightboxIndex].id, comment.id)}
                            className="shrink-0 text-[11px] font-bold text-rose-300 hover:text-rose-200 cursor-pointer"
                            aria-label={`Elimina commento di ${comment.authorName}`}
                          >
                            Elimina
                          </button>
                        )}
                      </div>
                      ))}
                      </div>
                    ))
                  )}
                </div>

                {replyingToPhotoComment && (
                  <div
                    data-testid="live-photo-reply-preview"
                    className="mt-2 flex items-start justify-between gap-2 rounded-xl border-l-2 border-[#FF6B5F] bg-black/40 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-[#FF8C82]">Risposta a {replyingToPhotoComment.authorName}</p>
                      <p className="truncate text-white/75">{replyingToPhotoComment.preview}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingToPhotoComment(null)}
                      aria-label="Annulla risposta"
                      className="shrink-0 p-0.5 text-white/60 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}

                <form onSubmit={handlePhotoCommentSubmit} className="mt-2 flex flex-wrap gap-1.5">
                  {!organizerName && <input
                    ref={photoCommentNameRef}
                    type="text"
                    maxLength={40}
                    required
                    value={guestAuthorInput}
                    onChange={e => setGuestAuthorInput(e.target.value)}
                    onBlur={commitGuestName}
                    autoComplete="nickname"
                    placeholder="Tuo nome"
                    aria-label="Il tuo nome"
                    className="min-h-11 w-full rounded-xl bg-white/15 px-2.5 text-base text-white placeholder:text-white/55 focus:outline-none focus:ring-1 focus:ring-white/40"
                  />}
                  <input
                    ref={photoCommentInputRef}
                    type="text"
                    maxLength={280}
                    required
                    value={photoCommentInput}
                    onChange={e => {
                      const value = e.target.value;
                      if (activePhotoScope) setPhotoDrafts(previous => new Map(previous).set(activePhotoScope, value));
                    }}
                    placeholder={replyingToPhotoComment ? `Rispondi a ${replyingToPhotoComment.authorName}…` : 'Scrivi un commento…'}
                    aria-label="Scrivi un commento"
                    className="min-h-11 min-w-0 flex-1 rounded-xl bg-white/15 px-2.5 text-base text-white placeholder:text-white/55 focus:outline-none focus:ring-1 focus:ring-white/40"
                  />
                  <button
                    type="submit"
                    disabled={isSendingPhotoComment || (!isOnline && !props.canWriteOffline)}
                    className="min-h-11 shrink-0 rounded-xl bg-[#FF6B5F] px-3 text-xs font-bold text-white disabled:opacity-40 cursor-pointer"
                  >
                    {isSendingPhotoComment ? '…' : 'Invia'}
                  </button>
                </form>
                {photoCommentError && <p className="mt-1 text-[11px] font-semibold text-rose-300" role="alert">{photoCommentError}</p>}
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
