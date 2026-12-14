import { detectCurrencyFromValue } from '../services/currencyService';
import { parseCostToNumber } from './priceHelper';
import { restaurantPaidAmount } from './restaurantMoney';

type PriceRecord = Parameters<typeof restaurantPaidAmount>[0] & {
  costEstimated?: boolean;
  status?: string;
  paymentStatus?: string;
  completed?: boolean;
  bookingCode?: string;
  bookingReference?: string;
  bookingId?: string;
  linkedBookingId?: string;
  bookingStatus?: string;
  confirmedPrice?: boolean;
};

interface ActualPriceRow {
  category?: string;
  source?: string;
  cancellation?: unknown;
  isCurrencyUnresolved?: boolean;
  cost: number;
  paidAmount: number;
  paid: boolean;
  rawItem: PriceRecord;
  currencyProjection?: PriceRecord;
  conversionSummary?: string;
}

/**
 * A price estimate is not debt or payment. An explicitly recorded payment
 * remains real money even when the rest of the price is still an estimate.
 * FX estimates for real prices are separate and are not filtered here.
 */
export function budgetActualPrice<T extends ActualPriceRow>(row: T): T | undefined {
  if (row.source === 'standalone' || row.cancellation || row.isCurrencyUnresolved) return row;

  const raw = row.rawItem;
  if (raw.costEstimated !== true) {
    if (raw.costEstimated === false || row.category !== 'ristoranti') return row;
    // The old form's only uncommitted amount was named "Costo previsto".
    // Neither the default da_saldare flag nor a confirmed meal time is a bill.
    const paidEvidence = row.paid || row.paidAmount > 0 || raw.completed === true ||
      raw.status === 'saldato' || raw.paymentStatus === 'saldato' ||
      detectCurrencyFromValue(restaurantPaidAmount(raw)).amount > 0;
    const confirmedObligation = raw.confirmedPrice === true || raw.status === 'prenotato' ||
      /^(confirmed|confermat[oa]|prenotat[oa])$/i.test(typeof raw.bookingStatus === 'string' ? raw.bookingStatus.trim() : '') ||
      [raw.bookingCode, raw.bookingReference, raw.bookingId, raw.linkedBookingId].some(value => typeof value === 'string' ? Boolean(value.trim()) : typeof value === 'number' && Number.isFinite(value) && value > 0);
    return paidEvidence || confirmedObligation || row.cost <= 0 ? row : undefined;
  }

  const paid = parseCostToNumber(restaurantPaidAmount(row.currencyProjection ?? row.rawItem));
  if (paid <= 0) return undefined;
  return { ...row, cost: paid, paidAmount: paid, paid: true, conversionSummary: undefined };
}
