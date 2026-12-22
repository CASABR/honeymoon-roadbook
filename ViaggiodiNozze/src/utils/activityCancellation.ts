import type { ActivityCancellation, Attivita, Alloggio, Trasporto, Ristorante, Shopping, Spesa } from '../types';
import { detectCurrencyFromValue, roundEur } from '../services/currencyService';
import { restaurantRecordedCost, restaurantPaidAmount } from './restaurantMoney';
import { formatCompactEuro, resolvePaymentInfo, type PricePaymentInfo } from './priceHelper';

export type PriceCategory = 'attivita' | 'alloggi' | 'trasporti' | 'ristoranti' | 'shopping' | 'spese';
export type PriceEntity = Attivita | Alloggio | Trasporto | Ristorante | Shopping | Spesa;

export function priceEntityAsActivity(category: PriceCategory, row: PriceEntity): Attivita {
  const item = row as PriceEntity & Record<string, any>;
  const raw = category === 'ristoranti' ? restaurantRecordedCost(item)
    : category === 'shopping' ? item.budget || item.cost || item.costo
    : category === 'spese' ? item.amount : item.cost;
  const depositPaid = category === 'ristoranti' ? restaurantPaidAmount(item)
    : item.depositPaid || item.acconto || item.amountPaid;
  return { ...item, title: item.title || item.name || item.nome || 'Spesa', cost: raw, depositPaid } as unknown as Attivita;
}

/** Edits unrelated to cancellation may not overwrite its original debit or refund evidence. */
export function preserveCancelledPrice<T extends PriceEntity>(category: PriceCategory, previous: T | undefined, next: T): T {
  if (!previous) return next;
  if (!Object.hasOwn(previous, 'cancellation')) return next;
  if (!previous.cancellation) return { ...next, cancellation: null };
  const before = cancellationPayment(priceEntityAsActivity(category, previous));
  const after = cancellationPayment(priceEntityAsActivity(category, next));
  if (before.costNum !== after.costNum || before.paidNum !== after.paidNum || before.isCurrencyUnresolved !== after.isCurrencyUnresolved) {
    throw new Error('Ripristina il prezzo annullato prima di modificare gli importi.');
  }
  const restored = { ...next, cancellation: previous.cancellation } as Record<string, unknown>;
  const original = previous as T & Record<string, unknown>;
  for (const key of ['cost','costo','budget','amount','depositPaid','acconto','amountPaid','paymentStatus','costEstimated',
    'originalCurrency','originalCost','originalDepositPaid','originalDepositCurrency','exchangeRate','exchangeRateDate',
    'exchangeRateSource','depositExchangeRate','depositExchangeRateDate','depositExchangeRateSource','conversionType','depositConversionType','currencyUncertain']) {
    if (Object.hasOwn(original, key)) restored[key] = original[key]; else delete restored[key];
  }
  if (category === 'spese' || category === 'ristoranti') restored.status = original.status;
  return restored as unknown as T;
}

export function cancellationPayment(activity: Attivita) {
  const values = activity as Attivita & Parameters<typeof resolvePaymentInfo>[0];
  const costCurrency = detectCurrencyFromValue(values.cost);
  const uncertain = values.currencyUncertain ||
    Boolean(values.currency && values.currency !== 'EUR' && !values.originalCurrency && !costCurrency.isExplicitEur);
  return resolvePaymentInfo({ ...values, currencyUncertain: uncertain, depositPaid: values.depositPaid || values.acconto || values.amountPaid });
}


/** A quick no-charge cancellation must not erase a possibly recorded debit. */
export function canQuickCancelActivity(activity: Attivita): boolean {
  const values = activity as Attivita & Parameters<typeof resolvePaymentInfo>[0];
  const payment = cancellationPayment(activity);
  return !activity.cancellation && !payment.isCurrencyUnresolved && !payment.isPackageIncluded &&
    !payment.isFree && payment.costNum > 0 && !payment.isPaid && payment.paidNum === 0 &&
    values.paymentStatus !== 'saldato' && [values.depositPaid, values.acconto, values.amountPaid, values.originalDepositPaid]
      .every(value => { const money = detectCurrencyFromValue(value); return !money.hasValue || (!money.isAmbiguous && money.amount === 0); });
}

/** Invert settlement, not booking status. Preserve a genuine partial deposit on reversal. */
export function activityPaymentTogglePatch(activity: Attivita) {
  const payment = cancellationPayment(activity);
  if (activity.cancellation || payment.isFree || payment.isPackageIncluded || payment.isCurrencyUnresolved || payment.costNum <= 0) {
    throw new Error('Prezzo non modificabile da qui. Apri la scheda.');
  }
  const deposit = detectCurrencyFromValue(activity.acconto);
  const partial = !deposit.isForeign && !deposit.isAmbiguous && deposit.amount > 0 && deposit.amount < payment.costNum
    ? deposit.amount : 0;
  const preserved = payment.isPaid ? partial : (payment.paidNum < payment.costNum ? payment.paidNum : 0);
  const acconto = preserved > 0 ? formatCompactEuro(preserved) : '';
  const paid = payment.isPaid ? acconto : formatCompactEuro(payment.costNum);
  return { paymentStatus: payment.isPaid ? 'da_saldare' as const : 'saldato' as const, acconto, depositPaid: paid, amountPaid: paid };
}

export function parseRefundCents(value: string) {
  const clean = value.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(clean)) return 0;
  const cents = Math.round(Number(clean) * 100);
  return Number.isSafeInteger(cents) ? cents : 0;
}

export function validateCancellation(activity: Attivita, cancellation: ActivityCancellation | null) {
  if (!cancellation) return;
  if (!['organizzatore', 'viaggiatore'].includes(cancellation.reason) ||
      !['in_attesa', 'non_previsto', 'ricevuto', 'nessun_addebito'].includes(cancellation.refundStatus)) {
    throw new Error('Scegli chi ha annullato e lo stato del rimborso.');
  }
  if (cancellation.refundStatus === 'nessun_addebito' && cancellation.reason !== 'viaggiatore') {
    throw new Error('L’opzione senza addebito è disponibile per le attività annullate da voi.');
  }
  if (cancellation.refundStatus !== 'ricevuto') return;
  const paid = cancellationPayment(activity);
  if (paid.isCurrencyUnresolved || paid.isEstimatedConversion) {
    throw new Error('Prima verifica l’addebito in EUR nella card.');
  }
  const recordedCents = Math.round(paid.paidNum * 100);
  const manualCents = cancellation.paidEurCents;
  if (manualCents !== undefined && (!Number.isSafeInteger(manualCents) || manualCents <= 0)) {
    throw new Error('Indica quanto avevi pagato in EUR prima di registrare il rimborso.');
  }
  if (recordedCents > 0 && manualCents !== undefined && recordedCents !== manualCents) {
    throw new Error('L’importo pagato nella card è cambiato. Riapri il popup.');
  }
  if (recordedCents <= 0 && (manualCents === undefined || paid.isFree || paid.isPackageIncluded)) {
    throw new Error('Indica quanto avevi pagato in EUR prima di registrare il rimborso.');
  }
  const cents = cancellation.refundEurCents ?? 0;
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > (recordedCents || manualCents || 0)) {
    throw new Error('Inserisci un rimborso maggiore di zero e non superiore all’importo pagato.');
  }
}

/** Budget projection only: a pending refund is not money back. Preserve gross receipts in the activity. */
export function cancelledActivityNet(payment: PricePaymentInfo, cancellation: ActivityCancellation) {
  if (cancellation.refundStatus === 'nessun_addebito') return { net: 0, refund: 0 };
  const verifiedDebit = cancellation.paidEurCents ?? 0;
  const recordedPayment = Math.max(0, payment.paidNum);
  const paid = recordedPayment || (cancellation.refundStatus === 'ricevuto' && !payment.isFree &&
    !payment.isPackageIncluded && !payment.isCurrencyUnresolved && !payment.isEstimatedConversion &&
    Number.isSafeInteger(verifiedDebit) && verifiedDebit > 0 ? verifiedDebit / 100 : 0);
  const cents = cancellation.refundEurCents ?? 0;
  const refund = cancellation.refundStatus === 'ricevuto' && Number.isSafeInteger(cents) && cents > 0
    ? Math.min(roundEur(paid), cents / 100) : 0;
  return { net: roundEur(Math.max(0, paid - refund)), refund };
}

export function refundStatusLabel(cancellation: ActivityCancellation) {
  if (cancellation.refundStatus === 'nessun_addebito') return 'Non fatta, nessun addebito';
  if (cancellation.refundStatus === 'in_attesa') return 'Rimborso in attesa';
  if (cancellation.refundStatus === 'ricevuto') return 'Rimborso ricevuto';
  return 'Nessun rimborso';
}
