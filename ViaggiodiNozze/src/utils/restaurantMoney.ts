import { detectCurrencyFromValue, getRawMoneyLexeme } from '../services/currencyService';
import { resolvePaymentInfo } from './priceHelper';
import type { Ristorante } from '../types';

type RestaurantAmounts = {
  budget?: string | number | null;
  cost?: string | number | null;
  costo?: string | number | null;
  depositPaid?: string | number | null;
  acconto?: string | number | null;
  amountPaid?: string | number | null;
  originalCurrency?: string;
  originalCost?: string | number;
};

const entered = (amount: string | number | null | undefined): amount is string | number =>
  typeof amount === 'string' ? Boolean(amount.trim()) : typeof amount === 'number' && Number.isFinite(amount);

/** Pick exactly one stored price without creating a separate spend. */
export function restaurantListedCost(row: RestaurantAmounts): string | number | undefined {
  return [row.budget, row.costo, row.cost].find(entered);
}

export function restaurantPaidAmount(row: RestaurantAmounts): string | number | undefined {
  return [row.depositPaid, row.acconto, row.amountPaid].find(entered);
}

/** Historic paid-only records have no separately-entered estimate. */
export function restaurantRecordedCost(row: RestaurantAmounts): string | number | undefined {
  const listed = restaurantListedCost(row);
  const paid = restaurantPaidAmount(row);
  if ((listed === undefined || /^[$]{1,3}$/.test(String(listed))) &&
    paid !== undefined && detectCurrencyFromValue(paid).amount > 0) return paid;
  return listed;
}

/** Do not relabel an unresolved original amount as EUR. */
export function restaurantUnverifiedPriceLabel(row: RestaurantAmounts, raw: string | number | undefined): string | undefined {
  const original = row.originalCost !== undefined && row.originalCurrency && row.originalCurrency !== 'EUR'
    ? `${row.originalCost} ${row.originalCurrency}` : undefined;
  const rawInfo = detectCurrencyFromValue(raw);
  const text = rawInfo.isForeign && !rawInfo.isAmbiguous ? rawInfo.rawText : original ?? rawInfo.rawText;
  return text && getRawMoneyLexeme(text) ? text : undefined;
}

/** A restaurant estimate can be confirmed without claiming the bill was paid.
 * Only unpaid entries qualify; preserve all amount and currency metadata. */
export function restaurantPriceConfirmationPatch(row: Ristorante): Pick<Ristorante, 'costEstimated'> {
  const payment = resolvePaymentInfo({ ...row, cost: restaurantRecordedCost(row), depositPaid: restaurantPaidAmount(row) });
  const amounts = row as Ristorante & { originalDepositPaid?: string | number };
  const paidEvidence = [row.depositPaid, row.acconto, row.amountPaid, amounts.originalDepositPaid].some(value => {
    const money = detectCurrencyFromValue(value);
    return money.hasValue && (money.isAmbiguous || money.amount !== 0);
  });
  if (payment.isPaid || payment.paidNum > 0 || paidEvidence || row.completed ||
      payment.isFree || payment.isPackageIncluded || payment.isCurrencyUnresolved || payment.costNum <= 0) {
    throw new Error('Prezzo non confermabile da qui. Controlla gli importi nel retro.');
  }
  return { costEstimated: row.costEstimated === false };
}
