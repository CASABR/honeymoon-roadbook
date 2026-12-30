import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  getAllUnifiedBookings,
  BOOKING_CATEGORY_META,
  type UnifiedBookingItem,
  type BookingCategory
} from '../../services/unifiedBookingService';
import { useDeviceRole } from '../../utils/useDeviceRole';
import UnifiedBookingModal from '../../components/modals/UnifiedBookingModal';
import UnifiedBookingDetailModal from '../../components/modals/UnifiedBookingDetailModal';
import SmartInsertModal from '../../components/modals/SmartInsertModal';
import Modal from '../../components/common/Modal';
import TrasportoForm from '../../components/forms/TrasportoForm';
import AlloggioForm from '../../components/forms/AlloggioForm';
import AttivitaForm from '../../components/forms/AttivitaForm';
import RistoranteForm from '../../components/forms/RistoranteForm';
import ShoppingForm from '../../components/forms/ShoppingForm';
import TappaForm from '../../components/forms/TappaForm';
import TappaCard from '../../components/cards/TappaCard';
import DocumentValidityModal from '../../components/modals/DocumentValidityModal';
import { storageService } from '../../storage/storageService';
import type { Trasporto, Alloggio, Attivita, Ristorante, Shopping, Tappa, TravelDocument, TimelineItem } from '../../types';
import { prepareDuplicateItem } from '../../utils/cardDuplication';
import { formatDateIT, normalizeDateToISO } from '../../utils/tripDates';

interface PrenotazioniWorkspaceViewProps {
  onOpenSmartInsert?: () => void;
  onNavigateToTab?: (tab: string, categoria?: string) => void;
}

export default function PrenotazioniWorkspaceView({
  onOpenSmartInsert,
  onNavigateToTab: _onNavigateToTab
}: PrenotazioniWorkspaceViewProps) {
  const { canEdit } = useDeviceRole();

  const [bookings, setBookings] = useState<UnifiedBookingItem[]>([]);
  const [tappe, setTappe] = useState<Tappa[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSlowLoading, setIsSlowLoading] = useState(false);

  const isFetchingRef = useRef(false);
  const debounceTimerRef = useRef<any>(null);
  const slowTimerRef = useRef<any>(null);
  const bookingsRef = useRef<UnifiedBookingItem[]>([]);
  bookingsRef.current = bookings;

  // Filtri & Ricerca
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<BookingCategory | 'tutte'>('tutte');
  const [timeFilter, setTimeFilter] = useState<'tutte' | 'future' | 'passate'>('tutte');
  const [attachmentFilterOnly, setAttachmentFilterOnly] = useState(false);
  const [workspaceSection, setWorkspaceSection] = useState<'prenotazioni' | 'tappe'>('prenotazioni');
  const [tappaSearchQuery, setTappaSearchQuery] = useState('');

  // Modali
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addModalInitialCategory, setAddModalInitialCategory] = useState<BookingCategory>('volo');
  const [selectedBookingForDetail, setSelectedBookingForDetail] = useState<UnifiedBookingItem | null>(null);
  const [isSmartInsertOpen, setIsSmartInsertOpen] = useState(false);

  // Modali di Modifica Entità
  const [editingTransportItem, setEditingTransportItem] = useState<Trasporto | null>(null);
  const [editingAccommodationItem, setEditingAccommodationItem] = useState<Alloggio | null>(null);
  const [editingActivityItem, setEditingActivityItem] = useState<Attivita | null>(null);
  const [editingRestaurantItem, setEditingRestaurantItem] = useState<Ristorante | null>(null);
  const [editingShoppingItem, setEditingShoppingItem] = useState<Shopping | null>(null);
  const [editingDocumentItem, setEditingDocumentItem] = useState<TravelDocument | null>(null);
  const [editingTappaItem, setEditingTappaItem] = useState<Tappa | null>(null);

  const handleOpenEditBooking = useCallback((booking: UnifiedBookingItem) => {
    setSelectedBookingForDetail(null);
    switch (booking.rawType) {
      case 'trasporto':
        setEditingTransportItem(booking.rawItem as Trasporto);
        break;
      case 'alloggio':
        setEditingAccommodationItem(booking.rawItem as Alloggio);
        break;
      case 'attivita':
        setEditingActivityItem(booking.rawItem as Attivita);
        break;
      case 'ristorante':
        setEditingRestaurantItem(booking.rawItem as Ristorante);
        break;
      case 'shopping':
        setEditingShoppingItem(booking.rawItem as Shopping);
        break;
      case 'documento':
        setEditingDocumentItem(booking.rawItem as TravelDocument);
        break;
      case 'tappa':
        setEditingTappaItem(booking.rawItem as Tappa);
        break;
    }
  }, []);

  const handleDuplicateBooking = useCallback((booking: UnifiedBookingItem) => {
    setSelectedBookingForDetail(null);
    if (booking.rawType === 'documento') return;
    try {
      const item: TimelineItem = {
        id: booking.rawItem.id,
        type: booking.rawType as TimelineItem['type'],
        time: booking.time || '',
        title: booking.title,
        location: booking.location || '',
        categoryOrType: booking.category,
        originalData: booking.rawItem
      };
      const prepared = prepareDuplicateItem(item);
      if (prepared.type === 'trasporto') setEditingTransportItem(prepared.data as Trasporto);
      else if (prepared.type === 'alloggio') setEditingAccommodationItem(prepared.data as Alloggio);
      else if (prepared.type === 'attivita') setEditingActivityItem(prepared.data as Attivita);
      else if (prepared.type === 'ristorante') setEditingRestaurantItem(prepared.data as Ristorante);
      else if (prepared.type === 'shopping') setEditingShoppingItem(prepared.data as Shopping);
      else if (prepared.type === 'tappa') setEditingTappaItem(prepared.data as Tappa);
    } catch (e) {
      console.error('Errore duplicazione prenotazione desktop:', e);
    }
  }, []);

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
    await loadBookings();
  };

  const handleDeleteTransport = async () => {
    if (!editingTransportItem) return;
    await storageService.deleteTransport(editingTransportItem.id);
    setEditingTransportItem(null);
    await loadBookings();
  };

  const handleSaveAccommodation = async (data: Omit<Alloggio, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const alloggioToSave: Alloggio = {
      ...data,
      id: data.id || editingAccommodationItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'acc_' + Date.now()),
      createdAt: editingAccommodationItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveAccommodation(alloggioToSave, Boolean(data.id));
    if (afterSave && !await afterSave()) return;
    setEditingAccommodationItem(null);
    await loadBookings();
  };

  const handleDeleteAccommodation = async () => {
    if (!editingAccommodationItem) return;
    await storageService.deleteAccommodation(editingAccommodationItem.id);
    setEditingAccommodationItem(null);
    await loadBookings();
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
    await loadBookings();
  };

  const handleDeleteActivity = async () => {
    if (!editingActivityItem) return;
    await storageService.deleteActivity(editingActivityItem.id);
    setEditingActivityItem(null);
    await loadBookings();
  };

  const handleSaveRestaurant = async (data: Omit<Ristorante, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const ristoranteToSave: Ristorante = {
      ...data,
      id: data.id || editingRestaurantItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'rist_' + Date.now()),
      createdAt: editingRestaurantItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveRistorante(ristoranteToSave);
    if (afterSave && !await afterSave()) return;
    setEditingRestaurantItem(null);
    await loadBookings();
  };

  const handleDeleteRestaurant = async () => {
    if (!editingRestaurantItem) return;
    await storageService.deleteRistorante(editingRestaurantItem.id);
    setEditingRestaurantItem(null);
    await loadBookings();
  };

  const handleSaveShopping = async (data: Omit<Shopping, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    const shoppingToSave: Shopping = {
      ...data,
      id: data.id || editingShoppingItem?.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'shop_' + Date.now()),
      createdAt: editingShoppingItem?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    await storageService.saveShopping(shoppingToSave, Boolean(editingShoppingItem));
    if (afterSave && !await afterSave()) return;
    setEditingShoppingItem(null);
    await loadBookings();
  };

  const handleDeleteShopping = async () => {
    if (!editingShoppingItem) return;
    await storageService.deleteShopping(editingShoppingItem.id);
    setEditingShoppingItem(null);
    await loadBookings();
  };

  const handleSaveDocument = async (updated: TravelDocument) => {
    if (!editingDocumentItem) throw new Error('Documento non disponibile.');
    await storageService.updateDocumentFromDraft(editingDocumentItem, updated);
    setEditingDocumentItem(null);
    await loadBookings();
  };

  const handleSaveTappa = async (data: Omit<Tappa, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: () => Promise<boolean>) => {
    if (!editingTappaItem) return;
    await storageService.saveTappa({
      ...editingTappaItem,
      ...data,
      id: editingTappaItem.id,
      createdAt: editingTappaItem.createdAt,
      updatedAt: Date.now()
    });
    if (afterSave && !await afterSave()) return;
    setEditingTappaItem(null);
    await loadBookings();
  };

  const handleDeleteTappa = async () => {
    if (!editingTappaItem) return;
    await storageService.deleteTappa(editingTappaItem.id);
    setEditingTappaItem(null);
    await loadBookings();
  };

  const loadBookings = useCallback(async (isInitial = false) => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;

    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    slowTimerRef.current = setTimeout(() => {
      setIsSlowLoading(true);
    }, 6000);

    try {
      if (isInitial && bookingsRef.current.length === 0) {
        setLoading(true);
      }
      const [data, allTappe] = await Promise.all([
        getAllUnifiedBookings(),
        storageService.getTappe().catch(() => [] as Tappa[])
      ]);
      setBookings(data);
      setTappe(allTappe);
      setLoadError(null);
    } catch (err: any) {
      console.error('Errore caricamento prenotazioni:', err);
      setLoadError(err?.message || 'Si è verificato un errore durante il caricamento delle prenotazioni.');
    } finally {
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
      setIsSlowLoading(false);
      setLoading(false);
      isFetchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    loadBookings(true);
    return () => {
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [loadBookings]);

  // Ascolta mutazioni dati e sincronizzazione cloud con debounce per evitare chiamate ripetute
  useEffect(() => {
    const handleRefresh = () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        loadBookings(false);
      }, 250);
    };
    window.addEventListener('roadbook_data_mutated', handleRefresh);
    window.addEventListener('roadbook_cloud_synced', handleRefresh);
    window.addEventListener('storage', handleRefresh);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      window.removeEventListener('roadbook_data_mutated', handleRefresh);
      window.removeEventListener('roadbook_cloud_synced', handleRefresh);
      window.removeEventListener('storage', handleRefresh);
    };
  }, [loadBookings]);

  // Calcolo statistiche riepilogo
  const stats = useMemo(() => {
    const total = bookings.length;
    let withVoucher = 0;
    let totalCost = 0;
    let paidCost = 0;

    bookings.forEach(b => {
      if (b.hasAttachments) withVoucher++;
      if (b.cancellation) {
        totalCost += b.cancelledNetCost ?? 0;
        paidCost += b.cancelledNetCost ?? 0;
      } else if (b.cost && b.cost > 0) {
        totalCost += b.cost;
        if (b.isPaid) paidCost += b.cost;
        else if (b.paidAmount && b.paidAmount > 0) paidCost += b.paidAmount;
      }
    });

    return {
      total,
      withVoucher,
      withoutVoucher: total - withVoucher,
      totalCost,
      paidCost,
      toPayCost: Math.max(0, totalCost - paidCost)
    };
  }, [bookings]);

  // Filtraggio deterministico
  const filteredBookings = useMemo(() => {
    const todayStr = new Date().toISOString().split('T')[0];
    const q = searchQuery.toLowerCase().trim();

    return bookings.filter(b => {
      // 1. Categoria
      if (selectedCategory !== 'tutte' && b.category !== selectedCategory) {
        return false;
      }

      // 2. Solo con allegati
      if (attachmentFilterOnly && !b.hasAttachments) {
        return false;
      }

      // 3. Filtro temporale
      if (timeFilter !== 'tutte') {
        const isoDate = normalizeDateToISO(b.date);
        if (timeFilter === 'future' && isoDate && isoDate < todayStr) {
          return false;
        }
        if (timeFilter === 'passate' && isoDate && isoDate >= todayStr) {
          return false;
        }
      }

      // 4. Ricerca testuale
      if (q) {
        const fullSearch = `${b.title} ${b.subtitle || ''} ${b.location || ''} ${b.bookingCode || ''} ${b.carrierOrProvider || ''} ${b.notes || ''}`.toLowerCase();
        if (!fullSearch.includes(q)) return false;
      }

      return true;
    });
  }, [bookings, selectedCategory, attachmentFilterOnly, timeFilter, searchQuery]);

  // Raggruppamento cronologico per Data
  const groupedBookings = useMemo(() => {
    const groups: { [dateKey: string]: UnifiedBookingItem[] } = {};

    filteredBookings.forEach(b => {
      const key = b.date || 'Da programmare / Senza data';
      if (!groups[key]) groups[key] = [];
      groups[key].push(b);
    });

    return Object.entries(groups).map(([date, items]) => ({
      date,
      items
    }));
  }, [filteredBookings]);

  const filteredTappe = useMemo(() => {
    const query = tappaSearchQuery.trim().toLowerCase();
    return [...tappe]
      .filter((tappa) => !query || `${tappa.titolo} ${tappa.sottocategoria || ''} ${tappa.indirizzo || ''} ${tappa.data || tappa.date || ''}`.toLowerCase().includes(query))
      .sort((first, second) => {
        const firstDate = first.data || first.date || '9999-12-31';
        const secondDate = second.data || second.date || '9999-12-31';
        return firstDate.localeCompare(secondDate)
          || (first.orario || first.time || '99:99').localeCompare(second.orario || second.time || '99:99')
          || (first.order || 0) - (second.order || 0);
      });
  }, [tappe, tappaSearchQuery]);

  const groupedTappe = useMemo(() => {
    const groups = new Map<string, Tappa[]>();
    filteredTappe.forEach((tappa) => {
      const date = tappa.data || tappa.date || 'Senza data';
      groups.set(date, [...(groups.get(date) || []), tappa]);
    });
    return Array.from(groups, ([date, items]) => ({ date, items }));
  }, [filteredTappe]);

  const bookedTappaIds = useMemo(() => new Set(bookings.filter((booking) => booking.rawType === 'tappa').map((booking) => booking.id)), [bookings]);

  const handleOpenAddWithCategory = (cat: BookingCategory) => {
    setAddModalInitialCategory(cat);
    setIsAddModalOpen(true);
  };

  return (
    <div className="flex flex-col h-full animate-fade-in pb-12 space-y-6">
      
      {/* ─── HEADER CENTRO PRENOTAZIONI ─────────────────────────────────── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md p-6 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="Hounigo" className="h-4 w-auto object-contain" />
            <span className="text-[11px] font-extrabold uppercase tracking-widest text-[#FF6B5F]">
              Hounigo Desktop • Hub Prenotazioni
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black text-[#172033] dark:text-white tracking-tight">
            Gestione Prenotazioni &amp; Voucher
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-medium mt-1">
            Visualizza, organizza e allega documenti per voli, hotel, tour, noleggi e ristoranti.
          </p>
        </div>

        {/* Azioni Principali */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => {
              if (onOpenSmartInsert) onOpenSmartInsert();
              else setIsSmartInsertOpen(true);
            }}
            className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-xs font-bold shadow-md shadow-indigo-600/20 hover:opacity-95 active:scale-95 transition-all cursor-pointer"
          >
            <span>✨</span>
            <span>Inserimento Smart AI</span>
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={() => handleOpenAddWithCategory('volo')}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[#FF6B5F] hover:bg-[#ff5547] text-white text-xs font-bold shadow-md shadow-[#FF6B5F]/20 active:scale-95 transition-all cursor-pointer"
            >
              <span>+</span>
              <span>Aggiungi Manualmente</span>
            </button>
          )}
        </div>
      </div>

      {/* ─── PANORAMICA STATISTICHE DESKTOP ─────────────────────────────── */}
      <div className="inline-flex w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-1 shadow-sm dark:border-slate-800 dark:bg-slate-900" role="tablist" aria-label="Archivio viaggio">
        <button type="button" role="tab" aria-selected={workspaceSection === 'prenotazioni'} onClick={() => setWorkspaceSection('prenotazioni')} className={`min-h-11 flex-1 rounded-xl px-3 text-xs font-extrabold transition-colors ${workspaceSection === 'prenotazioni' ? 'bg-[#172033] text-white dark:bg-white dark:text-[#172033]' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Prenotazioni e voucher</button>
        <button type="button" role="tab" aria-selected={workspaceSection === 'tappe'} onClick={() => setWorkspaceSection('tappe')} className={`min-h-11 flex-1 rounded-xl px-3 text-xs font-extrabold transition-colors ${workspaceSection === 'tappe' ? 'bg-[#172033] text-white dark:bg-white dark:text-[#172033]' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'}`}>Tappe dell'itinerario ({tappe.length})</button>
      </div>

      {workspaceSection === 'prenotazioni' ? <>
      <div className="space-y-3.5">
        {/* Card Spese e Budget Stile Editoriale HOUNIGO Desktop */}
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 border border-slate-200/80 dark:border-slate-800 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-50/60 dark:bg-indigo-950/20 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none" />
          
          <div className="relative flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-5">
            {/* Blocco 1: Spesa Totale */}
            <div className="min-w-0 flex-1 space-y-1">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#FF6B5F]" />
                Riepilogo Economico Prenotazioni &amp; Voucher
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl sm:text-4xl font-black font-mono tracking-tight text-[#172033] dark:text-white">
                  € {stats.totalCost.toFixed(2)}
                </span>
                <span className="text-xs font-bold text-slate-400">
                  totale impegnato
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                Include voli, hotel, traghetti, noleggi auto, ristoranti ed escursioni con costo registrato.
              </p>
            </div>

            {/* Blocco 2: Già Saldato e Da Saldare affiancati */}
            <div className="flex items-center gap-3 shrink-0 flex-wrap sm:flex-nowrap">
              <div className="bg-emerald-50/70 dark:bg-emerald-950/40 rounded-2xl p-3.5 border border-emerald-100/70 dark:border-emerald-800/40 min-w-[130px]">
                <div className="text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider mb-0.5 flex items-center gap-1">
                  <span>✓</span> Già Saldato
                </div>
                <div className="text-lg font-black text-emerald-800 dark:text-emerald-200 font-mono">
                  € {stats.paidCost.toFixed(2)}
                </div>
              </div>

              <div className="bg-amber-50/70 dark:bg-amber-950/40 rounded-2xl p-3.5 border border-amber-100/70 dark:border-amber-800/40 min-w-[130px]">
                <div className="text-[10px] font-extrabold text-amber-700 dark:text-amber-300 uppercase tracking-wider mb-0.5 flex items-center gap-1">
                  <span>⏳</span> Da Saldare
                </div>
                <div className="text-lg font-black text-amber-800 dark:text-amber-200 font-mono">
                  € {stats.toPayCost.toFixed(2)}
                </div>
              </div>
            </div>
          </div>

          {/* Progress bar di avanzamento pagamenti */}
          {stats.totalCost > 0 && (
            <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center gap-3">
              <div className="flex-1 h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden flex">
                <div
                  className="h-full bg-emerald-500 transition-all duration-500"
                  style={{ width: `${Math.min(100, (stats.paidCost / stats.totalCost) * 100)}%` }}
                  title={`Saldato: ${((stats.paidCost / stats.totalCost) * 100).toFixed(0)}%`}
                />
                <div
                  className="h-full bg-amber-400 transition-all duration-500"
                  style={{ width: `${Math.min(100, (stats.toPayCost / stats.totalCost) * 100)}%` }}
                  title={`Da saldare: ${((stats.toPayCost / stats.totalCost) * 100).toFixed(0)}%`}
                />
              </div>
              <span className="text-[11px] font-extrabold font-mono text-emerald-700 dark:text-emerald-300 shrink-0">
                {((stats.paidCost / stats.totalCost) * 100).toFixed(0)}% saldato
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ─── BARRA DI RICERCA, FILTRI & QUICK ADD BAR ───────────────────── */}
      <div className="space-y-3 bg-white/90 dark:bg-slate-900/90 p-4.5 rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-sm">
        <div className="flex flex-col md:flex-row items-center gap-3">
          {/* Input di Ricerca Testuale */}
          <div className="relative flex-1 w-full">
            <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">
              🔍
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Cerca per codice PNR, hotel, volo, città o fornitore..."
              className="w-full pl-9 pr-4 py-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#FF6B5F]/40"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold"
              >
                ✕
              </button>
            )}
          </div>

          {/* Filtri Temporali e Documenti */}
          <div className="flex items-center gap-2 w-full md:w-auto flex-wrap md:flex-nowrap overflow-x-auto no-scrollbar">
            <select
              value={timeFilter}
              onChange={e => setTimeFilter(e.target.value as any)}
              className="px-3 py-2 rounded-2xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none cursor-pointer"
            >
              <option value="tutte">Tutte le date</option>
              <option value="future">Solo in arrivo / future</option>
              <option value="passate">Solo già passate</option>
            </select>

            <button
              type="button"
              onClick={() => setAttachmentFilterOnly(prev => !prev)}
              className={`px-3 py-2 rounded-2xl text-xs font-bold border transition-colors whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
                attachmentFilterOnly
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              <span>📎</span>
              <span>Solo con allegato</span>
            </button>
          </div>
        </div>

        {/* Pillole Categorie */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar md:flex-wrap xl:flex-nowrap md:overflow-visible xl:overflow-x-auto pt-1">
          <button
            type="button"
            onClick={() => setSelectedCategory('tutte')}
            className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all whitespace-nowrap cursor-pointer border ${
              selectedCategory === 'tutte'
                ? 'bg-[#172033] text-white border-[#172033] dark:bg-white dark:text-[#172033] dark:border-white shadow-2xs'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
            }`}
          >
            Tutte ({bookings.length})
          </button>
          {(Object.keys(BOOKING_CATEGORY_META) as BookingCategory[]).map(catKey => {
            const meta = BOOKING_CATEGORY_META[catKey];
            const count = bookings.filter(b => b.category === catKey).length;
            const isSelected = selectedCategory === catKey;

            return (
              <button
                key={catKey}
                type="button"
                onClick={() => setSelectedCategory(catKey)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold transition-all whitespace-nowrap cursor-pointer border ${
                  isSelected
                    ? `${meta.badgeBg} ${meta.badgeText} ${meta.badgeBorder} shadow-2xs ring-1 ring-current`
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{meta.icon}</span>
                <span>{meta.label}</span>
                <span className="text-[10px] opacity-75 font-normal">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ─── ELENCO PRINCIPALE PRENOTAZIONI RAGGRUPPATO ─────────────────── */}
      {loadError && bookings.length === 0 ? (
        <div className="bg-rose-50/90 dark:bg-rose-950/40 rounded-3xl p-10 text-center border border-rose-200 dark:border-rose-900/50 shadow-sm space-y-3">
          <span className="text-4xl block">⚠️</span>
          <h3 className="text-base font-black text-rose-900 dark:text-rose-200">
            Impossibile caricare le prenotazioni
          </h3>
          <p className="text-xs text-rose-700 dark:text-rose-300 max-w-md mx-auto">
            {loadError}
          </p>
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => loadBookings(true)}
              className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-md cursor-pointer transition-colors"
            >
              🔄 Riprova Caricamento
            </button>
          </div>
        </div>
      ) : loading && bookings.length === 0 ? (
        <div className="py-20 flex flex-col items-center justify-center gap-3">
          <div className="w-8 h-8 border-3 border-[#FF6B5F] border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-bold text-slate-400">
            Caricamento e unificazione prenotazioni in corso...
          </span>
          {isSlowLoading && (
            <div className="mt-2 flex flex-col items-center gap-2 animate-fade-in">
              <span className="text-xs text-amber-600 dark:text-amber-400">
                Il caricamento sta impiegando più tempo del previsto.
              </span>
              <button
                type="button"
                onClick={() => loadBookings(true)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-300 cursor-pointer"
              >
                Forza Ricaricamento
              </button>
            </div>
          )}
        </div>
      ) : filteredBookings.length === 0 ? (
        <div className="bg-white/80 dark:bg-slate-900/80 rounded-3xl p-12 text-center border border-slate-200/80 dark:border-slate-800 shadow-sm space-y-3">
          <span className="text-4xl block">📋</span>
          <h3 className="text-base font-black text-[#172033] dark:text-white">
            Nessuna prenotazione trovata
          </h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            {searchQuery || selectedCategory !== 'tutte' || attachmentFilterOnly
              ? 'Nessun risultato corrisponde ai filtri selezionati. Prova a reimpostarli.'
              : 'Non ci sono ancora prenotazioni caricate nel viaggio. Usa l\'Inserimento Smart o aggiungi la tua prima prenotazione manuale.'}
          </p>
          <div className="pt-2 flex justify-center gap-2">
            {(searchQuery || selectedCategory !== 'tutte' || attachmentFilterOnly) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedCategory('tutte');
                  setAttachmentFilterOnly(false);
                  setTimeFilter('tutte');
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
              >
                Resetta Filtri
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                onClick={() => handleOpenAddWithCategory('volo')}
                className="px-4 py-2 rounded-xl bg-[#FF6B5F] text-white text-xs font-bold shadow-md"
              >
                + Crea Prenotazione
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedBookings.map(({ date, items }) => (
            <div key={date} className="space-y-3">
              {/* Header Giorno / Sezione */}
              <div className="flex items-center gap-3 px-1">
                <span className="text-xs font-black text-[#172033] dark:text-white tracking-wide uppercase">
                  🗓️ {formatDateIT(date)}
                </span>
                <div className="flex-1 h-px bg-slate-200/80 dark:border-slate-800" />
                <span className="text-[11px] font-bold text-slate-400">
                  {items.length} {items.length === 1 ? 'prenotazione' : 'prenotazioni'}
                </span>
              </div>

              {/* Grid Card Desktop / Tablet */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                {items.map(item => {
                  const meta = BOOKING_CATEGORY_META[item.category];

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (canEdit) handleOpenEditBooking(item);
                        else setSelectedBookingForDetail(item);
                      }}
                      className="group bg-white dark:bg-slate-900 rounded-3xl p-4.5 border border-slate-200/90 dark:border-slate-800 shadow-2xs hover:shadow-md hover:border-[#FF6B5F]/40 transition-all cursor-pointer flex flex-col justify-between gap-3 relative overflow-hidden"
                    >
                      {/* Bordo colorato superiore di categoria */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-9 h-9 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-lg shrink-0 border border-slate-200/60 dark:border-slate-700">
                            {meta.icon}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className={`inline-block px-2 py-0.2 rounded-full text-[9px] font-extrabold uppercase tracking-wider border mb-1 ${meta.badgeBg} ${meta.badgeText} ${meta.badgeBorder}`}>
                              {meta.label}
                            </span>
                            <h3 className="font-extrabold text-[#172033] dark:text-white text-xs sm:text-sm leading-snug line-clamp-2 break-words xl:block xl:truncate group-hover:text-[#FF6B5F] transition-colors">
                              {item.title}
                            </h3>
                          </div>
                        </div>

                        <div className="shrink-0 flex items-center gap-1.5">
                          {/* Badge Allegati (visibile chiaramente solo se presente un voucher o documento) */}
                          {item.hasAttachments && (
                            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/40 text-[10px] font-bold" title="Voucher / Documento allegato">
                              📎 {item.attachmentsCount}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Info Località e Orari */}
                      <div className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                        {item.location && (
                          <div className="flex items-center gap-1.5 truncate">
                            <span className="text-slate-400">📍</span>
                            <span className="truncate font-semibold">{item.location}</span>
                          </div>
                        )}
                        {item.time && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-slate-400">⏰</span>
                            <span className="font-bold">{item.time}</span>
                            {item.endTime && <span className="text-slate-400">→ {item.endTime}</span>}
                          </div>
                        )}
                      </div>

                      {/* Codice Prenotazione & Costo Footer */}
                      <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                        {item.bookingCode && item.bookingCode.trim() ? (
                          <span className="font-mono font-bold text-[11px] bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-lg text-slate-700 dark:text-slate-300 truncate max-w-[140px]">
                            {item.bookingCode.trim()}
                          </span>
                        ) : (
                          <span />
                        )}

                        <div className="flex items-center gap-1.5 font-mono">
                          {item.cost && item.cost > 0 ? (
                            <span className="font-black text-[#172033] dark:text-white">
                              € {item.cost.toFixed(2)}
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-slate-500">
                              Incluso
                            </span>
                          )}
                          <span className={`w-2 h-2 rounded-full ${item.cancellation ? 'bg-rose-600' : item.isPaid ? 'bg-emerald-500' : 'bg-amber-500'}`} title={item.cancellation ? 'Annullata' : item.isPaid ? 'Saldato' : 'Da saldare'} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ─── MODALI INTEGRATI ───────────────────────────────────────────── */}
      </> : (
        <section className="space-y-5" aria-label="Tappe dell'itinerario">
          <div className="rounded-3xl border border-slate-200 bg-white/90 p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/90">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-lg font-black text-[#172033] dark:text-white">Tappe dell'itinerario</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Comprende anche soste libere senza biglietto. Non vengono conteggiate come voucher mancanti.</p>
              </div>
              <div className="relative w-full sm:max-w-sm">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">⌕</span>
                <input value={tappaSearchQuery} onChange={(event) => setTappaSearchQuery(event.target.value)} placeholder="Cerca tappa, luogo o data…" className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm outline-none focus:border-[#FF6B5F] dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
              </div>
            </div>
          </div>

          {loading && tappe.length === 0 ? (
            <div className="py-16 text-center text-sm font-semibold text-slate-500">Caricamento tappe…</div>
          ) : filteredTappe.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">Nessuna tappa corrisponde alla ricerca.</div>
          ) : (
            <div className="space-y-6">
              {groupedTappe.map(({ date, items }) => (
                <div key={date} className="space-y-3">
                  <div className="flex items-center gap-3 px-1">
                    <h3 className="text-xs font-black uppercase tracking-wide text-[#172033] dark:text-white">{date === 'Senza data' ? date : formatDateIT(date)}</h3>
                    <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                    <span className="text-[11px] font-bold text-slate-400">{items.length} {items.length === 1 ? 'tappa' : 'tappe'}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {items.map((tappa) => (
                      <div key={tappa.id} className="relative">
                        {bookedTappaIds.has(tappa.id) && <span className="absolute right-3 top-3 z-10 rounded-full bg-emerald-100 px-2 py-1 text-[9px] font-extrabold uppercase text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Prenotazione collegata</span>}
                        <TappaCard
                          tappa={tappa}
                          onEdit={() => { if (canEdit) setEditingTappaItem(tappa); }}
                          onDuplicate={canEdit ? () => handleDuplicateBooking({
                            id: tappa.id,
                            title: tappa.titolo,
                            type: 'tappa',
                            rawType: 'tappa',
                            date: tappa.data || tappa.date || '',
                            status: 'confermato',
                            rawItem: tappa
                          } as any) : undefined}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Modale Creazione Manuale */}
      <UnifiedBookingModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onSaved={loadBookings}
        initialCategory={addModalInitialCategory}
      />

      {/* Modale Dettaglio & Gestione File */}
      <UnifiedBookingDetailModal
        booking={selectedBookingForDetail}
        isOpen={Boolean(selectedBookingForDetail)}
        onClose={() => setSelectedBookingForDetail(null)}
        onUpdated={() => {
          loadBookings();
          setSelectedBookingForDetail(null);
        }}
        onEdit={handleOpenEditBooking}
        onDuplicate={handleDuplicateBooking}
        canEdit={canEdit}
      />

      {/* Inserimento Smart AI */}
      <SmartInsertModal
        isOpen={isSmartInsertOpen}
        onClose={() => setIsSmartInsertOpen(false)}
        onSaved={() => {
          loadBookings();
          setIsSmartInsertOpen(false);
        }}
        mode="manual"
      />

      {/* ─── MODALI MODIFICA ENTITÀ (DESKTOP) ─────────────────────────────── */}
      {/* 1. Modifica Trasporto */}
      <Modal
        isOpen={Boolean(editingTransportItem)}
        onClose={() => setEditingTransportItem(null)}
        title="Modifica Trasporto"
        accentVariant="sky"
      >
        <TrasportoForm
          initialData={editingTransportItem}
          onSave={handleSaveTransport}
          onCancel={() => setEditingTransportItem(null)}
          onDelete={handleDeleteTransport}
        />
      </Modal>

      {/* 2. Modifica Alloggio */}
      <Modal
        isOpen={Boolean(editingAccommodationItem)}
        onClose={() => setEditingAccommodationItem(null)}
        title="Modifica Alloggio"
        accentVariant="purple"
      >
        <AlloggioForm
          initialData={editingAccommodationItem}
          onSave={handleSaveAccommodation}
          onCancel={() => setEditingAccommodationItem(null)}
          onDelete={handleDeleteAccommodation}
        />
      </Modal>

      {/* 3. Modifica Attività */}
      <Modal
        isOpen={Boolean(editingActivityItem)}
        onClose={() => setEditingActivityItem(null)}
        title="Modifica Attività"
        accentVariant="amber"
      >
        <AttivitaForm
          selectedDayId={editingActivityItem?.dayId}
          initialData={editingActivityItem}
          onSave={handleSaveActivity}
          onCancel={() => setEditingActivityItem(null)}
          onDelete={handleDeleteActivity}
        />
      </Modal>

      {/* 4. Modifica Ristorante */}
      <Modal
        isOpen={Boolean(editingRestaurantItem)}
        onClose={() => setEditingRestaurantItem(null)}
        title="Modifica Ristorante"
        accentVariant="emerald"
      >
        <RistoranteForm
          initialData={editingRestaurantItem}
          onSave={handleSaveRestaurant}
          onCancel={() => setEditingRestaurantItem(null)}
          onDelete={handleDeleteRestaurant}
        />
      </Modal>

      {/* 5. Modifica Shopping */}
      <Modal
        isOpen={Boolean(editingShoppingItem)}
        onClose={() => setEditingShoppingItem(null)}
        title="Modifica Shopping"
        accentVariant="rose"
      >
        <ShoppingForm
          initialData={editingShoppingItem}
          onSave={handleSaveShopping}
          onCancel={() => setEditingShoppingItem(null)}
          onDelete={handleDeleteShopping}
        />
      </Modal>

      {/* 6. Modifica Documento / Voucher */}
      <DocumentValidityModal
        isOpen={Boolean(editingDocumentItem)}
        onClose={() => setEditingDocumentItem(null)}
        document={editingDocumentItem}
        onSave={handleSaveDocument}
      />

      <Modal
        isOpen={Boolean(editingTappaItem)}
        onClose={() => setEditingTappaItem(null)}
        title="Modifica Tappa prenotata"
        accentVariant="amber"
      >
        <TappaForm
          initialData={editingTappaItem}
          onSave={handleSaveTappa}
          onCancel={() => setEditingTappaItem(null)}
          onDelete={handleDeleteTappa}
        />
      </Modal>
    </div>
  );
}
