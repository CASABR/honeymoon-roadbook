export type DepositCategory = 'trasporti' | 'alloggi' | 'attivita';
export type DepositState = 'da_verificare' | 'prevista' | 'bloccata' | 'versata' | 'sbloccata' | 'restituita' | 'trattenuta' | 'annullata';
export interface DepositTerms {
  category: DepositCategory;
  bookingId: string;
  title: string;
  rawText: string;
  booking?: Record<string, unknown>;
}
export interface DepositUpdate {
  state: DepositState;
  currency: string;
  amount: number | null;
  retainedAmount: number | null;
  retainedEur: number | null;
  alreadyExpense: boolean;
  retainedDate: string | null;
}
export interface DepositRecord extends DepositTerms, DepositUpdate {
  id: string;
  recordKind: 'deposit_tracker';
  createdAt: number;
  updatedAt: number;
  baseUpdatedAt?: number;
}
export const DEPOSIT_RECORD_PREFIX = '__hounigo_deposit_v1__';
export const DEPOSIT_STATES: Record<DepositState, string> = {
  da_verificare: 'Da verificare',
  prevista: 'Prevista',
  bloccata: 'Bloccata sulla carta',
  versata: 'Versata, da riavere',
  sbloccata: 'Sbloccata',
  restituita: 'Restituita',
  trattenuta: 'Chiusa con trattenuta',
  annullata: 'Non richiesta',
};
export function depositId(category: DepositCategory, bookingId: string): string {
  return `${DEPOSIT_RECORD_PREFIX}${category}:${encodeURIComponent(bookingId)}`;
}
export function normalizeDepositMoney(input: string, currency: string): number | null {
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const clean = input.trim().replace(',', '.');
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(clean)) return null;
  const fraction = new Intl.NumberFormat('it', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  if ((clean.split('.')[1]?.length ?? 0) > fraction) return null;
  const n = Number(clean);
  return Number.isFinite(n) && n > 0 ? n : null;
}
export function formatDepositMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency }).format(amount);
}
/** Only explicitly stated zeros, never guess from unknown or a positive range. */
export function isZeroDeposit(raw: string, original?: unknown): boolean {
  const main = raw.replace(/\s*\(.*/, '').trim();
  if (/^(?:[A-Z]{3}\s*|€\s*)?0(?:[.,]0+)?(?:\s*(?:[A-Z]{3}|€))?$/i.test(main)) return true;
  return !raw.trim() && original === 0;
}
export function isDepositOpen(s?: DepositState): boolean {
  return s === 'bloccata' || s === 'versata';
}
export function isDepositClosed(s?: DepositState): boolean {
  return s === 'sbloccata' || s === 'restituita' || s === 'trattenuta' || s === 'annullata';
}
export function isDepositRecord(record: unknown): record is DepositRecord {
  if (!record || typeof record !== 'object') return false;
  const d = record as DepositRecord;
  if (d.recordKind !== 'deposit_tracker' || typeof d.bookingId !== 'string' || typeof d.title !== 'string' || typeof d.rawText !== 'string'
    || !['trasporti', 'alloggi', 'attivita'].includes(d.category) || typeof d.alreadyExpense !== 'boolean'
    || (d.retainedDate !== null && typeof d.retainedDate !== 'string')
    || typeof d.updatedAt !== 'number' || !Number.isFinite(d.updatedAt)) return false;
  try {
    if (d.id !== depositId(d.category, d.bookingId)) return false;
    validateDepositUpdate(d);
    return true;
  } catch { return false; }
}
export function validateDepositUpdate(update: DepositUpdate): DepositUpdate {
  const { state, currency, amount, retainedAmount, retainedEur, alreadyExpense, retainedDate } = update;
  if (typeof state !== 'string' || !Object.hasOwn(DEPOSIT_STATES, state) || typeof currency !== 'string' || !/^(?:[A-Z]{3})?$/.test(currency)) throw new Error('Stato o valuta non validi.');
  const valid = (n: unknown, code: string): n is number => typeof n === 'number' && normalizeDepositMoney(String(n), code) !== null;
  if ((amount !== null || isDepositOpen(state) || state === 'trattenuta') && !currency) throw new Error('Scegli la valuta originale.');
  if (amount !== null && !valid(amount, currency)) throw new Error('Inserisci un importo positivo nella valuta originale.');
  if ((isDepositOpen(state) || state === 'trattenuta') && !valid(amount, currency)) throw new Error('Serve l’importo della cauzione nella valuta originale.');
  if (state !== 'trattenuta') return { state, currency, amount, retainedAmount: null, retainedEur: null, alreadyExpense: false, retainedDate: null };
  if (!valid(retainedAmount, currency) || amount === null || retainedAmount > amount) throw new Error('La quota trattenuta deve essere positiva e non può superare la cauzione.');
  if (!alreadyExpense && currency !== 'EUR' && retainedEur !== null && !valid(retainedEur, 'EUR')) throw new Error('Addebito in euro non valido.');
  if (retainedDate !== null) {
    const date = new Date(retainedDate + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(retainedDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== retainedDate) throw new Error('Data addebito non valida.');
  }
  return { state, currency, amount, retainedAmount, retainedEur: alreadyExpense ? null : currency === 'EUR' ? retainedAmount : retainedEur, alreadyExpense: alreadyExpense === true, retainedDate };
}
export function sumOpenDepositsByCurrency(records: readonly DepositRecord[]): Array<{ currency: string; total: number }> {
  const sums = new Map<string, { units: number; scale: number }>();
  for (const record of records) {
    if (!isDepositRecord(record) || !isDepositOpen(record.state) || record.amount === null) continue;
    const c = record.currency;
    const decimals = new Intl.NumberFormat('it', { style: 'currency', currency: c }).resolvedOptions().maximumFractionDigits ?? 2;
    const scale = 10 ** decimals;
    const amount = Math.round(record.amount * scale);
    const total = (sums.get(c)?.units ?? 0) + amount;
    if (Number.isSafeInteger(total)) sums.set(c, { units: total, scale });
  }
  return [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([currency, value]) => ({ currency, total: value.units / value.scale }));
}

export function retainedDepositExpense(record: DepositRecord): { eur: number; date?: string } | null {
  if (record.state !== 'trattenuta' || record.alreadyExpense) return null;
  try {
    const clean = validateDepositUpdate(record);
    return clean.retainedEur === null ? null : { eur: clean.retainedEur, date: clean.retainedDate ?? undefined };
  } catch { return null; }
}
