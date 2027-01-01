import ManagedCardPrice from '../../components/cards/ManagedCardPrice';
import { auth } from '../../firebase';
import { cancelledActivityNet, refundStatusLabel, priceEntityAsActivity, type PriceCategory } from '../../utils/activityCancellation';
import type { ActivityCancellation } from '../../types';
import ExpenseCategoryChip from '../../components/budget/ExpenseCategoryChip';
import DepositTracker, { type TrackedDeposit } from '../../components/budget/DepositTracker';
import { depositId, isZeroDeposit, retainedDepositExpense, type DepositCategory, type DepositRecord, type DepositUpdate } from '../../utils/depositTracker';
import { manualExpenseCategoryChoice, manualExpenseCategoryFields, resolveManualExpenseCategory, type ManualExpenseCategory } from '../../utils/manualExpenseCategory';
import DailyPaidTimeline from '../../components/budget/DailyPaidTimeline';
import { resolveExpenseDay, type DailyPaidRow } from '../../utils/dailyPaidTimeline';
import CurrencyAmountInput from '../../components/common/CurrencyAmountInput';
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { storageService, notifyDataChanged, type TripBudgetGoal } from "../../storage/storageService";
import type { Spesa, StatoSpesa, CategoriaSpesa } from "../../types";
import { Search, ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import Modal from "../../components/common/Modal";

import { formatDate } from '../../utils/tripDates';
import { resolvePaymentInfo, resolveCauzioneInfo } from '../../utils/priceHelper';
import { buildEurSavePatch, fetchEcbExchangeRate, normalizeFinancialFieldsToEur, roundEur } from '../../services/currencyService';
import { prepareBudgetCurrencySnapshot } from '../../utils/budgetCurrency';
import { restaurantPaidAmount, restaurantRecordedCost } from '../../utils/restaurantMoney';
import { budgetActualPrice } from '../../utils/budgetActualPrice';
import { canHideFreePhotoSpot } from '../../utils/budgetPhotoSpot';
import { getActiveTripId } from '../../storage/indexedDB';
import { getActiveSyncService } from '../../storage/syncService';
import { withTimeout } from '../../utils/withTimeout';
import { SUPPORTED_CURRENCIES, type ExchangeRateQuote } from '../../services/currencyService';
import { groupCountryExpenses } from '../../utils/budgetCountry';
import { buildDisplayLedger, currencyUnits, displayPayment, getDisplayExchangeRate } from '../../utils/budgetDisplay';

// ============================================================================
// TIPI & COSTANTI
// ============================================================================

export interface UnifiedExpense {
  cancellation?: ActivityCancellation;
  refundEur?: number;
  fromDepositTracker?: boolean;
  countryReferenceDate?: string | null;
  id: string;
  category: 'trasporti' | 'alloggi' | 'attivita' | 'ristoranti' | 'shopping' | 'altro';
  source?: 'standalone' | 'shopping';
  subcategory?: string;
  subcategoryIcon?: string;
  title: string;
  date?: string;
  cost: number;
  paidAmount: number;
  paid: boolean;
  isEstimatedConversion?: boolean;
  conversionSummary?: string;
  isCurrencyUnresolved?: boolean;
  isTotalUnknown?: boolean;
  unverifiedRawText?: string;
  rawItem: any;
  currencyProjection?: any;
  currencyIssue?: string;
}

export const expenseStorageCategory = (item: UnifiedExpense): CategoriaSpesa =>
  item.source === 'standalone' ? 'altro' : item.source === 'shopping' ? 'shopping' : item.category;

const expenseEditValues = (item: UnifiedExpense) => ({
  cost: !item.isTotalUnknown && item.cost > 0 ? item.cost.toFixed(2) : '',
  paid: item.paidAmount > 0 ? item.paidAmount.toFixed(2) : item.paid ? item.cost.toFixed(2) : '0',
  status: item.paid ? 'saldato' as const : 'da_saldare' as const,
  category: item.source === 'standalone' ? manualExpenseCategoryChoice(item.rawItem) : null,
});
type DailyExpenseEdit = { key: string; tripId: string; revision?: number; createdAt?: number; initial: ReturnType<typeof expenseEditValues> };

const expenseRowKey = (item: UnifiedExpense) => `${item.fromDepositTracker ? "deposit" : expenseStorageCategory(item)}:${item.id}`;
const isEditableExpense = (item: UnifiedExpense) => !item.cancellation && !item.fromDepositTracker;

const CATEGORY_CONFIG: Record<
  CategoriaSpesa | "shopping",
  { label: string; icon: string; color: string; bg: string; border: string; text: string }
> = {
  trasporti: {
    label: "Trasporti",
    icon: "✈️",
    color: "bg-sky-500",
    bg: "bg-sky-50 dark:bg-sky-950/40",
    border: "border-sky-200 dark:border-sky-800/50",
    text: "text-sky-800 dark:text-sky-300",
  },
  alloggi: {
    label: "Alloggi",
    icon: "🏨",
    color: "bg-purple-500",
    bg: "bg-purple-50 dark:bg-purple-950/40",
    border: "border-purple-200 dark:border-purple-800/50",
    text: "text-purple-700 dark:text-purple-300",
  },
  attivita: {
    label: "Attività",
    icon: "🎟️",
    color: "bg-amber-500",
    bg: "bg-amber-50 dark:bg-amber-950/40",
    border: "border-amber-200 dark:border-amber-800/50",
    text: "text-amber-800 dark:text-amber-300",
  },
  ristoranti: {
    label: "Ristoranti",
    icon: "🍽️",
    color: "bg-amber-600",
    bg: "bg-amber-100 dark:bg-amber-950/50",
    border: "border-amber-300 dark:border-amber-700/50",
    text: "text-amber-900 dark:text-amber-200",
  },
  shopping: {
    label: "Shopping",
    icon: "🛍️",
    color: "bg-pink-500",
    bg: "bg-pink-50 dark:bg-pink-950/40",
    border: "border-pink-200 dark:border-pink-800/50",
    text: "text-pink-700 dark:text-pink-300",
  },
  altro: {
    label: "Extra",
    icon: "📦",
    color: "bg-slate-500",
    bg: "bg-slate-50 dark:bg-slate-800/60",
    border: "border-slate-200 dark:border-slate-700",
    text: "text-slate-700 dark:text-slate-300",
  },
};


const formatEuro = (val: number): string => {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
  }).format(val);
};

interface Props {
  onBack?: () => void;
}

type BudgetCheckpoint = {
  scope: string;
  collections: Awaited<ReturnType<typeof prepareBudgetCurrencySnapshot>>;
  budget: TripBudgetGoal | null;
  deposits: DepositRecord[];
};
// One active editor session only. Don't persist another copy of private bookings.
let lastBudgetCheckpoint: BudgetCheckpoint | null = null;

const budgetScope = () => JSON.stringify([getActiveTripId(), storageService.getDeviceRole(), auth?.currentUser?.uid ?? null]);

export default function SpeseBudgetView(props: Props) {
  const scope = budgetScope();
  if (lastBudgetCheckpoint?.scope !== scope) lastBudgetCheckpoint = null;
  return <TripBudgetContent key={scope} {...props} />;
}

function TripBudgetContent({ onBack: _onBack }: Props) {
  const [deviceRole] = useState(() => storageService.getDeviceRole());
  const canEdit = deviceRole === 'guida' || deviceRole === 'copilota' || (deviceRole as any) === 'sposi';
  const [checkpoint] = useState(() => canEdit ? lastBudgetCheckpoint : null);

  const [spese, setSpese] = useState<Spesa[]>(() => checkpoint?.collections.spese ?? []);
  const [trasporti, setTrasporti] = useState<any[]>(() => checkpoint?.collections.trasporti ?? []);
  const [alloggi, setAlloggi] = useState<any[]>(() => checkpoint?.collections.alloggi ?? []);
  const [attivita, setAttivita] = useState<any[]>(() => checkpoint?.collections.attivita ?? []);
  const [ristoranti, setRistoranti] = useState<any[]>(() => checkpoint?.collections.ristoranti ?? []);
  const [shoppingItemsList, setShoppingItemsList] = useState<any[]>(() => checkpoint?.collections.shopping ?? []);

  // Filtri e Modali
  const [budgetView, setBudgetView] = useState<'categories' | 'daily' | 'countries'>('categories');
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoriaSpesa | "tutte" | "shopping" | "da_saldare" | "saldato">("tutte");
  const [drillDownCategory, setDrillDownCategory] = useState<CategoriaSpesa | "shopping" | null>(null);

  // Target Budget
  const [targetBudget, setTargetBudget] = useState<TripBudgetGoal | null>(() => checkpoint?.budget ?? null);
  const [depositRecords, setDepositRecords] = useState<DepositRecord[]>(() => checkpoint?.deposits ?? []);
  const [depositUnavailable, setDepositUnavailable] = useState(false);
  const [isBudgetModalOpen, setIsBudgetModalOpen] = useState(false);
  const [budgetInput, setBudgetInput] = useState("");
  const [budgetSaveError, setBudgetSaveError] = useState("");
  const [displayCurrency, setDisplayCurrency] = useState<string>('EUR');
  const [displayQuote, setDisplayQuote] = useState<ExchangeRateQuote | null>(null);
  const [displayRateLoading, setDisplayRateLoading] = useState(false);

  // Nuova Spesa
  const [isNewExpenseModalOpen, setIsNewExpenseModalOpen] = useState(false);
  const [newExpenseTitle, setNewExpenseTitle] = useState("");
  const [newExpenseAmount, setNewExpenseAmount] = useState("");
  const [newExpenseDate, setNewExpenseDate] = useState("");
  const [newExpenseCategory, setNewExpenseCategory] = useState<ManualExpenseCategory | null>(null);
  const resolvedNewExpenseCategory = resolveManualExpenseCategory(newExpenseTitle, newExpenseCategory);
  const [newExpensePaid, setNewExpensePaid] = useState(true);
  const [isSavingExpense, setIsSavingExpense] = useState(false);

  // Editor Inline
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingItemCost, setEditingItemCost] = useState("");
  const [editingItemPaidAmount, setEditingItemPaidAmount] = useState("");
  const [editingItemStatus, setEditingItemStatus] = useState<StatoSpesa>("saldato");
  const [editingExpenseCategory, setEditingExpenseCategory] = useState<ManualExpenseCategory | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [dailyEdit, setDailyEdit] = useState<DailyExpenseEdit | null>(null);
  const [dailyExpenseTitle, setDailyExpenseTitle] = useState("");
  const [dailyEditError, setDailyEditError] = useState('');
  const dailyDeleting = useRef(false);
  const inlineInputRef = useRef<HTMLInputElement>(null);

  // ============================================================================
  // CARICAMENTO E AUTO-FIX
  // ============================================================================
  const [isLoadingExpenses, setIsLoadingExpenses] = useState(true);
  const [expenseLoadFailed, setExpenseLoadFailed] = useState(false);
  const [hasLoadedExpenses, setHasLoadedExpenses] = useState(false);
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine);
  const [cloudSyncFailed, setCloudSyncFailed] = useState(false);
  const expenseLoadSequence = useRef(0);
  const readingExpenseSequence = useRef<number | null>(null);
  const awaitingCloudSnapshot = useRef<Promise<void> | null>(null);
  const [hasLocalRows, setHasLocalRows] = useState(Boolean(checkpoint));
  const [waitingForSync, setWaitingForSync] = useState(false);

  const hasPublished = useRef(Boolean(checkpoint));
  const publishedDeposits = useRef<DepositRecord[]>(checkpoint?.deposits ?? []);
  const lastReadFailed = useRef(false);
  const isExpenseSummaryPending = !hasLoadedExpenses && !checkpoint;
  const displayReady = displayCurrency === 'EUR' || (!displayRateLoading && displayQuote?.currency === displayCurrency);
  const displayRate = displayCurrency === 'EUR' ? 1 : displayReady ? displayQuote!.rate : 0;
  const formatDisplayValue = (amount: number) => displayReady ? new Intl.NumberFormat('it-IT', { style: 'currency', currency: displayCurrency }).format(amount) : '—';
  const convertDisplay = (amount: number) => currencyUnits(amount * displayRate, displayCurrency);
  const formatSummary = (amount: number) => isExpenseSummaryPending ? (expenseLoadFailed ? '—' : '…') : formatDisplayValue(amount);
  useEffect(() => {
    let cancelled = false;
    if (displayCurrency === 'EUR') { setDisplayRateLoading(false);setDisplayQuote(null);return; }
    setDisplayRateLoading(true);
    getDisplayExchangeRate(displayCurrency, isOffline).then(quote => { if (!cancelled) { setDisplayQuote(quote);setDisplayRateLoading(false); } });
    return () => { cancelled = true; };
  }, [displayCurrency, isOffline]);

  const loadAllData = useCallback(async () => {
    const sequence = ++expenseLoadSequence.current;
    const tripId = getActiveTripId();
    const scope = budgetScope();
    const isCurrent = () => sequence === expenseLoadSequence.current && scope === budgetScope();
    const getPendingCloud = () => getActiveSyncService()?.getPendingBudgetSync(tripId) ?? null;
    readingExpenseSequence.current = sequence;
    setIsLoadingExpenses(true);
    setExpenseLoadFailed(false);
    const applyLocalRows = (eur: Awaited<ReturnType<typeof prepareBudgetCurrencySnapshot>>) => {
      setSpese(eur.spese);
      setTrasporti(eur.trasporti);
      setAlloggi(eur.alloggi);
      setAttivita(eur.attivita);
      setRistoranti(eur.ristoranti);
      setShoppingItemsList(eur.shopping);
      setHasLocalRows(true);
    };
    try {
      const waitForBudgetSync = (pending: Promise<void>) => {
        awaitingCloudSnapshot.current = pending;
        setWaitingForSync(true);
        const refreshAfterSync = () => { if (isCurrent()) void loadAllData(); };
        void pending.then(refreshAfterSync, refreshAfterSync);
      };
      const showLocalRowsWithoutTotals = async () => {
        if (hasPublished.current) return;
        const local = await withTimeout(storageService.getBudgetCollections(tripId), 2500, null);
        if (!local || !isCurrent()) return;
        const projected = await prepareBudgetCurrencySnapshot(local, { tripId, offline: true });
        if (isCurrent()) applyLocalRows(projected);
      };
      const pendingSync = getPendingCloud();
      if (pendingSync) {
        waitForBudgetSync(pendingSync);
        // Immediate local rows, but never publish a candidate total from a partial pull.
        await showLocalRowsWithoutTotals();
        return;
      }
      awaitingCloudSnapshot.current = null;
      setWaitingForSync(false);
      if (!isCurrent()) return;
      const sync = getActiveSyncService();
      if (sync?.isBudgetRefreshIncomplete?.(tripId)) {
        await showLocalRowsWithoutTotals();
        throw new Error('Incomplete budget sync');
      }
      const budgetSyncRevision = sync?.getBudgetSyncRevision(tripId) ?? 0;
      const snapshot = await withTimeout(
        Promise.all([
          storageService.getBudgetCollections(tripId),
          storageService.getTripBudget(),
          withTimeout(storageService.getDepositTracker(tripId), 1500, null),
        ]), 4000, null,
      );
      if (!snapshot) throw new Error('Incomplete budget read');
      const [collections, budget, deposits] = snapshot;
      if (!isCurrent()) return;
      const eur = await prepareBudgetCurrencySnapshot(collections, {
        tripId, quoteResolver: currency => fetchEcbExchangeRate(currency, 1800),
      });
      if (!isCurrent()) return;
      const newSync = getPendingCloud();
      if (newSync) {
        waitForBudgetSync(newSync);
        if (!hasPublished.current) applyLocalRows(eur);
        return;
      }
      // A whole financial pull may have started and ended while FX was resolving.
      // Discard that candidate just like a read known to overlap the pull.
      const currentSync = getActiveSyncService();
      if (sync !== currentSync || budgetSyncRevision !== (currentSync?.getBudgetSyncRevision(tripId) ?? 0)) {
        void loadAllData();
        return;
      }
      applyLocalRows(eur);
      setTargetBudget(budget);
      if (deposits !== null) {
        publishedDeposits.current = deposits;
        setDepositRecords(deposits);
      }
      setDepositUnavailable(deposits === null);
      if (canEdit && deposits !== null) {
        lastBudgetCheckpoint = { scope, collections: eur, budget, deposits: publishedDeposits.current };
      }
      hasPublished.current = true;
      lastReadFailed.current = false;
      setHasLoadedExpenses(true);
    } catch {
      if (isCurrent()) {
        lastReadFailed.current = true;
        setExpenseLoadFailed(true);
      }
    } finally {
      if (readingExpenseSequence.current === sequence) readingExpenseSequence.current = null;
      if (isCurrent()) setIsLoadingExpenses(false);
    }
  }, [canEdit]);

  const retryBudgetLoad = () => {
    const tripId = getActiveTripId();
    const sync = getActiveSyncService();
    if (!isOffline && sync?.isBudgetRefreshIncomplete?.(tripId)) {
      void sync.syncBidirectional({ force: false, reason: 'budget_retry' });
    }
    void loadAllData();
  };

  useEffect(() => {
    void loadAllData();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let lastBudgetMutation = 0;
    const scheduleRead = (invalidate = true) => {
      if (invalidate) expenseLoadSequence.current += 1;
      // Coalesce on a fixed deadline. A stream of sync events must not keep pushing the read back.
      if (timeoutId !== null) return;
      timeoutId = setTimeout(() => {
        timeoutId = null;
        void loadAllData();
      }, 180);
    };
    const handleStorageChange = (event: Event) => {
      const key = (event as StorageEvent).key;
      if (key && key !== 'roadbook_trip_config' && key !== 'houni_trip_id') return;
      scheduleRead();
    };
    const handleDataMutation = (event: Event) => {
      const details = (event as CustomEvent).detail;
      const entity = details?.entityType;
      if (entity && !['all', 'spese', 'trasporti', 'alloggi', 'attivita', 'ristoranti', 'shopping', 'note', 'settings'].includes(entity)) return;
      // Full-sync changes are already coordinated by the reader waiting for that very pull.
      if (details?.source === 'cloud' && awaitingCloudSnapshot.current) return;
      lastBudgetMutation = Date.now();
      scheduleRead();
    };
    const handleCloudSynced = (event: Event) => {
      setCloudSyncFailed(false);
      if (awaitingCloudSnapshot.current) return;
      const details = (event as CustomEvent).detail;
      if (!details && Date.now() - lastBudgetMutation < 1200) return; // Listener echo after granular mutations.
      if (details && (details.pulledCount ?? 0) <= 0 && (details.deletedCount ?? 0) <= 0
        && hasPublished.current && !lastReadFailed.current) return;
      scheduleRead();
    };
    const handleCloudIdle = () => {
      setCloudSyncFailed(false);
      // Do not cancel a first read already waiting for sync or exchange rates.
      if (lastReadFailed.current && !awaitingCloudSnapshot.current && readingExpenseSequence.current === null) scheduleRead(false);
    };
    const handleCloudSyncError = () => setCloudSyncFailed(true);
    const handleOffline = () => {
      setIsOffline(true);
      awaitingCloudSnapshot.current = null;
      scheduleRead();
    };
    const handleOnline = () => {
      setIsOffline(false);
      scheduleRead();
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('roadbook_data_mutated', handleDataMutation);
    window.addEventListener('roadbook_cloud_synced', handleCloudSynced);
    window.addEventListener('roadbook_cloud_sync_idle', handleCloudIdle);
    window.addEventListener('roadbook_cloud_sync_error', handleCloudSyncError);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      expenseLoadSequence.current += 1;
      awaitingCloudSnapshot.current = null;
      if (timeoutId !== null) clearTimeout(timeoutId);
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('roadbook_data_mutated', handleDataMutation);
      window.removeEventListener('roadbook_cloud_synced', handleCloudSynced);
      window.removeEventListener('roadbook_cloud_sync_idle', handleCloudIdle);
      window.removeEventListener('roadbook_cloud_sync_error', handleCloudSyncError);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [loadAllData]);

  // ============================================================================
  // MAPPATURA CENTRALIZZATA (UnifiedExpense)
  // ============================================================================
  const buildPaymentInput = (item: any, rawCost: any) => ({
    cost: rawCost,
    depositPaid: item.depositPaid || item.acconto || item.amountPaid,
    paymentStatus: item.paymentStatus,
    status: item.status,
    completed: item.completed,
    packageIncluded: item.packageIncluded,
    currencyUncertain: item.currencyUncertain,
    conversionType: item.conversionType,
    depositConversionType: item.depositConversionType,
    originalCurrency: item.originalCurrency,
    originalCost: item.originalCost,
    originalDepositPaid: item.originalDepositPaid,
    exchangeRate: item.exchangeRate,
    exchangeRateDate: item.exchangeRateDate,
    exchangeRateSource: item.exchangeRateSource,
  });

  const cauzioniList = useMemo<TrackedDeposit[]>(() => {
    const rows = new Map<string, TrackedDeposit>();
    const scan = (list: any[], category: DepositCategory, title: (x: any) => string) => {
      for (const projected of list) {
        const x = projected.__budgetOriginalItem || projected;
        if (!x.id) continue;
        const terms = resolveCauzioneInfo(category === 'alloggi' && !x.cauzione && x.deposit ? { ...x, cauzione: x.deposit } : x);
        if (!terms || isZeroDeposit(terms.rawText, x.originalCauzione)) continue;
        const id = depositId(category, x.id);
        rows.set(id, { id, category, bookingId: x.id, title: title(x), rawText: terms.rawText, booking: x });
      }
    };
    scan(trasporti, 'trasporti', t => t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`);
    scan(alloggi, 'alloggi', a => a.name || a.title || 'Alloggio');
    scan(attivita, 'attivita', a => a.title || a.name || 'Attività');
    for (const record of depositRecords) {
      // A tracked hold still exists even if the original card or its terms are removed later.
      const current = rows.get(record.id);
      rows.set(record.id, { ...record, ...current, record });
    }
    return [...rows.values()];
  }, [trasporti, alloggi, attivita, depositRecords]);

  const saveDeposit = async (row: TrackedDeposit, update: DepositUpdate) => {
    const tripId = getActiveTripId();
    const saved = await storageService.saveDepositTracker(tripId, row, update, row.record?.updatedAt ?? null);
    if (getActiveTripId() === tripId) setDepositRecords(prev => [...prev.filter(record => record.id !== saved.id), saved]);
  };

  const unifiedExpenses = useMemo<UnifiedExpense[]>(() => {
    const list: UnifiedExpense[] = [];

    const addToList = (items: any[], cat: string, titleField1: string, titleField2: string, dateField: string, costField: string, altCostField: string) => {
      items.forEach((item) => {
        const rawCost = cat === 'ristoranti' ? restaurantRecordedCost(item) : item.currencyUncertain
          ? (item.cost ?? (item.originalCost !== undefined
            ? `${item.originalCost} ${item.originalCurrency || ''}` : item[costField]))
          : (item[costField] ?? item[altCostField]);
        const paymentInput = buildPaymentInput(item, rawCost);
        if (cat === 'altro' && (item.status === 'saldato' || item.status === 'da_saldare')) paymentInput.paymentStatus = item.status;
        if (cat === 'ristoranti') paymentInput.depositPaid = restaurantPaidAmount(item);
        const paymentInfo = resolvePaymentInfo(paymentInput);
        const cancellation: ActivityCancellation | undefined = item.cancellation || undefined;

        const getSubcategoryInfo = (entity: any, category: string): { name: string; icon: string } => {
          if (category === 'trasporti') {
            const tType = (entity.type || 'volo').toLowerCase();
            switch (tType) {
              case 'volo': return { name: 'Voli', icon: '✈️' };
              case 'traghetto': return { name: 'Traghetti', icon: '⛴️' };
              case 'taxi': return { name: 'Taxi', icon: '🚕' };
              case 'auto': return { name: 'Noleggio Auto', icon: '🚗' };
              case 'camper': return { name: 'Camper / Van', icon: '🚐' };
              case 'transfer': return { name: 'Transfer / Bus', icon: '🚌' };
              case 'treno': return { name: 'Treni', icon: '🚆' };
              default: return { name: 'Altri Trasporti', icon: '🚗' };
            }
          }
          if (category === 'alloggi') {
            const sub = entity.sottocategoria || 'Hotel';
            switch (sub) {
              case 'Hotel': return { name: 'Hotel', icon: '🏨' };
              case 'B&B': return { name: 'B&B', icon: '🏡' };
              case 'Appartamento': return { name: 'Appartamenti', icon: '🏢' };
              case 'Campeggio/Piazzola': return { name: 'Campeggi / Piazzole', icon: '⛺' };
              default: return { name: sub || 'Alloggi', icon: '🛏️' };
            }
          }
          if (category === 'attivita') {
            const sub = entity.category || entity.sottocategoria || 'Tour & Escursioni';
            return { name: sub, icon: '🎟️' };
          }
          if (category === 'ristoranti') {
            const sub = (entity.sottocategoria || 'Cena').toLowerCase();
            if (sub.includes('colazione')) return { name: 'Colazioni', icon: '☕' };
            if (sub.includes('pranzo')) return { name: 'Pranzi', icon: '🥗' };
            if (sub.includes('cena')) return { name: 'Cene', icon: '🍷' };
            if (sub.includes('aperitivo')) return { name: 'Aperitivi', icon: '🍹' };
            if (sub.includes('street')) return { name: 'Street Food', icon: '🌮' };
            return { name: entity.sottocategoria || 'Ristoranti', icon: '🍽️' };
          }
          if (category === 'shopping') {
            const sub = entity.sottocategoria || entity.scopo || 'Souvenir & Regali';
            // Keep persisted legacy category values unchanged. Both labels describe groceries.
            if (typeof sub === 'string' && ['cambusa', 'alimentari', 'spesa alimentare'].includes(sub.trim().toLowerCase())) {
              return { name: 'Spesa alimentare', icon: '🛒' };
            }
            return { name: sub, icon: '🛍️' };
          }
          return { name: entity.category || 'Spese Varie', icon: '📦' };
        };

        const source = cat === 'altro' ? 'standalone' as const : cat === 'shopping' ? 'shopping' as const : undefined;
        const isFuel = source === 'standalone'
          ? item.category === 'trasporti' && item.subcategory === 'carburante'
          : source === 'shopping' && item.sottocategoria?.trim().toLowerCase() === 'carburante';
        const explicitCategory = typeof item.category === 'string' && Object.hasOwn(CATEGORY_CONFIG, item.category)
          ? item.category as CategoriaSpesa : 'altro';
        const group = isFuel ? 'trasporti' : (source === 'standalone' ? explicitCategory : cat as CategoriaSpesa);
        const subInfo = isFuel
          ? { name: 'Carburante', icon: '⛽' }
          : source === 'standalone' ? { name: '', icon: '' } : getSubcategoryInfo(item, cat);

        if (paymentInfo.isCurrencyUnresolved && cancellation?.refundStatus !== 'nessun_addebito') {
          list.push({
            id: item.id,
            cancellation,
            category: group,
            source,
            subcategory: subInfo.name,
            subcategoryIcon: subInfo.icon,
            title: item[titleField1] || item[titleField2] || 'Senza titolo',
            date: item[dateField] || item.startDate || item.checkIn || item.data,
            cost: 0,
            paidAmount: 0,
            paid: false,
            isCurrencyUnresolved: true,
            unverifiedRawText: paymentInfo.unverifiedRawText,
            conversionSummary: item.__budgetConversionSummary || paymentInfo.conversionSummary,
            rawItem: item.__budgetOriginalItem || item,
            currencyProjection: item.__budgetOriginalItem ? item : undefined,
            currencyIssue: item.__budgetCurrencyIssue,
          });
          return;
        }

        if (cancellation) {
          const { net, refund } = cancelledActivityNet(paymentInfo, cancellation);
          list.push({
            id: item.id, category: group, source, subcategory: subInfo.name, subcategoryIcon: subInfo.icon,
            title: item[titleField1] || item[titleField2] || 'Senza titolo',
            date: item[dateField] || item.startDate || item.checkIn || item.data,
            cost: net, paidAmount: net, paid: true, cancellation, refundEur: refund,
            isEstimatedConversion: cancellation.refundStatus !== 'nessun_addebito' && paymentInfo.isEstimatedConversion,
            rawItem: item.__budgetOriginalItem || item,
            currencyProjection: item.__budgetOriginalItem ? item : undefined,
            currencyIssue: item.__budgetCurrencyIssue,
          });
          return;
        }

        // Se è gratuito o incluso nel pacchetto, non è una spesa da saldare né un costo a carico del viaggiatore
        if (paymentInfo.isFree || paymentInfo.isPackageIncluded) {
          list.push({
            id: item.id,
            category: group,
            source,
            subcategory: subInfo.name,
            subcategoryIcon: subInfo.icon,
            title: item[titleField1] || item[titleField2] || 'Senza titolo',
            date: item[dateField] || item.startDate || item.checkIn || item.data,
            cost: 0,
            paidAmount: 0,
            paid: true,
            rawItem: item.__budgetOriginalItem || item,
            currencyProjection: item.__budgetOriginalItem ? item : undefined,
            currencyIssue: item.__budgetCurrencyIssue,
          });
          return;
        }

        const costNum = paymentInfo.costNum;
        if (costNum > 0) {
          const paidAmount = paymentInfo.paidNum;
          const isPaid = !paymentInfo.isTotalUnknown && (paymentInfo.isPaid || paidAmount >= costNum);

          list.push({
            id: item.id,
            category: group,
            source,
            subcategory: subInfo.name,
            subcategoryIcon: subInfo.icon,
            title: item[titleField1] || item[titleField2] || 'Senza titolo',
            date: item[dateField] || item.startDate || item.checkIn || item.data,
            cost: costNum,
            paidAmount: paidAmount,
            paid: isPaid,
            isTotalUnknown: paymentInfo.isTotalUnknown,
            isEstimatedConversion: paymentInfo.isEstimatedConversion,
            conversionSummary: item.__budgetConversionSummary || paymentInfo.conversionSummary,
            rawItem: item.__budgetOriginalItem || item,
            currencyProjection: item.__budgetOriginalItem ? item : undefined,
            currencyIssue: item.__budgetCurrencyIssue,
          });
        }
      });
    };

    addToList(spese, 'altro', 'title', 'notes', 'date', 'amount', 'amount');
    
    // Custom per trasporti con deduplicazione tratte multi-giorno
    const seenFlightTickets = new Set<string>();

    trasporti.forEach((t) => {
      const tType = (t.type || 'volo').toLowerCase();
      const carrierStr = (t.carrier || '').toLowerCase();

      // Salta tratte di prosecuzione / coincidenza che si ripercuotono su più giorni
      if (carrierStr.includes('prosecuzione') || carrierStr.includes('coincidenza')) {
        return;
      }

      const paymentInfo = resolvePaymentInfo(buildPaymentInput(t, t.cost));
      // A free/included continuation can precede the priced leg in storage order.
      // Reserve a shared ticket only for a row that actually enters the ledger.
      const ticketKey = tType === 'volo' ? (t.bookingCode?.trim() || t.pnr?.trim() || '').toLowerCase() : '';
      if (ticketKey && seenFlightTickets.has(ticketKey)) return;
      const reserveTicket = () => { if (ticketKey) seenFlightTickets.add(ticketKey); };

      let subName = 'Voli';
      let subIcon = '✈️';
      if (tType === 'traghetto') { subName = 'Traghetti'; subIcon = '⛴️'; }
      else if (tType === 'taxi') { subName = 'Taxi'; subIcon = '🚕'; }
      else if (tType === 'auto') { subName = 'Noleggio Auto'; subIcon = '🚗'; }
      else if (tType === 'camper') { subName = 'Camper / Van'; subIcon = '🚐'; }
      else if (tType === 'transfer') { subName = 'Transfer / Bus'; subIcon = '🚌'; }
      else if (tType === 'treno') { subName = 'Treni'; subIcon = '🚆'; }

      const cancellation = t.cancellation || undefined;
      if (cancellation && (!paymentInfo.isCurrencyUnresolved || cancellation.refundStatus === 'nessun_addebito')) {
        reserveTicket();
        const { net, refund } = cancelledActivityNet(paymentInfo, cancellation);
        list.push({ id: t.id, category: 'trasporti', subcategory: subName, subcategoryIcon: subIcon,
          title: t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`, date: t.date || t.startDate,
          cost: net, paidAmount: net, paid: true, cancellation, refundEur: refund,
          isEstimatedConversion: cancellation.refundStatus !== 'nessun_addebito' && paymentInfo.isEstimatedConversion,
          rawItem: t.__budgetOriginalItem || t, currencyProjection: t.__budgetOriginalItem ? t : undefined,
          currencyIssue: t.__budgetCurrencyIssue });
        return;
      }
      if (paymentInfo.isCurrencyUnresolved) {
        reserveTicket();
        list.push({
          id: t.id,
          cancellation,
          category: 'trasporti',
          subcategory: subName,
          subcategoryIcon: subIcon,
          title: t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`,
          date: t.date || t.startDate,
          cost: 0,
          paidAmount: 0,
          paid: false,
          isCurrencyUnresolved: true,
          unverifiedRawText: paymentInfo.unverifiedRawText,
          conversionSummary: t.__budgetConversionSummary || paymentInfo.conversionSummary,
          rawItem: t.__budgetOriginalItem || t,
          currencyProjection: t.__budgetOriginalItem ? t : undefined,
          currencyIssue: t.__budgetCurrencyIssue,
        });
        return;
      }

      if (paymentInfo.isFree || paymentInfo.isPackageIncluded) {
        // Se è un volo gratuito/incluso (tratta di coincidenza o layover), non mostrare doppioni a 0€
        if (tType === 'volo') {
          return;
        }
        list.push({
          id: t.id,
          category: 'trasporti',
          subcategory: subName,
          subcategoryIcon: subIcon,
          title: t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`,
          date: t.date || t.startDate,
          cost: 0,
          paidAmount: 0,
          paid: true,
          rawItem: t.__budgetOriginalItem || t,
          currencyProjection: t.__budgetOriginalItem ? t : undefined,
          currencyIssue: t.__budgetCurrencyIssue,
        });
        return;
      }

      const costNum = paymentInfo.costNum;
      if (costNum > 0) {
        reserveTicket();
        const acconto = paymentInfo.paidNum;
        const isPaid = !paymentInfo.isTotalUnknown && (paymentInfo.isPaid || acconto >= costNum);
        list.push({
          id: t.id,
          category: 'trasporti',
          subcategory: subName,
          subcategoryIcon: subIcon,
          title: t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`,
          date: t.date || t.startDate,
          cost: costNum,
          paidAmount: acconto,
          paid: isPaid,
          isTotalUnknown: paymentInfo.isTotalUnknown,
          isEstimatedConversion: paymentInfo.isEstimatedConversion,
          conversionSummary: t.__budgetConversionSummary || paymentInfo.conversionSummary,
          rawItem: t.__budgetOriginalItem || t,
          currencyProjection: t.__budgetOriginalItem ? t : undefined,
          currencyIssue: t.__budgetCurrencyIssue,
        });
      }
    });

    addToList(alloggi, 'alloggi', 'name', 'title', 'checkIn', 'cost', 'cost');
    addToList(attivita, 'attivita', 'title', 'name', 'date', 'cost', 'cost');
    addToList(ristoranti, 'ristoranti', 'nome', 'name', 'date', 'budget', 'cost');
    addToList(shoppingItemsList, 'shopping', 'nome', 'name', 'date', 'budget', 'cost');

    for (const row of cauzioniList) {
      if (!row.record) continue;
      const retained = retainedDepositExpense(row.record);
      if (!retained) continue;
      list.push({
        id: row.id, category: row.category, subcategory: 'Cauzione trattenuta', subcategoryIcon: '🛡️',
        title: `Cauzione trattenuta · ${row.title}`, date: retained.date, cost: retained.eur, paidAmount: retained.eur, paid: true,
        fromDepositTracker: true, rawItem: row.booking,
        countryReferenceDate: [row.booking?.checkIn, row.booking?.date, row.booking?.startDate, row.booking?.data].find((date): date is string => typeof date === 'string') ?? null,
        currencyProjection: { originalCurrency: row.record.currency, originalCost: row.record.retainedAmount },
      });
    }

    // IDs are unique inside their source store, not across different expense categories.
    const uniqueMap = new Map<string, UnifiedExpense>();
    list.forEach(item => {
      if (item.id) {
        uniqueMap.set(expenseRowKey(item), item);
      }
    });
    // Filter only after ID deduplication so hiding a zero-cost row cannot
    // resurrect another row with the same legacy ID and change the totals.
    const uniqueList = Array.from(uniqueMap.values()).flatMap(expense => {
      const actual = expense.fromDepositTracker ? expense : budgetActualPrice(expense);
      return actual ? [actual] : [];
    }).filter(expense => !(
      !expense.cancellation && expense.category === 'attivita' && expense.cost === 0 && expense.paidAmount === 0 &&
      !expense.isCurrencyUnresolved &&
      canHideFreePhotoSpot(expense.rawItem, expense.currencyProjection ?? expense.rawItem)
    ));

    // Sort by date desc
    uniqueList.sort((a, b) => {
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1;
      if (!b.date) return -1;
      const isoA = ((a.date || '').split('-').length === 3 && (a.date || '').split('-')[0].length === 2 ? (a.date || '').split('-').reverse().join('-') : (a.date || ''));
      const isoB = ((b.date || '').split('-').length === 3 && (b.date || '').split('-')[0].length === 2 ? (b.date || '').split('-').reverse().join('-') : (b.date || ''));
      return new Date(isoA).getTime() - new Date(isoB).getTime();
    });

    return uniqueList;
  }, [spese, trasporti, alloggi, attivita, ristoranti, shoppingItemsList, cauzioniList]);

  const resolvedEurExpenses = useMemo(
    () => unifiedExpenses.filter((e) => !e.isCurrencyUnresolved),
    [unifiedExpenses]
  );

  const unresolvedExpenses = useMemo(
    () => unifiedExpenses.filter((e) => Boolean(e.isCurrencyUnresolved)),
    [unifiedExpenses]
  );

  const unknownTotalCount = resolvedEurExpenses.filter(e => e.isTotalUnknown).length;

  const editableDailyExpenses = useMemo(() => new Map(
    resolvedEurExpenses.filter(isEditableExpense).map(item => [expenseRowKey(item), item] as const)
  ), [resolvedEurExpenses]);

  const dailyPaidRows = useMemo<DailyPaidRow[]>(() => {
    return resolvedEurExpenses.flatMap((item) => {
      const paidAmount = roundEur(item.paidAmount || (item.paid ? item.cost : 0));
      if (paidAmount <= 0 || !Number.isFinite(paidAmount)) return [];
      const raw = item.rawItem;
      // Group by the itinerary/expense date already in HouniGo, not by the bank's charge date.
      // A retained deposit keeps its own date, never the linked booking's day.
      const expenseDay = resolveExpenseDay(item.date, item.fromDepositTracker || item.source === 'standalone' ? undefined : raw?.dayId);
      const money = item.currencyProjection ?? raw;
      const rawOriginalPaid = money?.originalDepositPaid ?? (item.paid ? money?.originalCost : undefined);
      const originalCurrencyRaw = money?.originalDepositPaid != null ? (money.originalDepositCurrency || money.originalCurrency) : money?.originalCurrency;
      const originalCurrency = typeof originalCurrencyRaw === 'string' ? originalCurrencyRaw.toUpperCase() : '';

      let originalAmountLabel: string | undefined;
      if (!item.cancellation && /^[A-Z]{3}$/.test(originalCurrency) && originalCurrency !== 'EUR' &&
          typeof rawOriginalPaid === 'number' && Number.isFinite(rawOriginalPaid) && rawOriginalPaid > 0) {
        originalAmountLabel = new Intl.NumberFormat('it-IT', { style: 'currency', currency: originalCurrency }).format(rawOriginalPaid);
      }
      const categoryLabel = item.subcategory === 'Carburante'
        ? 'Carburante' : CATEGORY_CONFIG[item.category].label;
      return [{
        id: expenseRowKey(item), title: item.title, paidAmount, expenseDay,
        editable: isEditableExpense(item),
        estimated: item.isEstimatedConversion, originalAmountLabel, categoryLabel
      }];
    });
  }, [resolvedEurExpenses]);

  // Filtro (solo spese EUR risolte nella lista principale)
  const filteredUnifiedExpenses = useMemo(() => {
    return resolvedEurExpenses.filter((e) => {
      const safeTitle = (e.title || '').toLowerCase();
      const matchesSearch = safeTitle.includes(searchTerm.toLowerCase());
      const matchesCat = (() => {
        if (selectedCategory === "tutte") return true;
        if (selectedCategory === "da_saldare") {
          const paid = e.paidAmount || (e.paid ? e.cost : 0);
          return e.isTotalUnknown || paid < e.cost;
        }
        if (selectedCategory === "saldato") {
          const paid = e.paidAmount || (e.paid ? e.cost : 0);
          return !e.isTotalUnknown && paid >= e.cost && e.cost > 0;
        }
        return e.category === selectedCategory;
      })();
      return matchesSearch && matchesCat;
    });
  }, [resolvedEurExpenses, searchTerm, selectedCategory]);

  // Calcoli Budget esclusivamente in EUR con arrotondamento a 2 decimali
  const stats = useMemo(() => {
    let totSaldato = 0;
    let totDaSaldare = 0;
    let maxCategoryTotal = 0;
    let estimatedCount = 0;
    const catStats = {
      trasporti: { saldato: 0, daSaldare: 0, total: 0 },
      alloggi: { saldato: 0, daSaldare: 0, total: 0 },
      attivita: { saldato: 0, daSaldare: 0, total: 0 },
      ristoranti: { saldato: 0, daSaldare: 0, total: 0 },
      shopping: { saldato: 0, daSaldare: 0, total: 0 },
      altro: { saldato: 0, daSaldare: 0, total: 0 },
    };

    resolvedEurExpenses.forEach((e) => {
      const cat = e.category;
      if (e.isEstimatedConversion) estimatedCount += 1;

      const actuallyPaid = roundEur(e.paidAmount || (e.paid ? e.cost : 0));
      const remaining = roundEur(Math.max(0, e.cost - actuallyPaid));

      totSaldato = roundEur(totSaldato + actuallyPaid);
      totDaSaldare = roundEur(totDaSaldare + remaining);

      catStats[cat].saldato = roundEur(catStats[cat].saldato + actuallyPaid);
      catStats[cat].daSaldare = roundEur(catStats[cat].daSaldare + remaining);
      catStats[cat].total = roundEur(catStats[cat].saldato + catStats[cat].daSaldare);

      if (catStats[cat].total > maxCategoryTotal) {
        maxCategoryTotal = catStats[cat].total;
      }
    });

    const totGenerale = roundEur(totSaldato + totDaSaldare);
    return { totSaldato, totDaSaldare, totGenerale, catStats, maxCategoryTotal, estimatedCount };
  }, [resolvedEurExpenses]);

  const displayStats = useMemo(() => displayCurrency === 'EUR' || !displayReady ? stats : buildDisplayLedger(resolvedEurExpenses, displayCurrency, displayRate), [displayCurrency, displayReady, displayRate, resolvedEurExpenses, stats]);
  const activeTripId = getActiveTripId();
  const countryGroups = useMemo(() => budgetView === 'countries'
    ? groupCountryExpenses(resolvedEurExpenses, activeTripId, 'EUR', 1) : [],
  [budgetView, activeTripId, resolvedEurExpenses]);
  const displayBudget = targetBudget ? convertDisplay(targetBudget.amount) : 0;

  // ============================================================================
  // HANDLERS CENTRALIZZATI
  // ============================================================================
  const initializeExpenseEdit = (e: UnifiedExpense) => {
    const initial = expenseEditValues(e);
    setEditingItemCost(initial.cost);
    setEditingItemPaidAmount(initial.paid);
    setEditingItemStatus(initial.status);
    setEditingExpenseCategory(initial.category);
  };

  const openItemEdit = (e: UnifiedExpense) => {
    setEditingItemId(expenseRowKey(e));
    initializeExpenseEdit(e);
    setTimeout(() => inlineInputRef.current?.focus(), 80);
  };

  const openDailyEdit = (row: DailyPaidRow) => {
    const item = editableDailyExpenses.get(row.id);
    if (!canEdit || !hasLoadedExpenses || !item) return;
    setEditingItemId(null);
    initializeExpenseEdit(item);
    setDailyEditError('');
    setDailyExpenseTitle(item.title);
    setDailyEdit({ key: row.id, tripId: activeTripId, revision: item.rawItem.updatedAt, createdAt: item.rawItem.createdAt, initial: expenseEditValues(item) });
  };

  const dailyEditItem = dailyEdit && canEdit && dailyEdit.tripId === activeTripId
    ? editableDailyExpenses.get(dailyEdit.key) : undefined;

  const deleteDailyExpense = async () => {
    if (!dailyEdit || !dailyEditItem || dailyEditItem.source !== 'standalone' || !canEdit ||
      dailyEdit.tripId !== getActiveTripId() || savingItemId || dailyDeleting.current) return;
    if (!window.confirm('Eliminare questa spesa manuale? Sarà rimossa dal riepilogo e dal budget.')) return;
    dailyDeleting.current = true;
    setSavingItemId(expenseRowKey(dailyEditItem));
    setDailyEditError('');
    try {
      await storageService.deleteSpesa(dailyEditItem.id, dailyEdit);
      setDailyEdit(null);
      await loadAllData();
    } catch (err) {
      setDailyEditError(err instanceof Error ? err.message : 'Spesa non eliminata. Riprova.');
    } finally {
      dailyDeleting.current = false;
      setSavingItemId(null);
    }
  };

  const handleUpdateExpense = async (e: UnifiedExpense, newCostStr: string, newPaidStr: string, newStatus: StatoSpesa, newCategory?: ManualExpenseCategory | null, daily?: DailyExpenseEdit & { title?: string }) => {
    const expectedTripId = daily?.tripId;
    if (!canEdit || !isEditableExpense(e) || (expectedTripId !== undefined && getActiveTripId() !== expectedTripId)) {
      throw new Error('Spesa non modificabile');
    }
    setSavingItemId(expenseRowKey(e));
    try {
      const raw = e.rawItem;
      const originalTitle = e.title;
      const newTitle = daily?.title?.trim();
      if (daily?.title !== undefined && (!newTitle || e.source !== 'standalone')) throw new Error('Nome non valido');
      if (daily && e.source === 'standalone') {
        const { initial } = daily;
        const moneyUnchanged = newCostStr === initial.cost && newPaidStr === initial.paid &&
          newStatus === initial.status && newCategory === initial.category;
        if (moneyUnchanged) {
          if (newTitle && newTitle !== originalTitle) {
            // A name-only edit must not reinterpret currency, deposits or payment state.
            await storageService.saveSpesa({ ...raw, title: newTitle }, { tripId: daily.tripId, revision: daily.revision });
            await loadAllData();
          }
          return;
        }
      }
      const normalized = await buildEurSavePatch({
        costRaw: newCostStr ? newCostStr : (raw.cost || raw.budget || raw.amount),
        depositRaw: newPaidStr ? newPaidStr : '0',
        existingItem: e.currencyProjection || raw
      });
      const { cost: normCost, depositPaid: normDep, acconto: _normAcc, ...normMeta } = normalized;
      const formattedCost = normCost || (newCostStr ? `${newCostStr} €` : raw.cost || raw.budget || raw.amount);
      const formattedPaid = normDep || (newPaidStr ? `${newPaidStr} €` : "0 €");
      const updated = {
        ...raw,
        ...normMeta,
        paymentStatus: newStatus,
        status: newStatus,
        depositPaid: formattedPaid,
        acconto: formattedPaid,
        amountPaid: formattedPaid,
        updatedAt: Date.now()
      };

      if (expectedTripId !== undefined && getActiveTripId() !== expectedTripId) {
        throw new Error('Viaggio cambiato durante la modifica');
      }
      const storageCategory = expenseStorageCategory(e);
      switch (storageCategory) {
        case 'trasporti':
          updated.cost = formattedCost;
          await storageService.saveTransport(updated);
          notifyDataChanged('trasporti', 'save', updated);
          break;
        case 'alloggi':
          updated.cost = formattedCost;
          await storageService.saveAccommodation(updated);
          notifyDataChanged('alloggi', 'save', updated);
          break;
        case 'attivita':
          updated.cost = formattedCost;
          await storageService.saveActivity(updated);
          notifyDataChanged('attivita', 'save', updated);
          break;
        case 'ristoranti':
          updated.budget = formattedCost;
          await storageService.saveRistorante(updated);
          notifyDataChanged('ristoranti', 'save', updated);
          break;
        case 'shopping':
          updated.budget = formattedCost;
          await storageService.saveShopping(updated);
          notifyDataChanged('shopping', 'save', updated);
          break;
        case 'altro':
        default:
          if (newCategory) Object.assign(updated, { subcategory: undefined, ...manualExpenseCategoryFields(newCategory) });
          updated.status = newStatus;
          updated.paymentStatus = newStatus;
          updated.cost = normCost;
          updated.amount = normalized.currencyUncertain ? 0 : Number(normCost ?? raw.amount);
          if (newTitle) updated.title = newTitle;
          await storageService.saveSpesa(updated, daily && { tripId: daily.tripId, revision: daily.revision });
          if (!daily) notifyDataChanged('spese', 'save', updated);
          break;
      }
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'save', entityType: e.source === 'standalone' ? 'spese' : storageCategory, data: updated } }));
      await loadAllData();
      setEditingItemId(null);
    } finally {
      setSavingItemId(null);
    }
  };

  const handleDeleteExpense = async (e: UnifiedExpense, ev: React.MouseEvent) => {
    ev.stopPropagation(); 
    if (!canEdit) return;
    const storageCategory = expenseStorageCategory(e);
    if (!confirm(storageCategory === 'altro'
      ? 'Eliminare questa spesa manuale? Nessuna card dell’itinerario verrà modificata.'
      : "Rimuovere questa spesa dal budget? L’elemento rimarrà nell’itinerario ma con importo a 0.")) return;
    if (storageCategory === 'altro') {
      await storageService.deleteSpesa(e.id, { tripId: activeTripId, revision: e.rawItem.updatedAt, createdAt: e.rawItem.createdAt });
    } else {
      const raw = e.rawItem;
      const updated = { ...raw, updatedAt: Date.now() };
      switch (storageCategory) {
        case 'trasporti':
          updated.cost = "0 €";
          await storageService.saveTransport(updated);
          break;
        case 'alloggi':
          updated.cost = "0 €";
          await storageService.saveAccommodation(updated);
          break;
        case 'attivita':
          updated.cost = "0 €";
          await storageService.saveActivity(updated);
          break;
        case 'ristoranti':
          updated.budget = "0 €";
          await storageService.updateRistorante(e.id, updated);
          break;
        case 'shopping':
          updated.budget = "0 €";
          await storageService.updateShopping(e.id, updated);
          break;
      }
    }
    await loadAllData();
  };

  const handleOpenBudgetModal = () => {
    setBudgetInput(targetBudget ? String(targetBudget.amount) : "");
    setBudgetSaveError('');
    setIsBudgetModalOpen(true);
  };

  const handleSaveBudget = async () => {
    const trimmed = budgetInput.trim();
    try {
      if (trimmed === "") {
        await storageService.saveTripBudget(null);
        setTargetBudget(null);
      } else {
        const normalized = await buildEurSavePatch({ costRaw: trimmed, existingItem: targetBudget ? { ...targetBudget, cost: String(targetBudget.amount) } : undefined });
        const num = Number(normalized.cost);
        if (normalized.currencyUncertain || !Number.isFinite(num) || num < 0) { setBudgetSaveError('Cambio non disponibile o importo non valido: il budget precedente è stato conservato.');return; }
        const { originalCurrency, originalCost, exchangeRate, exchangeRateDate, exchangeRateSource, conversionType } = normalized;
        const metadata = { originalCurrency, originalCost, exchangeRate, exchangeRateDate, exchangeRateSource, conversionType };
        await storageService.saveTripBudget(num, metadata);
        setTargetBudget({ amount: num, updatedAt: Date.now(), ...metadata, syncScope: 'private' });
      }
      setIsBudgetModalOpen(false);
    } catch (err) {
      setBudgetSaveError(err instanceof Error ? err.message : 'Salvataggio budget non riuscito.');
    }
  };

  const handleClearBudget = async () => {
    try {
      await storageService.saveTripBudget(null);
      setTargetBudget(null);
      setIsBudgetModalOpen(false);
    } catch (err) {
      setBudgetSaveError(err instanceof Error ? err.message : 'Rimozione budget non riuscita.');
    }
  };

  const openNewExpense = () => {
    setNewExpenseCategory(null);
    setIsNewExpenseModalOpen(true);
  };

  const hasValidExpenseDate = /^\d{4}-\d{2}-\d{2}$/.test(newExpenseDate) && !Number.isNaN(Date.parse(newExpenseDate)) && new Date(newExpenseDate).toISOString().slice(0, 10) === newExpenseDate;

  const handleSaveNewExpense = async () => {
    if (!newExpenseTitle.trim() || !newExpenseAmount.trim() || !hasValidExpenseDate || isSavingExpense) return;
    setIsSavingExpense(true);
    try {
      const normalized = await normalizeFinancialFieldsToEur({ costRaw: newExpenseAmount.trim() });
      const num = normalized.cost ? Number(normalized.cost) : NaN;
      if (isNaN(num) && !normalized.currencyUncertain) return;
      const now = Date.now();
      const spesaItem: Spesa = {
        id: `spesa_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        title: newExpenseTitle.trim(),
          ...normalized,
          amount: normalized.currencyUncertain ? 0 : roundEur(isNaN(num) ? 0 : num),
        ...manualExpenseCategoryFields(resolvedNewExpenseCategory),
        date: newExpenseDate,
        status: newExpensePaid ? 'saldato' : 'da_saldare',
        createdAt: now,
        updatedAt: now
      };
      await storageService.saveSpesa(spesaItem);
      setIsNewExpenseModalOpen(false);
      setNewExpenseTitle("");
      setNewExpenseCategory(null);
      setNewExpenseAmount("");
      setNewExpenseDate("");
      await loadAllData();
    } catch (e) {
      console.error("Errore salvataggio nuova spesa:", e);
    } finally {
      setIsSavingExpense(false);
    }
  };

  // ============================================================================
  // FUNZIONE RENDER RIGA (Condivisa tra Drill-Down e Lista Principale - evita rimontaggio su digitazione)
  // ============================================================================
  const renderExpenseEditFields = (item: UnifiedExpense, inline = false) => {
    const config = CATEGORY_CONFIG[item.category];
    return (
      <>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={`block text-[10px] font-bold ${config.text} mb-1`}>Totale Spesa (€)</label>
            <CurrencyAmountInput aria-label="Totale spesa" ref={inline ? inlineInputRef : undefined} type="number" inputMode="decimal" step="0.01" min="0" value={editingItemCost} onValueChange={(value) => setEditingItemCost(value)} placeholder="0.00" className={`w-full ${inline ? "" : "min-h-11"} px-2.5 py-1.5 rounded-lg border ${config.border} text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white`} currencyLabel="Valuta costo modificato" />
          </div>
          <div>
            <label className={`block text-[10px] font-bold ${config.text} mb-1`}>Già Pagato (€)</label>
            <CurrencyAmountInput aria-label="Già pagato" type="number" inputMode="decimal" step="0.01" min="0" value={editingItemPaidAmount} onValueChange={(value) => setEditingItemPaidAmount(value)} placeholder="0.00" className={`w-full ${inline ? "" : "min-h-11"} px-2.5 py-1.5 rounded-lg border ${config.border} text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white`} currencyLabel="Valuta saldato" />
          </div>
          <div className="col-span-2">
            <label className={`block text-[10px] font-bold ${config.text} mb-1`}>Stato Principale</label>
            <select aria-label="Stato pagamento" value={editingItemStatus} onChange={e => setEditingItemStatus(e.target.value as StatoSpesa)} className={`w-full ${inline ? "" : "min-h-11"} px-2.5 py-1.5 rounded-lg border ${config.border} text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white`}>
              <option value="saldato">Completamente Saldato</option>
              <option value="da_saldare">Da saldare (o parziale)</option>
            </select>
          </div>
        </div>
        {item.source === 'standalone' && editingExpenseCategory && (
          <ExpenseCategoryChip value={editingExpenseCategory} onChange={setEditingExpenseCategory} />
        )}
      </>
    );
  };

  const renderExpenseRow = (item: UnifiedExpense, keyPrefix = '') => {
    const config = CATEGORY_CONFIG[item.category];
    const allowEdit = canEdit && hasLoadedExpenses && isEditableExpense(item);
    const isEditingThis = allowEdit && editingItemId === expenseRowKey(item);
    
    const actuallyPaid = item.paidAmount || (item.paid ? item.cost : 0);
    const remaining = Math.max(0, item.cost - actuallyPaid);
    const rowDisplay = displayPayment(item, displayCurrency, displayRate);
    const isPartiallyPaid = actuallyPaid > 0 && remaining > 0;
    const isFullyPaid = !item.isTotalUnknown && (item.paid || remaining === 0);

    return (
      <div 
        key={keyPrefix ? `${keyPrefix}_${expenseRowKey(item)}` : expenseRowKey(item)}
        data-expense-id={item.id}
        data-expense-source={item.fromDepositTracker ? 'deposit-tracker' : item.source === 'standalone' ? 'manual' : expenseStorageCategory(item)}
        data-expense-category={item.category}
        onClick={() => {
          if (allowEdit && !isEditingThis) {
            openItemEdit(item);
          }
        }}
        className={`p-3 ${config.bg}/40 rounded-3xl border ${config.border} shadow-2xs hover:shadow-sm transition-all mb-3 ${allowEdit && !isEditingThis ? "cursor-pointer active:scale-95 hover:bg-slate-50" : ""}`}
      >
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h4 className="text-xs font-bold text-slate-900 truncate">{config.icon} {item.title}</h4>
              <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded-md ${config.bg} ${config.text}`}>{config.label}</span>
              {item.subcategory && (
                <span className="text-[9px] font-semibold px-1.5 py-0.2 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                  {item.subcategoryIcon ? `${item.subcategoryIcon} ` : ''}{item.subcategory}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-500 flex-wrap">
              {item.date && <span>{formatDate(item.date)}</span>}
              {item.isEstimatedConversion && (
                <span className="text-[9px] font-bold px-1.5 py-0.2 rounded-md bg-sky-50 text-sky-700 border border-sky-200">
                  ≈ Cambio stimato
                </span>
              )}
              {item.conversionSummary && (
                <span className="text-[9px] text-slate-400 truncate max-w-full" title={item.conversionSummary}>
                  {item.conversionSummary}
                </span>
              )}
            </div>
            
            {/* Visualizzazione Parziale o Badge Stato */}
            <div className="mt-2">
              {item.cancellation ? (
                <span className="text-[11px] font-semibold text-rose-700">
                  Annullata · {refundStatusLabel(item.cancellation)}
                  {Boolean(item.refundEur) && ' ' + new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(item.refundEur!)}
                </span>
              ) : item.fromDepositTracker ? (
                <span className="text-xs text-slate-600 dark:text-slate-300">Modificabile da Cauzioni</span>
              ) : item.isTotalUnknown ? (
                <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">Acconto pagato · totale da definire</span>
              ) : item.cost === 0 && expenseStorageCategory(item) === 'trasporti' ? (
                <span className="cursor-default text-[10px] font-bold px-2 py-0.5 rounded-full inline-block mt-0.5 shadow-xs bg-sky-50 text-sky-700 border border-sky-200">
                  Incluso nel pacchetto
                </span>
              ) : item.cost === 0 ? (
                <span className="cursor-default text-[10px] font-bold px-2 py-0.5 rounded-full inline-block mt-0.5 shadow-xs bg-slate-50 text-slate-600 border border-slate-200">
                  Gratuito
                </span>
              ) : isPartiallyPaid ? (
                <div className="flex items-center gap-2 text-[10px] font-bold">
                  <span className="text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded-full">
                    🟢 Saldato: {formatDisplayValue(rowDisplay.paid)}
                  </span>
                  <span className="text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded-full">
                    ⏳ Da saldare: {formatDisplayValue(rowDisplay.remaining)}
                  </span>
                </div>
              ) : (
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full inline-block mt-0.5 ${isFullyPaid ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-amber-50 text-amber-700 border border-amber-200"}`}>
                  {isFullyPaid ? "✓ Saldato" : "⏳ Da saldare"}
                </span>
              )}
            </div>
          </div>
          
          <div className="flex flex-col items-end shrink-0 gap-2">
            <div className="text-right">
              {!item.fromDepositTracker && item.rawItem && canEdit && hasLoadedExpenses && !item.isCurrencyUnresolved ? (() => {
                const category = (item.source === 'standalone' ? 'spese' : expenseStorageCategory(item)) as PriceCategory;
                const entity = item.rawItem;
                const raw = priceEntityAsActivity(category, entity).cost;
                return <ManagedCardPrice category={category} entity={entity} raw={raw} displayPrice={formatDisplayValue(rowDisplay.cost)} canEdit={true}
                  allowToggle={!item.isTotalUnknown} />;
              })() : <span className={`text-sm font-black ${config.text.replace('text-', 'text-').replace('600', '950')} font-mono block`}>
                {formatDisplayValue(rowDisplay.cost)}
              </span>}
            </div>
            {allowEdit && (
              <div className="flex items-center gap-1">
                {isEditingThis && (
                  <button 
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setEditingItemId(null);
                    }}
                    className="w-7 h-7 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center text-xs transition-colors cursor-pointer" 
                    title="Chiudi"
                  >
                    ✕
                  </button>
                )}
                <button 
                  type="button" 
                  onClick={(ev) => handleDeleteExpense(item, ev)} 
                  className="w-7 h-7 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 flex items-center justify-center text-xs transition-colors cursor-pointer" 
                  aria-label={item.source === 'standalone' ? "Elimina Spesa" : "Azzera Costo (Mantieni Tappa)"}
                  title={item.source === 'standalone' ? "Elimina Spesa" : "Azzera Costo (Mantieni Tappa)"}
                >
                  🗑️
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Inline editor */}
        {isEditingThis && (
          <div 
            className={`mt-3 pt-3 border-t ${config.border} space-y-3`}
            onClick={(e) => e.stopPropagation()} 
          >
            {renderExpenseEditFields(item, true)}
            <div className="flex justify-end gap-2 mt-2">
              <button type="button" onClick={() => setEditingItemId(null)} className="px-4 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer">Annulla</button>
              <button type="button" onClick={() => handleUpdateExpense(item, editingItemCost, editingItemPaidAmount, editingItemStatus, editingExpenseCategory)} disabled={savingItemId === expenseRowKey(item)} className="px-4 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60">{savingItemId === expenseRowKey(item) ? 'Salvo...' : 'Salva'}</button>
            </div>
          </div>
        )}
      </div>
    );
  };

  // ============================================================================
  // RENDER MAIN
  // ============================================================================
  return (
    <div className="flex flex-col h-full animate-fade-in pb-20">
      <div data-testid="budget-page" className="flex-1 overflow-y-auto px-3 py-2 space-y-2 sm:px-4">
        <header className="flex items-center gap-1">
          <button type="button" onClick={_onBack || (() => window.history.back())} aria-label="Torna ad Altro"
            className="grid size-11 shrink-0 place-items-center rounded-xl text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
          <h1 className="min-w-0 flex-1 text-base font-black leading-tight text-slate-900 dark:text-white">Spese &amp; Budget</h1>
          {canEdit && (
            <button type="button" onClick={openNewExpense} aria-label="+ Nuova spesa"
              className="min-h-11 shrink-0 whitespace-nowrap rounded-xl bg-[#172033] px-2.5 text-xs font-bold text-white dark:bg-slate-700">
              + Spesa
            </button>
          )}
        </header>
        <div className={isLoadingExpenses || expenseLoadFailed || isOffline || cloudSyncFailed || waitingForSync ? 'flex items-center justify-between gap-2 px-1 text-xs text-slate-600 dark:text-slate-300' : 'sr-only'}>
          <p role="status" aria-live="polite">
            {waitingForSync
              ? isExpenseSummaryPending ? 'Voci sul dispositivo. Totali in attesa di sincronizzazione.' : 'Aggiornamento in corso. Mostro gli ultimi totali disponibili.'
              : isLoadingExpenses
              ? isExpenseSummaryPending ? 'Caricamento spese…' : 'Aggiornamento… Importi precedenti visibili.'
              : expenseLoadFailed
                ? !isExpenseSummaryPending ? 'Aggiornamento non riuscito. Ultimi importi disponibili.' : hasLocalRows ? 'Sync lenta. Puoi consultare le voci sul dispositivo; totale in attesa.' : 'Spese non disponibili. Riprova.'
                : isOffline
                  ? 'Offline · importi salvati sul dispositivo.'
                  : cloudSyncFailed
                    ? 'Sincronizzazione non completata · dati locali.'
                    : 'Totali dei dati locali disponibili.'}
          </p>
          {expenseLoadFailed && !isLoadingExpenses && <button type="button" onClick={retryBudgetLoad} className="min-h-11 shrink-0 px-2 font-bold underline">Riprova</button>}
        </div>

        <div role="group" aria-label="Vista Spese e Budget" className="flex gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          {([['categories', 'Riepilogo'], ['daily', 'Per giorno'], ['countries', 'Per Paese']] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={budgetView === id} onClick={() => setBudgetView(id)}
              className={`min-h-11 flex-1 rounded-lg px-1.5 text-xs font-bold ${budgetView === id ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-600 dark:text-slate-300'}`}>
              {label}
            </button>
          ))}
        </div>

        {budgetView === 'countries' ? (
          <section aria-label="Spese per Paese" className="space-y-2">
            <p className="px-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
              Importi in euro. Le tratte tra Paesi restano separate.
            </p>
            {isExpenseSummaryPending ? (
              <p className="py-5 text-center text-sm text-slate-500">{expenseLoadFailed ? 'Riepilogo non disponibile.' : 'Caricamento spese…'}</p>
            ) : countryGroups.length === 0 ? (
              <p className="py-5 text-center text-sm text-slate-500">Nessuna spesa registrata da riepilogare.</p>
            ) : countryGroups.map(group => (
              <details key={group.id} className="group rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0 flex-1">
                    <strong className="block text-sm">{group.label}</strong>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">{group.totDaSaldare > 0 ? `${formatEuro(group.totDaSaldare)} da saldare${group.unknownTotals.length?' · altri totali da definire':''}` : group.unknownTotals.length?'Totale da definire':'Niente da saldare'}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <strong className="block text-sm tabular-nums">{formatEuro(group.totSaldato)}</strong>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">Pagato netto</span>
                  </span>
                  <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-slate-500 group-open:rotate-90" />
                </summary>
                {group.outstanding.length > 0 && (
                  <section aria-label="Da saldare" className="border-t border-slate-100 px-3 py-2 dark:border-slate-700">
                    <h3 className="mb-1 text-xs font-bold text-amber-800 dark:text-amber-200">Da saldare</h3>
                    <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                      {group.outstanding.map(({ item, remaining }) => (
                        <li key={expenseRowKey(item)} className="flex items-start justify-between gap-2 py-1.5 text-xs">
                          <span className="min-w-0 break-words">{item.title || CATEGORY_CONFIG[item.category].label}</span>
                          <span className="shrink-0 font-semibold tabular-nums">{formatEuro(remaining)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {group.unknownTotals.length > 0 && (
                  <section aria-label="Totali da definire" className="border-t border-slate-100 px-3 py-2 dark:border-slate-700">
                    <h3 className="mb-1 text-xs font-bold text-amber-800 dark:text-amber-200">Totali da definire</h3>
                    <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                      {group.unknownTotals.map(item => <li key={expenseRowKey(item)} className="flex items-start justify-between gap-2 py-1.5 text-xs"><span className="min-w-0 break-words">{item.title}</span><span className="shrink-0 font-semibold tabular-nums">Acc. {formatEuro(item.paidAmount)}</span></li>)}
                    </ul>
                  </section>
                )}
                <dl className="space-y-1.5 border-t border-slate-100 px-3 py-2 text-xs dark:border-slate-700">
                  {(Object.entries(group.catStats) as [keyof typeof CATEGORY_CONFIG, { saldato: number; total: number }][]).filter(([, values]) => values.saldato !== 0).map(([category, values]) => (
                    <div className="flex justify-between gap-2" key={category}><dt>{CATEGORY_CONFIG[category].label}</dt><dd className="font-semibold tabular-nums">{formatEuro(values.saldato)}</dd></div>
                  ))}
                  {group.estimatedCount > 0 && <div className="text-slate-600 dark:text-slate-300"><dt className="sr-only">Cambio valuta</dt><dd>Include conversioni a cambio stimato.</dd></div>}
                </dl>
              </details>
            ))}
            {!isExpenseSummaryPending && unresolvedExpenses.length > 0 && (
              <p className="px-1 text-xs text-amber-800 dark:text-amber-200">Fuori dal totale: {unresolvedExpenses.length} {unresolvedExpenses.length === 1 ? 'voce con valuta da verificare' : 'voci con valuta da verificare'}.</p>
            )}
          </section>
        ) : budgetView === 'daily' ? (
          <>
            {isExpenseSummaryPending && (isLoadingExpenses || waitingForSync) ? (
              <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">Caricamento pagamenti…</p>
            ) : !hasLoadedExpenses && expenseLoadFailed ? (
              <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">Pagamenti non disponibili: caricamento non completato.</p>
            ) : (
              <DailyPaidTimeline rows={dailyPaidRows} onSelectRow={canEdit && hasLoadedExpenses ? openDailyEdit : undefined} />
            )}
            {unresolvedExpenses.length > 0 && (
              <p className="text-xs text-amber-800 dark:text-amber-200">Fuori dal totale: {unresolvedExpenses.length} {unresolvedExpenses.length === 1 ? 'voce con valuta da verificare' : 'voci con valuta da verificare'}.</p>
            )}
          </>
        ) : (
          <>
        <section data-testid="budget-summary" aria-busy={isLoadingExpenses} className="rounded-2xl border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-800">
          <div className="flex min-h-11 items-center justify-between gap-2">
            <h2 className="min-w-0 text-sm font-bold">{unresolvedExpenses.length > 0 ? 'Spese verificabili' : 'Spese registrate'}</h2>
            <label className="inline-flex min-h-11 shrink-0 items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
              <span className="sr-only">Mostra riepilogo in</span>
              <select id="budget-display-currency" value={displayCurrency} onChange={event => setDisplayCurrency(event.target.value)} className="min-h-11 rounded-lg bg-slate-50 px-1.5 text-xs font-bold dark:bg-slate-900">
                {SUPPORTED_CURRENCIES.map(code => <option key={code} value={code}>{code}</option>)}
              </select>
            </label>
          </div>
          {displayCurrency !== 'EUR' && (
            <p data-testid="budget-display-rate-status" aria-live="polite" className="pb-1 text-xs text-slate-600 dark:text-slate-300">
              {displayRateLoading ? 'Caricamento cambio…' : displayReady ? `Cambio stimato · 1 EUR = ${displayQuote!.rate} ${displayCurrency} · ${displayQuote!.date} · ${displayQuote!.source}` : `Cambio ${displayCurrency} non disponibile. Seleziona EUR.`}
            </p>
          )}
          <dl className="grid grid-cols-2 gap-x-2 gap-y-1 px-0.5 pb-2 sm:grid-cols-3">
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{unresolvedExpenses.length > 0 ? 'Già pagato verificabile' : 'Già pagato'}</dt>
              <dd data-testid="budget-paid" className="hounigo-metric-primary font-black tabular-nums text-emerald-800 dark:text-emerald-200">{formatSummary(displayStats.totSaldato)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600 dark:text-slate-300">Da saldare</dt>
              <dd className="text-sm font-bold tabular-nums">{formatSummary(displayStats.totDaSaldare)}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-600 dark:text-slate-300">{unknownTotalCount > 0 ? 'Totale noto' : 'Totale'}</dt>
              <dd className="text-sm font-bold tabular-nums">{formatSummary(displayStats.totGenerale)}</dd>
            </div>
          </dl>
          {!isExpenseSummaryPending && (unresolvedExpenses.length > 0 || displayStats.estimatedCount > 0 || unknownTotalCount > 0) && (
            <p data-testid="budget-exclusions" className="border-t border-slate-100 py-1 text-[11px] leading-4 text-slate-600 dark:border-slate-700 dark:text-slate-300">
              {unresolvedExpenses.length > 0 && `Valuta incerta: ${unresolvedExpenses.length} ${unresolvedExpenses.length === 1 ? 'voce' : 'voci'} escluse. `}
              {displayStats.estimatedCount > 0 && 'Include conversioni a cambio stimato.'}
              {unknownTotalCount > 0 && ` ${unknownTotalCount} ${unknownTotalCount===1?'voce con totale da definire':'voci con totale da definire'}: conteggiati solo gli acconti già registrati.`}
            </p>
          )}
          {(canEdit || targetBudget !== null) && (
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 border-t border-slate-100 dark:border-slate-700">
              <div className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
                {targetBudget === null ? (isExpenseSummaryPending ? 'Budget obiettivo' : 'Nessun budget fissato') : <>Obiettivo <strong className="tabular-nums">{formatDisplayValue(displayBudget)}</strong></>}
                {targetBudget && displayReady && !isExpenseSummaryPending && targetBudget.amount > 0 && (
                  <span className="ml-1">{displayBudget >= displayStats.totGenerale ? `· Rimangono ${formatDisplayValue(displayBudget - displayStats.totGenerale)}` : `· Superato di ${formatDisplayValue(displayStats.totGenerale - displayBudget)}`}</span>
                )}
              </div>
              {canEdit && <button type="button" onClick={handleOpenBudgetModal} disabled={!hasLoadedExpenses} className="min-h-11 shrink-0 text-xs font-bold text-rose-700 disabled:opacity-50 dark:text-rose-300">{targetBudget === null ? '+ Imposta budget' : 'Modifica'}</button>}
            </div>
          )}
          {targetBudget !== null && (
            <span data-testid="budget-local-persistence" className="sr-only">{targetBudget.syncScope === 'private' ? 'Budget privato del viaggio.' : 'Budget salvato su questo dispositivo. Non è ancora condiviso tra dispositivi.'}</span>
          )}
        </section>

        {/* Drill Down Categorie (Orizzontale / Liste Compatte) */}
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-1 px-1">Spese per categoria</h3>
          <div className="flex flex-col gap-2">
            {(Object.entries(CATEGORY_CONFIG) as [CategoriaSpesa | "shopping", any][]).map(([catKey, config]) => {
              const catStats = displayStats.catStats[catKey];
              const count = resolvedEurExpenses.filter(e => e.category === catKey).length;
              
              const barWidth = displayStats.maxCategoryTotal > 0 ? (catStats.total / displayStats.maxCategoryTotal) * 100 : 0;

              return (
                <button
                  type="button"
                  key={catKey}
                  disabled={isExpenseSummaryPending}
                  onClick={() => setDrillDownCategory(catKey)}
                  data-testid={`budget-category-${catKey}`}
                  className={`bg-white dark:bg-slate-800 min-h-11 px-2 py-1 rounded-xl border border-slate-100 dark:border-slate-700 cursor-pointer text-left hover:bg-slate-50 dark:hover:bg-slate-700 flex items-center gap-2`}
                >
                  <div className={`size-8 shrink-0 rounded-lg flex items-center justify-center text-base ${config.bg}`}>
                    {config.icon}
                  </div>
                  
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-800">{config.label}</span>
                        {count > 0 && (
                          <span className="text-[9px] font-bold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-full">{count}</span>
                        )}
                      </div>
                      <span className="text-xs font-black text-slate-900 font-mono">{formatSummary(catStats.total)}</span>
                    </div>
                    
                    <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden flex items-center relative">
                       <div 
                         className={`h-full ${config.color} rounded-full transition-all duration-500`}
                         style={{ width: `${isExpenseSummaryPending ? 0 : barWidth}%` }}
                       />
                    </div>
                  </div>
                  
                  <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </div>

        {unresolvedExpenses.length > 0 && (
          <div className="bg-amber-50/70 dark:bg-amber-950/30 rounded-3xl p-4 border border-amber-200/80 dark:border-amber-800/50 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold text-amber-900 dark:text-amber-200 uppercase tracking-wider">
                ⚠️ Importi con valuta incerta da verificare ({unresolvedExpenses.length})
              </h3>
            </div>
            <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
              Esclusi dal totale EUR finché non viene confermata la valuta originale o inserito l'importo in euro.
            </p>
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {unresolvedExpenses.map((u) => {
                const cfg = CATEGORY_CONFIG[u.category];
                return (
                  <div
                    key={`unres_${expenseRowKey(u)}`}
                    className="bg-white dark:bg-slate-900 rounded-2xl px-3 py-2 border border-amber-200/70 dark:border-amber-800/40 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">{cfg.icon} {u.title}</div>
                      <div className="text-[10px] text-slate-500">{cfg.label}{u.date ? ` · ${formatDate(u.date)}` : ''}</div>
                      {u.currencyIssue && <p className="mt-1 text-[11px] leading-4 text-amber-800 dark:text-amber-300">{u.currencyIssue}</p>}
                    </div>
                    <span className="text-xs font-black font-mono text-amber-700 dark:text-amber-300 shrink-0">
                      {u.unverifiedRawText || 'Da verificare'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {depositUnavailable && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 px-2.5 text-xs text-amber-900 dark:border-amber-800 dark:text-amber-200">
            <p role="status">Cauzioni non aggiornate. Le quote trattenute potrebbero non essere incluse.</p>
            <button type="button" onClick={() => void loadAllData()} className="min-h-11 shrink-0 font-bold underline">Riprova cauzioni</button>
          </div>
        )}
        <DepositTracker rows={cauzioniList} canEdit={canEdit && !depositUnavailable && hasLoadedExpenses} onSave={saveDeposit} />

        {/* Lista Dettagliata (Filtro e Risultati) */}
        <div className="pt-2">
          <div className="flex items-center justify-between mb-3 px-1">
            <h3 className="text-sm font-bold text-slate-900">Tutte le Spese</h3>
            <span className="text-[10px] font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
              {isExpenseSummaryPending ? (hasLocalRows ? 'Elenco locale' : 'In attesa') : `${filteredUnifiedExpenses.length} registrate`}
            </span>
          </div>

          <div className="relative mb-4">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Cerca spesa..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 bg-white border border-slate-200 rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent shadow-sm"
            />
          </div>

          <div className="flex gap-2 overflow-x-auto pb-2 hide-scrollbar -mx-4 px-4 snap-x">
            <button
              onClick={() => setSelectedCategory("tutte")}
              className={`snap-start shrink-0 px-4 py-2 rounded-xl text-xs font-bold transition-all ${selectedCategory === "tutte" ? "bg-slate-800 text-white shadow-md" : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"}`}
            >
              Tutte
            </button>
            <button
              onClick={() => setSelectedCategory("da_saldare")}
              className={`snap-start shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${selectedCategory === "da_saldare" ? "bg-amber-500 text-white shadow-md" : "bg-white text-amber-700 border border-amber-200 hover:bg-amber-50"}`}
            >
              <span>⏳</span>
              <span>Da saldare</span>
            </button>
            <button
              onClick={() => setSelectedCategory("saldato")}
              className={`snap-start shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${selectedCategory === "saldato" ? "bg-emerald-600 text-white shadow-md" : "bg-white text-emerald-700 border border-emerald-200 hover:bg-emerald-50"}`}
            >
              <span>✓</span>
              <span>Saldato</span>
            </button>
            {(Object.entries(CATEGORY_CONFIG) as [CategoriaSpesa | "shopping", any][]).map(([catKey, config]) => (
              <button
                key={catKey}
                onClick={() => setSelectedCategory(catKey)}
                className={`snap-start shrink-0 px-4 py-2 rounded-xl text-xs font-bold transition-all ${selectedCategory === catKey ? config.color + " text-white shadow-md" : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"}`}
              >
                {config.icon} {config.label}
              </button>
            ))}
          </div>

          <div className="mt-4 space-y-3">
            {!hasLocalRows ? (<p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">{expenseLoadFailed ? 'Voci non disponibili: caricamento non completato.' : 'Caricamento voci…'}</p>) : resolvedEurExpenses.length === 0 ? (
              <div className="text-center py-12 px-4 rounded-3xl border border-dashed border-slate-200 bg-white/50">
                <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-3 text-3xl">
                  💳
                </div>
                <h4 className="text-sm font-extrabold text-slate-900 mb-1">Nessuna spesa registrata</h4>
                <p className="text-xs text-slate-500 max-w-xs mx-auto mb-4">
                  Il totale delle spese è attualmente {formatDisplayValue(0)}. Aggiungi la tua prima spesa per monitorare il viaggio.
                </p>
                {canEdit && (
                  <button
                    type="button"
                    onClick={openNewExpense}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#172033] hover:bg-slate-800 text-white text-xs font-bold shadow-sm transition-all active:scale-95 cursor-pointer"
                  >
                    <span>+</span>
                    <span>Aggiungi prima spesa</span>
                  </button>
                )}
              </div>
            ) : filteredUnifiedExpenses.length === 0 ? (
              <div className="text-center py-8">
                <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-3">
                  <span className="text-2xl opacity-50">💸</span>
                </div>
                <h4 className="text-sm font-bold text-slate-900 mb-1">Nessuna spesa trovata</h4>
                <p className="text-xs text-slate-500">Non ci sono spese che corrispondono ai filtri attuali.</p>
              </div>
            ) : (
              filteredUnifiedExpenses.map(expense => hasLoadedExpenses ? renderExpenseRow(expense) : (
                <div key={expenseRowKey(expense)} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700">
                  <span>{expense.title}</span><span className="shrink-0 tabular-nums">{formatEuro(expense.cost)}</span>
                </div>
              ))
            )}
          </div>
        </div>

          </>
        )}
      </div>

      <Modal
        isOpen={Boolean(dailyEditItem)}
        onClose={() => { if (!savingItemId) setDailyEdit(null); }}
        title="Modifica spesa"
        accentVariant="indigo"
        footer={dailyEditItem && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {dailyEditItem.source === 'standalone' && <button type="button" disabled={Boolean(savingItemId)} onClick={() => void deleteDailyExpense()} className="mr-auto flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-rose-700 disabled:opacity-50 dark:text-rose-300"><Trash2 size={16} aria-hidden="true" />Elimina spesa</button>}
            <button type="button" disabled={Boolean(savingItemId)} onClick={() => setDailyEdit(null)} className="min-h-11 rounded-xl px-3 text-sm font-semibold">Annulla</button>
            <button type="button" disabled={Boolean(savingItemId) || (dailyEditItem.source === 'standalone' && !dailyExpenseTitle.trim())} className="min-h-11 rounded-xl bg-[#172033] px-4 text-sm font-bold text-white disabled:opacity-60" onClick={async () => {
              if (!dailyEdit || savingItemId) return;
              setDailyEditError('');
              try {
                await handleUpdateExpense(dailyEditItem, editingItemCost, editingItemPaidAmount, editingItemStatus, editingExpenseCategory, { ...dailyEdit, title: dailyEditItem.source === 'standalone' ? dailyExpenseTitle : undefined });
                setDailyEdit(null);
              } catch {
                setDailyEditError('Spesa non salvata. Riprova.');
              }
            }}>{savingItemId ? 'Salvo…' : 'Salva'}</button>
          </div>
        )}
      >
        {dailyEditItem && (
          <div className="space-y-3">
            {dailyEditItem.source === 'standalone' ? (
              <label className="block text-xs font-bold">
                Nome spesa
                <input value={dailyExpenseTitle} onChange={event => setDailyExpenseTitle(event.target.value)}
                  disabled={Boolean(savingItemId)} autoComplete="off"
                  className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
              </label>
            ) : <p className="break-words text-sm font-bold">{dailyEditItem.title}</p>}
            {renderExpenseEditFields(dailyEditItem)}
            {dailyEditError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{dailyEditError}</p>}
          </div>
        )}
      </Modal>

      {/* Modale Drill-Down Categoria */}
      <Modal
        isOpen={drillDownCategory !== null}
        onClose={() => setDrillDownCategory(null)}
        title={drillDownCategory ? `Dettaglio ${CATEGORY_CONFIG[drillDownCategory].label}` : ""}
      >
        {drillDownCategory && (() => {
          const catConfig = CATEGORY_CONFIG[drillDownCategory];
          const catStats = displayStats.catStats[drillDownCategory];
          const items = resolvedEurExpenses.filter(e => e.category === drillDownCategory);

          return (
            <div className="space-y-4">
              <div className={`p-4 rounded-2xl ${catConfig.bg} border ${catConfig.border}`}>
                <div className="flex justify-between items-end mb-3">
                  <div className="flex flex-col">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">Subtotale {catConfig.label}</span>
                    <span className={`text-xl font-black ${catConfig.text} font-mono leading-none`}>{formatSummary(catStats.total)}</span>
                  </div>
                </div>
                <div className="flex gap-2 mb-3">
                  <div className="flex-1 bg-white/70 rounded-xl p-2.5 border border-white">
                    <div className="text-[9px] font-bold text-slate-500 mb-0.5">Saldato</div>
                    <div className="text-sm font-black text-emerald-700 font-mono">{formatSummary(catStats.saldato)}</div>
                  </div>
                  <div className="flex-1 bg-white/70 rounded-xl p-2.5 border border-white">
                    <div className="text-[9px] font-bold text-slate-500 mb-0.5">Da saldare</div>
                    <div className="text-sm font-black text-amber-700 font-mono">{formatSummary(catStats.daSaldare)}</div>
                  </div>
                </div>

                <div className="h-1 w-full bg-white/50 rounded-full overflow-hidden flex">
                  <div className="h-full bg-emerald-400" style={{ width: `${catStats.total > 0 ? (catStats.saldato / catStats.total) * 100 : 0}%` }} />
                  <div className="h-full bg-amber-400" style={{ width: `${catStats.total > 0 ? (catStats.daSaldare / catStats.total) * 100 : 0}%` }} />
                </div>
              </div>

              {/* Riepilogo per Sottocategoria (Voli, Treni, Auto, ecc.) */}
              {(() => {
                const subStatsMap: Record<string, { total: number; saldato: number; daSaldare: number; icon: string; count: number }> = {};
                items.forEach(e => {
                  const sName = e.subcategory || 'Altro';
                  const sIcon = e.subcategoryIcon || '📦';
                  if (!subStatsMap[sName]) {
                    subStatsMap[sName] = { total: 0, saldato: 0, daSaldare: 0, icon: sIcon, count: 0 };
                  }
                  const converted = displayPayment(e, displayCurrency, displayRate);
                  subStatsMap[sName].total += converted.cost;
                  const paid = converted.paid;
                  subStatsMap[sName].saldato += paid;
                  subStatsMap[sName].daSaldare += converted.remaining;
                  subStatsMap[sName].count += 1;
                });

                const subEntries = Object.entries(subStatsMap).sort((a, b) => b[1].total - a[1].total);
                if (subEntries.length <= 1) return null;

                return (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                        Ripartizione per Sottocategorie
                      </span>
                      <span className="text-[10px] font-semibold text-slate-400">
                        {subEntries.length} tipi
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      {subEntries.map(([sName, sData]) => (
                        <div
                          key={sName}
                          className="bg-white p-2.5 rounded-xl border border-slate-200/80 shadow-2xs flex flex-col justify-between"
                        >
                          <div className="flex items-center justify-between gap-1 mb-1">
                            <span className="text-xs font-bold text-slate-800 truncate">
                              {sData.icon} {sName}
                            </span>
                            <span className="text-[10px] font-bold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-full shrink-0">
                              {sData.count}
                            </span>
                          </div>
                          <div className="flex items-baseline justify-between mt-0.5">
                            <span className="text-xs font-black text-slate-900 font-mono">
                              {formatDisplayValue(sData.total)}
                            </span>
                            <span className={`text-[10px] font-bold ${sData.daSaldare > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
                              {sData.daSaldare > 0 ? `da sald. ${formatDisplayValue(sData.daSaldare)}` : 'Saldato'}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1 pb-4">
                {items.length === 0 ? (
                  <div className="text-center py-6">
                    <span className="text-slate-400 text-xs">Nessuna spesa in questa categoria.</span>
                  </div>
                ) : (
                  items.map(expense => renderExpenseRow(expense, 'drill'))
                )}
              </div>
              
              <div className="flex items-center justify-end pt-3 border-t border-slate-100 gap-2">
                <button
                  type="button"
                  onClick={() => setDrillDownCategory(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Chiudi
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Modale Imposta/Modifica Budget Obiettivo */}
      <Modal
        isOpen={isBudgetModalOpen}
        onClose={() => setIsBudgetModalOpen(false)}
        title="Budget Obiettivo del Viaggio"
      >
        {budgetSaveError && <p role="alert" className="text-xs text-rose-600">{budgetSaveError}</p>}
        <div className="space-y-4">
          <p className="text-xs text-slate-500">
            Fissa un tetto massimo di spesa per il viaggio. Questo valore rimarrà associato esclusivamente a questo viaggio.
          </p>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
              Importo massimo (€)
            </label>
            <CurrencyAmountInput
              type="number"
              step="any"
              min="0"
              placeholder="es. 3500 oppure 0"
              value={budgetInput}
              onValueChange={(value) => setBudgetInput(value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] bg-slate-50"
            currencyLabel="Valuta budget obiettivo" />
          </div>
          <div className="flex gap-2 pt-2">
            {targetBudget !== null && (
              <button
                type="button"
                onClick={handleClearBudget}
                className="px-3 py-2.5 rounded-xl text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 transition-colors cursor-pointer"
              >
                Rimuovi
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsBudgetModalOpen(false)}
              className="flex-1 py-2.5 rounded-xl text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Annulla
            </button>
            <button
              type="button"
              onClick={handleSaveBudget}
              className="flex-1 py-2.5 rounded-xl text-xs font-bold text-white bg-[#FF6B5F] hover:bg-[#e0564a] shadow-sm transition-all cursor-pointer"
            >
              Salva Budget
            </button>
          </div>
        </div>
      </Modal>

      {/* Modale Registrazione Nuova Spesa */}
      <Modal
        isOpen={isNewExpenseModalOpen}
        onClose={() => setIsNewExpenseModalOpen(false)}
        title="Registra Nuova Spesa"
      >
        <div className="space-y-3">
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
              Descrizione / Titolo *
            </label>
            <input
              type="text"
              placeholder="es. Cena tipica, Souvenir, Benzina..."
              value={newExpenseTitle}
              onChange={(e) => setNewExpenseTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] bg-slate-50"
            />
          </div>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
              Importo e valuta *
            </label>
            <CurrencyAmountInput
              type="number"
              step="any"
              min="0"
              placeholder="es. 45.00"
              value={newExpenseAmount}
              onValueChange={(value) => setNewExpenseAmount(value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] bg-slate-50"
            currencyLabel="Valuta nuova spesa" />
            <ExpenseCategoryChip value={resolvedNewExpenseCategory} onChange={setNewExpenseCategory}
              className="mt-1.5" disabled={isSavingExpense} />
          </div>
          <div>
            <label htmlFor="new-expense-date" className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">Data della spesa *</label>
            <div className="flex items-center gap-2">
              <input
                id="new-expense-date"
                type="date"
                required
                value={newExpenseDate}
                onChange={(e) => setNewExpenseDate(e.target.value)}
                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF6B5F] bg-slate-50"
              />
              <button
                type="button"
                onClick={() => {
                  const today = new Date();
                  setNewExpenseDate(`${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`);
                }}
                className="shrink-0 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 hover:bg-slate-100"
              >Oggi</button>
            </div>
          </div>
          <div>
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
              Stato pagamento
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setNewExpensePaid(true)}
                className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all ${newExpensePaid ? 'bg-emerald-50 text-emerald-700 border-emerald-300' : 'bg-slate-50 text-slate-500 border-slate-200'}`}
              >
                ✓ Già Saldato
              </button>
              <button
                type="button"
                onClick={() => setNewExpensePaid(false)}
                className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all ${!newExpensePaid ? 'bg-amber-50 text-amber-700 border-amber-300' : 'bg-slate-50 text-slate-500 border-slate-200'}`}
              >
                ⏳ Da Saldare
              </button>
            </div>
          </div>
          <div className="flex gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsNewExpenseModalOpen(false)}
              className="flex-1 py-2.5 rounded-xl text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Annulla
            </button>
            <button
              type="button"
              disabled={!newExpenseTitle.trim() || !newExpenseAmount.trim() || !hasValidExpenseDate || isSavingExpense}
              onClick={handleSaveNewExpense}
              className="flex-1 py-2.5 rounded-xl text-xs font-bold text-white bg-[#172033] hover:bg-slate-800 disabled:opacity-50 transition-all cursor-pointer shadow-sm"
            >
              {isSavingExpense ? 'Salvataggio...' : 'Aggiungi Spesa'}
            </button>
          </div>
        </div>
      </Modal>

    </div>
  );
}
