import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Wallet } from 'lucide-react';
import type { Spesa } from '../../types';
import { getActiveTripId } from '../../storage/indexedDB';
import { storageService } from '../../storage/storageService';
import { auth } from '../../firebase';
import { getAuthorizedLocalEditorRole, getSimulatedRole, useAuthIdentity } from '../../utils/useAuthIdentity';
import { MANUAL_EXPENSE_CATEGORIES, manualExpenseCategoryChoice } from '../../utils/manualExpenseCategory';

type LocalExpense = Spesa & {
  currencyUncertain?: boolean;
  conversionType?: 'definitiva' | 'stimata';
  originalCost?: number | string;
  originalCurrency?: string;
};

const eur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const labelByCategory = new Map(MANUAL_EXPENSE_CATEGORIES.map(value => [value.value, value.label]));

function canonicalDay(date: unknown): string {
  if (typeof date !== 'string') return '';
  const match = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(date.trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : date.trim();
}

function describeExpense(expense: LocalExpense) {
  // The legacy quick form stored the exact foreign amount in notes but only
  // an approximate EUR amount. Recognize its format without parsing unrelated notes.
  const legacyApproximation = typeof expense.id === 'string' && expense.id.startsWith('spesa_quick_')
    ? /^(\d+(?:[.,]\d+)?)\s+(NZD|AUD|PHP)$/.exec(typeof expense.notes === 'string' ? expense.notes.trim() : '') : null;
  const amount = typeof expense.amount === 'number' && Number.isFinite(expense.amount) && expense.amount >= 0
    ? expense.amount : null;
  let original: string | undefined;
  const originalCurrency = typeof expense.originalCurrency === 'string' ? expense.originalCurrency.toUpperCase() : undefined;
  const originalAmount = Number(expense.originalCost);
  if (originalCurrency && /^[A-Z]{3}$/.test(originalCurrency) && originalCurrency !== 'EUR' &&
      Number.isFinite(originalAmount) && originalAmount > 0) {
    original = new Intl.NumberFormat('it-IT', { style: 'currency', currency: originalCurrency }).format(originalAmount);
  } else if (legacyApproximation) {
    original = `${legacyApproximation[1]} ${legacyApproximation[2]}`;
  }
  return {
    ...expense,
    cents: !expense.currencyUncertain && amount !== null ? Math.round(amount * 100) : null,
    estimated: expense.conversionType === 'stimata' || Boolean(legacyApproximation),
    original,
    categoryLabel: labelByCategory.get(manualExpenseCategoryChoice(expense)) || 'Extra',
  };
}

export default function DayExpenses({ date, tripId }: { date: string; tripId: string }) {
  // The parent mounts this component only for editors; keep the snapshot
  // keyed to the active trip so stale reads cannot appear on another trip.
  const { currentUid, cloudRole } = useAuthIdentity();
  const simulated = import.meta.env.DEV ? getSimulatedRole() : null;
  const eligible = simulated ? simulated === 'owner' || simulated === 'copilota'
    : Boolean(currentUid && getAuthorizedLocalEditorRole(tripId, currentUid));
  const scope = JSON.stringify([tripId, currentUid, simulated]);
  const [snapshot, setSnapshot] = useState<{ scope: string; rows: Spesa[] } | null>(null);
  useEffect(() => {
    if (!eligible) return;
    let disposed = false;
    let version = 0;
    const mayRead = () => getActiveTripId() === tripId && (simulated
      ? getSimulatedRole() === simulated
      : Boolean(currentUid && auth.currentUser?.uid === currentUid && getAuthorizedLocalEditorRole(tripId, currentUid)));
    async function refresh() {
      const currentVersion = ++version;
      if (!mayRead()) return;
      const rows = await storageService.getSpese();
      if (!disposed && currentVersion === version && mayRead()) {
        setSnapshot({ scope, rows });
      }
    }
    const onDataChanged = (event: Event) => {
      const kind = (event as CustomEvent<{ entityType?: string }>).detail?.entityType;
      if (!kind || kind === 'spese' || kind === 'all') void refresh();
    };
    const onCloudSynced = () => void refresh();
    void refresh();
    window.addEventListener('roadbook_data_mutated', onDataChanged);
    window.addEventListener('roadbook_cloud_synced', onCloudSynced);
    return () => {
      disposed = true;
      window.removeEventListener('roadbook_data_mutated', onDataChanged);
      window.removeEventListener('roadbook_cloud_synced', onCloudSynced);
    };
  }, [cloudRole, currentUid, eligible, scope, simulated, tripId]);

  const rows = useMemo(() => eligible && snapshot?.scope === scope
    ? snapshot.rows.filter(expense => canonicalDay(expense.date || '') === date)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(a.title || '').localeCompare(String(b.title || '')))
      .map(describeExpense)
    : [], [date, eligible, scope, snapshot]);
  if (!rows.length) return null;
  const known = rows.filter(row => row.cents !== null);
  const knownCents = known.reduce((sum, row) => sum + (row.cents ?? 0), 0);
  const estimated = known.some(row => row.estimated);
  const hasUnverified = rows.length > known.length;

  return (
    <details key={date} data-testid="itinerary-day-expenses"
      className="mb-3 rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 [&::-webkit-details-marker]:hidden">
        <Wallet aria-hidden="true" size={16} className="shrink-0 text-emerald-700 dark:text-emerald-300" />
        <span className="min-w-0 flex-1 font-semibold">Spese del giorno</span>
        <span className="shrink-0 tabular-nums text-xs text-slate-500 dark:text-slate-400">{rows.length}</span>
        <span className="shrink-0 font-semibold tabular-nums">{known.length ? `${estimated || hasUnverified ? '≈ ' : ''}${eur.format(knownCents / 100)}` : 'Da verificare'}</span>
        <ChevronDown aria-hidden="true" size={14} className="shrink-0 text-slate-500" />
      </summary>
      <ul className="divide-y divide-slate-100 px-3 pb-1 text-sm dark:divide-slate-800">
        {rows.map(row => (
          <li key={row.id} className="flex min-w-0 items-start justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="break-words font-medium text-slate-900 dark:text-slate-100">{row.title || 'Spesa'}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{row.categoryLabel}{row.status === 'da_saldare' ? ' · Da saldare' : ''}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-semibold tabular-nums">{row.cents === null ? 'Da verificare' : `${row.estimated ? '≈ ' : ''}${eur.format(row.cents / 100)}`}</p>
              {row.original && <p className="text-xs text-slate-500 dark:text-slate-400">{row.original}</p>}
            </div>
          </li>
        ))}
      </ul>
      {hasUnverified && <p className="px-3 pb-2 text-xs text-slate-500 dark:text-slate-400">Il totale esclude gli importi da verificare.</p>}
    </details>
  );
}
