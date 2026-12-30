import { useEffect, useMemo, useState, useRef, useId } from 'react';
import { ChevronDown, Pencil, Trash2, Wallet } from 'lucide-react';
import Modal from '../common/Modal';
import ManagedCardPrice from '../cards/ManagedCardPrice';
import { cancellationPayment, cancelledActivityNet, priceEntityAsActivity } from '../../utils/activityCancellation';
import { normalizeFinancialFieldsToEur, detectCurrencyFromValue } from '../../services/currencyService';
import type { Spesa } from '../../types';
import { getActiveTripId } from '../../storage/indexedDB';
import { legacyQuickExpenseFx } from '../../utils/quickExpenseFx';
import { storageService } from '../../storage/storageService';
import { auth } from '../../firebase';
import { getAuthorizedLocalEditorRole, getSimulatedRole, useAuthIdentity } from '../../utils/useAuthIdentity';
import { MANUAL_EXPENSE_CATEGORIES, manualExpenseCategoryChoice, manualExpenseCategoryFields, type ManualExpenseCategory } from '../../utils/manualExpenseCategory';

type LocalExpense = Spesa;

const eur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const labelByCategory = new Map(MANUAL_EXPENSE_CATEGORIES.map(value => [value.value, value.label]));

function canonicalDay(date: unknown): string {
  if (typeof date !== 'string') return '';
  const match = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(date.trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : date.trim();
}

function describeExpense(expense: LocalExpense) {
  const legacyApproximation = legacyQuickExpenseFx(expense);
  const amount = typeof expense.amount === 'number' && Number.isFinite(expense.amount) && expense.amount >= 0
    ? expense.amount : null;
  let original: string | undefined;
  const originalCurrency = typeof expense.originalCurrency === 'string' ? expense.originalCurrency.toUpperCase() : undefined;
  const originalAmount = Number(expense.originalCost);
  if (originalCurrency && /^[A-Z]{3}$/.test(originalCurrency) && originalCurrency !== 'EUR' &&
      Number.isFinite(originalAmount) && originalAmount > 0) {
    original = new Intl.NumberFormat('it-IT', { style: 'currency', currency: originalCurrency }).format(originalAmount);
  } else if (legacyApproximation) {
    original = new Intl.NumberFormat('it-IT', { style: 'currency', currency: legacyApproximation.originalCurrency }).format(legacyApproximation.originalCost);
  }
  const payment = cancellationPayment(priceEntityAsActivity('spese', expense));
  const cancelledNet = expense.cancellation && (!payment.isCurrencyUnresolved || expense.cancellation.refundStatus === 'nessun_addebito')
    ? cancelledActivityNet(payment, expense.cancellation).net : undefined;
  return {
    ...expense,
    cents: cancelledNet !== undefined ? Math.round(cancelledNet * 100) : !expense.currencyUncertain && amount !== null ? Math.round(amount * 100) : null,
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
  const [editor, setEditor] = useState<{ scope: string; day: string; source: LocalExpense; title: string; amount: string; expenseDate: string;
    originalInput: string; category: ManualExpenseCategory; notes: string; status: Spesa['status'] }>();
  const [error, setError] = useState('');
  const saving = useRef(false);
  const formId = useId();
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const mayEdit = () => eligible && getActiveTripId() === tripId && (simulated
    ? getSimulatedRole() === simulated
    : Boolean(currentUid && auth.currentUser?.uid === currentUid && getAuthorizedLocalEditorRole(tripId, currentUid)));
  const startEdit = (source: LocalExpense) => {
    if (!mayEdit()) return;
    const legacy = legacyQuickExpenseFx(source);
    const amount = source.originalCurrency && source.originalCost !== undefined ? `${source.originalCost} ${source.originalCurrency}`
      : legacy ? `${legacy.originalCost} ${legacy.originalCurrency}` : source.currencyUncertain ? '' : `${source.amount} EUR`;
    setError('');
    setEditor({ scope, day: date, source, title: source.title || '', amount, expenseDate: date, originalInput: amount, category: manualExpenseCategoryChoice(source),
      notes: source.notes ?? '', status: source.status });
  };
  const persistEdit = async () => {
    if (!editor || editor.scope !== scope || editor.day !== date || !mayEdit() || saving.current || editor.source.cancellation || !editor.title.trim()) return;
    saving.current = true;
    setIsSaving(true);
    setError('');
    try {
      let cost = {};
      if (editor.amount.trim() !== editor.originalInput.trim()) {
        const raw = editor.amount.trim();
        const input = detectCurrencyFromValue(raw);
        if (!input.hasValue || input.isAmbiguous || input.amount < 0) throw new Error('Inserisci un importo valido con la valuta, per esempio 12,50 NZD.');
        const metadata = await normalizeFinancialFieldsToEur({ costRaw: raw });
        const converted = metadata.cost;
        if (metadata.currencyUncertain || converted == null || !Number.isFinite(Number(converted))) throw new Error('Cambio non disponibile. La spesa originale è rimasta invariata.');
        cost = { amount: Number(converted), currencyUncertain: false, originalCost: metadata.originalCost,
          originalCurrency: metadata.originalCurrency || 'EUR', exchangeRate: metadata.exchangeRate,
          exchangeRateDate: metadata.exchangeRateDate, exchangeRateSource: metadata.exchangeRateSource,
          conversionType: metadata.conversionType || 'definitiva', convertedAt: metadata.convertedAt };
      }
      if (!mayEdit()) throw new Error('Sessione cambiata. Nessun dato modificato.');
      const category = editor.category === manualExpenseCategoryChoice(editor.source)
        ? {} : { subcategory: undefined, ...manualExpenseCategoryFields(editor.category) };
      await storageService.saveSpesa({
        ...editor.source, ...legacyQuickExpenseFx(editor.source), ...category, ...cost, title: editor.title.trim(), date: editor.expenseDate === editor.day ? editor.source.date : editor.expenseDate,
        notes: editor.notes || undefined, status: editor.status,
      }, { tripId, revision: editor.source.updatedAt });
      setEditor(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile salvare questa spesa.');
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };
  const deleteExpense = async () => {
    if (!editor || editor.scope !== scope || editor.day !== date || !mayEdit() || saving.current) return;
    if (!window.confirm('Eliminare questa spesa manuale? Sarà rimossa dal riepilogo e dal budget.')) return;
    if (!mayEdit()) return;
    saving.current = true;
    setIsDeleting(true);
    setIsSaving(true);
    setError('');
    try {
      await storageService.deleteSpesa(editor.source.id, { tripId, revision: editor.source.updatedAt, createdAt: editor.source.createdAt });
      setEditor(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossibile eliminare questa spesa.');
    } finally {
      saving.current = false;
      setIsDeleting(false);
      setIsSaving(false);
    }
  };
  useEffect(() => {
    if (!eligible) return;
    let disposed = false;
    let reading = false;
    let pending = false;
    let localRevision = 0;
    const mayRead = () => !disposed && getActiveTripId() === tripId && (simulated
      ? getSimulatedRole() === simulated
      : Boolean(currentUid && auth.currentUser?.uid === currentUid && getAuthorizedLocalEditorRole(tripId, currentUid)));
    async function refresh() {
      if (!mayRead()) return;
      pending = true;
      if (reading) return;
      reading = true;
      try {
        while (pending && mayRead()) {
          pending = false;
          const revision = localRevision;
          const rows = await storageService.getSpese();
          if (revision === localRevision && mayRead()) setSnapshot({ scope, rows });
        }
      } finally {
        reading = false;
      }
    }
    const onDataChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ entityType?: string; action?: string; data?: Spesa; source?: string }>).detail;
      if (detail?.entityType && detail.entityType !== 'spese' && detail.entityType !== 'all') return;
      const item = detail?.data;
      if (detail?.entityType === 'spese' && detail.source === 'local' && item?.id && mayRead()
        && (detail.action === 'save' || detail.action === 'delete')) {
        // This event fires only after the local write. Reflect it immediately
        // in a loaded snapshot, without waiting for another read or for sync.
        ++localRevision;
        setSnapshot(previous => {
          if (previous?.scope !== scope) return previous;
          const rows = previous.rows.filter(row => row.id !== item.id);
          if (detail.action === 'save') rows.push(item);
          return { scope, rows };
        });
      }
      // Also reconcile from storage, including on initial load and cloud changes.
      void refresh();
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
  if (!rows.length && !editor) return null;
  const known = rows.filter(row => row.cents !== null);
  const knownCents = known.reduce((sum, row) => sum + (row.cents ?? 0), 0);
  const estimated = known.some(row => row.estimated);
  const hasUnverified = rows.length > known.length;

  return (<>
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
          <li key={row.id} className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 py-2">
            <button type="button" aria-label={`${row.cancellation ? 'Dettaglio spesa' : 'Modifica spesa'} ${row.title || 'Spesa'}`} onClick={() => { const source = snapshot?.rows.find(expense => expense.id === row.id); if (source) startEdit(source); }} className="flex min-w-0 flex-1 items-start gap-2 text-left">
              <div className="min-w-0 flex-1"><p className="break-words font-medium text-slate-900 dark:text-slate-100">{row.title || 'Spesa'}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{row.categoryLabel}{row.cancellation ? ' · Prezzo annullato' : row.status === 'da_saldare' ? ' · Da saldare' : ''}</p></div>
              {!row.cancellation && <Pencil aria-hidden="true" size={13} className="mt-1 shrink-0 text-slate-500 dark:text-slate-400" />}
            </button>
            <div className="flex shrink-0 flex-col items-end gap-1 text-right">
              {row.currencyUncertain && <span className="text-xs">Da verificare</span>}
              <ManagedCardPrice category="spese" entity={row} raw={row.currencyUncertain ? (row.originalCost !== undefined && row.originalCurrency ? `${row.originalCost} ${row.originalCurrency}` : undefined) : row.amount} canEdit={mayEdit()}
                allowToggle />
              {row.original && <p className="text-xs text-slate-500 dark:text-slate-400">{row.original}</p>}
              {row.cancellation && row.cents !== null && <span className="text-xs">{eur.format(row.cents / 100)}</span>}
            </div>
          </li>
        ))}
      </ul>
      {hasUnverified && <p className="px-3 pb-2 text-xs text-slate-500 dark:text-slate-400">Il totale esclude gli importi da verificare.</p>}
    </details>
    {editor && editor.scope === scope && editor.day === date && eligible && (
      <Modal isOpen onClose={() => { if (!saving.current) setEditor(undefined); }} title={editor.source.cancellation ? "Dettaglio spesa" : "Modifica spesa"}
        footer={<div className="flex items-center justify-between gap-2">
          <button type="button" disabled={isSaving} onClick={() => void deleteExpense()} className="flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-semibold text-rose-700 disabled:opacity-50 dark:text-rose-300">
            <Trash2 size={16} aria-hidden="true" />{isDeleting ? 'Elimino…' : 'Elimina spesa'}
          </button>
          {!editor.source.cancellation && <button type="submit" form={formId} disabled={isSaving} className="min-h-11 rounded-xl bg-emerald-700 px-3 text-sm font-semibold text-white disabled:opacity-50">{isSaving && !isDeleting ? 'Salvataggio…' : 'Salva spesa'}</button>}
        </div>}>
        <form id={formId} className="space-y-3 p-4" onSubmit={e => { e.preventDefault(); void persistEdit(); }}>
          <fieldset className="space-y-3" disabled={isSaving || Boolean(editor.source.cancellation)}>
            <label className="block text-sm">Descrizione<input required className="hounigo-card-subtle block min-h-11 w-full rounded-xl px-3 py-2" value={editor.title} onChange={e => setEditor({ ...editor, title: e.target.value })} /></label>
            <label className="block text-sm">Importo e valuta<input className="hounigo-card-subtle block min-h-11 w-full rounded-xl px-3 py-2" placeholder="es. 12,50 NZD" value={editor.amount} onChange={e => setEditor({ ...editor, amount: e.target.value })} /></label>
            <label className="block text-sm">Data<input type="date" required className="hounigo-card-subtle block min-h-11 w-full rounded-xl px-3 py-2" value={editor.expenseDate} onChange={e => setEditor({ ...editor, expenseDate: e.target.value })} /></label>
            <label className="block text-sm">Categoria<select className="hounigo-card-subtle block min-h-11 w-full rounded-xl px-3 py-2" value={editor.category} onChange={e => setEditor({ ...editor, category: e.target.value as ManualExpenseCategory })}>{MANUAL_EXPENSE_CATEGORIES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <label className="block text-sm">Pagamento<select className="hounigo-card-subtle block min-h-11 w-full rounded-xl px-3 py-2" value={editor.status} onChange={e => setEditor({ ...editor, status: e.target.value as Spesa['status'] })}><option value="saldato">Saldato</option><option value="da_saldare">Da saldare</option></select></label>
            <label className="block text-sm">Note<textarea className="hounigo-card-subtle block min-h-11 w-full rounded-xl px-3 py-2" value={editor.notes} onChange={e => setEditor({ ...editor, notes: e.target.value })} /></label>
          </fieldset>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </form>
      </Modal>
    )}
  </>);
}
