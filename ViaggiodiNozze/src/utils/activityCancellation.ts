import type { ActivityCancellation, Attivita } from '../types';
import { detectCurrencyFromValue, roundEur } from '../services/currencyService';
import { resolvePaymentInfo, type PricePaymentInfo } from './priceHelper';

export function cancellationPayment(activity: Attivita) {
  const values = activity as Attivita & Parameters<typeof resolvePaymentInfo>[0];
  const costCurrency = detectCurrencyFromValue(values.cost);
  const uncertain = values.currencyUncertain ||
    Boolean(values.currency && values.currency !== 'EUR' && !values.originalCurrency && !costCurrency.isExplicitEur);
  return resolvePaymentInfo({ ...values, currencyUncertain: uncertain, depositPaid: values.depositPaid || values.acconto || values.amountPaid });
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
