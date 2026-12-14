import { cancelledActivityNet, refundStatusLabel } from '../../utils/activityCancellation';
import type { ActivityCancellation } from '../../types';
import ExpenseCategoryChip from '../../components/budget/ExpenseCategoryChip';
import { manualExpenseCategoryChoice, manualExpenseCategoryFields, resolveManualExpenseCategory, type ManualExpenseCategory } from '../../utils/manualExpenseCategory';
import DailyPaidTimeline from '../../components/budget/DailyPaidTimeline';
import type { DailyPaidRow } from '../../utils/dailyPaidTimeline';
import CurrencyAmountInput from '../../components/common/CurrencyAmountInput';
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { storageService, notifyDataChanged, type TripBudgetGoal } from "../../storage/storageService";
import type { Spesa, StatoSpesa, CategoriaSpesa } from "../../types";
import { Search, ChevronRight } from "lucide-react";
import Modal from "../../components/common/Modal";

import { formatDate } from '../../utils/tripDates';
import { resolvePaymentInfo, resolveCauzioneInfo } from '../../utils/priceHelper';
import { buildEurSavePatch, normalizeFinancialFieldsToEur, roundEur } from '../../services/currencyService';
import { prepareBudgetCurrencySnapshot } from '../../utils/budgetCurrency';
import { restaurantPaidAmount, restaurantRecordedCost } from '../../utils/restaurantMoney';
import { budgetActualPrice } from '../../utils/budgetActualPrice';
import { canHideFreePhotoSpot } from '../../utils/budgetPhotoSpot';
import { getActiveTripId } from '../../storage/indexedDB';
import { SUPPORTED_CURRENCIES, type ExchangeRateQuote } from '../../services/currencyService';
import { groupCountryExpenses } from '../../utils/budgetCountry';
import { buildDisplayLedger, currencyUnits, displayPayment, getDisplayExchangeRate } from '../../utils/budgetDisplay';

// ============================================================================
// TIPI & COSTANTI
// ============================================================================

export interface UnifiedExpense {
  cancellation?: ActivityCancellation;
  refundEur?: number;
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
  unverifiedRawText?: string;
  rawItem: any;
  currencyProjection?: any;
  currencyIssue?: string;
}

export const CATEGORY_CONFIG: Record<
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

export default function SpeseBudgetView({ onBack: _onBack }: Props) {
  const [deviceRole] = useState(() => storageService.getDeviceRole());
  const canEdit = deviceRole === 'guida' || deviceRole === 'copilota' || (deviceRole as any) === 'sposi';

  // Dati Grezzi
  const [spese, setSpese] = useState<Spesa[]>([]);
  const [trasporti, setTrasporti] = useState<any[]>([]);
  const [alloggi, setAlloggi] = useState<any[]>([]);
  const [attivita, setAttivita] = useState<any[]>([]);
  const [ristoranti, setRistoranti] = useState<any[]>([]);
  const [shoppingItemsList, setShoppingItemsList] = useState<any[]>([]);

  // Filtri e Modali
  const [budgetView, setBudgetView] = useState<'categories' | 'daily' | 'countries'>('categories');
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoriaSpesa | "tutte" | "shopping" | "da_saldare" | "saldato">("tutte");
  const [drillDownCategory, setDrillDownCategory] = useState<CategoriaSpesa | "shopping" | null>(null);

  // Target Budget
  const [targetBudget, setTargetBudget] = useState<TripBudgetGoal | null>(null);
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
  const isExpenseSummaryPending = isLoadingExpenses || expenseLoadFailed || !hasLoadedExpenses;
  const displayReady = displayCurrency === 'EUR' || (!displayRateLoading && displayQuote?.currency === displayCurrency);
  const displayRate = displayCurrency === 'EUR' ? 1 : displayReady ? displayQuote!.rate : 0;
  const formatDisplayValue = (amount: number) => displayReady ? new Intl.NumberFormat('it-IT', { style: 'currency', currency: displayCurrency }).format(amount) : '—';
  const convertDisplay = (amount: number) => currencyUnits(amount * displayRate, displayCurrency);
  const formatSummary = (amount: number) => isExpenseSummaryPending ? '…' : formatDisplayValue(amount);
  useEffect(() => {
    let cancelled = false;
    if (displayCurrency === 'EUR') { setDisplayRateLoading(false);setDisplayQuote(null);return; }
    setDisplayRateLoading(true);
    getDisplayExchangeRate(displayCurrency, isOffline).then(quote => { if (!cancelled) { setDisplayQuote(quote);setDisplayRateLoading(false); } });
    return () => { cancelled = true; };
  }, [displayCurrency, isOffline]);

  const loadAllData = useCallback(async () => {
    const sequence = ++expenseLoadSequence.current;
    setIsLoadingExpenses(true);
    setExpenseLoadFailed(false);
    try {
      const [expenses, transports, accommodations, activities, restaurants, shopping, budget] = await Promise.all([
        storageService.getSpese(),
        storageService.getTransports(),
        storageService.getAccommodations(),
        storageService.getActivities(),
        storageService.getRistoranti ? storageService.getRistoranti() : Promise.resolve([]),
        (storageService as any).getShoppingItems ? (storageService as any).getShoppingItems() : (storageService as any).getShopping ? (storageService as any).getShopping() : Promise.resolve([]),
        storageService.getTripBudget(),
      ]);
      if (sequence !== expenseLoadSequence.current) return;
      const eur = await prepareBudgetCurrencySnapshot({ spese: expenses, trasporti: transports, alloggi: accommodations, attivita: activities, ristoranti: restaurants, shopping }, { tripId: getActiveTripId() });
      if (sequence !== expenseLoadSequence.current) return;
      setSpese(eur.spese);
      setTrasporti(eur.trasporti);
      setAlloggi(eur.alloggi);
      setAttivita(eur.attivita);
      setRistoranti(eur.ristoranti);
      setShoppingItemsList(eur.shopping);
      setTargetBudget(budget);
      setHasLoadedExpenses(true);
    } catch {
      if (sequence === expenseLoadSequence.current) setExpenseLoadFailed(true);
    } finally {
      if (sequence === expenseLoadSequence.current) setIsLoadingExpenses(false);
    }
  }, []);

  useEffect(() => {
    void loadAllData();
    let timeoutId: ReturnType<typeof setTimeout>;
    const handleStorageChange = () => {
      // Invalidate immediately: an older read must not publish during the debounce.
      expenseLoadSequence.current += 1;
      clearTimeout(timeoutId);
      setIsLoadingExpenses(true);
      timeoutId = setTimeout(() => { void loadAllData(); }, 250);
    };
    const handleCloudSynced = () => {
      setCloudSyncFailed(false);
      handleStorageChange();
    };
    const handleCloudSyncError = () => setCloudSyncFailed(true);
    const handleOffline = () => setIsOffline(true);
    const handleOnline = () => {
      setIsOffline(false);
      handleStorageChange();
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('roadbook_data_mutated', handleStorageChange);
    window.addEventListener('roadbook_cloud_synced', handleCloudSynced);
    window.addEventListener('roadbook_cloud_sync_idle', handleCloudSynced);
    window.addEventListener('roadbook_cloud_sync_error', handleCloudSyncError);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      expenseLoadSequence.current += 1;
      clearTimeout(timeoutId);
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('roadbook_data_mutated', handleStorageChange);
      window.removeEventListener('roadbook_cloud_synced', handleCloudSynced);
      window.removeEventListener('roadbook_cloud_sync_idle', handleCloudSynced);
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

  const unifiedExpenses = useMemo<UnifiedExpense[]>(() => {
    const list: UnifiedExpense[] = [];

    const addToList = (items: any[], cat: string, titleField1: string, titleField2: string, dateField: string, costField: string, altCostField: string) => {
      items.forEach((item) => {
        const rawCost = cat === 'ristoranti' ? restaurantRecordedCost(item) : item.currencyUncertain
          ? (item.cost ?? (item.originalCost !== undefined
            ? `${item.originalCost} ${item.originalCurrency || ''}` : item[costField]))
          : (item[costField] ?? item[altCostField]);
        const paymentInput = buildPaymentInput(item, rawCost);
        if (cat === 'ristoranti') paymentInput.depositPaid = restaurantPaidAmount(item);
        const paymentInfo = resolvePaymentInfo(paymentInput);
        const cancellation: ActivityCancellation | undefined = cat === 'attivita' ? item.cancellation || undefined : undefined;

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
            id: item.id, category: group, subcategory: subInfo.name, subcategoryIcon: subInfo.icon,
            title: item[titleField1] || item[titleField2] || 'Senza titolo',
            date: item[dateField] || item.data,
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
          const isPaid = paymentInfo.isPaid || paidAmount >= costNum;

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

      // Se due tratte aeree condividono lo stesso bookingCode o PNR, mostriamo la spesa una sola volta
      if (tType === 'volo') {
        const ticketKey = (t.bookingCode?.trim() || t.pnr?.trim() || '').toLowerCase();
        if (ticketKey && seenFlightTickets.has(ticketKey)) {
          return;
        }
        if (ticketKey) {
          seenFlightTickets.add(ticketKey);
        }
      }

      const paymentInfo = resolvePaymentInfo(buildPaymentInput(t, t.cost));

      let subName = 'Voli';
      let subIcon = '✈️';
      if (tType === 'traghetto') { subName = 'Traghetti'; subIcon = '⛴️'; }
      else if (tType === 'taxi') { subName = 'Taxi'; subIcon = '🚕'; }
      else if (tType === 'auto') { subName = 'Noleggio Auto'; subIcon = '🚗'; }
      else if (tType === 'camper') { subName = 'Camper / Van'; subIcon = '🚐'; }
      else if (tType === 'transfer') { subName = 'Transfer / Bus'; subIcon = '🚌'; }
      else if (tType === 'treno') { subName = 'Treni'; subIcon = '🚆'; }

      if (paymentInfo.isCurrencyUnresolved) {
        list.push({
          id: t.id,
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
        const acconto = paymentInfo.paidNum;
        const isPaid = paymentInfo.isPaid || acconto >= costNum;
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

    // Deduplicazione deterministica per ID
    const uniqueMap = new Map<string, UnifiedExpense>();
    list.forEach(item => {
      if (item.id) {
        uniqueMap.set(item.id, item);
      }
    });
    // Filter only after ID deduplication so hiding a zero-cost row cannot
    // resurrect another row with the same legacy ID and change the totals.
    const uniqueList = Array.from(uniqueMap.values()).flatMap(expense => {
      const actual = budgetActualPrice(expense);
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
  }, [spese, trasporti, alloggi, attivita, ristoranti, shoppingItemsList]);

  const resolvedEurExpenses = useMemo(
    () => unifiedExpenses.filter((e) => !e.isCurrencyUnresolved),
    [unifiedExpenses]
  );

  const unresolvedExpenses = useMemo(
    () => unifiedExpenses.filter((e) => Boolean(e.isCurrencyUnresolved)),
    [unifiedExpenses]
  );

  const cauzioniList = useMemo(() => {
    const items: Array<{ id: string; title: string; categoryLabel: string; rawText: string; eurEquivalentText?: string }> = [];
    const seen = new Set<string>();
    const scan = (arr: any[], titleFn: (x: any) => string, catLabel: string) => {
      arr.forEach((x) => {
        if (!x?.id || seen.has(x.id)) return;
        const cInfo = resolveCauzioneInfo(x);
        if (cInfo) {
          seen.add(x.id);
          items.push({
            id: x.id,
            title: titleFn(x),
            categoryLabel: catLabel,
            rawText: cInfo.rawText,
            eurEquivalentText: cInfo.eurEquivalentText
          });
        }
      });
    };
    scan(trasporti, (t) => t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`, 'Trasporti');
    scan(alloggi, (a) => a.name || a.title || 'Alloggio', 'Alloggi');
    scan(attivita, (a) => a.title || a.name || 'Attività', 'Attività');
    return items;
  }, [trasporti, alloggi, attivita]);

  const dailyPaidRows = useMemo<DailyPaidRow[]>(() => {
    return resolvedEurExpenses.flatMap((item) => {
      const paidAmount = roundEur(item.paidAmount || (item.paid ? item.cost : 0));
      if (paidAmount <= 0 || !Number.isFinite(paidAmount)) return [];
      const raw = item.rawItem;
      // Spesa.date is the entered date of a standalone expense. Booking/event dates
      // are not payment dates; undocumented payments stay outside the cumulative total.
      const paymentDay = item.source === 'standalone' && raw?.status === 'saldato' ? raw.date : undefined;
      const money = item.currencyProjection ?? raw;
      const rawOriginalPaid = money?.originalDepositPaid ?? (item.paid ? money?.originalCost : undefined);
      const originalCurrency = typeof money?.originalCurrency === 'string' ? money.originalCurrency.toUpperCase() : '';

      let originalAmountLabel: string | undefined;
      if (!item.cancellation && /^[A-Z]{3}$/.test(originalCurrency) && originalCurrency !== 'EUR' &&
          typeof rawOriginalPaid === 'number' && Number.isFinite(rawOriginalPaid) && rawOriginalPaid > 0) {
        originalAmountLabel = new Intl.NumberFormat('it-IT', { style: 'currency', currency: originalCurrency }).format(rawOriginalPaid);
      }
      const categoryLabel = item.subcategory === 'Carburante'
        ? 'Carburante' : CATEGORY_CONFIG[item.category].label;
      return [{
        id: item.id, title: item.title, paidAmount, paymentDay,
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
          return paid < e.cost;
        }
        if (selectedCategory === "saldato") {
          const paid = e.paidAmount || (e.paid ? e.cost : 0);
          return paid >= e.cost && e.cost > 0;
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
  const openItemEdit = (e: UnifiedExpense) => {
    setEditingItemId(e.id);
    setEditingItemCost(e.cost > 0 ? e.cost.toFixed(2) : "");
    setEditingItemPaidAmount(e.paidAmount > 0 ? e.paidAmount.toFixed(2) : (e.paid ? e.cost.toFixed(2) : "0"));
    setEditingItemStatus(e.paid ? "saldato" : "da_saldare");
    setEditingExpenseCategory(e.source === 'standalone' ? manualExpenseCategoryChoice(e.rawItem) : null);
    setTimeout(() => inlineInputRef.current?.focus(), 80);
  };

  const expenseStorageCategory = (e: UnifiedExpense): CategoriaSpesa =>
    e.source === 'standalone' ? 'altro' : e.source === 'shopping' ? 'shopping' : e.category;

  const handleUpdateExpense = async (e: UnifiedExpense, newCostStr: string, newPaidStr: string, newStatus: StatoSpesa, newCategory?: ManualExpenseCategory | null) => {
    setSavingItemId(e.id);
    try {
      const raw = e.rawItem;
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
          await storageService.saveSpesa(updated);
          notifyDataChanged('spese', 'save', updated);
          break;
      }
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'save', entityType: e.source === 'standalone' ? 'spese' : storageCategory, data: updated } }));
      await loadAllData();
      setEditingItemId(null);
    } finally {
      setSavingItemId(null);
    }
  };

  const handleTogglePaidStatus = async (item: UnifiedExpense, ev: React.MouseEvent) => {
    ev.stopPropagation();
    if (!canEdit) return;

    const actuallyPaid = item.paidAmount || (item.paid ? item.cost : 0);
    const remaining = Math.max(0, item.cost - actuallyPaid);
    const isFullyPaid = item.paid || remaining === 0;

    const newStatus = isFullyPaid ? 'da_saldare' : 'saldato';
    const newPaidStr = isFullyPaid ? "0" : item.cost.toString();
    const newCostStr = item.cost.toString();
    
    await handleUpdateExpense(item, newCostStr, newPaidStr, newStatus);
  };

  const handleDeleteExpense = async (e: UnifiedExpense, ev: React.MouseEvent) => {
    ev.stopPropagation(); 
    if (!canEdit) return;
    const storageCategory = expenseStorageCategory(e);
    if (!confirm(storageCategory === 'altro'
      ? 'Eliminare questa spesa manuale? Nessuna card dell’itinerario verrà modificata.'
      : "Rimuovere questa spesa dal budget? L’elemento rimarrà nell’itinerario ma con importo a 0.")) return;
    if (storageCategory === 'altro') {
      await storageService.deleteSpesa(e.id);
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
  const renderExpenseRow = (item: UnifiedExpense, keyPrefix = '') => {
    const config = CATEGORY_CONFIG[item.category];
    const allowEdit = canEdit && !item.cancellation;
    const isEditingThis = allowEdit && editingItemId === item.id;
    
    const actuallyPaid = item.paidAmount || (item.paid ? item.cost : 0);
    const remaining = Math.max(0, item.cost - actuallyPaid);
    const rowDisplay = displayPayment(item, displayCurrency, displayRate);
    const isPartiallyPaid = actuallyPaid > 0 && remaining > 0;
    const isFullyPaid = item.paid || remaining === 0;

    return (
      <div 
        key={keyPrefix ? `${keyPrefix}_${item.id}` : `${item.category}_${item.id}`}
        data-expense-id={item.id}
        data-expense-source={item.source === 'standalone' ? 'manual' : expenseStorageCategory(item)}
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
                  <span onClick={(ev) => handleTogglePaidStatus(item, ev)} className="text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded-full cursor-pointer hover:bg-emerald-100 transition-colors shadow-xs hover:shadow-sm">
                    🟢 Saldato: {formatDisplayValue(rowDisplay.paid)}
                  </span>
                  <span onClick={(ev) => handleTogglePaidStatus(item, ev)} className="text-amber-600 bg-amber-50 px-1.5 py-0.5 rounded-full cursor-pointer hover:bg-amber-100 transition-colors shadow-xs hover:shadow-sm">
                    ⏳ Da saldare: {formatDisplayValue(rowDisplay.remaining)}
                  </span>
                </div>
              ) : (
                <span onClick={(ev) => handleTogglePaidStatus(item, ev)} className={`cursor-pointer hover:opacity-80 active:scale-95 transition-all text-[10px] font-bold px-2 py-0.5 rounded-full inline-block mt-0.5 shadow-xs hover:shadow-sm ${isFullyPaid ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200" : "bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200"}`}>
                  {isFullyPaid ? "✓ Saldato" : "⏳ Da saldare"}
                </span>
              )}
            </div>
          </div>
          
          <div className="flex flex-col items-end shrink-0 gap-2">
            <div className="text-right">
              <span className={`text-sm font-black ${config.text.replace('text-', 'text-').replace('600', '950')} font-mono block`}>
                {formatDisplayValue(rowDisplay.cost)}
              </span>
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
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={`block text-[10px] font-bold ${config.text} mb-1`}>Totale Spesa (€)</label>
                <CurrencyAmountInput ref={inlineInputRef} type="number" inputMode="decimal" step="0.01" min="0" value={editingItemCost} onValueChange={(value) => setEditingItemCost(value)} placeholder="0.00" className={`w-full px-2.5 py-1.5 rounded-lg border ${config.border} text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white`} currencyLabel="Valuta costo modificato" />
              </div>
              <div>
                <label className={`block text-[10px] font-bold ${config.text} mb-1`}>Già Pagato (€)</label>
                <CurrencyAmountInput type="number" inputMode="decimal" step="0.01" min="0" value={editingItemPaidAmount} onValueChange={(value) => setEditingItemPaidAmount(value)} placeholder="0.00" className={`w-full px-2.5 py-1.5 rounded-lg border ${config.border} text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white`} currencyLabel="Valuta saldato" />
              </div>
              <div className="col-span-2">
                <label className={`block text-[10px] font-bold ${config.text} mb-1`}>Stato Principale</label>
                <select value={editingItemStatus} onChange={e => setEditingItemStatus(e.target.value as StatoSpesa)} className={`w-full px-2.5 py-1.5 rounded-lg border ${config.border} text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 bg-white`}>
                  <option value="saldato">Completamente Saldato</option>
                  <option value="da_saldare">Da saldare (o parziale)</option>
                </select>
              </div>
            </div>
            {item.source === 'standalone' && editingExpenseCategory && (
              <ExpenseCategoryChip value={editingExpenseCategory} onChange={setEditingExpenseCategory} />
            )}
            <div className="flex justify-end gap-2 mt-2">
              <button type="button" onClick={() => setEditingItemId(null)} className="px-4 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer">Annulla</button>
              <button type="button" onClick={() => handleUpdateExpense(item, editingItemCost, editingItemPaidAmount, editingItemStatus, editingExpenseCategory)} disabled={savingItemId === item.id} className="px-4 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-60">{savingItemId === item.id ? 'Salvo...' : 'Salva'}</button>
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
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        
        {/* Header di navigazione con pulsante di ritorno ad Altro e Nuova Spesa */}
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={_onBack || (() => window.history.back())}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-all active:scale-95 cursor-pointer shadow-2xs border border-slate-200/60"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M15 19l-7-7 7-7" />
              </svg>
              <span>Torna ad Altro</span>
            </button>
            <div className="min-w-0">
              <h1 className="text-lg font-black text-slate-900 tracking-tight flex items-center gap-1.5 truncate">
                <span>💳</span> Spese &amp; Budget
              </h1>
            </div>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={openNewExpense}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#172033] hover:bg-slate-800 text-white text-xs font-bold shadow-sm transition-all active:scale-95 cursor-pointer"
            >
              <span>+</span>
              <span>Nuova spesa</span>
            </button>
          )}
        </header>
        <p role="status" aria-live="polite" className="text-xs leading-5 text-slate-500 dark:text-slate-400">
          {isLoadingExpenses
            ? 'Caricamento importi… I totali non sono ancora completi.'
            : expenseLoadFailed
              ? 'Caricamento non completato. Gli eventuali importi mostrati sono quelli già disponibili nel dispositivo.'
              : isOffline
                ? 'Offline: totali dei dati salvati nel dispositivo, non verificati con il cloud.'
                : cloudSyncFailed
                  ? 'Sincronizzazione non completata: i totali si riferiscono solo ai dati locali disponibili.'
                  : 'Totali dei dati locali disponibili. Si aggiornano con la sincronizzazione.'}
        </p>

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
              <p className="py-5 text-center text-sm text-slate-500">{expenseLoadFailed ? 'Riepilogo non disponibile: caricamento non completato.' : 'Caricamento spese…'}</p>
            ) : countryGroups.length === 0 ? (
              <p className="py-5 text-center text-sm text-slate-500">Nessuna spesa registrata da riepilogare.</p>
            ) : countryGroups.map(group => (
              <details key={group.id} className="group rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0 flex-1">
                    <strong className="block text-sm">{group.label}</strong>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">{group.totDaSaldare > 0 ? `${formatEuro(group.totDaSaldare)} da saldare` : 'Niente da saldare'}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <strong className="block text-sm tabular-nums">{formatEuro(group.totSaldato)}</strong>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">Pagato netto</span>
                  </span>
                  <ChevronRight aria-hidden="true" size={16} className="shrink-0 text-slate-500 group-open:rotate-90" />
                </summary>
                <dl className="space-y-1.5 border-t border-slate-100 px-3 py-2 text-xs dark:border-slate-700">
                  {(Object.entries(group.catStats) as [keyof typeof CATEGORY_CONFIG, { saldato: number; total: number }][]).filter(([, values]) => values.total !== 0).map(([category, values]) => (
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
            {isLoadingExpenses && !hasLoadedExpenses ? (
              <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">Caricamento pagamenti…</p>
            ) : !hasLoadedExpenses && expenseLoadFailed ? (
              <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">Pagamenti non disponibili: caricamento non completato.</p>
            ) : (
              <DailyPaidTimeline rows={dailyPaidRows} />
            )}
            {unresolvedExpenses.length > 0 && (
              <p className="text-xs text-amber-800 dark:text-amber-200">Fuori dal totale: {unresolvedExpenses.length} {unresolvedExpenses.length === 1 ? 'voce con valuta da verificare' : 'voci con valuta da verificare'}.</p>
            )}
          </>
        ) : (
          <>
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800">
          <label htmlFor="budget-display-currency" className="text-xs font-bold">Mostra riepilogo in</label>
          <select id="budget-display-currency" value={displayCurrency} onChange={event => setDisplayCurrency(event.target.value)} className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold dark:border-slate-600 dark:bg-slate-900">
            {SUPPORTED_CURRENCIES.map(code => <option key={code} value={code}>{code}</option>)}
          </select>
          <p data-testid="budget-display-rate-status" aria-live="polite" className="w-full text-xs leading-5 text-slate-500 dark:text-slate-400">
            {displayCurrency === 'EUR' ? 'EUR è la valuta contabile. La scelta del riepilogo non modifica importi o pagamenti.' : displayRateLoading ? 'Caricamento cambio…' : displayReady ? `Visualizzazione stimata: 1 EUR = ${displayQuote!.rate} ${displayCurrency} · ${displayQuote!.date} · ${displayQuote!.source}. Base contabile EUR: ${formatEuro(stats.totGenerale)}.` : `Cambio ${displayCurrency} non disponibile. Seleziona EUR per leggere i totali verificabili.`}
          </p>
        </div>

        {/* Card 1: Budget Obiettivo Viaggio (Distinto da totale spese) */}
        <div className="bg-white dark:bg-slate-800 rounded-3xl p-5 shadow-sm border border-slate-100 dark:border-slate-700 relative overflow-hidden">
          <div className="flex items-start justify-between gap-3 mb-2">
            <div>
              <span className="text-[10px] font-bold text-slate-400 dark:text-slate-400 uppercase tracking-wider block">Tetto di spesa</span>
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Budget Obiettivo</h2>
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={handleOpenBudgetModal}
                className="text-xs font-bold text-[#FF6B5F] hover:text-[#e0564a] bg-[#FFF0ED] dark:bg-[#FF6B5F]/20 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
              >
                {targetBudget === null ? '+ Imposta budget' : 'Modifica'}
              </button>
            )}
          </div>

          {!hasLoadedExpenses && targetBudget === null ? (
            <p className="py-2 text-sm text-slate-500 dark:text-slate-400">{expenseLoadFailed ? 'Budget non disponibile: caricamento non completato.' : 'Caricamento budget…'}</p>
          ) : targetBudget === null ? (
            <div className="py-2">
              <div className="flex items-center gap-2">
                <span className="text-xl">🎯</span>
                <span className="text-sm font-bold text-slate-600 dark:text-slate-300">Nessun budget fissato</span>
              </div>
              <p className="text-xs text-slate-400 dark:text-slate-400 mt-1">
                Non hai ancora impostato un tetto di spesa per questo viaggio.
              </p>
            </div>
          ) : (
            <div className="space-y-2 pt-1">
              <div className="flex items-baseline justify-between gap-2">
                <div className="text-2xl font-black text-slate-900 dark:text-white font-mono tracking-tight">
                  {formatDisplayValue(displayBudget)}
                </div>
                {targetBudget.amount === 0 ? (
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">
                    Fissato a {formatDisplayValue(0)}
                  </span>
                ) : (
                  <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${displayBudget >= displayStats.totGenerale ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-200' : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200'}`}>
                    {isExpenseSummaryPending ? 'Aggiornamento…' : displayBudget >= displayStats.totGenerale
                      ? `Rimanenti ${formatDisplayValue(displayBudget - displayStats.totGenerale)}`
                      : `Superato di ${formatDisplayValue(displayStats.totGenerale - displayBudget)}`}
                  </span>
                )}
              </div>
              {displayReady && displayBudget > 0 && (
                <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-500 ${displayStats.totGenerale > displayBudget ? 'bg-rose-500' : 'bg-[#FF6B5F]'}`}
                    style={{ width: `${Math.min(100, (displayStats.totGenerale / displayBudget) * 100)}%` }}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {hasLoadedExpenses && targetBudget !== null && (
          <p data-testid="budget-local-persistence" className="px-1 text-xs leading-5 text-slate-500 dark:text-slate-400">Il budget obiettivo è salvato in questo dispositivo. Non è ancora condiviso tra dispositivi.</p>
        )}

        {/* Card 2: Totale Spese Registrate */}
        <div data-testid="budget-summary" aria-busy={isLoadingExpenses} className="bg-white dark:bg-slate-800 rounded-3xl p-5 shadow-sm border border-slate-100 dark:border-slate-700 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-50 dark:bg-indigo-950/30 rounded-full blur-3xl -mr-10 -mt-10 opacity-60"></div>
          <div className="relative">
            <h2 className="text-sm font-bold text-slate-500 dark:text-slate-400 mb-1">Totale Spese Registrate</h2>
            <div className="text-3xl font-black text-slate-900 dark:text-white tracking-tight font-mono mb-4">
              {formatSummary(displayStats.totGenerale)}
            </div>
            <div className="flex gap-2">
              <div className="flex-1 bg-emerald-50/50 dark:bg-emerald-950/40 rounded-2xl p-3 border border-emerald-100/50 dark:border-emerald-800/40">
                <div className="text-[10px] font-bold text-emerald-600 dark:text-emerald-300 uppercase tracking-wider mb-0.5">Già Saldato</div>
                <div className="text-sm font-black text-emerald-700 dark:text-emerald-200 font-mono">{formatSummary(displayStats.totSaldato)}</div>
              </div>
              <div className="flex-1 bg-amber-50/50 dark:bg-amber-950/40 rounded-2xl p-3 border border-amber-100/50 dark:border-amber-800/40">
                <div className="text-[10px] font-bold text-amber-600 dark:text-amber-300 uppercase tracking-wider mb-0.5">Da Saldare</div>
                <div className="text-sm font-black text-amber-700 dark:text-amber-200 font-mono">{formatSummary(displayStats.totDaSaldare)}</div>
              </div>
            </div>
            
            {/* ProgressBar Generale */}
            <div className="mt-4 h-1.5 w-full bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden flex">
              <div className="h-full bg-emerald-400" style={{ width: `${displayStats.totGenerale > 0 ? (displayStats.totSaldato / displayStats.totGenerale) * 100 : 0}%` }} />
              <div className="h-full bg-amber-400" style={{ width: `${displayStats.totGenerale > 0 ? (displayStats.totDaSaldare / displayStats.totGenerale) * 100 : 0}%` }} />
            </div>

            {displayStats.estimatedCount > 0 && (
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-2.5">
                Include {displayStats.estimatedCount} {displayStats.estimatedCount === 1 ? 'voce convertita a cambio stimato' : 'voci convertite a cambio stimato'}.
              </p>
            )}

            {!isExpenseSummaryPending && (
              <div data-testid="budget-exclusions" className="mt-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                <p className="font-semibold">{unresolvedExpenses.length > 0 ? 'Totale incompleto. ' : ''}Esclusioni dal totale EUR:</p>
                <p>Valuta incerta: {unresolvedExpenses.length} {unresolvedExpenses.length === 1 ? 'voce' : 'voci'}. Cauzioni/preautorizzazioni: {cauzioniList.length} {cauzioniList.length === 1 ? 'voce' : 'voci'}.</p>
                <p className="mt-1">Le cauzioni sono distinte dai costi delle prenotazioni. Le due categorie possono riferirsi alla stessa voce.</p>
              </div>
            )}
          </div>
        </div>

        {/* Drill Down Categorie (Orizzontale / Liste Compatte) */}
        <div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3 px-1">Spese per Categoria</h3>
          <div className="flex flex-col gap-2">
            {(Object.entries(CATEGORY_CONFIG) as [CategoriaSpesa | "shopping", any][]).map(([catKey, config]) => {
              const catStats = displayStats.catStats[catKey];
              const count = resolvedEurExpenses.filter(e => e.category === catKey).length;
              
              const barWidth = displayStats.maxCategoryTotal > 0 ? (catStats.total / displayStats.maxCategoryTotal) * 100 : 0;

              return (
                <div 
                  key={catKey} 
                  onClick={() => setDrillDownCategory(catKey)}
                  data-testid={`budget-category-${catKey}`}
                  className={`bg-white dark:bg-slate-800 px-3 py-3 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm cursor-pointer hover:shadow-md transition-all active:scale-95 flex items-center gap-3`}
                >
                  <div className={`w-10 h-10 shrink-0 rounded-xl flex items-center justify-center text-lg ${config.bg}`}>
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
                         style={{ width: `${barWidth}%` }}
                       />
                    </div>
                  </div>
                  
                  <ChevronRight className="w-4 h-4 text-slate-300 shrink-0 ml-1" />
                </div>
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
                    key={`unres_${u.id}`}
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

        {cauzioniList.length > 0 && (
          <div className="bg-slate-50 dark:bg-slate-800/60 rounded-3xl p-4 border border-slate-200/80 dark:border-slate-700 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold text-slate-700 dark:text-slate-200 uppercase tracking-wider">
                🛡️ Cauzioni &amp; Preautorizzazioni ({cauzioniList.length} escluse dal totale)
              </h3>
            </div>
            <div className="space-y-2">
              {cauzioniList.map((c) => (
                <div key={`cauz_${c.id}`} className="bg-white dark:bg-slate-900 rounded-2xl px-3 py-2 border border-slate-200/70 dark:border-slate-700 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">{c.title}</div>
                    <div className="text-[10px] text-slate-500 truncate" title={c.rawText}>{c.categoryLabel} · {c.rawText}</div>
                  </div>
                  {c.eurEquivalentText && (
                    <span className="text-xs font-black font-mono text-slate-700 dark:text-slate-200 shrink-0">
                      {c.eurEquivalentText}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Lista Dettagliata (Filtro e Risultati) */}
        <div className="pt-2">
          <div className="flex items-center justify-between mb-3 px-1">
            <h3 className="text-sm font-bold text-slate-900">Tutte le Spese</h3>
            <span className="text-[10px] font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
              {filteredUnifiedExpenses.length} registrate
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
            {isLoadingExpenses || (!hasLoadedExpenses && expenseLoadFailed) ? (<p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">{expenseLoadFailed ? 'Voci non disponibili: caricamento non completato.' : 'Caricamento voci…'}</p>) : resolvedEurExpenses.length === 0 ? (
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
              filteredUnifiedExpenses.map((expense) => renderExpenseRow(expense))
            )}
          </div>
        </div>

          </>
        )}
      </div>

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
