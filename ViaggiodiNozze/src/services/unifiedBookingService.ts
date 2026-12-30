import { cancellationPayment, cancelledActivityNet, priceEntityAsActivity, type PriceCategory } from '../utils/activityCancellation';
import { storageService, notifyDataChanged } from '../storage/storageService';
import type {
  Trasporto,
  Alloggio,
  Attivita,
  ActivityCancellation,
  Ristorante,
  Shopping,
  Tappa,
  TravelDocument,
  TransportAttachment
} from '../types';
import { parseEuro, resolvePaymentInfo, formatCompactEuro } from '../utils/priceHelper';
import { formatHikingDuration, isTrekkingActivity } from '../utils/activityType';
import { budgetActualPrice } from '../utils/budgetActualPrice';

export type BookingCategory = 'volo' | 'treno' | 'metro' | 'alloggio' | 'auto_camper' | 'traghetto' | 'taxi' | 'attivita' | 'ristorante' | 'shopping';

export interface UnifiedBookingItem {
  id: string;
  category: BookingCategory;
  title: string;
  subtitle?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:mm
  endDate?: string; // YYYY-MM-DD (check-out, arrival, dropoff)
  endTime?: string; // HH:mm
  location?: string;
  locationDetails?: string;
  bookingCode?: string;
  cost?: number;
  costFormatted?: string;
  paymentState?: 'unresolved' | 'unknown' | 'free' | 'included' | 'paid' | 'due' | 'advance' | 'estimate' | 'cancelled';
  isPaid?: boolean;
  paidAmount?: number;
  cancellation?: ActivityCancellation;
  cancelledNetCost?: number;
  status?: string;
  notes?: string;
  noteCopilota?: string;
  hasAttachments: boolean;
  attachmentsCount: number;
  attachments?: TransportAttachment[];
  readonlyAttachments?: TransportAttachment[];
  carrierOrProvider?: string;
  rawType: 'trasporto' | 'alloggio' | 'attivita' | 'ristorante' | 'shopping' | 'documento' | 'tappa';
  rawItem: any;
  updatedAt?: number | string;
}

export const BOOKING_CATEGORY_META: Record<BookingCategory, {
  label: string;
  icon: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
}> = {
  volo: {
    label: 'Voli & Aerei',
    icon: '✈️',
    badgeBg: 'bg-sky-50 dark:bg-sky-950/40',
    badgeText: 'text-sky-700 dark:text-sky-300',
    badgeBorder: 'border-sky-200 dark:border-sky-800/40'
  },
  metro: {
    label: 'Metro & Urbana',
    icon: '🚇',
    badgeBg: 'bg-teal-50 dark:bg-teal-950/40',
    badgeText: 'text-teal-700 dark:text-teal-300',
    badgeBorder: 'border-teal-200 dark:border-teal-800/40'
  },
  treno: {
    label: 'Treni',
    icon: '🚆',
    badgeBg: 'bg-blue-50 dark:bg-blue-950/40',
    badgeText: 'text-blue-700 dark:text-blue-300',
    badgeBorder: 'border-blue-200 dark:border-blue-800/40'
  },
  alloggio: {
    label: 'Hotel & Alloggi',
    icon: '🏨',
    badgeBg: 'bg-indigo-50 dark:bg-indigo-950/40',
    badgeText: 'text-indigo-700 dark:text-indigo-300',
    badgeBorder: 'border-indigo-200 dark:border-indigo-800/40'
  },
  auto_camper: {
    label: 'Auto & Camper',
    icon: '🚗',
    badgeBg: 'bg-emerald-50 dark:bg-emerald-950/40',
    badgeText: 'text-emerald-700 dark:text-emerald-300',
    badgeBorder: 'border-emerald-200 dark:border-emerald-800/40'
  },
  traghetto: {
    label: 'Traghetti & Navi',
    icon: '⛴️',
    badgeBg: 'bg-cyan-50 dark:bg-cyan-950/40',
    badgeText: 'text-cyan-700 dark:text-cyan-300',
    badgeBorder: 'border-cyan-200 dark:border-cyan-800/40'
  },
  taxi: {
    label: 'Taxi',
    icon: '🚕',
    badgeBg: 'bg-yellow-50 dark:bg-yellow-950/40',
    badgeText: 'text-yellow-800 dark:text-yellow-300',
    badgeBorder: 'border-yellow-200 dark:border-yellow-800/40'
  },
  attivita: {
    label: 'Tour & Attività',
    icon: '🎟️',
    badgeBg: 'bg-amber-50 dark:bg-amber-950/40',
    badgeText: 'text-amber-700 dark:text-amber-300',
    badgeBorder: 'border-amber-200 dark:border-amber-800/40'
  },
  ristorante: {
    label: 'Ristoranti & Tavoli',
    icon: '🍽️',
    badgeBg: 'bg-rose-50 dark:bg-rose-950/40',
    badgeText: 'text-rose-700 dark:text-rose-300',
    badgeBorder: 'border-rose-200 dark:border-rose-800/40'
  },
  shopping: {
    label: 'Shopping & Acquisti',
    icon: '🛍️',
    badgeBg: 'bg-pink-50 dark:bg-pink-950/40',
    badgeText: 'text-pink-700 dark:text-pink-300',
    badgeBorder: 'border-pink-200 dark:border-pink-800/40'
  }
};

export function getTappaBookingEvidence(tappa: Tappa, documents: TravelDocument[] = []) {
  const linkedIds = new Set([
    tappa.linkedDocumentId,
    ...(tappa.linkedDocumentIds || []),
  ].filter((value): value is string => Boolean(value)));
  const linkedDocuments = documents.filter(document =>
    linkedIds.has(document.id)
    || (document.linkedEntityType === 'tappa' && document.linkedEntityId === tappa.id)
  );
  const attachments = tappa.attachments || [];
  const hasExplicitReference = Boolean(
    tappa.bookingCode?.trim()
    || tappa.qrCode?.trim()
    || tappa.ticketUrl?.trim()
    || tappa.linkedBookingId?.trim()
  );
  return {
    attachments,
    linkedDocuments,
    hasEvidence: attachments.length > 0 || linkedDocuments.length > 0 || hasExplicitReference,
  };
}

/**
 * Legge tutte le collezioni del viaggio e restituisce un elenco unificato di prenotazioni.
 */
export async function getAllUnifiedBookings(): Promise<UnifiedBookingItem[]> {
  const [transports, accommodations, activities, restaurants, shoppingItems, tappe, documents] = await Promise.all([
    storageService.getTransports().catch(() => [] as Trasporto[]),
    storageService.getAccommodations().catch(() => [] as Alloggio[]),
    storageService.getActivities().catch(() => [] as Attivita[]),
    storageService.getRistoranti ? storageService.getRistoranti().catch(() => [] as Ristorante[]) : Promise.resolve([] as Ristorante[]),
    storageService.getShopping ? storageService.getShopping().catch(() => [] as Shopping[]) : Promise.resolve([] as Shopping[]),
    storageService.getTappe().catch(() => [] as Tappa[]),
    storageService.getDocuments().catch(() => [] as TravelDocument[])
  ]);

  const items: UnifiedBookingItem[] = [];

  // 1. TRASPORTI
  transports.forEach((t) => {
    let category: BookingCategory = 'volo';
    if (t.type === 'treno') category = 'treno';
    else if (t.type === 'metro') category = 'metro';
    else if (t.type === 'traghetto') category = 'traghetto';
    else if (t.type === 'auto' || t.type === 'camper') category = 'auto_camper';
    else if (t.type === 'taxi') category = 'taxi';
    else if (t.type === 'transfer') category = 'volo';

    const paymentInfo = resolvePaymentInfo({
      cost: t.cost,
      depositPaid: t.depositPaid || t.acconto || t.amountPaid,
      paymentStatus: t.paymentStatus,
      status: t.status,
      completed: t.completed,
      packageIncluded: t.packageIncluded
    });

    const costNum = paymentInfo.costNum;
    const paidNum = paymentInfo.paidNum;
    const isPaid = paymentInfo.isPaid || (costNum > 0 && paidNum >= costNum);

    const attachments = t.attachments || [];

    items.push({
      id: t.id,
      category,
      title: t.carrier || `${t.departureLocation} → ${t.arrivalLocation}`,
      subtitle: `${t.departureLocation} → ${t.arrivalLocation}`,
      date: t.date,
      time: t.departureTime,
      endDate: t.arrivalDate || t.dropoffDate,
      endTime: t.arrivalTime || t.dropoffTime,
      location: `${t.departureLocation} → ${t.arrivalLocation}`,
      locationDetails: t.departureIata || t.arrivalIata ? `${t.departureIata || ''} → ${t.arrivalIata || ''}` : undefined,
      bookingCode: t.bookingCode,
      cost: costNum,
      costFormatted: paymentInfo.displayText || t.cost,
      isPaid,
      paidAmount: paidNum,
      status: t.status,
      notes: [t.notes, t.posti || t.bagagli ? `Posti: ${t.posti || '-'} • Bagagli: ${t.bagagli || '-'}` : undefined].filter(Boolean).join('\n') || undefined,
      noteCopilota: t.noteCopilota,
      hasAttachments: attachments.length > 0,
      attachmentsCount: attachments.length,
      attachments,
      carrierOrProvider: t.carrier,
      rawType: 'trasporto',
      rawItem: t,
      updatedAt: t.updatedAt
    });
  });

  // 2. ALLOGGI
  accommodations.forEach((a) => {
    const paymentInfo = resolvePaymentInfo({
      cost: a.cost,
      depositPaid: a.depositPaid || a.acconto,
      paymentStatus: a.paymentStatus,
      status: a.status,
      completed: a.completed
    });

    const costNum = paymentInfo.costNum;
    const paidNum = paymentInfo.paidNum;
    const isPaid = paymentInfo.isPaid || (costNum > 0 && paidNum >= costNum);
    const attachments = a.attachments || [];

    items.push({
      id: a.id,
      category: 'alloggio',
      title: a.name,
      subtitle: a.sottocategoria || 'Struttura ricettiva',
      date: a.checkIn,
      time: a.checkInTime ? `In: ${a.checkInTime}` : undefined,
      endDate: a.checkOut,
      endTime: a.checkOutTime ? `Out: ${a.checkOutTime}` : undefined,
      location: a.location || a.address,
      locationDetails: a.address,
      bookingCode: a.bookingCode || a.pinCode,
      cost: costNum,
      costFormatted: paymentInfo.displayText || a.cost,
      isPaid,
      paidAmount: paidNum,
      status: a.status,
      notes: a.notes || (a.phone ? `Tel: ${a.phone}` : undefined),
      noteCopilota: a.noteCopilota,
      hasAttachments: attachments.length > 0,
      attachmentsCount: attachments.length,
      attachments,
      carrierOrProvider: a.name,
      rawType: 'alloggio',
      rawItem: a,
      updatedAt: a.updatedAt
    });
  });

  // 3. ATTIVITÀ
  activities.forEach((act) => {
    const paymentInfo = resolvePaymentInfo({
      cost: act.cost,
      depositPaid: act.acconto,
      paymentStatus: act.paymentStatus,
      status: act.status,
      completed: act.completed
    });

    const cancellation = act.cancellation || undefined;
    const cancelledNetCost = cancellation ? cancelledActivityNet(cancellationPayment(act), cancellation).net : undefined;
    const costNum = paymentInfo.costNum;
    const paidNum = paymentInfo.paidNum;
    const isPaid = paymentInfo.isPaid || (costNum > 0 && paidNum >= costNum);
    const attachments = act.attachments || [];

    items.push({
      id: act.id,
      category: 'attivita',
      title: act.title,
      subtitle: isTrekkingActivity(act)
        ? ['Trekking', act.distanceKm ? `${act.distanceKm} km` : null, formatHikingDuration(act.hikingDurationMinutes) || act.duration].filter(Boolean).join(' · ')
        : (act.sottocategoria || act.category),
      date: act.date,
      time: act.time || act.orarioInizio,
      endDate: act.endDate,
      location: act.location || act.address,
      locationDetails: act.address,
      bookingCode: act.qrCode,
      cost: costNum,
      costFormatted: paymentInfo.displayText || act.cost,
      isPaid,
      paidAmount: paidNum,
      status: cancellation ? 'Annullata' : act.status,
      cancellation,
      cancelledNetCost,
      notes: act.notes,
      noteCopilota: act.noteCopilota,
      hasAttachments: attachments.length > 0,
      attachmentsCount: attachments.length,
      attachments,
      carrierOrProvider: act.platform || act.title,
      rawType: 'attivita',
      rawItem: act,
      updatedAt: act.updatedAt
    });
  });

  // 4. RISTORANTI (solo se hanno orario, data o prenotazione esplicita)
  restaurants.forEach((r) => {
    const costNum = parseEuro(r.budget);
    const attachments = r.attachments || [];

    items.push({
      id: r.id,
      category: 'ristorante',
      title: r.nome,
      subtitle: r.sottocategoria ? `Ristorante (${r.sottocategoria})` : 'Ristorante',
      date: r.data || r.date,
      time: r.orario,
      location: r.indirizzo,
      locationDetails: r.telefono ? `Tel: ${r.telefono}` : undefined,
      cost: costNum,
      costFormatted: r.budget,
      isPaid: r.status === 'saldato',
      status: r.status || 'prenotato',
      notes: r.nota,
      noteCopilota: r.noteCopilota,
      hasAttachments: attachments.length > 0,
      attachmentsCount: attachments.length,
      attachments,
      carrierOrProvider: r.nome,
      rawType: 'ristorante',
      rawItem: r,
      updatedAt: r.updatedAt
    });
  });

  // 5. SHOPPING & ACQUISTI PROGRAMMATI
  shoppingItems.forEach((s: Shopping) => {
    const costNum = parseEuro(s.budget || s.cost);
    const paidNum = parseEuro(s.depositPaid || s.acconto || s.amountPaid);
    const isPaid = s.paymentStatus === 'saldato' || (costNum > 0 && paidNum >= costNum);
    const attachments = s.attachments || [];

    items.push({
      id: s.id,
      category: 'shopping',
      title: s.nome,
      subtitle: s.sottocategoria ? `Acquisto (${s.sottocategoria})` : 'Shopping programmato',
      date: s.data || s.date,
      time: s.orario,
      location: s.indirizzo,
      cost: costNum,
      costFormatted: s.budget || s.cost,
      isPaid,
      paidAmount: paidNum,
      status: s.paymentStatus || 'da_saldare',
      notes: s.nota,
      noteCopilota: s.noteCopilota,
      hasAttachments: attachments.length > 0,
      attachmentsCount: attachments.length,
      attachments,
      carrierOrProvider: s.nome,
      rawType: 'shopping',
      rawItem: s,
      updatedAt: s.updatedAt
    });
  });

  // 6. TAPPE: solo con prenotazione, biglietto, QR o documento esplicitamente collegato.
  // Le normali soste dell'itinerario restano escluse dall'archivio prenotazioni.
  tappe.forEach((tappa) => {
    const evidence = getTappaBookingEvidence(tappa, documents);
    if (!evidence.hasEvidence) return;
    const linkedAttachments = evidence.linkedDocuments.flatMap(document => document.attachments || []);
    const attachments = [...evidence.attachments, ...linkedAttachments]
      .filter((attachment, index, all) => all.findIndex(candidate => candidate.id === attachment.id) === index);
    items.push({
      id: tappa.id,
      category: 'attivita',
      title: tappa.titolo,
      subtitle: tappa.sottocategoria || 'Tappa con prenotazione',
      date: tappa.data || tappa.date,
      time: tappa.orario || tappa.time,
      location: tappa.indirizzo,
      locationDetails: tappa.indirizzo,
      bookingCode: tappa.bookingCode || tappa.qrCode,
      status: 'prenotato',
      notes: tappa.nota,
      noteCopilota: tappa.noteCopilota,
      hasAttachments: attachments.length > 0,
      attachmentsCount: attachments.length,
      attachments: evidence.attachments,
      readonlyAttachments: linkedAttachments,
      carrierOrProvider: tappa.titolo,
      rawType: 'tappa',
      rawItem: tappa,
      updatedAt: tappa.updatedAt
    });
  });

  // Deduplicazione deterministica per ID
  const mapById = new Map<string, UnifiedBookingItem>();
  for (const item of items) {
    if (item.id) {
      const existing = mapById.get(item.id);
      if (!existing || item.rawType !== 'tappa') mapById.set(item.id, item);
    }
  }

  const result = Array.from(mapById.values());
  const priceCategory: Partial<Record<UnifiedBookingItem['rawType'], PriceCategory>> = {
    trasporto: 'trasporti', alloggio: 'alloggi', attivita: 'attivita', ristorante: 'ristoranti', shopping: 'shopping',
  };
  for (const booking of result) {
    const category = priceCategory[booking.rawType];
    const cancellation = booking.rawItem?.cancellation;
    if (!category) {booking.costFormatted='Costo da definire';booking.paymentState='unknown';continue;}
    const canonical = priceEntityAsActivity(category, booking.rawItem);
    const payment = cancellationPayment(canonical);
    booking.cost = payment.costNum;
    booking.paidAmount = payment.paidNum;
    booking.isPaid = payment.isPaid;
    booking.costFormatted = payment.displayText;
    const hasPrice = canonical.cost != null && String(canonical.cost).trim() !== '';
    booking.paymentState = payment.isCurrencyUnresolved?'unresolved':payment.isTotalUnknown?'advance':
      payment.isPackageIncluded?'included':hasPrice&&payment.isFree?'free':payment.costNum>0?(payment.isPaid?'paid':'due'):'unknown';
    const actual=budgetActualPrice({category,rawItem:booking.rawItem,cost:payment.costNum,paidAmount:payment.paidNum,
      paid:payment.isPaid,cancellation,isCurrencyUnresolved:payment.isCurrencyUnresolved});
    if(!actual){
      booking.cost=0;booking.paidAmount=0;booking.isPaid=false;booking.paymentState='estimate';
      booking.costFormatted='Stima'+(canonical.cost?': '+canonical.cost:'');
    }else if(actual.cost!==payment.costNum||actual.paidAmount!==payment.paidNum){
      booking.cost=actual.cost;booking.paidAmount=actual.paidAmount;booking.isPaid=actual.paid;
      booking.paymentState='advance';booking.costFormatted='Acconto '+formatCompactEuro(actual.paidAmount)+' · prezzo da confermare';
    }else if(booking.paymentState==='unknown'){booking.costFormatted='Costo da definire';}
    if(cancellation){
      booking.cancellation=cancellation;
      booking.cancelledNetCost=cancelledActivityNet(payment,cancellation).net;
      booking.status='Annullata';
      booking.paymentState='cancelled';
      booking.costFormatted=payment.isCurrencyUnresolved?'Annullata · valuta da verificare':'Annullata · '+formatCompactEuro(booking.cancelledNetCost);
    }
  }


  // Ordinamento cronologico per data e orario (le date vuote vanno in coda)
  result.sort((a, b) => {
    if (!a.date && !b.date) return (a.title || '').localeCompare(b.title || '');
    if (!a.date) return 1;
    if (!b.date) return -1;
    const dateComp = String(a.date).localeCompare(String(b.date));
    if (dateComp !== 0) return dateComp;
    const timeA = String(a.time || '00:00');
    const timeB = String(b.time || '00:00');
    return timeA.localeCompare(timeB);
  });

  return result;
}

/**
 * Salva gli allegati aggiornati sulla prenotazione corretta (qualsiasi sia l'entità).
 */
export async function updateBookingAttachments(
  booking: UnifiedBookingItem,
  newAttachments: TransportAttachment[]
): Promise<void> {
  const raw = booking.rawItem;
  const now = Date.now();
  const updated = {
    ...raw,
    attachments: newAttachments,
    updatedAt: booking.rawType === 'documento' && typeof raw.updatedAt === 'string'
      ? new Date().toISOString()
      : now
  };

  switch (booking.rawType) {
    case 'trasporto':
      await storageService.saveTransport(updated);
      notifyDataChanged('trasporti', 'save', updated);
      break;
    case 'alloggio':
      await storageService.saveAccommodation(updated);
      notifyDataChanged('alloggi', 'save', updated);
      break;
    case 'attivita':
      await storageService.saveActivity(updated);
      notifyDataChanged('attivita', 'save', updated);
      break;
    case 'ristorante':
      await storageService.saveRistorante(updated);
      notifyDataChanged('ristoranti', 'save', updated);
      break;
    case 'shopping':
      await storageService.saveShopping(updated);
      notifyDataChanged('shopping', 'save', updated);
      break;
    case 'documento':
      await storageService.saveDocument(updated);
      notifyDataChanged('documenti', 'save', updated);
      break;
    case 'tappa':
      await storageService.saveTappa(updated);
      notifyDataChanged('tappe', 'save', updated);
      break;
  }

  window.dispatchEvent(new CustomEvent('roadbook_data_mutated', {
    detail: { entityType: booking.rawType, action: 'save', data: updated }
  }));
}

/**
 * Elimina la prenotazione dalla sua tabella e notifica il cloud.
 */
export async function deleteBookingItem(booking: UnifiedBookingItem): Promise<void> {
  switch (booking.rawType) {
    case 'trasporto':
      await storageService.deleteTransport(booking.id);
      break;
    case 'alloggio':
      await storageService.deleteAccommodation(booking.id);
      break;
    case 'attivita':
      await storageService.deleteActivity(booking.id);
      break;
    case 'ristorante':
      await storageService.deleteRistorante(booking.id);
      break;
    case 'shopping':
      await storageService.deleteShopping(booking.id);
      break;
    case 'documento':
      await storageService.deleteDocument(booking.id);
      break;
    case 'tappa':
      await storageService.deleteTappa(booking.id);
      break;
  }

}
