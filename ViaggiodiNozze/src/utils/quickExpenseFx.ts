// Same fixed rates the quick-entry form used before saving FX metadata.
// A recorded estimate is not revalued silently when a newer quote is available.
export const QUICK_EXPENSE_RATES = { EUR: 1, NZD: 1.74, AUD: 1.62, PHP: 61.5 } as const;
export type QuickExpenseCurrency = keyof typeof QUICK_EXPENSE_RATES;

export function quickExpenseFx(amount: number, currency: QuickExpenseCurrency) {
  if (currency === 'EUR') return undefined;
  return {
    originalCurrency: currency,
    originalCost: amount,
    exchangeRate: QUICK_EXPENSE_RATES[currency],
    exchangeRateSource: 'Cambio indicativo dell’app',
    conversionType: 'stimata' as const,
  };
}

export function legacyQuickExpenseFx(expense: {
  id?: string;
  notes?: string;
  amount?: number;
  originalCurrency?: string;
  conversionType?: string;
  currencyUncertain?: boolean;
}) {
  // Old quick expenses wrote just the currency amount into the notes field.
  // Do not infer this for arbitrary notes or for manually corrected EUR amounts.
  if (!/^spesa_quick_\d+$/.test(expense.id || '') || expense.currencyUncertain ||
    expense.originalCurrency || expense.conversionType || typeof expense.amount !== 'number') return undefined;
  const match = /^(\d+(?:[.,]\d+)?)\s+(NZD|AUD|PHP)$/.exec(typeof expense.notes === 'string' ? expense.notes.trim() : '');
  if (!match) return undefined;
  const original = Number(match[1].replace(',', '.'));
  const currency = match[2] as Exclude<QuickExpenseCurrency, 'EUR'>;
  if (!Number.isFinite(original) || original <= 0 ||
    Number((original / QUICK_EXPENSE_RATES[currency]).toFixed(2)) !== expense.amount) return undefined;
  return quickExpenseFx(original, currency);
}
