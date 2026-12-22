import { useState } from 'react';
import type { ActivityCancellation, Attivita } from '../../types';
import { storageService } from '../../storage/storageService';
import { cancellationPayment, canQuickCancelActivity, parseRefundCents } from '../../utils/activityCancellation';
import { formatEuroExact } from '../../utils/priceHelper';
import Modal from '../common/Modal';

const fieldClass = 'block w-full mt-1 min-h-11 px-3 rounded-xl hounigo-card-subtle text-sm';
const buttonClass = 'min-h-11 px-3 rounded-xl font-semibold text-sm';
const formatCents = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

export default function ActivityCancellationDialog({ activity, onClose, onSaved, saveCancellation, genericPrice = false }: {
  activity: Attivita;
  onClose: () => void;
  onSaved: (item: Attivita) => void;
  saveCancellation?: (value: ActivityCancellation | null) => Promise<Attivita>;
  genericPrice?: boolean;
}) {
  const [opened] = useState(activity);
  const previous = opened.cancellation;
  const [reason, setReason] = useState<ActivityCancellation['reason']>(previous?.reason ?? 'organizzatore');
  const [status, setStatus] = useState<ActivityCancellation['refundStatus']>(previous?.refundStatus ?? 'in_attesa');
  const [refund, setRefund] = useState(previous?.refundEurCents ? formatCents(previous.refundEurCents) : '');
  const [paidBeforeRefund, setPaidBeforeRefund] = useState(previous?.paidEurCents ? formatCents(previous.paidEurCents) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState(false);
  const payment = cancellationPayment(activity);
  const canUseEuroPayment = !payment.isCurrencyUnresolved && !payment.isEstimatedConversion;
  const recordedPaidCents = canUseEuroPayment ? Math.round(payment.paidNum * 100) : 0;
  const needsPaidAmount = canUseEuroPayment && !recordedPaidCents && !payment.isFree && !payment.isPackageIncluded;
  const fullRefundCents = recordedPaidCents || parseRefundCents(paidBeforeRefund);
  const chooseRefundStatus = (next: ActivityCancellation['refundStatus']) => {
    setStatus(next);
    if (next === 'ricevuto' && !refund && fullRefundCents > 0) setRefund(formatCents(fullRefundCents));
  };
  const chooseReason = (next: ActivityCancellation['reason']) => {
    setReason(next);
    if (next === 'organizzatore' && status === 'nessun_addebito') setStatus('in_attesa');
    else if (!previous && status !== 'ricevuto') setStatus(next === 'organizzatore' ? 'in_attesa' : 'non_previsto');
  };

  const save = async (value: ActivityCancellation | null) => {
    if (saving) return;
    if (previous?.refundStatus === 'ricevuto' && value?.refundStatus !== 'ricevuto' && value) {
      setError('Per togliere l’accredito registrato, ripristina prima l’attività con conferma.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      onSaved(await (saveCancellation ? saveCancellation(value) : storageService.setActivityCancellation(opened, value)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Non sono riuscito a salvare.');
    } finally { setSaving(false); }
  };

  return <Modal isOpen title={genericPrice ? "Annullamento prezzo" : "Annullamento attività"} accentVariant="rose" dismissOnBackdrop={!saving}
    onClose={() => { if (!saving) onClose(); }}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={saving} className={buttonClass} onClick={onClose}>Chiudi</button>
      {restoring
        ? <button type="button" disabled={saving} className={buttonClass+' bg-slate-900 text-white'} onClick={() => void save(null)}>Conferma ripristino</button>
        : <button type="button" disabled={saving} className={buttonClass+' bg-slate-900 text-white'}
          onClick={() => void save({ reason, refundStatus: status, ...(status === 'ricevuto' ? {
            refundEurCents: parseRefundCents(refund),
            ...(needsPaidAmount ? { paidEurCents: parseRefundCents(paidBeforeRefund) } : {}),
          } : {}) })}>
          {previous ? 'Salva rimborso' : 'Segna come annullata'}
        </button>}
    </div>}>
      <div className="space-y-3 text-sm text-slate-700 dark:text-slate-200">
        <p className="font-semibold">{activity.title}</p>
        {restoring ? <p>{previous?.refundStatus === 'ricevuto'
          ? (genericPrice ? 'Il prezzo torna attivo e il rimborso registrato viene rimosso dal budget.' : 'L’attività torna in programma e il rimborso registrato viene rimosso dal budget.')
          : (genericPrice ? 'Il prezzo torna attivo e viene ricalcolato il saldo originale.' : 'L’attività torna in programma e viene ricalcolato il saldo originale.')}</p> : <>
          <p>La card e i biglietti restano. HouniGo non annulla la prenotazione e non richiede il rimborso al fornitore.</p>
          <label className="block font-semibold">Chi ha annullato?
            <select aria-label="Chi ha annullato?" className={fieldClass} value={reason} onChange={e => chooseReason(e.target.value as ActivityCancellation['reason'])}>
              <option value="organizzatore">L’organizzatore / cause esterne</option>
              <option value="viaggiatore">Noi</option>
            </select>
          </label>
          <label className="block font-semibold">Rimborso
            <select aria-label="Rimborso" className={fieldClass} value={status} onChange={e => chooseRefundStatus(e.target.value as ActivityCancellation['refundStatus'])}>
              <option value="in_attesa">In attesa</option>
              <option value="non_previsto">Non previsto</option>
              <option value="ricevuto">Ricevuto</option>
              {reason === 'viaggiatore' && (!genericPrice || canQuickCancelActivity({ ...activity, cancellation: null })) && <option value="nessun_addebito">Non fatta, nessun addebito</option>}
            </select>
          </label>
          {status === 'nessun_addebito' && <p className="text-xs">
            Spesa effettiva: 0 €. Il prezzo originale resta nella scheda. Se avete pagato, scegliete lo stato del rimborso.
          </p>}
          {status === 'ricevuto' && <>
            {needsPaidAmount && <label className="block font-semibold">Quanto avevi pagato (€)
              <input className={fieldClass} type="text" inputMode="decimal" value={paidBeforeRefund} onChange={e => setPaidBeforeRefund(e.target.value)} placeholder="Importo dell’addebito" />
            </label>}
            <label className="block font-semibold">Totale accreditato (€)
              <input aria-label="Totale accreditato (€)" className={fieldClass} type="text" inputMode="decimal" value={refund} onChange={e => setRefund(e.target.value)} placeholder="Es. 25,50" />
              <span className="block mt-1 text-xs font-normal">
                {!canUseEuroPayment ? 'Verifica prima l’addebito in EUR.' : recordedPaidCents
                  ? `Pagato: ${formatEuroExact(recordedPaidCents / 100)}. Correggi l’importo se il rimborso è parziale.`
                  : 'Inserisci solo quello che ti è stato accreditato.'}
              </span>
            </label>
            {needsPaidAmount && fullRefundCents > 0 && <button type="button" disabled={saving}
              className={buttonClass+' underline'} onClick={() => setRefund(formatCents(fullRefundCents))}>Usa il totale pagato</button>}
          </>}
          {previous && <button type="button" disabled={saving} className={buttonClass+' underline'} onClick={() => { setError(''); setRestoring(true); }}>{genericPrice ? 'Ripristina prezzo' : 'Ripristina attività'}</button>}
        </>}
        {error && <p role="alert" className="text-rose-700 dark:text-rose-300">{error}</p>}
      </div>
    </Modal>;
}
