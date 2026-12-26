import NextDayPreview from '../components/common/NextDayPreview';
import OfflineDayReadiness from '../components/common/OfflineDayReadiness';
import { computePasseggiataSequences } from '../utils/passeggiataHelper';
import PushOnboardingBanner from '../components/common/PushOnboardingBanner';
import React, { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { MapPinPlus } from 'lucide-react';
import { Handshake, ArrowRight, CreditCard, FileText, ShieldAlert, Pencil, MapPin, ListChecks, NotebookPen, CalendarDays, Plus, BedDouble } from 'lucide-react';
// GoogleMapsIcon non è nel Focus: Maps e Dettagli rimangono sulla card originale
import type { SectionTab, CategoriaTab, Alloggio, Giorno, TimelineItem, Attivita, Trasporto, Tappa, Ristorante, Shopping, Scadenza } from '../types';
import { storageService, type TripScheduleSource } from '../storage/storageService';
import TimelineItemDetailModal from '../components/modals/TimelineItemDetailModal';
import { prepareDuplicateItem } from '../utils/cardDuplication';
import { isPhotoSpotActivity, legacyPhotoSpotToTappa } from '../utils/activityType';
import { findPossibleTimelineDuplicates } from '../utils/timelineDuplicateReview';
import Modal from '../components/common/Modal';
import ExpenseCategoryChip from '../components/budget/ExpenseCategoryChip';
import DayExpenses from '../components/budget/DayExpenses';
import { manualExpenseCategoryFields, resolveManualExpenseCategory, type ManualExpenseCategory } from '../utils/manualExpenseCategory';
import { QUICK_EXPENSE_RATES, quickExpenseFx, type QuickExpenseCurrency } from '../utils/quickExpenseFx';
import ConfirmDialog from '../components/common/ConfirmDialog';
import AttivitaForm from '../components/forms/AttivitaForm';
import TrasportoForm from '../components/forms/TrasportoForm';
import TappaForm from '../components/forms/TappaForm';
import AlloggioForm from '../components/forms/AlloggioForm';
import RistoranteForm from '../components/forms/RistoranteForm';
import ShoppingForm from '../components/forms/ShoppingForm';
import RouteBadge from '../components/common/RouteBadge';
import TrasportoCard from '../components/cards/TrasportoCard';
import AttivitaCard from '../components/cards/AttivitaCard';
import AlloggioCard from '../components/cards/AlloggioCard';
import RistoranteCard from '../components/cards/RistoranteCard';
import TappaCard from '../components/cards/TappaCard';
import ShoppingCard from '../components/cards/ShoppingCard';
import { bumpUiDebugCounter } from '../components/dev/UiScrollDebugOverlay';
import DayMapsCard from '../components/cards/DayMapsCard';
import PreDeparturePhotoCard from '../components/cards/PreDeparturePhotoCard';
import type { DayMapsRoutes } from '../types';
import InTransitBanner from '../components/common/InTransitBanner';
import UniversalCopilotaModal from '../components/modals/UniversalCopilotaModal';
import TimeCollisionModal, { type TimeCollision } from '../components/modals/TimeCollisionModal';
import { blocksDayNavigationSwipe, resolveHorizontalSwipeDirection } from '../utils/mainNavigation';
import {
  extractTimeInterval,
  areIntervalsOverlapping,
  getCollisionPairKey,
  getPairSignature,
  isCollisionDismissedOrResolved,
  persistCollisionDecision
} from '../utils/overlapDetection';
import { useDeviceRole } from '../utils/useDeviceRole';
import { formatDateIT } from '../utils/tripDates';
import { compareTimelineItems, isPhysicalTimelineItem } from '../utils/timelineOrdering';
import { computeDayFocalEvent, resolveTripActiveCard, resolveFollowingTimelineDate } from '../utils/dayFocusPriority';
import { buildDayLocationsMap } from '../utils/pushReminders';
import { getLocalIsoDate } from '../utils/reliableTimeZone';
import { getEffectiveDeadlineStatus, isDeadlineReminderActive } from '../utils/deadlines';
import TimePickerInput from '../components/common/TimePickerInput';
import { lookupKnownCoordinate } from '../utils/geoCoordinatesHelper';
import { buildDailyCopilotSavePayload, resolveDailyCopilotNoteForDate } from '../utils/dailyCopilot';


interface OggiViewProps {
  onNavigateTab?: (tab: SectionTab, categoria?: CategoriaTab, subView?: any) => void;
}

type InsertCategory = 'tappa' | 'attivita' | 'ristorante' | 'alloggio' | 'trasporto' | 'shopping';

const INSERT_CATEGORIES: { type: InsertCategory; label: string; icon: string }[] = [
  { type: 'tappa', label: 'Tappa', icon: '📍' },
  { type: 'attivita', label: 'Attività', icon: '🥾' },
  { type: 'ristorante', label: 'Ristorante', icon: '🍽️' },
  { type: 'alloggio', label: 'Alloggio', icon: '🛏️' },
  { type: 'trasporto', label: 'Trasporto', icon: '✈️' },
  { type: 'shopping', label: 'Shopping', icon: '🛍️' }
];

function suggestTimeBetween(
  previous: { time: string; timeIsDefault?: boolean },
  next: { time: string; timeIsDefault?: boolean }
): string {
  if (previous.timeIsDefault || next.timeIsDefault) return '';
  const parseMinutes = (value: string) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  };
  const start = parseMinutes(previous.time);
  const end = parseMinutes(next.time);
  if (start === null || end === null || end - start < 2) return '';
  const midpoint = Math.floor((start + end) / 2);
  return `${String(Math.floor(midpoint / 60)).padStart(2, '0')}:${String(midpoint % 60).padStart(2, '0')}`;
}

import { generateTripDays, getTripDateRange, type TripDayItem } from '../utils/tripDates';
import { getTripConfig } from '../utils/tripConfig';

const TRIP_START_DATE = '2026-11-28';
const TRIP_END_DATE = '2027-01-10';

function getDefaultSelectedDate(startDate?: string, endDate?: string, tripId?: string): string {
  const isMasterTrip = !tripId || tripId === '0000';
  const todayStr = getLocalIsoDate();
  const start = startDate || (isMasterTrip ? TRIP_START_DATE : todayStr);
  const end = endDate || (isMasterTrip ? TRIP_END_DATE : start);
  if (todayStr >= start && todayStr <= end) return todayStr;
  return start;
}

const HERO_CROP_SETTING = 'hero_bg_crop_v1';
type HeroCrop = { imageKey: string; position: number };

// Key the framing to the image without storing a second copy of the photo.
function heroCoverKey(url: string | null): string {
  if (!url) return '';
  let hash = 2166136261;
  for (let i = 0; i < url.length; i++) hash = Math.imul(hash ^ url.charCodeAt(i), 16777619);
  return `${url.length}:${hash >>> 0}`;
}

const EMPTY_TIMELINE: TimelineItem[] = [];

export default function OggiView({ onNavigateTab }: OggiViewProps) {
  const { canEdit } = useDeviceRole();
      const tripConfig = getTripConfig();
  const isMasterTrip = !tripConfig || tripConfig.id === '0000';
  const tripId = tripConfig?.id || '0000';
  const scheduleScope = storageService.getScheduleScopeKey();

  const [copilotPopoverActivity, setCopilotPopoverActivity] = useState<Attivita | null>(null);
  const [copilotPopoverText, setCopilotPopoverText] = useState('');
  const [isSavingCopilotNote, setIsSavingCopilotNote] = useState(false);
  const [isDailyCopilotOpen, setIsDailyCopilotOpen] = useState(false);
  const [dailyCopilotState, setDailyCopilotState] = useState<{ date: string; id: string | null; text: string }>({
    date: '',
    id: null,
    text: ''
  });

  const [tripDays, setTripDays] = useState<TripDayItem[]>(() => generateTripDays());
  // The chosen day is local to this visit. A new entry starts on the trip's current day.
  const [selectedDate, setSelectedDate] = useState(() =>
    getDefaultSelectedDate(tripConfig?.startDate, tripConfig?.endDate, tripConfig?.id)
  );
  const selectedDateRef = useRef(selectedDate);
  selectedDateRef.current = selectedDate;
  const dailyCopilotReqSeqRef = useRef(0);
  const dailyCopilotNoteStr = dailyCopilotState.date === selectedDate ? dailyCopilotState.text : '';
  const hasDailyCopilotNote = dailyCopilotNoteStr.trim().length > 0;
  const [tripDateBounds, setTripDateBounds] = useState<{ startDate: string; endDate: string }>(() => {
    const todayStr = getLocalIsoDate();
    const startDate = tripConfig?.startDate || (isMasterTrip ? TRIP_START_DATE : todayStr);
    const endDate = tripConfig?.endDate || (isMasterTrip ? TRIP_END_DATE : startDate);
    return { startDate, endDate };
  });
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const hasUserSelectedDateRef = useRef(false);
  const hasAutoFocusedOnOpenRef = useRef(false);
  const entryScrollCancelledRef = useRef(false);
  const [entryRevision, setEntryRevision] = useState(0);
  const pendingDayScrollResetRef = useRef<string | null>(null);
  const pendingDayMotionRef = useRef<{ date: string; scope: string } | null>(null);
  const lastTimelineLocalDateRef = useRef(getLocalIsoDate(new Date(nowTickMs)));
  const selectDateManually = useCallback((nextDate: string) => {
    if (nextDate === selectedDateRef.current) return;
    const now = new Date();
    const goingBackToToday = nextDate === getLocalIsoDate(now);
    pendingDayScrollResetRef.current = nextDate;
    pendingDayMotionRef.current = { date: nextDate, scope: storageService.getScheduleScopeKey() };
    hasUserSelectedDateRef.current = !goingBackToToday;
    if (goingBackToToday) {
      hasAutoFocusedOnOpenRef.current = false;
      entryScrollCancelledRef.current = false;
      setNowTickMs(now.getTime());
    }
    setSelectedDate(nextDate);
  }, []);

  bumpUiDebugCounter('oggiRenders');
  useEffect(() => {
    bumpUiDebugCounter('oggiMounts');
  }, []);
  useEffect(() => {
    bumpUiDebugCounter('dayChanges', selectedDate);
  }, [selectedDate]);
  const [accommodations, setAccommodations] = useState<Alloggio[]>([]);
  const [deadlines, setDeadlines] = useState<Scadenza[]>([]);
  const [daysData, setDaysData] = useState<Giorno[]>([]);
  const [, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
    useEffect(() => {
    const loadDeadlines = async () => setDeadlines(await storageService.getScadenze());
    loadDeadlines();
    const handleMutation = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!detail?.entityType || detail.entityType === 'note') loadDeadlines();
    };
    window.addEventListener('roadbook_data_mutated', handleMutation);
    return () => window.removeEventListener('roadbook_data_mutated', handleMutation);
  }, [tripId]);
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    const handleSelectDate = (e: Event) => {
      const targetDate = (e as CustomEvent)?.detail?.date;
      if (targetDate && typeof targetDate === 'string') {
        selectDateManually(targetDate);
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('roadbook_select_date', handleSelectDate);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('roadbook_select_date', handleSelectDate);
    };
  }, [selectDateManually]);

  // Calcolo dinamico Countdown rispetto alla partenza reale
  const calculateCountdown = () => {
    const todayStr = getLocalIsoDate();
    const startDate = tripConfig?.startDate || tripDays[0]?.dateStr || (isMasterTrip ? '2026-11-28' : todayStr);
    const target = new Date(`${startDate}T00:00:00`);
    const now = new Date();
    const diffMs = target.getTime() - now.getTime();
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays > 1) {
      return `⏳ ${diffDays} giorni alla partenza`;
    } else if (diffDays === 1) {
      return '⏳ Domani si parte!';
    } else if (diffDays === 0) {
      return '🎉 Oggi si parte!';
    } else {
      const endDateStr = tripConfig?.endDate || (isMasterTrip ? '2027-01-10' : startDate);
      const end = new Date(`${endDateStr}T23:59:59`);
      if (now <= end) {
        return '✨ Viaggio in corso!';
      }
      return '💍 Viaggio indimenticabile';
    }
  };

  // Only render results belonging to the selected date and trip. Keeping the last
  // result visible during a same-day refresh is fine; reusing it for another day isn't.
  type DaySchedule = { tripId: string; scope: string; date: string; items: TimelineItem[]; collision: TimeCollision | null };
  // Only short-lived, in-memory projections of a complete local read. A cache
  // hit never substitutes another date, trip or authenticated account.
  const warmDaysRef = useRef(new Map<string, DaySchedule>());
  const [daySchedule, setDaySchedule] = useState<DaySchedule | null>(null);
  const matchesDay = (day?: DaySchedule | null) => day?.date === selectedDate && day.tripId === tripId && day.scope === scheduleScope;
  const warmDay = warmDaysRef.current.get(selectedDate);
  const loadedSchedule = matchesDay(daySchedule) ? daySchedule : matchesDay(warmDay) ? warmDay! : null;
  const timeline = loadedSchedule?.items ?? EMPTY_TIMELINE;
  const [slowDay, setSlowDay] = useState(false);
  const [dayError, setDayError] = useState<{ scope: string; date: string } | null>(null);
  const hasDayError = dayError?.scope === scheduleScope && dayError.date === selectedDate;
  useEffect(() => {
    setSlowDay(false);
    if (loadedSchedule) return;
    const timer = setTimeout(() => setSlowDay(true), 2000);
    return () => clearTimeout(timer);
  }, [selectedDate, scheduleScope, Boolean(loadedSchedule)]);
  const timelineLoadedDate = loadedSchedule?.date ?? null;
  const activeCollision = loadedSchedule?.collision ?? null;
  const clearActiveCollision = () => {
    const cached = warmDaysRef.current.get(selectedDate);
    if (matchesDay(cached) && cached?.collision) warmDaysRef.current.set(selectedDate, { ...cached, collision: null });
    setDaySchedule(prev => matchesDay(prev) && prev?.collision ? { ...prev, collision: null } : prev);
  };
  const possibleDuplicateGroups = useMemo(() => findPossibleTimelineDuplicates(timeline), [timeline]);
  const [tomorrowSchedule, setTomorrowSchedule] = useState<{ tripId: string; scope: string; date: string; forDate: string; items: TimelineItem[] } | null>(null);
  const loadedTomorrow = tomorrowSchedule?.date === selectedDate && tomorrowSchedule.tripId === tripId && tomorrowSchedule.scope === scheduleScope
    ? tomorrowSchedule : null;
  const tomorrowTimeline = loadedTomorrow?.items ?? EMPTY_TIMELINE;
  const [dynamicCountries, setDynamicCountries] = useState<string>(tripConfig?.title || 'Il mio Viaggio');
  const [savedCoverTitle, setSavedCoverTitle] = useState<string | null>(null);
  const [heroBgImage, setHeroBgImage] = useState<string | null>(() => {
    if (typeof localStorage !== 'undefined') {
      if (tripConfig?.headerImageUrl) return tripConfig.headerImageUrl;
      if (isMasterTrip) {
        return localStorage.getItem('trip_header_image') || localStorage.getItem('hero_bg_image') || null;
      }
      return localStorage.getItem(`hero_bg_image_${tripId}`) || null;
    }
    return null;
  });
  const [savedHeroCrop, setSavedHeroCrop] = useState<HeroCrop | null>(null);
  const heroImageKey = useMemo(() => heroCoverKey(heroBgImage), [heroBgImage]);
  const heroPosition = savedHeroCrop && savedHeroCrop.imageKey === heroImageKey && Number.isFinite(savedHeroCrop.position)
    ? Math.max(0, Math.min(100, savedHeroCrop.position))
    : 50;
  const [heroDraftPosition, setHeroDraftPosition] = useState(50);
  const [heroPreviewRatio, setHeroPreviewRatio] = useState(4.5);
  const [heroSaveError, setHeroSaveError] = useState('');
  const [heroSaving, setHeroSaving] = useState(false);
  const heroBannerRef = useRef<HTMLDivElement>(null);
  const [isHeroEditOpen, setIsHeroEditOpen] = useState(false);
  const [heroEditTitle, setHeroEditTitle] = useState('');
  const [heroTitleMode, setHeroTitleMode] = useState<'custom' | 'auto'>('custom');
  const heroBgInputRef = useRef<HTMLInputElement>(null);
  const heroModalRef = useRef<HTMLDivElement>(null);
  const copilotModalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isHeroEditOpen && !copilotPopoverActivity) return;
    const dialog = isHeroEditOpen ? heroModalRef.current : copilotModalRef.current;
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => {
      if (dialog && !dialog.contains(document.activeElement)) {
        dialog.focus();
      }
    }, 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isHeroEditOpen) setIsHeroEditOpen(false);
        else setCopilotPopoverActivity(null);
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [copilotPopoverActivity, isHeroEditOpen]);

  const [dayMapsSnapshot, setDayMapsSnapshot] = useState<{ tripId: string; date: string; routes: DayMapsRoutes } | null>(null);
  const dayMapsRoutes = dayMapsSnapshot?.date === selectedDate && dayMapsSnapshot.tripId === tripId ? dayMapsSnapshot.routes : null;

  // Quick-expense modal (rapido da OggiView)
  const [isQuickExpenseOpen, setIsQuickExpenseOpen] = useState(false);
  const [quickExpenseTitle, setQuickExpenseTitle] = useState('');
  const [quickExpenseCategoryChoice, setQuickExpenseCategoryChoice] = useState<ManualExpenseCategory | null>(null);
  const quickExpenseCategory = resolveManualExpenseCategory(quickExpenseTitle, quickExpenseCategoryChoice);
  const [quickExpenseAmount, setQuickExpenseAmount] = useState('');
  const [quickExpenseDate, setQuickExpenseDate] = useState('');
  const [quickExpenseCurrency, setQuickExpenseCurrency] = useState<QuickExpenseCurrency>('EUR');
  const [quickExpenseSaving, setQuickExpenseSaving] = useState(false);

  // Tasso di cambio approssimativo per preview live (NZD base aggiornato)
  const quickAmountNum = parseFloat(quickExpenseAmount) || 0;
  const quickEur = quickExpenseCurrency === 'EUR' ? quickAmountNum : quickAmountNum / QUICK_EXPENSE_RATES[quickExpenseCurrency];

  const hasValidQuickExpenseDate = /^\d{4}-\d{2}-\d{2}$/.test(quickExpenseDate) && !Number.isNaN(Date.parse(quickExpenseDate)) && new Date(quickExpenseDate).toISOString().slice(0, 10) === quickExpenseDate;

  const handleSaveQuickExpense = async () => {
    if (!quickExpenseTitle.trim() || !quickExpenseAmount || !hasValidQuickExpenseDate || quickExpenseSaving) return;
    setQuickExpenseSaving(true);
    try {
      const now = new Date();
      const id = `spesa_quick_${now.getTime()}`;
      await storageService.saveSpesa({
        id,
        title: quickExpenseTitle.trim(),
        amount: parseFloat(quickEur.toFixed(2)),
        ...quickExpenseFx(quickAmountNum, quickExpenseCurrency),
        ...manualExpenseCategoryFields(quickExpenseCategory),
        status: 'saldato',
        date: quickExpenseDate,
        notes: quickExpenseCurrency !== 'EUR' ? `${quickAmountNum} ${quickExpenseCurrency}` : undefined
      });
      setQuickExpenseTitle('');
      setQuickExpenseCategoryChoice(null);
      setQuickExpenseAmount('');
      setQuickExpenseDate('');
      setQuickExpenseCurrency('EUR');
      setIsQuickExpenseOpen(false);
    } finally {
      setQuickExpenseSaving(false);
    }
  };

  const oggiRootRef = useRef<HTMLDivElement>(null);
  const dayStripRef = useRef<HTMLElement>(null);
  const dayStripAnchorRef = useRef<HTMLDivElement>(null);
  // One stable portal host, moved between the itinerary and the toolbar slot.
  // The actual calendar DOM (including horizontal scroll) is never duplicated.
  const [dayStripHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'oggi-calendar-host';
    return host;
  });
  const calendarContainerRef = useRef<HTMLDivElement>(null);
  const selectedDayBtnRef = useRef<HTMLDivElement>(null);
  const insertMenuInputRef = useRef<HTMLInputElement>(null);
  const timelineItemRefs = useRef<{ [key: string]: HTMLDivElement | null }>({});
  const dayMotionSurfaceRef = useRef<HTMLDivElement>(null);

  // One short, non-blocking reveal after an intentional day change. Never
  // fade out cards individually or replay the animation on sync, entry or reload.
  useLayoutEffect(() => {
    const pending = pendingDayMotionRef.current;
    if (!pending) return;
    if (pending.date !== selectedDate || pending.scope !== scheduleScope) {
      pendingDayMotionRef.current = null;
      return;
    }
    if (timelineLoadedDate !== selectedDate) return;
    pendingDayMotionRef.current = null;
    const surface = dayMotionSurfaceRef.current;
    if (!surface || typeof surface.animate !== 'function' ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const motion = surface.animate(
      [{ opacity: 0.84 }, { opacity: 1 }],
      { duration: 170, easing: 'cubic-bezier(.16, 1, .3, 1)' }
    );
    return () => motion.cancel();
  }, [selectedDate, timelineLoadedDate, scheduleScope]);

  // A different calendar day starts at its heading, not the last day's scroll offset.
  // Reset at commit, not when data arrives: a late fetch must not interrupt reading.
  useLayoutEffect(() => {
    if (pendingDayScrollResetRef.current !== selectedDate) return;
    pendingDayScrollResetRef.current = null;
    const pane = oggiRootRef.current?.closest<HTMLElement>('[data-main-scroll-container][data-view-mode="desktop"]');
    (pane ?? window).scrollTo({ top: 0, behavior: 'instant' });
  }, [selectedDate]);

  // Mobile WebKit may calculate different sticky offsets for two elements in
  // different scroll contexts (notably after the viewport/safe area changes).
  // Dock the one calendar into the existing sticky header instead: top:100%
  // follows the header itself and cannot leave a strip floating over a card.
  useLayoutEffect(() => {
    const root = oggiRootRef.current;
    const strip = dayStripRef.current;
    const anchor = dayStripAnchorRef.current;
    if (!root || !strip || !anchor) return;
    const shell = root.closest('[data-main-scroll-container]');
    const header = shell?.querySelector<HTMLElement>(':scope > .app-mobile-header');
    const slot = header?.querySelector<HTMLElement>('[data-viaggio-calendar-slot]');
    anchor.appendChild(dayStripHost);
    let frame = 0;
    const setProperty = (el: HTMLElement, name: string, value: string) => {
      if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
    };
    const moveTo = (destination: HTMLElement) => {
      if (dayStripHost.parentElement === destination) return;
      const scroller = calendarContainerRef.current;
      const left = scroller?.scrollLeft ?? 0;
      const focused = document.activeElement instanceof HTMLElement && dayStripHost.contains(document.activeElement)
        ? document.activeElement : null;
      destination.appendChild(dayStripHost);
      if (scroller) scroller.scrollLeft = left;
      focused?.focus({ preventScroll: true });
    };
    const sync = () => {
      frame = 0;
      const headerRect = header?.getBoundingClientRect();
      const mobile = Boolean(slot && headerRect && headerRect.height > 0);
      const mode = mobile ? 'header' : 'desktop';
      if (anchor.dataset.calendarMode !== mode) anchor.dataset.calendarMode = mode;
      const anchorRect = anchor.getBoundingClientRect();
      const stripHeight = strip.getBoundingClientRect().height;
      const headerHeight = mobile ? headerRect!.height : 0;
      setProperty(root, '--oggi-shell-header-height', `${headerHeight}px`);
      setProperty(root, '--oggi-day-strip-height', `${stripHeight}px`);
      // The unsticky placeholder is the threshold, never a floating strip's rect.
      if (mobile && anchorRect.top <= headerRect!.bottom + 0.5) {
        setProperty(anchor, 'height', `${stripHeight}px`);
        setProperty(slot!, 'left', `${anchorRect.left - headerRect!.left}px`);
        setProperty(slot!, 'width', `${anchorRect.width}px`);
        moveTo(slot!);
        // Wrapping/resizing can alter calendar height after docking.
        const dockHeight = strip.getBoundingClientRect().height;
        setProperty(anchor, 'height', `${dockHeight}px`);
        setProperty(root, '--oggi-day-strip-height', `${dockHeight}px`);
      } else {
        moveTo(anchor);
        anchor.style.removeProperty('height');
        if (slot) {
          slot.style.removeProperty('left');
          slot.style.removeProperty('width');
        }
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    sync();
    const observer = new ResizeObserver(schedule);
    observer.observe(strip);
    observer.observe(anchor);
    observer.observe(root);
    if (header) observer.observe(header);
    window.addEventListener('scroll', schedule, { passive: true });
    shell?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('pageshow', schedule);
    document.addEventListener('visibilitychange', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      shell?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('pageshow', schedule);
      document.removeEventListener('visibilitychange', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
      dayStripHost.remove();
      slot?.style.removeProperty('left');
      slot?.style.removeProperty('width');
    };
  }, [dayStripHost]);

  const revealTimelineCard = useCallback((target: HTMLElement, behavior: ScrollBehavior = 'smooth') => {
    const root = oggiRootRef.current;
    const scrollPane = root?.closest<HTMLElement>('[data-main-scroll-container][data-view-mode="desktop"]');
    const viewportHeight = scrollPane?.clientHeight || window.innerHeight;
    const styles = root && getComputedStyle(root);
    const topInset = (Number.parseFloat(styles?.getPropertyValue('--oggi-shell-header-height') || '') || 0)
      + (Number.parseFloat(styles?.getPropertyValue('--oggi-day-strip-height') || '') || 0);
    target.scrollIntoView({
      behavior,
      block: behavior === 'instant' || target.getBoundingClientRect().height > viewportHeight - topInset - 32 ? 'start' : 'center',
    });
  }, []);

  // Evidenziazione e scorrimento automatico diretto alla card originale nella timeline
  const [highlightedCardId, setHighlightedCardId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollToTimelineCard = useCallback((itemId: string) => {
    if (!itemId) return;
    const targetEl = timelineItemRefs.current[itemId] ||
                     timelineItemRefs.current[`lodging_${itemId}`] ||
                     document.getElementById(`timeline-card-${itemId}`) ||
                     document.getElementById(`timeline-card-lodging_${itemId}`);
    if (targetEl) {
      revealTimelineCard(targetEl);
      setHighlightedCardId(itemId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedCardId(null);
      }, 2200);
    }
  }, [revealTimelineCard]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  // Modali Dettaglio e Modifica
  const [detailItem, setDetailItem] = useState<TimelineItem | null>(null);
  const [pendingCardDelete, setPendingCardDelete] = useState<{ label: string; onConfirm: () => Promise<void> } | null>(null);
  const [editingActivityItem, setEditingActivityItem] = useState<Attivita | null>(null);
  const [editingTransportItem, setEditingTransportItem] = useState<Trasporto | null>(null);
  const [editingTappaItem, setEditingTappaItem] = useState<Tappa | null>(null);
  const [editingAlloggioItem, setEditingAlloggioItem] = useState<Alloggio | null>(null);
  const [editingRistoranteItem, setEditingRistoranteItem] = useState<Ristorante | null>(null);
  const [editingShoppingItem, setEditingShoppingItem] = useState<Shopping | null>(null);
  const [isCategoryPickerOpen, setIsCategoryPickerOpen] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState<InsertCategory | null>(null);
  const [insertMenuAfterId, setInsertMenuAfterId] = useState<string | null>(null);
  const [insertDraftTime, setInsertDraftTime] = useState('');
  const [insertMenuPosition, setInsertMenuPosition] = useState<{
    left: number;
    top: number;
    width: number;
    openAbove: boolean;
  } | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);

  const showFeedbackBanner = useCallback((msg: string) => {
    setFeedbackBanner(msg);
    setTimeout(() => {
      setFeedbackBanner(prev => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const closeCreateForm = () => {
    setCreatingCategory(null);
    setInsertDraftTime('');
  };

  const closeInsertMenu = useCallback(() => {
    setInsertMenuAfterId(null);
    setInsertMenuPosition(null);
  }, []);

  useEffect(() => {
    const handleOpenEditTappa = (e: Event) => {
      const custom = e as CustomEvent;
      if (custom.detail?.tappa) {
        setEditingTappaItem(custom.detail.tappa);
      }
    };
    window.addEventListener('open_edit_tappa_modal', handleOpenEditTappa);
    return () => window.removeEventListener('open_edit_tappa_modal', handleOpenEditTappa);
  }, []);

  useEffect(() => {
    if (!insertMenuAfterId) return;
    insertMenuInputRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeInsertMenu();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', closeInsertMenu);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', closeInsertMenu);
    };
  }, [closeInsertMenu, insertMenuAfterId]);

  const getTomorrowDateStr = (dateStr: string): string => {
    try {
      const d = new Date(`${dateStr}T12:00:00`);
      d.setDate(d.getDate() + 1);
      return getLocalIsoDate(d);
    } catch {
      return '';
    }
  };

  // Recent day switches share one complete local snapshot. No disk cache is added:
  // itinerary edits invalidate immediately and the expiry bounds idle reuse.
  const sourceReadRef = useRef<{ scope: string; expiresAt: number; promise: Promise<TripScheduleSource> } | null>(null);
  const timelineBusyRef = useRef<number | null>(null);
  const timelineRequestRef = useRef(0);
  const overviewRequestRef = useRef(0);
  const readSchedule = useCallback(() => {
    const scope = storageService.getScheduleScopeKey();
    const cached = sourceReadRef.current;
    if (cached?.scope === scope && Date.now() < cached.expiresAt) return cached.promise;
    // Bound a genuinely stuck local read, rather than leaving the loading card forever.
    let timer: ReturnType<typeof setTimeout>;
    const promise = Promise.race([
      storageService.readTripScheduleSource(),
      new Promise<TripScheduleSource>((_, reject) => { timer = setTimeout(() => reject(new Error('Lettura locale in attesa.')), 6000); }),
    ]).finally(() => clearTimeout(timer));
    const read = { scope, expiresAt: Date.now() + 120_000, promise };
    sourceReadRef.current = read;
    void promise.catch(() => { if (sourceReadRef.current === read) sourceReadRef.current = null; });
    return promise;
  }, []);
  const invalidateSchedule = useCallback(() => {
    sourceReadRef.current = null;
    warmDaysRef.current.clear();
  }, []);

  const rememberDay = useCallback((day: DaySchedule, source: Promise<TripScheduleSource>) => {
    if (sourceReadRef.current?.promise !== source || storageService.getScheduleScopeKey() !== day.scope) return;
    const cache = warmDaysRef.current;
    cache.delete(day.date);
    cache.set(day.date, day);
    while (cache.size > 7) cache.delete(cache.keys().next().value!);
  }, []);

  const fetchTimeline = useCallback(async () => {
    const target = selectedDateRef.current;
    const activeTripId = storageService.getCurrentTripId();
    const scope = storageService.getScheduleScopeKey();
    const request = ++timelineRequestRef.current;
    timelineBusyRef.current = request;
    const isCurrent = () => request === timelineRequestRef.current && target === selectedDateRef.current && scope === storageService.getScheduleScopeKey();
    const source = readSchedule();
    setDayError(null);
    let items: TimelineItem[];
    try {
      items = await storageService.getTimelineForDate(target, source);
    } catch (error) {
      if (isCurrent()) setDayError({ scope, date: target });
      console.warn('[OggiView] Lettura programma non disponibile:', error);
      return;
    } finally {
      if (timelineBusyRef.current === request) timelineBusyRef.current = null;
    }
    if (!isCurrent()) return;

    // SOLA LETTURA: aprire o aggiornare la schermata non deve MAI cancellare record.
    // (Rimosse le vecchie cancellazioni hardcoded sul roadbook originale: i record legacy
    // sono già stati riconciliati con tombstone dal manifest 0000.)
    const filteredItems = items;

    let foundCollision: TimeCollision | null = null;

    // Rilevamento collisioni orarie mediante motore intervalli temporali
    try {
      const validItems = filteredItems.filter(item => {
        if (!item.time) return false;
        // Orari predefiniti/indicativi e promemoria alloggio non sono dati certi: mai collisioni
        if (item.timeIsDefault || item.type === 'alloggio') return false;
        // Non considerare segmenti di transito o arrivo collegati dello stesso volo
        if (item.id.endsWith('_arrival') || item.id.endsWith('_state')) return false;
        return true;
      });

      for (let i = 0; i < validItems.length; i++) {
        const itemA = validItems[i];
        const rawA = itemA.originalData || itemA;
        const intA = extractTimeInterval({ ...rawA, date: target, time: itemA.time, timeIsDefault: itemA.timeIsDefault }, itemA.type);

        for (let j = i + 1; j < validItems.length; j++) {
          const itemB = validItems[j];
          if (itemA.id === itemB.id) continue;
          if (itemA.originalData?.id && itemA.originalData.id === itemB.originalData?.id) continue;

          // Se entrambi sono segmenti dello stesso itinerario di volo (es. CA950 e CA783 con stesso PNR)
          if (itemA.type === 'trasporto' && itemB.type === 'trasporto') {
            const tr1 = itemA.originalData as Trasporto;
            const tr2 = itemB.originalData as Trasporto;
            if (tr1?.bookingCode && tr2?.bookingCode && tr1.bookingCode === tr2.bookingCode) {
              continue;
            }
          }

          const rawB = itemB.originalData || itemB;
          const intB = extractTimeInterval({ ...rawB, date: target, time: itemB.time, timeIsDefault: itemB.timeIsDefault }, itemB.type);

          if (areIntervalsOverlapping(intA, intB)) {
            const pairKey = getCollisionPairKey(itemA.id, itemB.id, 'oggi');
            const sig = getPairSignature(intA.signature, intB.signature);
            const isDismissed = isCollisionDismissedOrResolved(itemA.id, itemB.id, sig, 'oggi');

            if (!isDismissed) {
              const displayTime = itemA.time === itemB.time ? itemA.time : `${itemA.time} / ${itemB.time}`;
              foundCollision = {
                id: pairKey,
                time: displayTime,
                itemA,
                itemB
              };
              break;
            }
          }
        }
        if (foundCollision) break;
      }
    } catch (collErr) {
      console.warn('[OggiView] Collision check error:', collErr);
    }
    
    const nextSchedule = { tripId: activeTripId, scope, date: target, items: filteredItems, collision: foundCollision };
    rememberDay(nextSchedule, source);
    setDaySchedule(nextSchedule);

    // Independent secondary panels must not block the selected day's cards.
    // Yield a frame and a task so mobile Safari has a chance to paint the cards.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (!isCurrent()) return;
    const tomorrowStr = getTomorrowDateStr(target);
    await Promise.allSettled([
      storageService.getDayMapsRoutes(target).then(routes => {
        if (!isCurrent()) return;
        const next = { tripId: activeTripId, date: target, routes };
        setDayMapsSnapshot(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
      }),
      (tomorrowStr ? storageService.getTimelineForDate(tomorrowStr, source) : Promise.resolve(EMPTY_TIMELINE)).then(items => {
        if (!isCurrent()) return;
        rememberDay({ tripId: activeTripId, scope, date: tomorrowStr, items, collision: null }, source);
        const next = { tripId: activeTripId, scope, date: target, forDate: tomorrowStr, items };
        setTomorrowSchedule(next);
      }),
      // Prefetch the previous day too, after first paint. No disk/network read
      // is added: both projections share exactly the same resolved snapshot.
      (async () => {
        const previous = new Date(`${target}T12:00:00`);
        previous.setDate(previous.getDate() - 1);
        const date = getLocalIsoDate(previous);
        if (warmDaysRef.current.get(date)?.scope === scope) return;
        const previousItems = await storageService.getTimelineForDate(date, source);
        if (isCurrent()) rememberDay({ tripId: activeTripId, scope, date, items: previousItems, collision: null }, source);
      })(),
    ]);
  }, [readSchedule, rememberDay]);

  const fetchDailyCopilotNote = useCallback(async (dateOverride?: string) => {
    const targetDate = (dateOverride ?? selectedDateRef.current).trim();
    const requestSeq = ++dailyCopilotReqSeqRef.current;
    try {
      const allNotes = await storageService.getNote();
      if (requestSeq !== dailyCopilotReqSeqRef.current || selectedDateRef.current !== targetDate) {
        return;
      }
      const resolved = resolveDailyCopilotNoteForDate(allNotes, targetDate);
      setDailyCopilotState({
        date: resolved.date,
        id: resolved.noteId,
        text: resolved.text
      });
    } catch {
      if (requestSeq === dailyCopilotReqSeqRef.current && selectedDateRef.current === targetDate) {
        setDailyCopilotState({ date: targetDate, id: null, text: '' });
      }
    }
  }, []);

  const loadData = useCallback(async (isInitial = false) => {
    const activeTripId = storageService.getCurrentTripId();
    const request = ++overviewRequestRef.current;
    const isCurrent = () => request === overviewRequestRef.current && activeTripId === storageService.getCurrentTripId();
    try {
      if (isInitial && daysData.length === 0) {
        setLoading(true);
      }
      const source = readSchedule();
      const coverPromise = Promise.all([
        storageService.getSetting('hero_custom_title'),
        storageService.getSetting('trip_header_image').then(v => v || storageService.getSetting('hero_bg_image')),
        storageService.getSetting('hero_title_mode'),
        storageService.getSetting<HeroCrop>(HERO_CROP_SETTING).catch(() => null),
      ]);
      // Start both reads, but never block the date/title overview on the cover.
      void coverPromise.then(([heroTitle, heroBg, heroMode, heroCrop]) => {
      if (!isCurrent()) return;
      setSavedCoverTitle(typeof heroTitle === 'string' && heroTitle.trim() && heroMode !== 'auto' ? heroTitle : null);
      if (heroBg) {
        setHeroBgImage(heroBg);
        if (typeof localStorage !== 'undefined') {
          if (isMasterTrip) {
            if (localStorage.getItem('trip_header_image') !== heroBg) localStorage.setItem('trip_header_image', heroBg);
            if (localStorage.getItem('hero_bg_image') !== heroBg) localStorage.setItem('hero_bg_image', heroBg);
          } else {
            if (localStorage.getItem(`hero_bg_image_${tripId}`) !== heroBg) localStorage.setItem(`hero_bg_image_${tripId}`, heroBg);
          }
        }
      }
      setSavedHeroCrop(heroCrop);
      if (heroMode) setHeroTitleMode(heroMode as 'custom' | 'auto');
      }).catch(err => console.warn('[OggiView] Copertina non disponibile:', err));
      const [{ accommodations: accs, days, transports, tappe }, range] = await Promise.all([source, getTripDateRange([], source)]);
      if (!isCurrent()) return;

      const nextAccs = accs || [];
      const nextDays = days || [];
      setAccommodations(nextAccs);
      setDaysData(nextDays);

      // Calcolo dinamico paesi visitati: eseguito ESCLUSIVAMENTE per il viaggio storico Nuova Zelanda (0000)
      if (isMasterTrip) {
        const countrySet = new Set<string>();
        const detectCountry = (text?: string) => {
          if (!text) return;
          const lower = text.toLowerCase();
          if (lower.includes('zealand') || lower.includes('zelanda') || lower.includes('auckland') || lower.includes('rotorua') || lower.includes('queenstown') || lower.includes('christchurch') || lower.includes('wellington')) {
            countrySet.add('Nuova Zelanda');
          }
          if (lower.includes('australia') || lower.includes('sydney') || lower.includes('melbourne') || lower.includes('cairns') || lower.includes('brisbane')) {
            countrySet.add('Australia');
          }
          if (lower.includes('filippine') || lower.includes('philippines') || lower.includes('manila') || lower.includes('el nido') || lower.includes('coron') || lower.includes('boracay') || lower.includes('cebu')) {
            countrySet.add('Filippine');
          }
          if (lower.includes('cook') || lower.includes('rarotonga') || lower.includes('aitutaki')) {
            countrySet.add('Isole Cook');
          }
          if (lower.includes('italia') || lower.includes('italy') || lower.includes('milano') || lower.includes('roma')) {
            countrySet.add('Italia');
          }
        };

        transports.forEach(t => {
          detectCountry(t.departureLocation);
          detectCountry(t.arrivalLocation);
        });
        tappe.forEach(tp => {
          detectCountry(tp.titolo);
          detectCountry(tp.nota);
        });
        accs.forEach(a => {
          detectCountry(a.location);
          detectCountry(a.address);
        });
        days.forEach(d => {
          detectCountry(d.location);
          detectCountry(d.title);
        });

        if (countrySet.size > 0) {
          const order = ['Nuova Zelanda', 'Australia', 'Filippine', 'Isole Cook', 'Italia'];
          const sorted = Array.from(countrySet).sort((a, b) => {
            const idxA = order.indexOf(a);
            const idxB = order.indexOf(b);
            if (idxA !== -1 && idxB !== -1) return idxA - idxB;
            if (idxA !== -1) return -1;
            if (idxB !== -1) return 1;
            return a.localeCompare(b);
          });
          setDynamicCountries(sorted.join(', '));
        } else {
          setDynamicCountries(tripConfig?.title || 'Viaggio Originale');
        }
      } else {
        // Qualunque nuovo viaggio mostra ESCLUSIVAMENTE il proprio titolo configurato
        setDynamicCountries(tripConfig?.title || 'Il mio Viaggio');
      }

      const dynamicDays = range?.tripDays || [];
      setTripDays(prev => {
        if (
          prev.length === dynamicDays.length &&
          prev.every((d, idx) => d.dateStr === dynamicDays[idx]?.dateStr)
        ) {
          return prev;
        }
        return dynamicDays;
      });

      // Data selezionata: per 0000 usa periodo storico, per altri viaggi usa le date del viaggio o oggi (locale)
      const todayStr = getLocalIsoDate();
      const configStartDate = tripConfig?.startDate || (isMasterTrip ? TRIP_START_DATE : todayStr);
      const configEndDate = tripConfig?.endDate || (isMasterTrip ? TRIP_END_DATE : configStartDate);
      setTripDateBounds(prev => (
        prev.startDate === configStartDate && prev.endDate === configEndDate
          ? prev
          : { startDate: configStartDate, endDate: configEndDate }
      ));

      const forcedDate = getDefaultSelectedDate(configStartDate, configEndDate, tripConfig?.id);

      setSelectedDate(prev => {
        if (hasUserSelectedDateRef.current) {
          if (prev && dynamicDays.some((d: { dateStr: string }) => d.dateStr === prev)) {
            return prev;
          }
          return forcedDate;
        }
        if (todayStr >= configStartDate && todayStr <= configEndDate && dynamicDays.some((d: { dateStr: string }) => d.dateStr === todayStr)) {
          return todayStr;
        }
        if (prev && dynamicDays.some((d: { dateStr: string }) => d.dateStr === prev)) {
          return prev;
        }
        return forcedDate;
      });
      console.log("Data selezionata:", selectedDate || forcedDate, "Start date:", configStartDate, "Today:", todayStr);
    } catch (err) {
      console.error('Errore caricamento dati OggiView:', err);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [readSchedule]);

  useEffect(() => {
    loadData(true);
  }, [loadData]);

  useEffect(() => {
    void fetchTimeline();
  }, [selectedDate, scheduleScope, fetchTimeline]);

  useEffect(() => {
    void fetchDailyCopilotNote(selectedDate);
  }, [selectedDate, fetchDailyCopilotNote]);

  const tripDaysSignature = useMemo(
    () => tripDays.map(d => d.dateStr).join('|'),
    [tripDays]
  );

  // The chosen date must already be visible when the itinerary first paints,
  // even late in a long trip. A delayed smooth scroll can be interrupted when
  // the calendar host moves; it must never move the vertical document.
  useLayoutEffect(() => {
    const center = () => {
      const container = calendarContainerRef.current;
      const btn = selectedDayBtnRef.current;
      if (!container || !btn || container.clientWidth === 0) return;
      const viewport = container.getBoundingClientRect();
      const chip = btn.getBoundingClientRect();
      const targetLeft = container.scrollLeft + chip.left - viewport.left - (viewport.width - chip.width) / 2;
      container.scrollTo({ left: Math.max(0, targetLeft), behavior: 'instant' });
    };
    center();
    // One post-layout pass handles reparenting/initial font metrics on WebKit.
    const frame = requestAnimationFrame(center);
    return () => cancelAnimationFrame(frame);
  }, [selectedDate, tripDaysSignature]);

  // Ascolta eventi globali di mutazione dati (roadbook_data_mutated) e aggiornamento attività
  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshNote = false;
    const flush = () => {
      refreshTimer = undefined;
      // A stream of sync notifications must not cancel every in-flight read.
      // The current local snapshot can paint; one fresh read follows it.
      if (timelineBusyRef.current !== null) {
        refreshTimer = setTimeout(flush, 80);
        return;
      }
      invalidateSchedule();
      void fetchTimeline();
      if (refreshNote) void fetchDailyCopilotNote(selectedDateRef.current);
      refreshNote = false;
      void loadData(false);
    };
    const queueRefresh = (withNote = false) => {
      refreshNote ||= withNote;
      invalidateSchedule();
      // Fixed coalescing deadline: frequent events can't perpetually postpone a read.
      if (refreshTimer === undefined) refreshTimer = setTimeout(flush, 80);
    };
    const handleDataMutated = (e: Event) => {
      const detail = (e as CustomEvent<{ entityType?: string; data?: { id?: string } }>).detail;
      const type = detail?.entityType;
      if (type === 'note') {
        void fetchDailyCopilotNote(selectedDateRef.current);
        return;
      }
      // Changes to unrelated expenses, documents, bag lists and mission settings
      // don't change itinerary cards. Routes and cover are refreshed separately.
      if (type === 'spese' || type === 'documenti' || type === 'bagagli' || type === 'valigie') return;
      if (type === 'settings' && detail?.data?.id && !detail.data.id.startsWith('tombstone_')) {
        if (/^(hero_|trip_header_image)/.test(detail.data.id)) void loadData(false);
        return;
      }
      queueRefresh(!type || type === 'all');
    };
    const handleActivityUpdated = () => queueRefresh();
    const handleCloudSynced = (event: Event) => {
      const details = (event as CustomEvent<{ pulledCount?: number; deletedCount?: number }>).detail;
      // A confirmed upload-only sync did not change itinerary records locally.
      // Live-listener events without counts still force a safe reread.
      if (details?.pulledCount === 0 && details.deletedCount === 0) return;
      queueRefresh(true);
    };

    window.addEventListener('roadbook_data_mutated', handleDataMutated);
    window.addEventListener('activity_updated', handleActivityUpdated);
    window.addEventListener('roadbook_cloud_synced', handleCloudSynced);
    return () => {
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      window.removeEventListener('roadbook_data_mutated', handleDataMutated);
      window.removeEventListener('activity_updated', handleActivityUpdated);
      window.removeEventListener('roadbook_cloud_synced', handleCloudSynced);
    };
  }, [fetchTimeline, fetchDailyCopilotNote, loadData, invalidateSchedule]);

  const handleDuplicateItem = (item: TimelineItem) => {
    setDetailItem(null);
    try {
      // Any copy of a legacy photo stop should be a real new Tappa, not a new legacy Activity.
      const source = item.type === 'attivita' && isPhotoSpotActivity(item.originalData as Attivita)
        ? { ...item, type: 'tappa' as const, categoryOrType: 'Spot fotografico', originalData: legacyPhotoSpotToTappa(item.originalData as Attivita) }
        : item;
      const prepared = prepareDuplicateItem(source);
      if (prepared.type === 'tappa') {
        setEditingTappaItem(prepared.data as Tappa);
      } else if (prepared.type === 'attivita') {
        setEditingActivityItem(prepared.data as Attivita);
      } else if (prepared.type === 'alloggio') {
        setEditingAlloggioItem(prepared.data as Alloggio);
      } else if (prepared.type === 'trasporto') {
        setEditingTransportItem(prepared.data as Trasporto);
      } else if (prepared.type === 'ristorante') {
        setEditingRistoranteItem(prepared.data as Ristorante);
      } else if (prepared.type === 'shopping') {
        setEditingShoppingItem(prepared.data as Shopping);
      }
    } catch (e) {
      console.error('Errore duplicazione item:', e);
    }
  };

  const handleOpenEditFromDetail = (item: TimelineItem) => {
    setDetailItem(null);
    if (item.type === 'attivita') {
      setEditingActivityItem(item.originalData as Attivita);
    } else if (item.type === 'trasporto') {
      setEditingTransportItem(item.originalData as Trasporto);
    } else if (item.type === 'tappa') {
      setEditingTappaItem(item.originalData as Tappa);
    } else if (item.type === 'alloggio') {
      setEditingAlloggioItem(item.originalData as Alloggio);
    } else if (item.type === 'ristorante') {
      setEditingRistoranteItem(item.originalData as Ristorante);
    } else if (item.type === 'shopping') {
      setEditingShoppingItem(item.originalData as Shopping);
    }
  };

  const handleDeleteActivityFromForm = async () => {
    if (!editingActivityItem) return;
    await storageService.deleteActivity(editingActivityItem.id);
    setEditingActivityItem(null);
    await loadData();
    await fetchTimeline();
  };

  const handleSaveActivity = async (data: Omit<Attivita, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const activityToSave: Attivita = {
      ...data,
      id: data.id || editingActivityItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'act_' + Date.now()),
      createdAt: editingActivityItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveActivity(activityToSave, Boolean(data.id));
    if (afterSave && !await afterSave()) return;
    setEditingActivityItem(null);
    setCreatingCategory(null);
    setInsertDraftTime('');

    // Se l'attività è stata spostata su un altro giorno (es. dal 29 al 28), imposta automaticamente selectedDate sul nuovo giorno
    const matchedDay = daysData.find(d => d.id === activityToSave.dayId);
    const targetDate = activityToSave.date || matchedDay?.date || (activityToSave.dayId.startsWith('day_') ? activityToSave.dayId.replace('day_', '') : null);

    if (targetDate && targetDate !== selectedDate) {
      setSelectedDate(targetDate);
    }

    // Invia evento custom per notificare il sistema
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('activity_updated', {
        detail: { activity: activityToSave, date: targetDate, dayId: activityToSave.dayId }
      }));
    }

    await loadData();
    await fetchTimeline();
  };

  const handleSaveTransport = async (data: Omit<Trasporto, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const transportToSave: Trasporto = {
      ...data,
      id: data.id || editingTransportItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'trans_' + Date.now()),
      createdAt: editingTransportItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveTransport(transportToSave);
    if (afterSave && !await afterSave()) return;
    setEditingTransportItem(null);
    setCreatingCategory(null);
    setInsertDraftTime('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'save_transport', item: transportToSave }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Trasporto aggiornato con successo ✓');
  };

  const handleDeleteTransportFromForm = async () => {
    if (!editingTransportItem) return;
    await storageService.deleteTransport(editingTransportItem.id);
    setEditingTransportItem(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'delete_transport' }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Trasporto eliminato ✓');
  };

  const handleDeleteTappaFromForm = async () => {
    if (!editingTappaItem) return;
    await storageService.deleteTappa(editingTappaItem.id);
    setEditingTappaItem(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'delete_tappa' }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Tappa eliminata ✓');
  };

  const handleSaveTappa = async (data: Omit<Tappa, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const cleanDate = data.data ? data.data.trim().split('T')[0] : '';
    const tappaId = data.id || editingTappaItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'tappa_' + Date.now());
    const tappaToSave: Tappa = {
      ...data,
      data: cleanDate || data.data,
      id: tappaId,
      createdAt: editingTappaItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveTappa(tappaToSave);
    if (afterSave && !await afterSave()) return;
    setEditingTappaItem(null);
    setCreatingCategory(null);
    setInsertDraftTime('');

    // Se la tappa è stata spostata su un'altra data, allinea la vista
    if (cleanDate && cleanDate !== selectedDate) {
      setSelectedDate(cleanDate);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'save_tappa', item: tappaToSave }
      }));
      window.dispatchEvent(new CustomEvent('tappa_updated', {
        detail: { tappa: tappaToSave, date: cleanDate }
      }));
    }

    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Tappa aggiornata con successo ✓');
  };

  const handleSaveAlloggio = async (data: Omit<Alloggio, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const alloggioToSave: Alloggio = {
      ...data,
      id: data.id || editingAlloggioItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'acc_' + Date.now()),
      createdAt: editingAlloggioItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveAccommodation(alloggioToSave, Boolean(data.id));
    if (afterSave && !await afterSave()) return;
    setEditingAlloggioItem(null);
    setCreatingCategory(null);
    setInsertDraftTime('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'save_alloggio', item: alloggioToSave }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Alloggio aggiornato con successo ✓');
  };

  const handleDeleteAlloggioFromForm = async () => {
    if (!editingAlloggioItem) return;
    await storageService.deleteAccommodation(editingAlloggioItem.id);
    setEditingAlloggioItem(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'delete_alloggio' }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Alloggio eliminato ✓');
  };

  const handleSaveRistorante = async (data: Omit<Ristorante, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const ristoranteToSave: Ristorante = {
      ...data,
      id: data.id || editingRistoranteItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'rist_' + Date.now()),
      createdAt: editingRistoranteItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveRistorante(ristoranteToSave);
    if (afterSave && !await afterSave()) return;
    setEditingRistoranteItem(null);
    setCreatingCategory(null);
    setInsertDraftTime('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'save_ristorante', item: ristoranteToSave }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Ristorante aggiornato con successo ✓');
  };

  const handleSaveShopping = async (data: Omit<Shopping, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const shoppingToSave: Shopping = {
      ...data,
      id: data.id || editingShoppingItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'shopping_' + Date.now()),
      createdAt: editingShoppingItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveShopping(shoppingToSave, Boolean(editingShoppingItem));
    if (afterSave && !await afterSave()) return;
    setEditingShoppingItem(null);
    setCreatingCategory(null);
    setInsertDraftTime('');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'save_shopping', item: shoppingToSave }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Shopping aggiornato con successo ✓');
  };

  const handleDeleteRistoranteFromForm = async () => {
    if (!editingRistoranteItem) return;
    await storageService.deleteRistorante(editingRistoranteItem.id);
    setEditingRistoranteItem(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'delete_ristorante' }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Ristorante eliminato ✓');
  };

  const handleDeleteShoppingFromForm = async () => {
    if (!editingShoppingItem?.id) return;
    await storageService.deleteShopping(editingShoppingItem.id);
    setEditingShoppingItem(null);
    setCreatingCategory(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
        detail: { action: 'delete_shopping' }
      }));
    }
    await loadData(false);
    await fetchTimeline();
    showFeedbackBanner('Shopping eliminato ✓');
  };



  // Informazioni del giorno selezionato
  const currentDayMeta = tripDays.find((d) => d.dateStr === selectedDate);
  const currentDayData = daysData.find((d) => d.date === selectedDate);

  // Alloggio per la data selezionata (dove dormirai stasera)
  const tonightsAccommodation = accommodations.find((acc) => {
    if (acc.checkIn <= selectedDate && acc.checkOut > selectedDate) return true;
    if (acc.checkIn === selectedDate) return true;
    return false;
  });

  // Giorno successivo (Cosa farai domani)
  const currentIndex = tripDays.findIndex((d) => d.dateStr === selectedDate);
  const nextDayMeta = currentIndex >= 0 && currentIndex < tripDays.length - 1 ? tripDays[currentIndex + 1] : null;
  const nextDayData = nextDayMeta ? daysData.find((d) => d.date === nextDayMeta.dateStr) : null;
  const nextDayAccommodation = nextDayMeta
    ? accommodations.find((acc) => acc.checkIn <= nextDayMeta.dateStr && acc.checkOut > nextDayMeta.dateStr)
    : null;

  const formatDateHuman = (dateStr: string) => {
    return formatDateIT(dateStr);
  };

  // --- Hero customization handlers ---
  const handleOpenHeroEdit = () => {
    setHeroEditTitle(savedCoverTitle || dynamicCountries);
    setHeroDraftPosition(heroPosition);
    setHeroSaveError('');
    const banner = heroBannerRef.current?.getBoundingClientRect();
    if (banner && banner.height > 0) setHeroPreviewRatio(banner.width / banner.height);
    setIsHeroEditOpen(true);
  };

  const handleSaveHeroTitle = async () => {
    if (!canEdit || heroSaving || storageService.getCurrentTripId() !== tripId) return;
    if (heroImageKey && heroDraftPosition !== heroPosition) {
      setHeroSaving(true);
      setHeroSaveError('');
      try {
        const crop = { imageKey: heroImageKey, position: heroDraftPosition };
        await storageService.saveSetting(HERO_CROP_SETTING, crop);
        setSavedHeroCrop(crop);
      } catch {
        setHeroSaveError('Non sono riuscito a salvare l’inquadratura. Riprova.');
        return;
      } finally {
        setHeroSaving(false);
      }
    }
    const title = heroTitleMode === 'auto'
      ? tripDays.map(d => {
          const dd = daysData.find(x => x.date === d.dateStr);
          return dd?.location || dd?.title || '';
        }).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4).join(', ')
      : heroEditTitle;
    setDynamicCountries(title || heroEditTitle);
    setSavedCoverTitle(heroTitleMode === 'custom' ? title || heroEditTitle : null);
    localStorage.setItem('hero_custom_title', title || heroEditTitle);
    localStorage.setItem('hero_title_mode', heroTitleMode);
    setIsHeroEditOpen(false);
  };

  const handleHeroBgUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const MAX_SIZE = 800; // max dimension

        if (width > height && width > MAX_SIZE) {
          height *= MAX_SIZE / width;
          width = MAX_SIZE;
        } else if (height > MAX_SIZE) {
          width *= MAX_SIZE / height;
          height = MAX_SIZE;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          // Compress as JPEG
          const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
          setHeroBgImage(dataUrl);
          setHeroDraftPosition(50);
          if (typeof localStorage !== 'undefined') {
            if (isMasterTrip) {
              localStorage.setItem('trip_header_image', dataUrl);
              localStorage.setItem('hero_bg_image', dataUrl);
            } else {
              localStorage.setItem(`hero_bg_image_${tripId}`, dataUrl);
            }
          }
          storageService.saveSetting('trip_header_image', dataUrl);
          storageService.saveSetting('hero_bg_image', dataUrl);
        }
      };
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveHeroBg = () => {
    setHeroBgImage(null);
    setHeroDraftPosition(50);
    if (typeof localStorage !== 'undefined') {
      if (isMasterTrip) {
        localStorage.removeItem('trip_header_image');
        localStorage.removeItem('hero_bg_image');
      } else {
        localStorage.removeItem(`hero_bg_image_${tripId}`);
      }
    }
    storageService.saveSetting('trip_header_image', null);
    storageService.saveSetting('hero_bg_image', null);
  };

  const dayLocationsByDate = useMemo(
    () => buildDayLocationsMap(daysData as unknown as Array<Record<string, unknown>>),
    [daysData]
  );

  // ─── LIVELLO 1: Calcolo deterministico evento focale della giornata (FASE 1) ───
  const focalResult = useMemo(() => {
    return computeDayFocalEvent(timeline, selectedDate, new Date(nowTickMs));
  }, [timeline, selectedDate, nowTickMs]);

  const activeTimelineFocus = useMemo(() => {
    return resolveTripActiveCard(timeline, selectedDate, {
      now: new Date(nowTickMs),
      tripStartDate: tripDateBounds.startDate,
      tripEndDate: tripDateBounds.endDate,
      dayLocation: currentDayData?.location,
      dayLocationsByDate,
    });
  }, [timeline, selectedDate, nowTickMs, tripDateBounds.startDate, tripDateBounds.endDate, currentDayData?.location, dayLocationsByDate]);

  const nextEventItem = focalResult.focalItem;
  // The actual card stays in chronological order with its edit and directions actions.
  const focalInTimeline = !!nextEventItem && timeline.some(item =>
    item.id === nextEventItem.id && item.type !== 'alloggio' &&
    item.displayMode !== 'state' && !item.id.endsWith('_state')
  );

  
  
  const deadlineSummary = useMemo(() => {
    const active = deadlines.filter(item => getEffectiveDeadlineStatus(item) !== 'completata');
    const reminders = active.filter(item => isDeadlineReminderActive(item));
    return { active: active.length, reminders: reminders.length, next: active[0] || null };
  }, [deadlines]);

  const daySwipeStartRef = useRef<{ x: number; y: number; axis: 'x' | 'y' | null } | null>(null);
  const suppressNextSwipeClickUntilRef = useRef<number>(0);

  const isDayEditorOpen = Boolean(
    isHeroEditOpen ||
    copilotPopoverActivity ||
    isDailyCopilotOpen ||
    isQuickExpenseOpen ||
    detailItem ||
    editingActivityItem ||
    editingTransportItem ||
    editingTappaItem ||
    editingAlloggioItem ||
    editingRistoranteItem ||
    editingShoppingItem ||
    isCategoryPickerOpen ||
    creatingCategory ||
    insertMenuAfterId ||
    activeCollision
  );
  const hasOpenDayOverlay = () => isDayEditorOpen ||
    (typeof document !== 'undefined' && Boolean(document.querySelector('[role="dialog"][aria-modal="true"], .modal-backdrop-layer')));

  useEffect(() => {
    // Keep the clock alive even before departure or on a different day:
    // otherwise crossing midnight can permanently stop active-card updates.
    const syncClock = () => {
      if (document.visibilityState === 'hidden') return;
      setNowTickMs(Date.now());
    };
    syncClock();
    const interval = window.setInterval(syncClock, 60_000);
    document.addEventListener('visibilitychange', syncClock);
    window.addEventListener('pageshow', syncClock);
    window.addEventListener('focus', syncClock);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', syncClock);
      window.removeEventListener('pageshow', syncClock);
      window.removeEventListener('focus', syncClock);
    };
  }, []);

  useEffect(() => {
    const localDate = activeTimelineFocus.localTodayStr;
    const previousLocalDate = lastTimelineLocalDateRef.current;
    if (previousLocalDate === localDate) return;
    const nextDate = resolveFollowingTimelineDate(
      selectedDate,
      previousLocalDate,
      localDate,
      tripDateBounds.startDate,
      tripDateBounds.endDate,
      hasUserSelectedDateRef.current
    );
    // Never move a form/modal out from under the user. Retry at the next tick.
    if (nextDate && hasOpenDayOverlay()) return;
    lastTimelineLocalDateRef.current = localDate;
    if (nextDate) setSelectedDate(nextDate);
  }, [activeTimelineFocus.localTodayStr, nowTickMs, selectedDate, tripDateBounds.startDate, tripDateBounds.endDate]);

  const overlayIsOpen = isDayEditorOpen;
  const entryOverlayRef = useRef(overlayIsOpen);
  entryOverlayRef.current = overlayIsOpen;

  useEffect(() => {
    let wentToBackground = document.visibilityState === 'hidden';
    let lastResumeAt: number | null = null;
    const cancelOnManualScroll = () => { entryScrollCancelledRef.current = true; };
    const cancelOnScrollKey = (event: KeyboardEvent) => {
      if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) cancelOnManualScroll();
    };
    const resumeEntry = () => {
      const now = new Date();
      const today = getLocalIsoDate(now);
      if ((lastResumeAt !== null && now.getTime() - lastResumeAt < 100) || entryOverlayRef.current
          || document.querySelector('[role="dialog"][aria-modal="true"], .modal-backdrop-layer')
          || today < tripDateBounds.startDate || today > tripDateBounds.endDate) return;
      lastResumeAt = now.getTime();
      hasUserSelectedDateRef.current = false;
      hasAutoFocusedOnOpenRef.current = false;
      entryScrollCancelledRef.current = false;
      setSelectedDate(today);
      setNowTickMs(now.getTime());
      setEntryRevision(revision => revision + 1);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') wentToBackground = true;
      else if (wentToBackground) {
        wentToBackground = false;
        resumeEntry();
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        wentToBackground = false;
        resumeEntry();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('wheel', cancelOnManualScroll, { passive: true });
    window.addEventListener('touchmove', cancelOnManualScroll, { passive: true });
    window.addEventListener('keydown', cancelOnScrollKey);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('wheel', cancelOnManualScroll);
      window.removeEventListener('touchmove', cancelOnManualScroll);
      window.removeEventListener('keydown', cancelOnScrollKey);
    };
  }, [tripDateBounds.startDate, tripDateBounds.endDate]);

  // One reveal per entry into Viaggio. Use the same fallback already labelled
  // “Prossima tappa”, even outside the one-hour active-card highlight window.
  const entryTargetId = activeTimelineFocus.isDuringTrip && activeTimelineFocus.isCurrentDay
    ? activeTimelineFocus.scrollItemId ?? (focalInTimeline && !focalResult.allCompleted ? nextEventItem?.id : null)
    : null;
  useEffect(() => {
    if (!entryTargetId || timelineLoadedDate !== selectedDate || overlayIsOpen ||
        hasAutoFocusedOnOpenRef.current || hasUserSelectedDateRef.current || entryScrollCancelledRef.current) return;

    let secondFrame = 0;
    const frame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        if (document.visibilityState === 'hidden' || hasAutoFocusedOnOpenRef.current ||
            hasUserSelectedDateRef.current || entryScrollCancelledRef.current || entryOverlayRef.current ||
            document.querySelector('[role="dialog"][aria-modal="true"], .modal-backdrop-layer')) return;
        const target = timelineItemRefs.current[entryTargetId];
        if (!target?.isConnected || !target.getClientRects().length) return;
        hasAutoFocusedOnOpenRef.current = true;
        revealTimelineCard(target, 'instant');
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
    };
  }, [entryRevision, entryTargetId, selectedDate, timelineLoadedDate, overlayIsOpen, revealTimelineCard]);

  const handleDaySwipeStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1 || hasOpenDayOverlay()) {
      daySwipeStartRef.current = null;
      return;
    }
    const touch = event.touches[0];
    const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : undefined;
    if (blocksDayNavigationSwipe(event.target, touch.clientX, viewportWidth)) {
      daySwipeStartRef.current = null;
      return;
    }
    daySwipeStartRef.current = { x: touch.clientX, y: touch.clientY, axis: null };
  };

  const handleDaySwipeMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = daySwipeStartRef.current;
    if (!start || event.touches.length !== 1) {
      daySwipeStartRef.current = null;
      return;
    }
    if (start.axis === 'x') return;
    const touch = event.touches[0];
    const dx = Math.abs(touch.clientX - start.x);
    const dy = Math.abs(touch.clientY - start.y);
    if (dx < 10 && dy < 10) return;
    if (dy >= dx) {
      // Abbandona il tracciamento quando l'utente scorre in verticale
      daySwipeStartRef.current = null;
      return;
    }
    start.axis = 'x';
  };

  const handleDaySwipeEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = daySwipeStartRef.current;
    daySwipeStartRef.current = null;
    if (!start || event.changedTouches.length !== 1 || hasOpenDayOverlay()) return;

    const touch = event.changedTouches[0];
    const direction = resolveHorizontalSwipeDirection(start, touch.clientX, touch.clientY);
    if (!direction) return;

    // Assorbe un eventuale click residuo su card dopo uno swipe orizzontale riuscito
    suppressNextSwipeClickUntilRef.current = Date.now() + 400;

    if (direction === 'right') {
      if (currentIndex > 0) {
        selectDateManually(tripDays[currentIndex - 1].dateStr);
      }
      return;
    }
    if (currentIndex >= 0 && currentIndex < tripDays.length - 1) {
      selectDateManually(tripDays[currentIndex + 1].dateStr);
    }
  };

  const renderDayDatePicker = (attached: boolean) => (
    <label
      title="Scegli data dal calendario"
      className={`relative min-h-11 w-11 shrink-0 grid place-items-center cursor-pointer overflow-hidden focus-within:ring-2 focus-within:ring-inset focus-within:ring-[#FF6B5F] ${
        attached
          ? 'rounded-r-2xl before:absolute before:left-0 before:top-2 before:bottom-2 before:w-px before:bg-white/20 dark:before:bg-slate-200'
          : 'rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
      }`}
    >
      <input
        type="date"
        value={selectedDate}
        min={tripDays[0]?.dateStr}
        max={tripDays[tripDays.length - 1]?.dateStr}
        onChange={(e) => {
          if (e.target.value) selectDateManually(e.target.value);
        }}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
        aria-label="Scegli data dal calendario"
      />
      <CalendarDays className="h-5 w-5 shrink-0 pointer-events-none" aria-hidden="true" />
    </label>
  );

  return (
    <div
      ref={oggiRootRef}
      className="oggi-view space-y-2 pt-1 pb-6 sm:space-y-3 sm:pb-8"
      onTouchStart={handleDaySwipeStart}
      onTouchMove={handleDaySwipeMove}
      onTouchEnd={handleDaySwipeEnd}
      onTouchCancel={() => { daySwipeStartRef.current = null; }}
      onClickCapture={(e) => {
        if (Date.now() < suppressNextSwipeClickUntilRef.current) {
          suppressNextSwipeClickUntilRef.current = 0;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {/* Banner di Onboarding Notifiche al primo accesso */}
      <PushOnboardingBanner />

      {/* Avviso Persistente Scadenze Urgenti In-App: attivo solo in caso di promemoria attivo per non appesantire l'altezza su mobile */}
      {deadlineSummary.reminders > 0 && deadlineSummary.next && (
        <div className="mx-auto max-w-full rounded-xl border border-amber-300 dark:border-amber-700/80 bg-amber-50/95 dark:bg-amber-950/40 px-3 py-2 text-slate-900 dark:text-slate-100 animate-fade-in flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-base shrink-0" aria-hidden="true">⏰</span>
            <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
              <span className="font-extrabold uppercase text-[10px] tracking-wider text-amber-800 dark:text-amber-300 mr-1.5">
                Promemoria
              </span>
              {deadlineSummary.next.title}
              {deadlineSummary.next.dueDate ? ` · Entro ${deadlineSummary.next.dueTime ? `${deadlineSummary.next.dueTime} del ` : ''}${deadlineSummary.next.dueDate}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab?.('altro', undefined, 'scadenze')}
            className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-[11px] shadow-2xs transition-colors cursor-pointer"
          >
            Gestisci ➔
          </button>
        </div>
      )}
      {/* Toast Feedback Operazioni */}
      {feedbackBanner && (
        <div className="fixed app-fixed-top-toast left-1/2 -translate-x-1/2 z-50 animate-bounce-subtle pointer-events-none">
          <div className="px-4 py-2.5 rounded-2xl bg-emerald-600 text-white font-extrabold text-xs shadow-xl shadow-emerald-600/30 flex items-center gap-2 border border-emerald-400/40">
            <span>✓</span>
            <span>{feedbackBanner}</span>
          </div>
        </div>
      )}

      {/* ─── LIVELLO 1: MASTHEAD EDITORIALE CARTOGRAFICO & FOCUS IMMEDIATO ─── */}
      <div className="hidden lg:flex items-center justify-between gap-4 rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white/95 dark:bg-[#172033]/95 px-4 py-2 xl:py-2.5 shadow-sm backdrop-blur">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-wider text-[#FF6B5F]">
            <span>{currentDayMeta?.dayNum ? `Giorno ${currentDayMeta.dayNum}` : 'Pre-viaggio'}</span>
            <span aria-hidden="true">•</span>
            <span>{formatDateHuman(selectedDate)}</span>
          </div>
          {currentDayData?.location && (
            <p className="truncate text-sm font-bold text-slate-800 dark:text-slate-100">
              {currentDayData.location}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2" aria-label="Cambia giorno">
          <button
            type="button"
            disabled={currentIndex <= 0}
            onClick={() => currentIndex > 0 && selectDateManually(tripDays[currentIndex - 1].dateStr)}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 transition hover:border-[#FF6B5F] hover:text-[#FF6B5F] disabled:cursor-not-allowed disabled:opacity-35"
            aria-label="Giorno precedente"
          >
            ← Prima
          </button>
          <button
            type="button"
            disabled={currentIndex < 0 || currentIndex >= tripDays.length - 1}
            onClick={() => currentIndex >= 0 && currentIndex < tripDays.length - 1 && selectDateManually(tripDays[currentIndex + 1].dateStr)}
            className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 transition hover:border-[#FF6B5F] hover:text-[#FF6B5F] disabled:cursor-not-allowed disabled:opacity-35"
            aria-label="Giorno successivo"
          >
            Dopo →
          </button>
        </div>
      </div>

      <div className="oggi-day-strip-intro space-y-1.5 sm:space-y-2">
        {/* Masthead Editoriale / Taccuino di Bordo Compatto */}
        <div
          ref={heroBannerRef}
          data-testid="viaggio-cover"
          className={`relative overflow-hidden rounded-2xl border transition-colors ${
            heroBgImage
              ? 'text-white border-white/10 shadow-md'
              : 'bg-white dark:bg-[#172033] border-slate-200/90 dark:border-slate-800 text-[#172033] dark:text-white shadow-xs'
          }`}
          style={heroBgImage
            ? { backgroundImage: `url(${heroBgImage})`, backgroundSize: 'cover', backgroundPosition: `50% ${heroPosition}%` }
            : {}}
        >
          {heroBgImage && (
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/55 to-black/35" />
          )}

          <div className="relative z-10 px-3 py-1 sm:px-4 sm:py-2">
            {/* Date, status and reminders share one row. */}
            <div className="flex min-h-6 items-center gap-1.5">
              <div className="flex flex-1 items-center gap-1 min-w-0">
                <span className={`min-w-0 truncate text-[11px] font-bold tracking-tight sm:tracking-wide ${heroBgImage ? 'text-white/85' : 'text-slate-500 dark:text-slate-400'}`}>
                  {currentDayMeta && currentDayMeta.dayNum > 0
                    ? `Giorno ${currentDayMeta.dayNum}/${tripDays.length} · ${formatDateHuman(selectedDate)}`
                    : `PRE-VIAGGIO • ${formatDateHuman(selectedDate).toUpperCase()}`}
                </span>

                {!isOnline && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    OFFLINE
                  </span>
                )}
              </div>

              {/* Indicatore Stato o Countdown */}
              <div className="shrink-0">
                {(() => {
                  const todayStr = getLocalIsoDate();
                  const startDateStr = tripConfig?.startDate || tripDays[0]?.dateStr || '2026-11-28';
                  const isFuture = todayStr < startDateStr;
                  const isToday = selectedDate === todayStr;

                  if (isToday) {
                    return (
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${heroBgImage ? 'bg-black/35 text-white' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'} border border-emerald-500/30`}>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        OGGI IN CORSO
                      </span>
                    );
                  }
                  if (isFuture) {
                    return (
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold ${
                        heroBgImage ? 'bg-white/20 text-white' : 'bg-[#FFF0ED] text-[#FF6B5F] dark:bg-rose-950/40 dark:text-rose-300 border border-[#FF6B5F]/20'
                      }`}>
                        {calculateCountdown()}
                      </span>
                    );
                  }
                  return null;
                })()}
              </div>

            </div>

            <div className="flex min-h-10 items-center justify-between gap-1.5 sm:gap-2">
              <div className="min-w-0 flex-1">
                <h1 title={currentDayData?.title || savedCoverTitle || dynamicCountries || 'Diario di Bordo'} className={`truncate text-xl sm:text-2xl font-black font-brand-title tracking-tight leading-[1.1] ${
                  heroBgImage ? 'text-white' : 'text-[#172033] dark:text-white'
                }`}>
                  {currentDayData?.title || savedCoverTitle || dynamicCountries || 'Diario di Bordo'}
                </h1>
                
                {currentDayData?.location && (
                  <p title={currentDayData.location} className={`text-[13px] font-semibold flex items-center gap-1 mt-0.5 leading-tight ${
                    heroBgImage ? 'text-rose-200' : 'text-slate-600 dark:text-slate-300'
                  }`}>
                    <MapPin className="h-4 w-4 shrink-0 text-[#FF6B5F]" aria-hidden="true" />
                    <span className="min-w-0 truncate">{currentDayData.location}</span>
                  </p>
                )}
              </div>

              {/* Scorciatoia "Torna a Oggi" se l'utente sta consultando un'altra data */}
              {selectedDate !== getLocalIsoDate() && (
                <button
                  type="button"
                  onClick={() => selectDateManually(getLocalIsoDate())}
                  aria-label="Torna a Oggi"
                  className="inline-flex min-h-11 shrink-0 items-center px-2 rounded-full text-xs font-bold bg-[#FFF0ED] text-[#FF6B5F] dark:bg-rose-950/40 dark:text-rose-300 border border-[#FF6B5F]/30 hover:bg-[#FFE2DE] transition-colors cursor-pointer"
                >
                  Oggi ➔
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  onClick={handleOpenHeroEdit}
                  aria-label="Personalizza copertina o titolo"
                  title="Personalizza copertina o titolo"
                  className={`inline-grid min-h-11 min-w-11 shrink-0 place-items-center rounded-xl text-sm transition-colors cursor-pointer ${heroBgImage
                    ? 'bg-white/15 text-white hover:bg-white/30'
                    : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'}`}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>



      </div>

      {/* A single calendar lives here until it reaches the top toolbar. */}
      <div ref={dayStripAnchorRef} className="oggi-day-strip-anchor" />
      {createPortal(<section ref={dayStripRef} id="oggi-calendario" aria-label="Giorni del viaggio" className="oggi-sticky-day-strip">
          <div
            ref={calendarContainerRef}
            className="relative flex gap-2 overflow-x-auto no-scrollbar py-1 px-0.5 snap-x"
          >
            {tripDays.map((item) => {
              const isSelected = item.dateStr === selectedDate;
              return (
                <div
                  key={item.dateStr}
                  ref={isSelected ? selectedDayBtnRef : undefined}
                  className={`snap-start shrink-0 flex min-h-11 items-stretch rounded-2xl transition-colors duration-200 ${
                    isSelected
                      ? 'bg-[#172033] text-white dark:bg-white dark:text-[#172033] font-bold shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50/80 dark:hover:bg-slate-800/80'
                  }`}
                  data-selected-day-chip={isSelected || undefined}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (isSelected && item.dateStr === getLocalIsoDate() && entryTargetId) scrollToTimelineCard(entryTargetId);
                      else selectDateManually(item.dateStr);
                    }}
                    title={isSelected && item.dateStr === getLocalIsoDate() && entryTargetId ? 'Vai all’impegno di oggi' : undefined}
                    aria-current={isSelected ? 'date' : undefined}
                    className="shrink-0 flex flex-col items-center justify-center w-14 min-h-[42px] py-1 rounded-2xl cursor-pointer"
                  >
                    <span className={`text-[11px] uppercase tracking-tight ${isSelected ? 'text-slate-300 dark:text-slate-600' : 'text-slate-600 dark:text-slate-400'}`}>
                      {item.dayNameShort}
                    </span>
                    <span className="text-base font-extrabold my-0.5 leading-none">
                      {item.dayOfMonth} <span className="text-[10px] font-medium">{item.monthShort}</span>
                    </span>
                  </button>
                  {isSelected && renderDayDatePicker(true)}
                </div>
              );
            })}
            {!tripDays.some(item => item.dateStr === selectedDate) && renderDayDatePicker(false)}
          </div>
      </section>, dayStripHost)}

      {/* HERO EDIT MODAL */}
      {isHeroEditOpen && createPortal(
        <div
          className="modal-backdrop-layer"
          onClick={() => setIsHeroEditOpen(false)}
        >
          <div
            ref={heroModalRef}
            role="dialog"
            aria-modal="true"
            aria-label="Personalizza header"
            tabIndex={-1}
            className="modal-sheet-container rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
            onClick={e => e.stopPropagation()}
          >
            {/* Handle */}
            <div className="w-full flex justify-center pt-2.5 pb-1 sm:hidden shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 sticky top-0 z-20 shrink-0">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">✏️ Personalizza Header</h2>
              <button type="button" onClick={() => setIsHeroEditOpen(false)} className="w-9 h-9 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            {/* Body */}
            <div className="modal-sheet-body space-y-5">
              {/* Titolo Destinazioni */}
              <div className="space-y-3">
                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider block">Destinazioni / Titolo</label>
                <div className="flex gap-2 mb-2">
                  <button
                    type="button"
                    onClick={() => setHeroTitleMode('custom')}
                    className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      heroTitleMode === 'custom'
                        ? 'bg-[#172033] text-white border-[#172033]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >✍️ Manuale</button>
                  <button
                    type="button"
                    onClick={() => setHeroTitleMode('auto')}
                    className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      heroTitleMode === 'auto'
                        ? 'bg-[#172033] text-white border-[#172033]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >🔄 Da Tappe</button>
                </div>
                {heroTitleMode === 'custom' && (
                  <input
                    type="text"
                    value={heroEditTitle}
                    onChange={e => setHeroEditTitle(e.target.value)}
                    placeholder="Es. Italia, Francia"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-[#FF6B5F]"
                  />
                )}
                {heroTitleMode === 'auto' && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3 border border-slate-200 dark:border-slate-700">
                    Il titolo verrà generato automaticamente raccogliendo le <strong>location</strong> di tutte le Tappe del viaggio (senza duplicati).
                  </p>
                )}
              </div>

              {/* Sfondo */}
              <div className="space-y-3">
                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider block">Immagine di Sfondo</label>
                {heroBgImage ? (
                  <div className="space-y-2">
                    <div className="w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700"
                      style={{ aspectRatio: heroPreviewRatio }}>
                      <img src={heroBgImage} alt="Anteprima copertina" className="block h-full w-full object-cover"
                        style={{ objectPosition: `50% ${heroDraftPosition}%` }} />
                    </div>
                    <div className="rounded-xl bg-slate-50 px-3 py-1.5 dark:bg-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="viaggio-cover-position" className="text-xs font-bold">Inquadratura</label>
                        <button type="button" onClick={() => setHeroDraftPosition(50)} disabled={heroSaving}
                          className="min-h-8 px-1 text-xs font-bold underline">Centra</button>
                      </div>
                      <input id="viaggio-cover-position" type="range" min="0" max="100" step="1" value={heroDraftPosition}
                        disabled={heroSaving} aria-valuetext={heroDraftPosition === 50 ? 'Al centro' : `${heroDraftPosition}% dall’alto`}
                        onChange={event => setHeroDraftPosition(Number(event.currentTarget.value))}
                        className="block h-8 w-full accent-[#c54438]" />
                      <div className="flex justify-between pb-1 text-[11px] text-slate-600 dark:text-slate-300" aria-hidden="true">
                        <span>In alto</span><span>In basso</span>
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => heroBgInputRef.current?.click()}
                        className="flex-1 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
                      >🖼️ Cambia</button>
                      <button
                        type="button"
                        onClick={handleRemoveHeroBg}
                        className="flex-1 py-2 rounded-xl text-xs font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 hover:bg-rose-100 dark:hover:bg-rose-900/60 transition cursor-pointer"
                      >🗑️ Rimuovi</button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => heroBgInputRef.current?.click()}
                    className="w-full py-4 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs font-semibold hover:border-[#FF6B5F] hover:text-[#FF6B5F] transition cursor-pointer"
                  >
                    ➕ Carica un'immagine
                  </button>
                )}
                <input
                  ref={heroBgInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleHeroBgUpload}
                />
              </div>

              {heroSaveError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{heroSaveError}</p>}
              <button
                type="button"
                onClick={() => void handleSaveHeroTitle()}
                disabled={heroSaving}
                className="w-full py-3 rounded-2xl bg-[#FF6B5F] hover:bg-[#e05b50] text-white font-bold text-sm transition active:scale-95 cursor-pointer shadow-md shadow-[#FF6B5F]/20"
              >
                {heroSaving ? 'Salvataggio…' : 'Salva Modifiche'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 2.5 SEQUENZA DELLA GIORNATA E TAPPA FINALE NOTTURNA */}
      <section id="oggi-programma" aria-labelledby="oggi-program-heading" className="space-y-2">
        <div className="flex items-center justify-between gap-1 border-b border-slate-200 px-1 min-h-11 dark:border-slate-700" data-testid="day-program-heading">
          <h2 id="oggi-program-heading" className="min-w-0 text-sm leading-tight font-extrabold text-[#172033] dark:text-slate-100">
            {(() => {
              const todayStr = getLocalIsoDate();
              const startDateStr = tripDays[0]?.dateStr || '2026-11-29';
              if (todayStr < startDateStr) {
                return selectedDate === startDateStr ? 'Prima Tappa in Programma' : 'Itinerario Programmato';
              }
              return selectedDate === todayStr ? 'Programma di Oggi' : 'Itinerario del Giorno';
            })()}
          </h2>
          <div className="oggi-calendar-tools flex shrink-0 items-center gap-0.5 sm:gap-1" data-testid="viaggio-compact-tools">
              {/* One row of day tools, alongside the add control. */}
              {deadlineSummary.active > 0 && (
                <button type="button" onClick={() => onNavigateTab?.('altro', undefined, 'scadenze')}
                  className={`relative h-11 w-11 shrink-0 grid place-items-center rounded-full border transition-colors cursor-pointer ${deadlineSummary.reminders > 0 ? 'bg-rose-100 text-rose-700 border-rose-300 dark:bg-rose-950 dark:text-rose-200 dark:border-rose-800' : 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-800'}`}
                  aria-label={`Visualizza scadenze e promemoria: ${deadlineSummary.reminders > 0 ? `${deadlineSummary.reminders} da fare` : `${deadlineSummary.active} scadenze`}`}
                  title="Visualizza scadenze e promemoria">
                  <ListChecks className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-[#172033] px-1 text-[10px] font-bold leading-4 text-white dark:bg-white dark:text-[#172033]">{Math.min(deadlineSummary.reminders || deadlineSummary.active, 99)}{(deadlineSummary.reminders || deadlineSummary.active) > 99 ? '+' : ''}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsDailyCopilotOpen(true)}
                title={
                  hasDailyCopilotNote
                    ? `Note Copilota di giornata (${formatDateHuman(selectedDate)}) presenti`
                    : canEdit
                    ? `Aggiungi note copilota per ${formatDateHuman(selectedDate)}`
                    : `Nessuna nota copilota per ${formatDateHuman(selectedDate)}`
                }
                className={`relative h-11 w-11 flex items-center justify-center rounded-full transition-colors border cursor-pointer active:scale-95 ${
                  hasDailyCopilotNote
                    ? 'bg-purple-100 hover:bg-purple-200 dark:bg-purple-900/40 dark:hover:bg-purple-900/60 text-purple-700 dark:text-purple-300 border-purple-300 dark:border-purple-700'
                    : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
                aria-label="Note Copilota di giornata"
              >
                <NotebookPen className="h-5 w-5 shrink-0" aria-hidden="true" />
                {hasDailyCopilotNote && (
                  <span
                    data-testid="daily-copilot-active-dot"
                    className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-purple-500 rounded-full ring-2 ring-white dark:ring-slate-900"
                  />
                )}
              </button>

            {canEdit && <button type="button" onClick={() => setIsCategoryPickerOpen(true)}
              title="Aggiungi una tappa, attività, alloggio o trasporto a questa giornata"
              aria-label="Aggiungi alla giornata"
              className="relative h-11 w-11 shrink-0 grid place-items-center rounded-full border border-[#FF6B5F]/30 bg-[#FFF0ED] text-[#a4382e] dark:bg-[#FF6B5F]/15 dark:text-[#ff9a90] hover:bg-[#FFE2DE] dark:hover:bg-[#FF6B5F]/20 transition-colors cursor-pointer active:scale-95">
              <Plus className="h-5 w-5 shrink-0" aria-hidden="true" />
            </button>}
          </div>
        </div>

        {/* Card Link Google Maps Giornata - Travel Editorial (Auto & Piedi con Gestione Limite 10 Tappe) */}
        {dayMapsRoutes && <DayMapsCard
          key={`${tripId}:${selectedDate}`}
          date={selectedDate}
          routes={dayMapsRoutes}
          canEdit={canEdit}
          onSaveRoutes={async (newRoutes) => {
            await storageService.saveDayMapsRoutes(selectedDate, newRoutes);
            if (selectedDateRef.current !== selectedDate || storageService.getCurrentTripId() !== tripId) return;
            setDayMapsSnapshot({ tripId, date: selectedDate, routes: newRoutes });
          }}
        />}



        {/* Sequenza Unificata: timeline con sezioni chiare + alloggio fisso in fondo */}
        <div ref={dayMotionSurfaceRef} data-testid="day-motion-surface">
        {!loadedSchedule ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-3 text-xs text-slate-500 dark:text-slate-400">
            <p role="status">{hasDayError ? 'Programma momentaneamente non disponibile.' : 'Caricamento giornata…'}</p>
            {(slowDay || hasDayError) && <button type="button" className="mt-1 min-h-11 px-2 font-semibold text-slate-800 dark:text-white underline"
              onClick={() => { invalidateSchedule(); void fetchTimeline(); }}>Riprova</button>}
          </div>
        ) : (() => {
          const todayStr = getLocalIsoDate();
          // Prepara gli elementi di percorso sequenziali
          const dayItems: {
            id: string;
            type: 'trasporto' | 'tappa' | 'attivita' | 'ristorante' | 'alloggio' | 'shopping' | 'checkin_callout';
            time: string;
            title: string;
            location: string;
            departurePoint?: string;
            arrivalPoint?: string;
            coordinate?: import('../types').Coordinate;
            originalData?: any;
            copilota?: boolean;
            noteCopilota?: string;
            displayMode?: import('../types').TransportDisplayMode;
            stateLabel?: string;
            segmentContext?: import('../types').TransportSegmentContext;
            timeIsDefault?: boolean;
            timeStatus?: import('../types').TimeStatus;
            effectiveDate?: string;
            physicalLocation?: boolean;
            informational?: boolean;
          }[] = [];

          const sortedTimeline = [...timeline].sort(compareTimelineItems);

          // Se l'alloggio notturno ha un check-in orario che cade durante il giorno prima dell'ultimo evento,
          // generiamo un piccolo richiamo informativo cronologico 'checkin_callout'
          const checkInTime = tonightsAccommodation?.checkInTime;
          let addedCheckinCallout = false;

          sortedTimeline.forEach(item => {
            // Evitiamo che la card alloggio completa compaia nel mezzo della giornata
            if (item.type === 'alloggio') return;

            let departurePoint = item.location;
            let arrivalPoint = item.location;

            if (item.type === 'trasporto') {
              const tr = item.originalData as Trasporto;
              const isDropoffEvent = item.id.endsWith('_dropoff') || (tr && (tr.type === 'auto' || tr.type === 'camper') && tr.dropoffDate === selectedDate && tr.dropoffDate !== tr.date);
              const isPickupEvent = item.id.endsWith('_pickup') || (tr && (tr.type === 'auto' || tr.type === 'camper') && tr.date === selectedDate);

              if (item.segmentContext === 'arrival') {
                departurePoint = tr.arrivalLocation || item.location;
                arrivalPoint = tr.arrivalLocation || item.location;
              } else if (isDropoffEvent) {
                // Per un evento di riconsegna noleggio, il punto geografico è il deposito di riconsegna
                departurePoint = tr.dropoffLocation || tr.arrivalLocation || item.location;
                arrivalPoint = tr.dropoffLocation || tr.arrivalLocation || item.location;
              } else if (isPickupEvent) {
                // Per il ritiro noleggio, il punto geografico è il deposito di ritiro
                departurePoint = tr.departureLocation || item.location;
                arrivalPoint = tr.departureLocation || item.location;
              } else {
                departurePoint = tr.departureLocation || item.location;
                arrivalPoint = tr.dropoffLocation || tr.arrivalLocation || item.location;
              }
            }

            // Inserisci richiamo informativo se l'orario di check-in è precedente all'item corrente
            if (
              tonightsAccommodation &&
              checkInTime &&
              !addedCheckinCallout &&
              item.time &&
              item.time >= checkInTime
            ) {
              const accLoc = tonightsAccommodation.address || tonightsAccommodation.location || tonightsAccommodation.name;
              dayItems.push({
                id: `checkin_callout_${tonightsAccommodation.id}`,
                type: 'checkin_callout',
                time: checkInTime,
                title: `Check-in disponibile: ${tonightsAccommodation.name}`,
                location: accLoc,
                coordinate: tonightsAccommodation.coordinate,
                originalData: tonightsAccommodation,
                timeIsDefault: false,
                informational: true,
                physicalLocation: false
              });
              addedCheckinCallout = true;
            }

            dayItems.push({
              id: item.id,
              type: item.type,
              time: item.time,
              title: item.title,
              location: item.location,
              departurePoint,
              arrivalPoint,
              coordinate: item.coordinate || (departurePoint ? lookupKnownCoordinate(departurePoint) || undefined : undefined),
              originalData: item.originalData,
              copilota: item.copilota,
              noteCopilota: item.noteCopilota || (item.originalData as any)?.noteCopilota,
              displayMode: (item as any).displayMode,
              stateLabel: (item as any).stateLabel,
              segmentContext: (item as any).segmentContext,
              timeIsDefault: item.timeIsDefault,
              timeStatus: item.timeStatus,
              effectiveDate: item.effectiveDate,
              informational: item.informational,
              physicalLocation: item.physicalLocation
            });
          });

          if (tonightsAccommodation && checkInTime && !addedCheckinCallout) {
            const accLoc = tonightsAccommodation.address || tonightsAccommodation.location || tonightsAccommodation.name;
            dayItems.push({
              id: `checkin_callout_${tonightsAccommodation.id}`,
              type: 'checkin_callout',
              time: checkInTime,
              title: `Check-in disponibile: ${tonightsAccommodation.name}`,
              location: accLoc,
              coordinate: tonightsAccommodation.coordinate,
              originalData: tonightsAccommodation,
              timeIsDefault: false,
              informational: true,
              physicalLocation: false
            });
          }

          const activeRentalItems = dayItems.filter(item => item.id.endsWith('_state') || (item as any).displayMode === 'state');
          const rentalDue = (item: typeof activeRentalItems[number]) => {
            const tr = item.originalData as Trasporto;
            return tr?.dropoffDate === selectedDate || tr?.dropoffDate === getTomorrowDateStr(selectedDate);
          };
          const renderRentals = (rentalItems: typeof activeRentalItems) => (
            rentalItems.length > 0 && (
                <div className="space-y-2">
                  {rentalItems.map(item => {
                    const tr = item.originalData as Trasporto;
                    const isCar = tr?.type === 'auto';
                    const tomorrowDateStr = getTomorrowDateStr(selectedDate);
                    const isTomorrowDropoff = tr?.dropoffDate === tomorrowDateStr;
                    return (
                      <div
                        key={item.id}
                        onClick={() => setDetailItem(item as any as TimelineItem)}
                        className={`rounded-2xl border p-3 flex items-center justify-between gap-3 transition-all cursor-pointer shadow-2xs hover:shadow-xs ${
                          isTomorrowDropoff
                            ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-100'
                            : 'bg-white dark:bg-[#172033] border-slate-200/90 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-sm shrink-0">
                            {isCar ? '🚗' : '🚐'}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                {isCar ? 'Auto a noleggio attiva' : 'Campervan attivo'}
                                {tr?.carrier ? ` • ${tr.carrier.split('(')[0].trim()}` : ''}
                              </span>
                              {isTomorrowDropoff && (
                                <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-amber-200/90 text-amber-950 dark:bg-amber-900/60 dark:text-amber-200 uppercase">
                                  Riconsegna domani
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              Riconsegna il {tr?.dropoffDate ? formatDateIT(tr.dropoffDate) : '...'} {tr?.dropoffTime ? `alle ${tr.dropoffTime}` : ''} a {tr?.dropoffLocation?.split('(')[0]?.trim() || tr?.arrivalLocation || 'destinazione'}
                            </p>
                          </div>
                        </div>
                        <span className="text-xs font-bold text-slate-400 dark:text-slate-500 shrink-0">
                          Dettagli ➔
                        </span>
                      </div>
                    );
                  })}
</div>
              )
          );
          const visibleCards = dayItems.filter(item => !item.id.endsWith('_state') && (item as any).displayMode !== 'state');
          const passeggiataSequences = computePasseggiataSequences(visibleCards);
          if (visibleCards.length === 0 && !tonightsAccommodation && activeRentalItems.length === 0) {
            return (
              <div className="bg-slate-50 dark:bg-slate-900/60 rounded-3xl border border-slate-200/80 dark:border-slate-800 border-dashed p-6 text-center space-y-3">
                {canEdit ? (
                  <div className="py-2 flex flex-col items-center justify-center space-y-3">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                      Nessuna attività programmata per {selectedDate === todayStr ? 'oggi' : 'questa giornata'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setIsCategoryPickerOpen(true)}
                      className="hounigo-button-primary inline-flex items-center gap-2 px-6 py-3 rounded-2xl text-sm font-black active:scale-95 shadow-md shadow-[#FF6B5F]/20 cursor-pointer"
                    >
                      <MapPinPlus className="w-5 h-5 shrink-0" />
                      <span>+ Aggiungi al viaggio</span>
                    </button>
                  </div>
                ) : (
                  <div className="py-2">
                    <span className="text-2xl mb-1 block">🧭</span>
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                      Nessuna attività programmata per {selectedDate === todayStr ? 'oggi' : 'questa giornata'}
                    </p>
                  </div>
                )}
              </div>
            );
          }

          return (
            <div className="space-y-3">
              {canEdit && possibleDuplicateGroups.length > 0 && (
                <details className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100" data-testid="timeline-duplicate-review">
                  <summary className="cursor-pointer font-bold">{possibleDuplicateGroups.length} {possibleDuplicateGroups.length === 1 ? 'possibile duplicato' : 'gruppi di possibili duplicati'}</summary>
                  <p className="mt-1">Stesso titolo, luogo e orario. Controlla le card prima di modificare: nessun dato è stato eliminato.</p>
                  {possibleDuplicateGroups.map(group => (
                    <div className="mt-2 border-t border-amber-300/70 pt-2" key={group[0].id}>
                      <p className="font-bold">{group[0].time} · {group[0].title}</p>
                      <div className="mt-1 flex flex-wrap gap-2">
                        {group.map((item, index) => <button key={item.id} type="button" className="min-h-10 rounded-lg border border-amber-400 px-3 font-semibold" onClick={() => setDetailItem(item)}>Apri card {index + 1}</button>)}
                      </div>
                    </div>
                  ))}
                </details>
              )}
              {renderRentals(activeRentalItems.filter(rentalDue))}

              {/* TIMELINE CRONOLOGICA DEGLI EVENTI DI GIORNATA */}
              {visibleCards.length > 0 && (
                <div className="space-y-2.5 hounigo-ipad-landscape-timeline">
                  {visibleCards.map((item, idx) => {
                    const nextItem = isPhysicalTimelineItem(item as TimelineItem)
                      ? visibleCards.slice(idx + 1).find(candidate => isPhysicalTimelineItem(candidate as TimelineItem))
                      : undefined;
                    const fromLoc = item.arrivalPoint || item.location;
                    const toLoc = nextItem ? (nextItem.departurePoint || nextItem.location) : '';
                    const fromCoord = item.coordinate;
                    const toCoord = nextItem ? nextItem.coordinate : undefined;
                    const isCheckinCallout = item.type === 'checkin_callout';
                    const isTransport = item.type === 'trasporto';
                    const isTappa = item.type === 'tappa';
                    const isRistorante = item.type === 'ristorante';
                    const isShopping = item.type === 'shopping';
                    const isAttivita = item.type === 'attivita';
                    const isActiveNow = activeTimelineFocus.activeItemId === item.id;
                    const isNextFocus = !isActiveNow && focalInTimeline && !focalResult.allCompleted && nextEventItem?.id === item.id;
                    const hasActiveFrame = isActiveNow && activeTimelineFocus.reason === 'ongoing_or_imminent';
                    const focusLabel = isNextFocus ? (selectedDate === todayStr ? 'Prossimo impegno' : 'Prima tappa') : isActiveNow ? 'Tra poco' : null;

                    return (
                      <div
                        key={item.id}
                        id={`timeline-card-${item.id}`}
                        ref={(el) => { timelineItemRefs.current[item.id] = el; }}
                        data-active-card={isActiveNow ? 'true' : undefined}
                        className={`hounigo-timeline-item transition-colors duration-200 ${(isCheckinCallout || (isTransport && item.id.endsWith('_arrival'))) ? 'hounigo-ipad-landscape-span-full' : ''} ${highlightedCardId === item.id ? 'hounigo-card-highlighted' : ''}`}
                      >
                        <div className={hasActiveFrame ? 'hounigo-card-active-now' : undefined}>
                        {hasActiveFrame ? (
                          <div className="hounigo-card-active-label">
                            <span className="h-2 w-2 rounded-full bg-[#44201c]" aria-hidden="true" />
                            Attiva adesso
                          </div>
                        ) : focusLabel && (
                          <div className="mb-0.5 flex items-center gap-1" data-testid="timeline-focus-tools">
                            <span className="hounigo-card-upcoming-label !m-0">{focusLabel}</span>
                          </div>
                        )}
                        {isCheckinCallout ? (
                          /* Tappa informativa rapida per check-in */
                          <div
                            onClick={() => {
                              const targetEl = timelineItemRefs.current[`lodging_${tonightsAccommodation?.id}`];
                              if (targetEl) {
                                revealTimelineCard(targetEl);
                              }
                            }}
                            className="bg-[#F4F1FE] dark:bg-purple-950/35 border border-[#DFD6FC] dark:border-purple-800/60 border-l-4 border-l-[#6842EF] rounded-lg px-3 py-2 flex items-center justify-between gap-3 hover:bg-[#EBE5FD] transition-all cursor-pointer"
                          >
                            <div className="min-w-0">
                              <span className="block text-[11px] font-extrabold uppercase tracking-wide text-[#321B75] dark:text-purple-200 truncate">
                                {item.title}
                              </span>
                              <span className="block font-mono text-[10px] font-bold text-[#53389E] dark:text-purple-300 truncate">
                                Check-in attivo dalle ore {item.time} · Vai alla scheda alloggio
                              </span>
                            </div>
                            <span className="text-xs font-extrabold text-[#321B75] dark:text-purple-300 shrink-0">
                              Alloggio ↓
                            </span>
                          </div>
                        ) : isTransport ? (
                          item.id.endsWith('_arrival') ? (
                            <InTransitBanner transport={item.originalData as Trasporto} dateStr={selectedDate} segmentContext={item.segmentContext} />
                          ) : (
                            <TrasportoCard
                              transport={item.originalData as Trasporto}
                              variant="compact"
                              contextDate={selectedDate}
                              segmentContext={item.segmentContext}
                              onDetail={() => {
                                const found = timeline.find(t => t.id === item.id);
                                if (found) setDetailItem(found);
                              }}
                              onEdit={() => setEditingTransportItem(item.originalData as Trasporto)}
                              onDuplicate={canEdit ? () => handleDuplicateItem(item as TimelineItem) : undefined}
                              onDelete={() => {
                                const tr = item.originalData as Trasporto;
                                setPendingCardDelete({
                                  label: tr?.carrier || item.title || 'questo trasporto',
                                  onConfirm: async () => {
                                    await storageService.deleteTransport(tr?.id || '');
                                    await fetchTimeline();
                                  }
                                });
                              }}
                              onUpdate={() => fetchTimeline()}
                            />
                          )
                        ) : isAttivita ? (
                          <AttivitaCard
                            activity={item.originalData as Attivita}
                            variant="compact"
                            onDetail={() => setDetailItem(item as TimelineItem)}
                            onEdit={() => setEditingActivityItem(item.originalData as Attivita)}
                            onDuplicate={canEdit ? () => handleDuplicateItem(item as TimelineItem) : undefined}
                            onDelete={() => {
                              const act = item.originalData as Attivita;
                              setPendingCardDelete({
                                label: act?.title || item.title || 'questa attività',
                                onConfirm: async () => {
                                  await storageService.deleteActivity(act?.id || '');
                                  await fetchTimeline();
                                }
                              });
                            }}
                            onUpdate={() => fetchTimeline()}
                          />
                        ) : isRistorante ? (
                          <RistoranteCard
                            ristorante={item.originalData}
                            variant="compact"
                            onDetail={() => setDetailItem(item as TimelineItem)}
                            onEdit={() => setEditingRistoranteItem(item.originalData)}
                            onDuplicate={canEdit ? () => handleDuplicateItem(item as TimelineItem) : undefined}
                            onDelete={() => {
                              const rist = item.originalData as Ristorante;
                              setPendingCardDelete({
                                label: rist?.nome || item.title || 'questo ristorante',
                                onConfirm: async () => {
                                  await storageService.deleteRistorante(rist?.id || '');
                                  await fetchTimeline();
                                }
                              });
                            }}
                            onUpdate={() => fetchTimeline()}
                          />
                        ) : isShopping ? (
                          <ShoppingCard
                            shopping={item.originalData}
                            onDetail={() => setDetailItem(item as TimelineItem)}
                            onEdit={() => setEditingShoppingItem(item.originalData)}
                            onDuplicate={canEdit ? () => handleDuplicateItem(item as TimelineItem) : undefined}
                            onDelete={() => {
                              const shop = item.originalData as Shopping;
                              setPendingCardDelete({
                                label: shop?.nome || item.title || 'questo elemento shopping',
                                onConfirm: async () => {
                                  await storageService.deleteShopping(shop?.id || '');
                                  await fetchTimeline();
                                }
                              });
                            }}
                            onUpdate={() => fetchTimeline()}
                          />
                        ) : isTappa ? (
                          <>
                            <TappaCard
                              tappa={item.originalData}
                              variant="compact"
                              sequenceInfo={passeggiataSequences.get(item.id)}
                              onDetail={() => setDetailItem(item as TimelineItem)}
                              onEdit={() => setEditingTappaItem(item.originalData as Tappa)}
                              onDuplicate={canEdit ? () => handleDuplicateItem(item as TimelineItem) : undefined}
                              onDelete={() => {
                                const tap = item.originalData as Tappa;
                                setPendingCardDelete({
                                  label: tap?.titolo || item.title || 'questa tappa',
                                  onConfirm: async () => {
                                    await storageService.deleteTappa(tap?.id || '');
                                    await fetchTimeline();
                                  }
                                });
                              }}
                              onUpdate={() => fetchTimeline()}
                            />
                            {(() => {
                              const seq = passeggiataSequences.get(item.id);
                              return seq?.inSequence && !seq.isLast ? (
                                <div className="flex items-center gap-2 pl-6 py-1 -my-1 text-xs">
                                  <div className="w-0.5 h-3 bg-emerald-400 dark:bg-emerald-500 border-l border-dashed ml-3" />
                                  <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full border border-emerald-200/60 dark:border-emerald-800/40 flex items-center gap-1">
                                    <span>🚶</span> Percorso a tappe collegato ➔
                                  </span>
                                </div>
                              ) : null;
                            })()}
                          </>
                        ) : (
                          <div className="bg-white rounded-3xl p-4 border border-slate-200/90 shadow-sm text-center text-slate-500 text-sm">
                            {item.title}
                          </div>
                        )}
                        </div>

                        {canEdit && nextItem && (
                          <div className="group relative hidden min-h-7 items-center justify-center lg:flex">
                            <div className="absolute inset-x-8 top-1/2 border-t border-dashed border-slate-200 dark:border-slate-800" />
                            <button
                              type="button"
                              onClick={(event) => {
                                if (insertMenuAfterId === item.id) {
                                  closeInsertMenu();
                                  return;
                                }
                                const rect = event.currentTarget.getBoundingClientRect();
                                const width = Math.min(544, window.innerWidth - 24);
                                const openAbove = window.innerHeight - rect.bottom < 260 && rect.top > 260;
                                const left = Math.min(
                                  Math.max(12, rect.left + (rect.width / 2) - (width / 2)),
                                  window.innerWidth - width - 12
                                );
                                setInsertDraftTime(suggestTimeBetween(item, nextItem));
                                setInsertMenuPosition({
                                  left,
                                  top: openAbove ? rect.top - 8 : rect.bottom + 8,
                                  width,
                                  openAbove
                                });
                                setInsertMenuAfterId(item.id);
                              }}
                              className={`relative z-10 flex h-7 w-7 items-center justify-center rounded-full border border-slate-300 bg-white text-base font-bold text-slate-500 shadow-sm transition hover:border-[#FF6B5F] hover:text-[#FF6B5F] focus:opacity-100 focus:outline-none focus:ring-2 focus:ring-[#FF6B5F]/35 dark:border-slate-700 dark:bg-slate-900 ${insertMenuAfterId === item.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}
                              aria-label={`Inserisci una card dopo ${item.title}`}
                              aria-expanded={insertMenuAfterId === item.id}
                            >
                              +
                            </button>
                            {insertMenuAfterId === item.id && insertMenuPosition && createPortal(
                              <div
                                className="fixed inset-0 z-[100000]"
                                onMouseDown={closeInsertMenu}
                                role="presentation"
                              >
                              <div
                                className="fixed max-h-[calc(100vh-1.5rem)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl dark:border-slate-700 dark:bg-[#172033]"
                                style={{
                                  left: insertMenuPosition.left,
                                  top: insertMenuPosition.top,
                                  width: insertMenuPosition.width,
                                  transform: insertMenuPosition.openAbove ? 'translateY(-100%)' : undefined
                                }}
                                onMouseDown={(event) => event.stopPropagation()}
                                role="dialog"
                                aria-label="Inserisci una nuova card"
                              >
                                <div className="mb-3 flex items-end gap-3">
                                  <label className="min-w-0 flex-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                                    Orario della nuova card
                                    <span className="mt-1 block"><TimePickerInput inputRef={insertMenuInputRef} value={insertDraftTime} onChange={setInsertDraftTime} ariaLabel="Orario della nuova card" /></span>
                                  </label>
                                  <button
                                    type="button"
                                    onClick={closeInsertMenu}
                                    className="rounded-lg px-2 py-2 text-xs font-bold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    Chiudi
                                  </button>
                                </div>
                                {!insertDraftTime && (
                                  <p className="mb-2 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                                    Gli orari vicini non consentono una deduzione sicura: scegli l'orario.
                                  </p>
                                )}
                                <div className="grid grid-cols-3 gap-2">
                                  {INSERT_CATEGORIES.map((category) => (
                                    <button
                                      key={category.type}
                                      type="button"
                                      disabled={!insertDraftTime}
                                      onClick={() => {
                                        setCreatingCategory(category.type);
                                        closeInsertMenu();
                                      }}
                                      className="rounded-xl border border-slate-200 px-2 py-2 text-left text-[11px] font-bold text-slate-700 transition hover:border-[#FF6B5F] hover:text-[#FF6B5F] disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                                    >
                                      <span className="mr-1 inline-flex items-center align-middle" aria-hidden="true">
                                        {category.type === 'tappa' ? <MapPinPlus className="w-3.5 h-3.5 text-[#FF6B5F] inline" /> : category.icon}
                                      </span>
                                      {category.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              </div>,
                              document.body
                            )}
                          </div>
                        )}

                        {/* ROUTEBADGE SEQUENZIALE CON SFONDO/PERCORSO TRATTEGGIATO */}
                        {isPhysicalTimelineItem(item as TimelineItem) && nextItem && fromLoc && toLoc && fromLoc.trim().toLowerCase() !== toLoc.trim().toLowerCase() && (
                          <div className="flex flex-col items-center justify-center my-0.5 relative">
                            {/* Tratto tratteggiato superiore */}
                            <div className="w-0.5 h-3 border-l-2 border-dashed border-slate-300 dark:border-slate-700" />
                            <div className="flex items-center justify-center w-full px-1 sm:px-4">
                              <div className="flex-1 border-t border-dashed border-slate-200 dark:border-slate-800 hidden sm:block" />
                              <RouteBadge
                                routeId={`seq_${item.id}_${nextItem.id}`}
                                from={fromLoc}
                                to={toLoc}
                                fromCoord={fromCoord}
                                toCoord={toCoord}
                                isFlight={(item.type === 'trasporto' && (item.originalData as Trasporto)?.type === 'volo') || (nextItem.type === 'trasporto' && (nextItem.originalData as Trasporto)?.type === 'volo')}
                                canEdit={canEdit}
                                className="shadow-xs sm:mx-2"
                              />
                              <div className="flex-1 border-t border-dashed border-slate-200 dark:border-slate-800 hidden sm:block" />
                            </div>
                            {/* Tratto tratteggiato inferiore */}
                            <div className="w-0.5 h-3 border-l-2 border-dashed border-slate-300 dark:border-slate-700" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* SEZIONE SPECIALE: ALLOGGIO PER STANOTTE (Sempre fissa a fine giornata) */}
              <section aria-labelledby="oggi-lodging-heading" className="pt-2 border-t border-purple-200 dark:border-purple-900/70" data-testid="day-lodging-section">
                <h3 id="oggi-lodging-heading" className="flex items-center gap-1.5 px-1 mb-2 text-sm font-bold text-purple-800 dark:text-purple-300">
                  <BedDouble size={17} aria-hidden="true" /> Alloggio per Stanotte
                </h3>

                {tonightsAccommodation ? (
                  <div
                    id={`timeline-card-lodging_${tonightsAccommodation.id}`}
                    ref={(el) => {
                      timelineItemRefs.current[`lodging_${tonightsAccommodation.id}`] = el;
                      timelineItemRefs.current[tonightsAccommodation.id] = el;
                    }}
                    className={`transition-all duration-300 ${(highlightedCardId === tonightsAccommodation.id || highlightedCardId === `lodging_${tonightsAccommodation.id}`) ? 'hounigo-card-highlighted' : ''}`}
                  >
                    <AlloggioCard
                      accommodation={tonightsAccommodation}
                      onEdit={() => setEditingAlloggioItem(tonightsAccommodation)}
                      onDetail={() => {
                        const found = timeline.find(t => t.id === `lodging_${tonightsAccommodation.id}` || t.id === tonightsAccommodation.id);
                        if (found) setDetailItem(found);
                      }}
                      onDelete={() => {
                        setPendingCardDelete({
                          label: tonightsAccommodation.name || 'questo alloggio',
                          onConfirm: async () => {
                            await storageService.deleteAccommodation(tonightsAccommodation.id);
                            await fetchTimeline();
                          }
                        });
                      }}
                      onUpdate={() => {
                        fetchTimeline();
                        loadData(false);
                      }}
                    />
                  </div>
                ) : (
                  <div className="bg-slate-50 dark:bg-slate-900/60 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-3.5 text-center text-xs text-slate-500">
                    <p className="font-semibold text-slate-700 dark:text-slate-300">Nessun alloggio fissato per stanotte</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">Pernottamento libero, camping van o tratta in volo notturno.</p>
                  </div>
                )}
              </section>
              {renderRentals(activeRentalItems.filter(item => !rentalDue(item)))}
            </div>
          );
        })()}
        </div>
      </section>

      <div className="space-y-3">
        {/* ─── LIVELLO 1: HERO PROSSIMA ATTIVITÀ / FOCUS TEMPORALE REALE ─── */}
        {loadedSchedule && (() => {
          const todayStr = getLocalIsoDate();
          const startDateStr = tripConfig?.startDate || tripDays[0]?.dateStr || (isMasterTrip ? '2026-11-28' : todayStr);
          const endDateStr = tripConfig?.endDate || (isMasterTrip ? '2027-01-10' : startDateStr);
          const isViewingOtherDate = selectedDate !== todayStr;
          const isPreTrip = !isViewingOtherDate && todayStr < startDateStr && !nextEventItem;
          const isPostTrip = !isViewingOtherDate && todayStr > endDateStr;

          if (focalInTimeline && !isPostTrip && !focalResult.allCompleted) return null;

          if (isViewingOtherDate) {
            if (!nextEventItem) return null;

            return (
              <div
                onClick={() => scrollToTimelineCard(nextEventItem.id)}
                className="bg-[#172033] text-white rounded-2xl border border-[#172033] px-3.5 py-3 shadow-sm space-y-2 cursor-pointer transition-colors group"
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    scrollToTimelineCard(nextEventItem.id);
                  }
                }}
                title="Tocca per andare alla card nella timeline"
                aria-label="Raggiungi card nella timeline"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wide text-[#ffab9f] flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#FF6B5F]" />
                    Focus della giornata · {formatDateHuman(selectedDate)}
                  </span>
                  {nextEventItem.time ? (
                    <span className={`font-mono text-xs font-extrabold px-2 py-0.5 rounded border shrink-0 tabular-nums ${
                      nextEventItem.timeStatus === 'confermato' && nextEventItem.type !== 'trasporto'
                        ? 'text-[#E11D48] dark:text-[#FF6B5F] bg-rose-50 dark:bg-rose-950/40 border-[#E11D48]/35 font-black'
                        : 'text-slate-800 dark:text-white bg-slate-100 dark:bg-white/12 border-slate-200/80 dark:border-white/15'
                    }`}>
                      ORE {nextEventItem.time}{nextEventItem.type !== 'trasporto' ? (nextEventItem.timeStatus === 'confermato' ? ' · CONF.' : ' · IND.') : ''}
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-300 bg-slate-100 dark:bg-white/10 px-2 py-0.5 rounded shrink-0">
                      Orario libero
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base sm:text-lg font-extrabold text-white leading-tight break-words">
                      {nextEventItem.title}
                    </h2>
                    <p className="text-[13px] text-slate-200 font-medium mt-0.5 break-words">
                      {(() => {
                        if (nextEventItem.type === 'trasporto' && nextEventItem.originalData) {
                          const tr = nextEventItem.originalData as Trasporto;
                          const dep = tr.departureLocation || nextEventItem.location;
                          const arr = tr.dropoffLocation || tr.arrivalLocation;
                          if (dep && arr && dep !== arr) return `${dep} → ${arr}`;
                        }
                        return nextEventItem.location || 'Posizione programmata';
                      })()}
                    </p>
                  </div>

                  <span className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-white/10 px-2.5 text-xs font-bold text-white shrink-0" aria-hidden="true">
                    Vai alla tappa <ArrowRight className="w-4 h-4" />
                  </span>
                </div>
              </div>
            );
          }

          if (isPreTrip) {
            return (
              <div className="bg-white dark:bg-[#172033] rounded-2xl border border-slate-200/90 dark:border-slate-800 border-l-4 border-l-[#FF6B5F] p-3.5 sm:p-4 shadow-xs space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[10px] font-extrabold uppercase tracking-widest text-[#FF6B5F] flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#FF6B5F] animate-pulse" />
                    In attesa della partenza
                  </span>
                  <button
                    type="button"
                    onClick={() => selectDateManually(startDateStr)}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#FF6B5F] bg-[#FFF0ED] dark:bg-rose-950/40 hover:bg-[#FFE2DE] border border-[#FF6B5F]/30 transition-colors cursor-pointer"
                  >
                    Giorno 1 ({formatDateHuman(startDateStr)}) ➔
                  </button>
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-extrabold font-brand-title text-[#172033] dark:text-white">
                    Partenza: {formatDateHuman(startDateStr)}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    {calculateCountdown()} • Consulta le tappe nel calendario sottostante per preparare i dettagli.
                  </p>
                </div>
              </div>
            );
          }

          if (isPostTrip) {
            return (
              <div className="bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-slate-900 dark:to-emerald-950/40 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 border-l-4 border-l-emerald-500 p-3.5 sm:p-4 shadow-xs space-y-2">
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  Viaggio completato
                </span>
                <div>
                  <h2 className="text-sm sm:text-base font-extrabold text-[#172033] dark:text-white">
                    Viaggio concluso il {formatDateHuman(endDateStr)}
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                    Il periodo del viaggio è terminato. Puoi ripercorrere l'itinerario e i ricordi.
                  </p>
                </div>
              </div>
            );
          }

          // Se tutte le attività programmate di oggi sono concluse
          if (focalResult.allCompleted) {
            return (
              <div className="bg-slate-50 dark:bg-slate-900/60 rounded-2xl border border-slate-200/90 dark:border-slate-800 border-l-4 border-l-emerald-500 p-3.5 sm:p-4 shadow-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Programma di oggi terminato
                  </span>
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-extrabold text-[#172033] dark:text-white">
                    Non ci sono altri impegni programmati oggi
                  </h2>
                  <p className="text-sm text-slate-200 mt-0.5">
                    {tonightsAccommodation ? `Pernottamento serale: ${tonightsAccommodation.name}. Riposa o goditi la serata.` : 'Tempo libero e relax serale.'}
                  </p>
                </div>
              </div>
            );
          }

          // Durante il viaggio nella data odierna: prossimo passo attivo
          return (
            <div
              onClick={() => nextEventItem && scrollToTimelineCard(nextEventItem.id)}
              className="bg-[#172033] text-white rounded-2xl border border-[#172033] px-3.5 py-3 shadow-sm space-y-2 cursor-pointer transition-colors group"
              role={nextEventItem ? "button" : undefined}
              tabIndex={nextEventItem ? 0 : undefined}
              aria-label={nextEventItem ? "Raggiungi card nella timeline" : undefined}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && nextEventItem) {
                  e.preventDefault();
                  scrollToTimelineCard(nextEventItem.id);
                }
              }}
              title="Tocca per andare alla card nella timeline"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wide text-[#ffab9f] flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#FF6B5F]" />
                  Prossimo passo
                </span>

                {nextEventItem?.time ? (
                  <span className={`font-mono text-xs font-black px-2 py-0.5 rounded border tabular-nums ${
                    nextEventItem.timeStatus === 'confermato' && nextEventItem.type !== 'trasporto'
                      ? 'text-[#E11D48] dark:text-[#FF6B5F] bg-rose-50 dark:bg-rose-950/40 border-[#E11D48]/35'
                      : 'text-[#172033] dark:text-white bg-slate-100 dark:bg-slate-800 border-slate-200/60 dark:border-slate-700'
                  }`}>
                    ORE {nextEventItem.time}{nextEventItem.type !== 'trasporto' ? (nextEventItem.timeStatus === 'confermato' ? ' · CONF.' : ' · IND.') : ''}
                  </span>
                ) : nextEventItem ? (
                  <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded">
                    Orario libero
                  </span>
                ) : null}
              </div>

              {nextEventItem ? (
                <div className="flex items-center justify-between gap-2.5">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base sm:text-lg font-extrabold text-white leading-tight break-words">
                      {nextEventItem.title}
                    </h2>
                    <p className="text-[13px] text-slate-200 font-medium mt-0.5 break-words">
                      {(() => {
                        if (nextEventItem.type === 'trasporto' && nextEventItem.originalData) {
                          const tr = nextEventItem.originalData as Trasporto;
                          const dep = tr.departureLocation || nextEventItem.location;
                          const arr = tr.dropoffLocation || tr.arrivalLocation;
                          if (dep && arr && dep !== arr) return `${dep} → ${arr}`;
                        }
                        return nextEventItem.location || 'Posizione da itinerario';
                      })()}
                    </p>
                  </div>

                  <span className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-white/10 px-2.5 text-xs font-bold text-white shrink-0" aria-hidden="true">
                    Vai alla tappa <ArrowRight className="w-4 h-4" />
                  </span>
                </div>
              ) : (
                <div className="py-1">
                  <p className="text-sm font-bold text-white">
                    Giornata libera senza trasferimenti programmati
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {tonightsAccommodation
                      ? `Pernottamento presso ${tonightsAccommodation.name}. Tempo a disposizione per visite ed esplorazioni.`
                      : 'Nessun impegno a orario fisso registrato nel roadbook per questo orario.'}
                  </p>
                </div>
              )}
            </div>
          );
        })()}

        {/* Suggerimento Foto Pre-partenza (discreto, accessibile ma subordinato all'evento prioritario) */}
        <PreDeparturePhotoCard
          tripId={tripId}
          startDate={tripConfig?.startDate || tripDays[0]?.dateStr || (isMasterTrip ? TRIP_START_DATE : '')}
          selectedDate={selectedDate}
          canEdit={canEdit}
          onOpenLive={() => onNavigateTab?.('altro', undefined, 'live')}
        />
      </div>

      {/* Everyday tools belong beside the day summary, not above the itinerary. */}
      {(canEdit || onNavigateTab) && <section aria-labelledby="oggi-tools-heading" className="space-y-2 border-t border-slate-300 pt-2 dark:border-slate-700" data-testid="day-tools-section">
        <h2 id="oggi-tools-heading" className="px-1 text-sm font-extrabold text-[#172033] dark:text-slate-100">Strumenti di bordo</h2>
      {(canEdit || onNavigateTab) && (
        <div aria-label="Azioni rapide" data-testid="day-quick-tools"
          className={`grid w-full gap-2 ${canEdit && onNavigateTab ? 'grid-cols-[minmax(0,1.15fr)_minmax(0,1.15fr)_minmax(0,.7fr)]' : onNavigateTab ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {canEdit && <button type="button" onClick={() => { setQuickExpenseDate(selectedDate); setIsQuickExpenseOpen(true); }}
            aria-label="Nuova Spesa"
            className="flex min-h-12 min-w-0 items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-1.5 py-2 text-xs sm:text-sm font-bold text-emerald-900 transition-colors hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
            <CreditCard className="h-5 w-5 shrink-0" aria-hidden="true" /><span>Nuova spesa</span>
          </button>}
          {onNavigateTab && <button type="button" onClick={() => onNavigateTab('altro', undefined, 'documenti')} aria-label="Documenti"
            className="flex min-h-12 min-w-0 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-1.5 py-2 text-xs sm:text-sm font-bold text-[#172033] transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white">
            <FileText className="h-5 w-5 shrink-0" aria-hidden="true" /><span>Documenti</span>
          </button>}
          {onNavigateTab && <button type="button" onClick={() => onNavigateTab('altro', undefined, 'assicurazione')} aria-label="Emergenze e assistenza"
            className="flex min-h-12 min-w-0 items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-1.5 py-2 text-xs sm:text-sm font-bold text-rose-800 transition-colors hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
            <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" /><span>SOS</span>
          </button>}
        </div>
      )}

      {canEdit && (loadedSchedule || daySchedule?.scope === scheduleScope) && <DayExpenses key={tripId} tripId={tripId} date={selectedDate} />}
      </section>}

      {loadedSchedule && nextDayMeta && (
        <NextDayPreview
          key={`${tripId}:${nextDayMeta.dateStr}`}
          date={nextDayMeta.dateStr}
          isTomorrow={selectedDate === getLocalIsoDate()}
          items={loadedTomorrow?.forDate === nextDayMeta.dateStr ? tomorrowTimeline : EMPTY_TIMELINE}
          loading={!loadedTomorrow}
          fallbackTitle={nextDayData?.title || (nextDayAccommodation ? `Pernottamento · ${nextDayAccommodation.name}` : undefined)}
          onOpen={() => selectDateManually(nextDayMeta.dateStr)}
        >
          {loadedTomorrow?.forDate === nextDayMeta.dateStr && (
            <OfflineDayReadiness date={nextDayMeta.dateStr} online={isOnline} timeline={tomorrowTimeline} />
          )}
        </NextDayPreview>
      )}

      {/* Modale Dettaglio Timeline */}
      <TimelineItemDetailModal
        isOpen={Boolean(detailItem)}
        onClose={() => setDetailItem(null)}
        item={detailItem}
        onEdit={handleOpenEditFromDetail}
        onDuplicate={handleDuplicateItem}
      />

      {/* Modale Form Attività */}
      <Modal
        isOpen={Boolean(editingActivityItem) || creatingCategory === 'attivita'}
        onClose={() => { setEditingActivityItem(null); closeCreateForm(); }}
        title={editingActivityItem ? 'Modifica Attività' : 'Nuova Attività'}
        accentVariant="amber"
      >
        <AttivitaForm
          days={daysData}
          selectedDayId={editingActivityItem?.dayId || `day_${selectedDate}`}
          defaultTime={creatingCategory === 'attivita' ? insertDraftTime : undefined}
          initialData={editingActivityItem}
          onSave={handleSaveActivity}
          onCancel={() => { setEditingActivityItem(null); closeCreateForm(); }}
          onDelete={handleDeleteActivityFromForm}
        />
      </Modal>

      {/* Modale Form Trasporto */}
      <Modal
        isOpen={Boolean(editingTransportItem) || creatingCategory === 'trasporto'}
        onClose={() => { setEditingTransportItem(null); closeCreateForm(); }}
        title={editingTransportItem ? 'Modifica Trasporto' : 'Nuovo Trasporto'}
        accentVariant="sky"
      >
        <TrasportoForm
          initialData={editingTransportItem}
          defaultDate={creatingCategory === 'trasporto' ? selectedDate : undefined}
          defaultTime={creatingCategory === 'trasporto' ? insertDraftTime : undefined}
          onSave={handleSaveTransport}
          onCancel={() => { setEditingTransportItem(null); closeCreateForm(); }}
          onDelete={handleDeleteTransportFromForm}
        />
      </Modal>

      {/* Modale Form Tappa */}
      <Modal
        isOpen={Boolean(editingTappaItem) || creatingCategory === 'tappa'}
        onClose={() => { setEditingTappaItem(null); closeCreateForm(); }}
        title={editingTappaItem ? 'Modifica Tappa' : 'Nuova Tappa'}
        accentVariant="rose"
      >
        <TappaForm
          initialData={editingTappaItem}
          defaultDate={selectedDate}
          defaultTime={creatingCategory === 'tappa' ? insertDraftTime : undefined}
          onSave={handleSaveTappa}
          onCancel={() => { setEditingTappaItem(null); closeCreateForm(); }}
          onDelete={handleDeleteTappaFromForm}
        />
      </Modal>

      {/* Modale Form Alloggio */}
      <Modal
        isOpen={Boolean(editingAlloggioItem) || creatingCategory === 'alloggio'}
        onClose={() => { setEditingAlloggioItem(null); closeCreateForm(); }}
        title={editingAlloggioItem ? 'Modifica Alloggio' : 'Nuovo Alloggio'}
        accentVariant="purple"
      >
        <AlloggioForm
          initialData={editingAlloggioItem}
          defaultDate={creatingCategory === 'alloggio' ? selectedDate : undefined}
          defaultTime={creatingCategory === 'alloggio' ? insertDraftTime : undefined}
          onSave={handleSaveAlloggio}
          onCancel={() => { setEditingAlloggioItem(null); closeCreateForm(); }}
          onDelete={handleDeleteAlloggioFromForm}
        />
      </Modal>

      {/* Modale Form Ristorante */}
      <Modal
        isOpen={Boolean(editingRistoranteItem) || creatingCategory === 'ristorante'}
        onClose={() => { setEditingRistoranteItem(null); closeCreateForm(); }}
        title={editingRistoranteItem ? 'Modifica Ristorante' : 'Nuovo Ristorante'}
        accentVariant="emerald"
      >
        <RistoranteForm
          initialData={editingRistoranteItem}
          defaultDate={creatingCategory === 'ristorante' ? selectedDate : undefined}
          defaultTime={creatingCategory === 'ristorante' ? insertDraftTime : undefined}
          onSave={handleSaveRistorante}
          onCancel={() => { setEditingRistoranteItem(null); closeCreateForm(); }}
          onDelete={handleDeleteRistoranteFromForm}
        />
      </Modal>

      {/* Modale Form Shopping */}
      <Modal
        isOpen={Boolean(editingShoppingItem) || creatingCategory === 'shopping'}
        onClose={() => { setEditingShoppingItem(null); closeCreateForm(); }}
        title={editingShoppingItem ? 'Modifica Shopping' : 'Nuovo Shopping'}
        accentVariant="rose"
      >
        <ShoppingForm
          initialData={editingShoppingItem}
          defaultDate={creatingCategory === 'shopping' ? selectedDate : undefined}
          defaultTime={creatingCategory === 'shopping' ? insertDraftTime : undefined}
          onSave={handleSaveShopping}
          onCancel={() => { setEditingShoppingItem(null); closeCreateForm(); }}
          onDelete={handleDeleteShoppingFromForm}
        />
      </Modal>

      {/* Modale Selezione Categoria per Aggiunta Card */}
      <Modal
        isOpen={isCategoryPickerOpen}
        onClose={() => setIsCategoryPickerOpen(false)}
        title={`Aggiungi al giorno ${formatDateIT(selectedDate)}`}
        accentVariant="rose"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Scegli cosa desideri inserire nel programma di questa giornata:
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            {INSERT_CATEGORIES.map(category => (
              <button
                key={category.type}
                type="button"
                onClick={() => {
                  setIsCategoryPickerOpen(false);
                  setInsertDraftTime('');
                  setCreatingCategory(category.type);
                }}
                className="flex items-center gap-3 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 hover:bg-[#FFF0ED] hover:border-[#FF6B5F]/40 dark:hover:bg-[#FF6B5F]/10 text-left transition-all active:scale-95 group cursor-pointer"
              >
                <span className="text-2xl group-hover:scale-110 transition-transform flex items-center justify-center">
                  {category.type === 'tappa' ? (
                    <MapPinPlus className="w-7 h-7 text-[#FF6B5F]" />
                  ) : (
                    category.icon
                  )}
                </span>
                <div>
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100 group-hover:text-[#FF6B5F] dark:group-hover:text-[#ff9a90]">
                    {category.label}
                  </div>
                  <div className="text-[10px] text-slate-400 dark:text-slate-500 line-clamp-1">
                    {category.type === 'tappa' ? 'Aggiungi un luogo o una sosta al percorso'
                      : category.type === 'attivita' ? 'Esperienza, tour o attività organizzata'
                      : category.type === 'alloggio' ? 'Hotel & check-in'
                      : category.type === 'trasporto' ? 'Voli, treni & auto'
                      : category.type === 'ristorante' ? 'Pranzi & cene'
                      : 'Negozi & acquisti'}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </Modal>

      {/* Modale Rilevamento Sovrapposizione Oraria */}
      <TimeCollisionModal
        collision={activeCollision}
        onKeepBoth={() => {
          if (activeCollision) {
            const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
            const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
            const intA = extractTimeInterval(rawA, activeCollision.itemA.type);
            const intB = extractTimeInterval(rawB, activeCollision.itemB.type);
            const sig = getPairSignature(intA.signature, intB.signature);
            persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'keep', sig, 'oggi');
          }
          clearActiveCollision();
        }}
        onDeleteItem={async (itemId, itemType) => {
          try {
            if (itemType === 'trasporto') await storageService.deleteTransport(itemId);
            else if (itemType === 'attivita') await storageService.deleteActivity(itemId);
            else if (itemType === 'ristorante') await storageService.deleteRistorante(itemId);
            else if (itemType === 'shopping') await storageService.deleteShopping(itemId);
            else if (itemType === 'tappa') await storageService.deleteTappa(itemId);
            else if (itemType === 'alloggio') await storageService.deleteAccommodation(itemId);
            
            if (activeCollision) {
              const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
              const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
              const intA = extractTimeInterval(rawA, activeCollision.itemA.type);
              const intB = extractTimeInterval(rawB, activeCollision.itemB.type);
              const sig = getPairSignature(intA.signature, intB.signature);
              persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'resolved', sig, 'oggi');
            }
            clearActiveCollision();
            await fetchTimeline();
          } catch (err) {
            console.error('Errore eliminazione collisione:', err);
          }
        }}
        onUpdateTime={async (itemId, itemType, newTime, dateDeltaDays) => {
          try {
            const shiftDateStr = (dateStr?: string, delta?: number) => {
              if (!dateStr || !delta) return dateStr;
              const d = new Date(dateStr + 'T12:00:00Z');
              if (isNaN(d.getTime())) return dateStr;
              d.setUTCDate(d.getUTCDate() + delta);
              return d.toISOString().split('T')[0];
            };

            if (itemType === 'attivita') {
              const activities = await storageService.getActivities();
              const found = activities.find(a => a.id === itemId);
              if (found) {
                const effectiveOldDate = found.date || (found.dayId?.startsWith('day_') ? found.dayId.replace('day_', '') : selectedDate);
                const newDate = shiftDateStr(effectiveOldDate, dateDeltaDays);
                const updated = {
                  ...found,
                  time: newTime,
                  orarioInizio: newTime,
                  orarioRitrovo: newTime,
                  ...(newDate ? { date: newDate, dayId: `day_${newDate}` } : {}),
                  updatedAt: Date.now()
                };
                await storageService.saveActivity(updated);
              }
            } else if (itemType === 'trasporto') {
              const transports = await storageService.getTransports();
              const found = transports.find(t => t.id === itemId);
              if (found) {
                let newArrivalTime = found.arrivalTime;
                if (found.departureTime && found.arrivalTime) {
                  const [oldDH, oldDM] = found.departureTime.split(':').map(Number);
                  const [oldAH, oldAM] = found.arrivalTime.split(':').map(Number);
                  if (!isNaN(oldDH) && !isNaN(oldDM) && !isNaN(oldAH) && !isNaN(oldAM)) {
                    let durationMin = (oldAH * 60 + oldAM) - (oldDH * 60 + oldDM);
                    if (durationMin < 0) durationMin += 24 * 60;
                    const [newDH, newDM] = newTime.split(':').map(Number);
                    if (!isNaN(newDH) && !isNaN(newDM)) {
                      const totalArrivalMin = (newDH * 60 + newDM + durationMin) % (24 * 60);
                      const arrH = String(Math.floor(totalArrivalMin / 60)).padStart(2, '0');
                      const arrM = String(totalArrivalMin % 60).padStart(2, '0');
                      newArrivalTime = `${arrH}:${arrM}`;
                    }
                  }
                }
                const newDate = shiftDateStr(found.date, dateDeltaDays);
                const newArrivalDate = shiftDateStr(found.arrivalDate, dateDeltaDays);
                const updated = {
                  ...found,
                  departureTime: newTime,
                  arrivalTime: newArrivalTime,
                  ...(newDate ? { date: newDate } : {}),
                  ...(newArrivalDate ? { arrivalDate: newArrivalDate } : {}),
                  updatedAt: Date.now()
                };
                await storageService.saveTransport(updated);
              }
            } else if (itemType === 'ristorante') {
              const items = await storageService.getRistoranti();
              const found = items.find(r => r.id === itemId);
              if (found) {
                const newDate = shiftDateStr(found.date || found.data, dateDeltaDays);
                const updated = {
                  ...found,
                  time: newTime,
                  orario: newTime,
                  ...(newDate ? { date: newDate, data: newDate } : {}),
                  updatedAt: Date.now()
                };
                await storageService.saveRistorante(updated);
              }
            } else if (itemType === 'alloggio') {
              const items = await storageService.getAccommodations();
              const found = items.find(a => a.id === itemId);
              if (found) {
                const newCheckIn = shiftDateStr(found.checkIn, dateDeltaDays);
                const updated = {
                  ...found,
                  checkInTime: newTime,
                  ...(newCheckIn ? { checkIn: newCheckIn } : {}),
                  updatedAt: Date.now()
                };
                await storageService.saveAccommodation(updated);
              }
            } else if (itemType === 'shopping') {
              await storageService.updateShopping(itemId, { orario: newTime });
            } else if (itemType === 'tappa') {
              const items = await storageService.getTappe();
              const found = items.find(t => t.id === itemId);
              if (found) {
                const newDate = shiftDateStr(found.date || found.data, dateDeltaDays);
                const updated = {
                  ...found,
                  orario: newTime,
                  time: newTime,
                  orarioVisita: newTime,
                  ...(newDate ? { date: newDate, data: newDate } : {}),
                  updatedAt: Date.now()
                };
                await storageService.saveTappa(updated);
              }
            }

            if (activeCollision) {
              const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
              const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
              const intA = extractTimeInterval(rawA, activeCollision.itemA.type);
              const intB = extractTimeInterval(rawB, activeCollision.itemB.type);
              const sig = getPairSignature(intA.signature, intB.signature);
              persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'resolved', sig, 'oggi');
            }
            clearActiveCollision();
            await fetchTimeline();
          } catch (err) {
            console.error('Errore modifica orario collisione:', err);
          }
        }}
        onOpenEditForm={(item) => {
          if (item.type === 'trasporto' && item.originalData) {
            setEditingTransportItem(item.originalData as Trasporto);
          } else if (item.type === 'attivita' && item.originalData) {
            setEditingActivityItem(item.originalData as Attivita);
          } else if (item.type === 'ristorante' && item.originalData) {
            setEditingRistoranteItem(item.originalData);
          } else if (item.type === 'alloggio' && item.originalData) {
            setEditingAlloggioItem(item.originalData);
          } else if (item.type === 'tappa' && item.originalData) {
            setEditingTappaItem(item.originalData);
          } else if (item.type === 'shopping' && item.originalData) {
            setEditingShoppingItem(item.originalData);
          }
          clearActiveCollision();
        }}
        onDismiss={() => {
          if (activeCollision) {
            const rawA = activeCollision.itemA.originalData || activeCollision.itemA;
            const rawB = activeCollision.itemB.originalData || activeCollision.itemB;
            const intA = extractTimeInterval(rawA, activeCollision.itemA.type);
            const intB = extractTimeInterval(rawB, activeCollision.itemB.type);
            const sig = getPairSignature(intA.signature, intB.signature);
            persistCollisionDecision(activeCollision.itemA.id, activeCollision.itemB.id, 'dismissed', sig, 'oggi');
          }
          clearActiveCollision();
        }}
      />

      {/* Popover / Modale Note del Co-pilota (Stile iOS con modifica diretta) */}
      {copilotPopoverActivity && createPortal(
        <div 
          className="fixed inset-0 z-[100000] flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-fade-in"
          onClick={(e) => {
            e.stopPropagation();
            setCopilotPopoverActivity(null);
          }}
        >
          <div 
            ref={copilotModalRef}
            role="dialog"
            aria-modal="true"
            aria-label="Note Copilota"
            tabIndex={-1}
            className="w-full max-w-sm max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-3xl p-5 shadow-2xl border border-slate-200/80 dark:border-slate-800 animate-scale-up space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-[#FFF0ED] dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-[#FFF0ED] dark:bg-rose-950/40 text-[#172033] dark:text-rose-300 flex items-center justify-center text-sm font-bold">
                  <Handshake className="w-4 h-4 text-[#FF6B5F]" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-tight">
                    Note Co-pilota • {copilotPopoverActivity.title}
                  </h3>
                  <p className="text-[10px] text-[#172033] dark:text-rose-300 font-semibold truncate max-w-[190px]">
                    Promemoria e raccomandazioni
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCopilotPopoverActivity(null)}
                className="w-7 h-7 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center text-xs font-bold transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Area di testo per lettura / modifica immediata */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                {canEdit ? 'Note & Suggerimenti di viaggio:' : 'Note consultabili:'}
              </label>
              {canEdit ? (
                <textarea
                  rows={4}
                  value={copilotPopoverText}
                  onChange={(e) => setCopilotPopoverText(e.target.value)}
                  placeholder="Inserisci note, consigli parcheggio, orari migliori, promemoria per la guida..."
                  className="w-full rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:border-[#FF6B5F] focus:ring-2 focus:ring-[#FF6B5F]/20 p-3 text-xs text-slate-800 dark:text-white leading-relaxed outline-none transition-all resize-none"
                />
              ) : (
                <div className="bg-[#FFF0ED]/60 dark:bg-rose-950/30 p-3.5 rounded-2xl border border-[#FFF0ED] dark:border-rose-900/40 text-xs text-slate-700 dark:text-slate-200 leading-relaxed font-medium min-h-[80px]">
                  {copilotPopoverActivity.noteCopilota?.trim() ? (
                    copilotPopoverActivity.noteCopilota
                  ) : (
                    <p className="text-slate-400 italic">
                      Nessuna raccomandazione inserita.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCopilotPopoverActivity(null)}
                className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition-all cursor-pointer"
              >
                Chiudi
              </button>
              {canEdit && (
                <button
                  type="button"
                  disabled={isSavingCopilotNote}
                  onClick={async () => {
                    try {
                      setIsSavingCopilotNote(true);
                      const updated: Attivita = {
                        ...copilotPopoverActivity,
                        noteCopilota: copilotPopoverText.trim(),
                        copilota: Boolean(copilotPopoverText.trim()) || copilotPopoverActivity.copilota,
                        updatedAt: Date.now()
                      };
                      await storageService.saveActivity(updated);
                      await fetchTimeline();
                      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
                        detail: { entityType: 'activity', action: 'update', data: updated }
                      }));
                      setCopilotPopoverActivity(null);
                    } catch (err) {
                      console.error('Errore salvataggio nota copilota:', err);
                    } finally {
                      setIsSavingCopilotNote(false);
                    }
                  }}
                  className="px-4 py-1.5 rounded-xl bg-[#FF6B5F] hover:bg-[#e85c50] active:scale-95 text-white text-xs font-bold transition-all cursor-pointer shadow-xs disabled:opacity-50"
                >
                  {isSavingCopilotNote ? 'Salvataggio...' : 'Salva Nota'}
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Modal Copilota Giornaliero (vincolato alla singola data selezionata) */}
      <UniversalCopilotaModal
        key={`daily-copilot-${selectedDate}`}
        isOpen={isDailyCopilotOpen}
        onClose={() => setIsDailyCopilotOpen(false)}
        title={`Giornata del ${selectedDate}`}
        noteCopilota={dailyCopilotNoteStr}
        canEdit={canEdit}
        onSave={async (notes) => {
          const saveDate = selectedDate;
          try {
            const allNotes = await storageService.getNote();
            const result = buildDailyCopilotSavePayload({
              selectedDate: saveDate,
              notesText: notes,
              existingNotes: allNotes
            });
            if (result.action === 'save') {
              await storageService.saveNota(result.payload);
            }
            if (selectedDateRef.current === saveDate) {
              const savedText = result.action === 'save' ? result.payload.content : '';
              setDailyCopilotState({
                date: saveDate,
                id: result.action === 'save' ? result.noteId : null,
                text: savedText
              });
              await fetchDailyCopilotNote(saveDate);
            }
            setIsDailyCopilotOpen(false);
          } catch (err) {
            console.error('Errore salvataggio nota copilota di giornata', err);
          }
        }}
      />



      {/* MODALE SPESA RAPIDA */}
      <Modal
        isOpen={isQuickExpenseOpen}
        onClose={() => setIsQuickExpenseOpen(false)}
        title="💳 Nuova Spesa Rapida"
        accentVariant="emerald"
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="quick-expense-title" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Descrizione *</label>
            <input
              id="quick-expense-title"
              type="text"
              autoFocus
              value={quickExpenseTitle}
              onChange={e => setQuickExpenseTitle(e.target.value)}
              placeholder="es. Cena al porto, Souvenir, Transfer..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] bg-white dark:bg-slate-800"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label htmlFor="quick-expense-amount" className="text-xs font-bold text-slate-700 dark:text-slate-300">Importo *</label>
              <ExpenseCategoryChip value={quickExpenseCategory} onChange={setQuickExpenseCategoryChoice} disabled={quickExpenseSaving} />
            </div>
            <div className="flex gap-2">
              <select
                value={quickExpenseCurrency}
                aria-label="Valuta spesa rapida"
                onChange={e => setQuickExpenseCurrency(e.target.value as QuickExpenseCurrency)}
                className="px-2 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] shrink-0"
              >
                <option value="EUR">🇪🇺 EUR</option>
                <option value="NZD">🇳🇿 NZD</option>
                <option value="AUD">🇦🇺 AUD</option>
                <option value="PHP">🇵🇭 PHP</option>
              </select>
              <input
                id="quick-expense-amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={quickExpenseAmount}
                onChange={e => setQuickExpenseAmount(e.target.value)}
                placeholder="0.00"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] bg-white dark:bg-slate-800"
              />
            </div>
            {quickExpenseCurrency !== 'EUR' && quickAmountNum > 0 && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 px-1 font-medium">
                ≈ <span className="font-bold text-[#FF6B5F]">{quickEur.toFixed(2)} €</span>
                <span className="opacity-70"> (tasso approx. 1€ = {QUICK_EXPENSE_RATES[quickExpenseCurrency]} {quickExpenseCurrency})</span>
              </p>
            )}
          </div>

          <div>
            <label htmlFor="quick-expense-date" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Data della spesa *</label>
            <div className="flex items-center gap-2">
              <input
                id="quick-expense-date"
                type="date"
                required
                value={quickExpenseDate}
                onChange={e => setQuickExpenseDate(e.target.value)}
                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-white bg-white dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-[#FF6B5F]"
              />
              <button type="button" onClick={() => setQuickExpenseDate(getLocalIsoDate(new Date()))} className="shrink-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200">Oggi</button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setIsQuickExpenseOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Annulla
            </button>
            <button
              type="button"
              onClick={handleSaveQuickExpense}
              disabled={quickExpenseSaving || !quickExpenseTitle.trim() || !quickExpenseAmount || !hasValidQuickExpenseDate}
              className="px-5 py-2 rounded-xl text-xs font-bold bg-[#FF6B5F] hover:bg-[#e85c50] text-white shadow-xs transition-colors cursor-pointer disabled:opacity-50"
            >
              {quickExpenseSaving ? 'Salvo...' : 'Aggiungi Spesa'}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={Boolean(pendingCardDelete)}
        title="Conferma eliminazione"
        message={`Vuoi davvero eliminare ${pendingCardDelete?.label || 'questo elemento'}?`}
        confirmLabel="Elimina"
        cancelLabel="Annulla"
        isDestructive={true}
        onConfirm={async () => {
          const target = pendingCardDelete;
          setPendingCardDelete(null);
          if (target) await target.onConfirm();
        }}
        onCancel={() => setPendingCardDelete(null)}
      />
    </div>
  );
}
