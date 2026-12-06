import type { Attivita } from '../types';
import { isPhotoSpotActivity } from './activityType';
import { detectCurrencyFromValue } from '../services/currencyService';

type BudgetActivitySource = Pick<Attivita, 'sottocategoria'> & Record<string, unknown>;

// Unlike the general price formatter, this does not turn a blank, an invalid
// string, a negative value, or an unresolved currency into a confirmed zero.
function isExplicitZero(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value === 0;
  if (typeof value !== 'string') return false;
  const match = value.trim().match(/^(?:([a-z]{3}|euro|€|(?:a|au|nz|us)\s*\$|₱)\s*)?0+(?:[.,]0+)?(?:\s*([a-z]{3}|euro|€|(?:a|au|nz|us)\s*\$|₱))?$/iu);
  if (!match || (match[1] && match[2])) return false;
  const currencyMarker = match[1] || match[2];
  return !currencyMarker || !detectCurrencyFromValue(`0 ${currencyMarker}`).isAmbiguous;
}

function isExplicitlyFree(value: unknown): boolean {
  return isExplicitZero(value) || (typeof value === 'string' && /^(gratuito|gratis|free)$/iu.test(value.trim()));
}

function hasEnteredValue(value: unknown): boolean {
  if (value == null || value === false) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function hasFinancialEvidence(item: BudgetActivitySource): boolean {
  if (item.currencyUncertain || item.__budgetCurrencyIssue || item.packageIncluded ||
      item.paymentStatus === 'saldato' || item.paymentStatus === 'da_saldare' ||
      item.status === 'prenotato' || item.status === 'saldato' || item.status === 'da_saldare' ||
      item.paid === true || item.isPaid === true || item.booked === true || item.isBooked === true) return true;

  const amounts = [item.originalCost, item.budget, item.costo, item.amount, item.price,
    item.depositPaid, item.acconto, item.amountPaid, item.originalDepositPaid];
  if (amounts.some(value => hasEnteredValue(value) && !isExplicitlyFree(value))) return true;

  const references = [item.cauzione, item.originalCauzione, item.deposit, item.bookingCode,
    item.bookingReference, item.bookingUrl, item.linkedBookingId, item.qrCode, item.ticketUrl,
    item.platform];
  return references.some(hasEnteredValue);
}

/** Budget presentation only: do not hide unresolved or financially relevant legacy activities. */
export function canHideFreePhotoSpot(source: BudgetActivitySource, projected = source): boolean {
  return isPhotoSpotActivity(source) &&
    isExplicitlyFree(source.cost) &&
    isExplicitlyFree(projected.cost) &&
    !hasFinancialEvidence(source) &&
    !hasFinancialEvidence(projected);
}
