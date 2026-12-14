import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import Modal from '../common/Modal';
import { SUPPORTED_CURRENCIES } from '../../services/currencyService';
import { DEPOSIT_STATES, formatDepositMoney, isDepositClosed, isDepositOpen, isDepositRecord, normalizeDepositMoney, sumOpenDepositsByCurrency, validateDepositUpdate, type DepositRecord, type DepositState, type DepositTerms, type DepositUpdate } from '../../utils/depositTracker';

export interface TrackedDeposit extends DepositTerms {
  id: string;
  record?: DepositRecord;
}

interface Props {
  rows: TrackedDeposit[];
  canEdit: boolean;
  onSave: (row: TrackedDeposit, update: DepositUpdate) => Promise<void>;
}

const INPUT = 'min-h-11 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm dark:border-slate-600 dark:bg-slate-800';
const CATEGORY_NAME = { trasporti: 'Trasporti', alloggi: 'Alloggi', attivita: 'Attività' };
const FIELD = 'grid min-w-0 gap-1 text-xs font-medium';
const currencyIn = (rawText: string) => {
  const match = rawText.trim().match(/^(?:([A-Z]{3})\s*\d|\d[\d., ]*\s+([A-Z]{3})\b)/);
  const code = match?.[1] || match?.[2];
  return code && SUPPORTED_CURRENCIES.some(c => c === code) ? code : rawText.trim().startsWith('€') ? 'EUR' : '';
};

export default function DepositTracker({ rows, canEdit, onSave }: Props) {
  const [selected, setSelected] = useState<TrackedDeposit>();
  const [state, setState] = useState<DepositState>('da_verificare');
  const [currency, setCurrency] = useState<string>('');
  const [amount, setAmount] = useState('');
  const [retained, setRetained] = useState('');
  const [retainedEuro, setRetainedEuro] = useState('');
  const [date, setDate] = useState('');
  const [alreadyExpense, setAlreadyExpense] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const safeRows = rows.map(row => row.record && !isDepositRecord(row.record) ? { ...row, record: undefined } : row);
  const open = safeRows.filter(row => isDepositOpen(row.record?.state));
  const openAmounts = sumOpenDepositsByCurrency(open.flatMap(row => row.record ? [row.record] : []));
  const history = safeRows.filter(row => isDepositClosed(row.record?.state));
  const planned = safeRows.filter(row => !row.record || row.record.state === 'prevista' || row.record.state === 'da_verificare');
  const edit = (row: TrackedDeposit) => {
    if (!canEdit) return;
    setError('');
    setState(row.record?.state ?? 'da_verificare');
    setCurrency(row.record?.currency || currencyIn(row.rawText));
    setAmount(row.record?.amount?.toString() ?? '');
    setRetained(row.record?.retainedAmount?.toString() ?? '');
    setRetainedEuro(row.record?.retainedEur?.toString() ?? '');
    setAlreadyExpense(row.record?.alreadyExpense === true);
    setDate(row.record?.retainedDate ?? '');
    setSelected(row);
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || saving) return;
    try {
      setError('');
      if (!currency && amount.trim()) throw new Error('Scegli la valuta originale.');
      if (amount.trim() && normalizeDepositMoney(amount, currency) === null) throw new Error('Controlla l’importo della cauzione.');
      if (!alreadyExpense && currency !== 'EUR' && retainedEuro.trim() && normalizeDepositMoney(retainedEuro, 'EUR') === null) throw new Error('Controlla l’addebito in euro.');
      const update = validateDepositUpdate({
        state, currency, amount: normalizeDepositMoney(amount, currency),
        retainedAmount: normalizeDepositMoney(retained, currency), retainedEur: normalizeDepositMoney(retainedEuro, 'EUR'),
        alreadyExpense, retainedDate: date || null,
      });
      setSaving(true);
      await onSave(selected, update);
      setSelected(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Non sono riuscito a salvare.');
    } finally { setSaving(false); }
  };

  const entries = (title: string, items: TrackedDeposit[]) => items.length > 0 && (
    <section className="space-y-0.5">
      <h3 className="px-1 text-xs font-semibold text-slate-600 dark:text-slate-300">{title}</h3>
      <ul>{items.map(row => {
        const d = row.record;
        return (
          <li key={row.id}>
            <button type="button" onClick={() => edit(row)} disabled={!canEdit} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-1 py-1 text-left enabled:hover:bg-slate-50 dark:enabled:hover:bg-slate-700">
              <span className="min-w-0 flex-1 text-sm font-medium leading-tight">
                {row.title}
                <span className="block text-xs text-slate-600 dark:text-slate-300">{d ? DEPOSIT_STATES[d.state] : 'Da verificare'}{d?.state === 'trattenuta' && d.retainedAmount !== null ? ` · ${formatDepositMoney(d.retainedAmount, d.currency)} trattenuti` : ''}{d?.state === 'trattenuta' && !d.alreadyExpense && d.retainedEur === null ? ' · euro da confermare' : ''}</span>
                {!d && row.rawText && <span className="block truncate text-xs text-slate-500">{row.rawText}</span>}
              </span>
              {d?.amount != null && <span className="shrink-0 text-xs tabular-nums">{formatDepositMoney(d.amount, d.currency)}</span>}
              {canEdit && <ChevronRight className="shrink-0" size={16} aria-hidden="true" />}
            </button>
          </li>
        );
      })}</ul>
    </section>
  );

  if (!rows.length) return null;
  return (
    <>
      <details className="group rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-1 text-sm [&::-webkit-details-marker]:hidden">
          <span className="font-bold">Cauzioni <span className="font-normal">· da recuperare</span></span>
          <span className="min-w-0 text-right text-xs text-slate-600 dark:text-slate-300">
            {open.length ? `${open.length} ${open.length === 1 ? 'aperta' : 'aperte'}` : 'Nessuna confermata'}
            {planned.length > 0 && <span className="block">{planned.length} previste o da verificare</span>}
          </span>
          <ChevronRight className="shrink-0 transition-transform group-open:rotate-90" size={16} aria-hidden="true" />
        </summary>
        <div className="space-y-2 border-t border-slate-100 px-2 pb-2 pt-1.5 dark:border-slate-700">
          <p className="px-1 text-xs text-slate-600 dark:text-slate-300">Le cauzioni non entrano nelle spese. Fa eccezione solo la quota trattenuta e confermata.</p>
          {openAmounts.length > 0 && (
            <p className="flex flex-wrap gap-x-2 gap-y-0.5 px-1 text-xs tabular-nums" aria-label="Totali da recuperare per valuta">
              <strong>Da recuperare:</strong>
              {openAmounts.map(({ currency, total }) => (
                <span key={currency}>{new Intl.NumberFormat('it-IT', { style: 'currency', currency, currencyDisplay: 'code' }).format(total)}</span>
              ))}
            </p>
          )}
          {entries('Cauzioni attive', open)}
          {entries('Previste o da verificare', planned)}
          {history.length > 0 && <details><summary className="cursor-pointer rounded px-1 py-2 text-sm font-semibold">Storico ({history.length})</summary>{entries('Chiuse', history)}</details>}
        </div>
      </details>
      <Modal isOpen={Boolean(selected)} onClose={() => { if (!saving) setSelected(undefined); }} title={selected?.title || 'Cauzione'}>
        <form onSubmit={submit} className="space-y-3">
          {selected && <p className="break-words text-xs text-slate-600 dark:text-slate-300">{CATEGORY_NAME[selected.category]}{selected.rawText ? ` · ${selected.rawText}` : ''}</p>}
          <label className={FIELD}>Stato della cauzione
            <select className={INPUT} value={state} onChange={event => setState(event.target.value as DepositState)}>
              {Object.entries(DEPOSIT_STATES).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className={FIELD}>Importo della cauzione<input className={INPUT} inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} placeholder="Es. 50,00" /></label>
            <label className={FIELD}>Valuta
              <select className={INPUT} value={currency} onChange={event => setCurrency(event.target.value)}>
                <option value="">Scegli</option>{SUPPORTED_CURRENCIES.map(code => <option value={code} key={code}>{code}</option>)}
                {currency && !SUPPORTED_CURRENCIES.some(code => code === currency) && <option value={currency}>{currency}</option>}
              </select>
            </label>
          </div>
          {state === 'trattenuta' && (
            <>
              <label className={FIELD}>Quota trattenuta ({currency || 'valuta originale'})<input className={INPUT} inputMode="decimal" value={retained} onChange={event => setRetained(event.target.value)} /></label>
              <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={alreadyExpense} onChange={event => setAlreadyExpense(event.target.checked)} />Ho già registrato questa quota nelle spese</label>
              {!alreadyExpense && currency && currency !== 'EUR' && <label className={FIELD}>Addebito in euro (se noto)<input className={INPUT} inputMode="decimal" value={retainedEuro} onChange={event => setRetainedEuro(event.target.value)} /><span>Finché manca, la quota non entra nel totale EUR.</span></label>}
              {!alreadyExpense && <label className={FIELD}>Data addebito (facoltativa)<input className={INPUT} type="date" value={date} onChange={event => setDate(event.target.value)} /></label>}
              <p className="text-xs text-slate-600 dark:text-slate-300">Usa questo stato solo quando la cauzione è chiusa, anche se una parte è stata restituita.</p>
            </>
          )}
          {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
          <button type="submit" disabled={saving} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 font-semibold text-white disabled:opacity-50">{saving ? 'Salvataggio…' : 'Salva cauzione'}</button>
        </form>
      </Modal>
    </>
  );
}
