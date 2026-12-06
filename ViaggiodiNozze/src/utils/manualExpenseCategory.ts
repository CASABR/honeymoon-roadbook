import type { CategoriaSpesa } from '../types';

export type ManualExpenseCategory = CategoriaSpesa | 'carburante';

export const MANUAL_EXPENSE_CATEGORIES = [
  { value: 'altro', label: 'Extra' },
  { value: 'carburante', label: 'Carburante' },
  { value: 'trasporti', label: 'Trasporti' },
  { value: 'alloggi', label: 'Alloggi' },
  { value: 'attivita', label: 'Attività' },
  { value: 'ristoranti', label: 'Ristoranti' },
  { value: 'shopping', label: 'Shopping' },
] as const satisfies readonly {value: ManualExpenseCategory; label: string}[];

function normalizeExpenseTitle(title: string): string {
  return title.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().trim().replace(/\s+/gu, ' ');
}

function suggestsFuel(normalized: string): boolean {
  const words = normalized.match(/[a-z0-9]+/g) ?? [];
  // Do not move mixed purchases or non-fuel expenses just because the title
  // mentions a petrol station, a diesel car, or a stock refill.
  if (words.some(word => /^(acqua|adblue|alimentari|assicurazione|autolavaggio|bar|bibite|bigliett[oi]|bottigli[ae]|caffe|cena|colazione|disdett[ae]|multa|noleggio|olio|parcheggio|pedaggio|pranzo|prenotazione|provviste|ricarica|rimbors[oi]|snack|souvenir|taxi|traghetto)$/.test(word))) {
    return false;
  }
  if (/\bspes[ae]\s*(?:[+&]|e\b)|(?:[+&]|\be)\s*spes[ae]\b/.test(normalized)) return false;
  if (words.some(word => /^(benzina|diesel|carburante)$/.test(word))) return true;
  return (words.length === 1 && words[0] === 'rifornimento') ||
    /^rifornimento\s+(?:(?:del|della|di|per)\s+)?(?:auto|camper|moto|veicolo|serbatoio|[0-9]+)\b/.test(normalized);
}

// Match grocery descriptions or the user's shorthand for dated grocery runs.
// Leave ambiguous descriptions, such as "spesa taxi" or "spesa e benzina", alone.
const groceryDescription = /^(?:spesa alimentare|la spesa|spesa (?:al|dal) supermercato|supermercato|generi alimentari|alimentari|provviste|cambusa)$/u;
const datedGrocery = /^spesa(?: alimentare)? (?:(?:per il|del|il) )?(?:0?[1-9]|[12][0-9]|3[01])(?: (?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)|[/-](?:0?[1-9]|1[0-2]))?$/u;

export function resolveManualExpenseCategory(
  title: string,
  explicit?: ManualExpenseCategory | null,
): ManualExpenseCategory {
  if (explicit != null) return explicit;
  const normalized = normalizeExpenseTitle(title);
  if (groceryDescription.test(normalized) || datedGrocery.test(normalized)) return 'shopping';
  return suggestsFuel(normalized) ? 'carburante' : 'altro';
}

export function manualExpenseCategoryFields(value: ManualExpenseCategory): {
  category: CategoriaSpesa;
  subcategory?: 'carburante';
} {
  return value === 'carburante' ? { category: 'trasporti', subcategory: 'carburante' } : { category: value };
}

export function manualExpenseCategoryChoice(record: { category?: unknown; subcategory?: unknown }): ManualExpenseCategory {
  if (record.category === 'trasporti' && record.subcategory === 'carburante') return 'carburante';
  return MANUAL_EXPENSE_CATEGORIES.find(option => option.value !== 'carburante' && option.value === record.category)?.value ?? 'altro';
}
