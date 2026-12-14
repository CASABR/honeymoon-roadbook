import { CalendarDays, MapPin, MessageSquare, Phone, Wallet } from 'lucide-react';
import CurrencyAmountInput from '../common/CurrencyAmountInput';
import React, { useState, useEffect, useRef } from 'react';
import { usePresence } from '../../hooks/usePresence';
import { getCoordinatesFromAddress } from '../../utils/mapsHelper';
import type { Ristorante, Coordinate, TimeStatus } from '../../types';
import { storageService } from '../../storage/storageService';
import PlaceAutocompleteInput from '../common/PlaceAutocompleteInput';
import type { PlaceSuggestion } from '../../services/photonService';
import TimePickerInput from '../common/TimePickerInput';
import { buildEurSavePatch, detectCurrencyFromValue, parseRawNumericAmount } from '../../services/currencyService';
import FormActionButtons from './FormActionButtons';
import CardBackSection from './CardBackSection';
import { useLiveFormSubmission, type LiveAfterSave } from '../../hooks/useLiveFormSubmission';
import { restaurantListedCost, restaurantPaidAmount } from '../../utils/restaurantMoney';

interface RistoranteFormProps {
  initialData?: Ristorante | null;
  defaultDate?: string;
  defaultTime?: string;
  onSave: (data: Omit<Ristorante, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: LiveAfterSave) => void | Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}

export default function RistoranteForm({ initialData, defaultDate, defaultTime, onSave, onCancel, onDelete }: RistoranteFormProps) {
  const { isLockedByOther, lockedBy } = usePresence(initialData?.id);

  const [nome, setNome] = useState('');
  const [sottocategoria, setSottocategoria] = useState<Ristorante['sottocategoria'] | ''>('');
  const [data, setData] = useState('');
  const [orario, setOrario] = useState('');
  const [timeStatus, setTimeStatus] = useState<TimeStatus>(initialData?.timeStatus || 'confermato');
  const [indirizzo, setIndirizzo] = useState('');
  const [telefono, setTelefono] = useState('');
  const [linkPrenotazione, setLinkPrenotazione] = useState('');
  const [budget, setBudget] = useState('');
  const [paidAmount, setPaidAmount] = useState('');
  const [moneyTouched, setMoneyTouched] = useState(false);
  const [totalTouched, setTotalTouched] = useState(false);
  const [actualConfirmed, setActualConfirmed] = useState(false);
  const [noteCopilota, setNoteCopilota] = useState('');
  const [coordinate, setCoordinate] = useState<Coordinate | undefined>(() => initialData?.coordinate);
  
  const [error, setError] = useState('');
  const [conflictWarning, setConflictWarning] = useState('');
  const [isConflictConfirmed, setIsConflictConfirmed] = useState(false);
  const [isGeocoding, setIsGeocoding] = useState(false);

  const SOTTOCATEGORIE: Ristorante['sottocategoria'][] = ['Colazione', 'Pranzo', 'Cena', 'Aperitivo', 'Street Food', 'Altro'];
  const BUDGET_OPTIONS = ['$', '$$', '$$$'];

  const initializedIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const currentId = initialData?.id || '__new__';
    if (initializedIdRef.current === currentId) {
      return;
    }
    initializedIdRef.current = currentId;

    if (initialData) {
      setNome(initialData.nome || '');
      setSottocategoria(initialData.sottocategoria || '');
      setData(initialData.data || (initialData as any).date || '');
      setOrario(initialData.orario || (initialData as any).time || '');
      setTimeStatus(initialData.timeStatus || 'indicativo');
      setIndirizzo(initialData.indirizzo || '');
      setTelefono(initialData.telefono || '');
      setLinkPrenotazione(initialData.linkPrenotazione || '');
      const previousCost = String(restaurantListedCost(initialData) ?? '');
      const previousPaid = restaurantPaidAmount(initialData);
      setBudget(previousCost);
      setPaidAmount(previousPaid !== undefined ? String(previousPaid) : (initialData.paymentStatus === 'saldato' || initialData.status === 'saldato' || initialData.completed) && /\d/.test(previousCost) ? previousCost : '');
      setMoneyTouched(false);
      setTotalTouched(false);
      setActualConfirmed(initialData?.costEstimated === false);
      const existingNotes = [initialData.noteCopilota, initialData.nota, (initialData as any).notes].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('\n\n');
      setNoteCopilota(existingNotes);
      setCoordinate(initialData.coordinate);
    } else {
      setNome('');
      setSottocategoria('');
      setData(defaultDate || new Date().toISOString().split('T')[0]);
      setOrario(defaultTime || '');
      setTimeStatus('indicativo');
      setIndirizzo('');
      setTelefono('');
      setLinkPrenotazione('');
      setBudget('');
      setPaidAmount('');
      setMoneyTouched(false);
      setTotalTouched(false);
      setActualConfirmed(false);
      setNoteCopilota('');
      setCoordinate(undefined);
    }
  }, [defaultDate, defaultTime, initialData]);

  useEffect(() => {
    setIsConflictConfirmed(false);
    setConflictWarning('');
  }, [orario, data]);

  const {liveSubmissionRef,isLiveSaving,saveCard}=useLiveFormSubmission(onSave,data=>({title:data.nome,date:data.date || data.data}),setError);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nome.trim()) {
      setError('Il nome del ristorante è obbligatorio.');
      return;
    }
    if (!data) {
      setError('La data è obbligatoria.');
      return;
    }

    const updateMoney = !initialData || moneyTouched;
    if (updateMoney && paidAmount.trim() && (!/\d/.test(paidAmount) || parseRawNumericAmount(paidAmount) < 0 || detectCurrencyFromValue(paidAmount).isAmbiguous)) {
      setError('Inserisci un importo pagato valido e seleziona la valuta.');
      return;
    }
    if (updateMoney && /\d/.test(budget) && parseRawNumericAmount(budget) < 0) {
      setError('Il costo non può essere negativo.');
      return;
    }

    if (!isConflictConfirmed && orario && data) {
      try {
        const timeline = await storageService.getTimelineForDate(data);
        const conflict = timeline.find(item => item.time === orario && item.id !== initialData?.id);
        if (conflict) {
          setConflictWarning(`⚠️ Attenzione: hai già programmato "${conflict.title}" alle ${orario}.`);
          setIsConflictConfirmed(true);
          return;
        }
      } catch (err) {
        console.error('Errore validazione sovrapposizione:', err);
      }
    }

    setError('');
    setConflictWarning('');
    
    const dayId = `day_${data}`;
    setIsGeocoding(true);
    let finalCoord = coordinate;

    if (indirizzo && indirizzo.trim()) {
      try {
        const coord = await getCoordinatesFromAddress(indirizzo);
        if (coord) {
          finalCoord = coord;
        } else if (!finalCoord) {
          const fallbackCoord = await getCoordinatesFromAddress(nome);
          if (fallbackCoord) finalCoord = fallbackCoord;
        }
      } catch (e) {
        console.error("Geocoding fallito", e);
      }
    } else if (nome.trim() && !finalCoord) {
       try {
         const coord = await getCoordinatesFromAddress(nome);
         if (coord) finalCoord = coord;
       } catch(e) {}
    }

    // A non-financial edit must carry the original values and conversion evidence unchanged.
    const moneyKeys = [
      'costEstimated',
      'budget', 'costo', 'cost', 'depositPaid', 'acconto', 'amountPaid', 'paymentStatus', 'status', 'completed',
      'originalCurrency', 'originalCost', 'originalRemaining', 'exchangeRate', 'exchangeRateDate',
      'exchangeRateSource', 'convertedAt', 'conversionType', 'originalDepositCurrency',
      'originalDepositPaid', 'depositExchangeRate', 'depositExchangeRateDate',
      'depositExchangeRateSource', 'depositConversionType', 'currencyUncertain',
    ] as const;
    const previous = initialData as (Ristorante & Partial<Record<(typeof moneyKeys)[number], unknown>>) | null | undefined;
    let moneyPatch: Partial<Ristorante> = previous && !updateMoney
      ? Object.fromEntries(moneyKeys.filter(key => Object.hasOwn(previous, key)).map(key => [key, previous[key]]))
      : {};
    if (updateMoney) {
      let costRaw = budget.trim();
      const paidRaw = paidAmount.trim();
      let nextStatus: 'da_saldare' | 'saldato' = 'da_saldare';
      const hasNumericTotal = /\d/.test(costRaw);
      if (detectCurrencyFromValue(paidRaw).amount > 0 && (!hasNumericTotal || (replaceUntouchedEstimate && !actualConfirmed))) {
        costRaw = paidRaw;
        nextStatus = 'saldato';
      }
      try {
        const normalizedMoney = await buildEurSavePatch({
          costRaw: costRaw || undefined,
          depositRaw: paidRaw || '0 EUR',
          existingItem: initialData
        });
        const { cost: normCost, depositPaid: normPaid, acconto: _ac, ...normMeta } = normalizedMoney;
        const typedCost = detectCurrencyFromValue(costRaw);
        const typedPaid = detectCurrencyFromValue(paidRaw);
        // Keep historical foreign evidence, but do not leave stale original
        // EUR amounts behind after correcting a EUR bill.
        if (normMeta.originalCurrency === 'EUR' && typedCost.isExplicitEur) normMeta.originalCost = typedCost.amount;
        if (normMeta.originalDepositCurrency === 'EUR' && typedPaid.isExplicitEur) normMeta.originalDepositPaid = typedPaid.amount;
        const finalCost = normCost ?? costRaw;
        const finalPaid = normPaid ?? (paidRaw || '0 EUR');
        if (!normalizedMoney.currencyUncertain && /\d/.test(finalCost)) {
          const total = parseRawNumericAmount(finalCost);
          const paid = parseRawNumericAmount(finalPaid);
          if (paid > total + 0.005) {
            setError('L’importo pagato supera il totale. Aggiorna il costo totale al conto effettivo.');
            setIsGeocoding(false);
            return;
          }
          if (total > 0) nextStatus = paid >= total - 0.005 ? 'saldato' : 'da_saldare';
        }
        moneyPatch = {
          ...normMeta,
          budget: finalCost || undefined,
          costEstimated: finalCost ? !actualConfirmed && typedPaid.amount <= 0 : undefined,
          costo: finalCost || undefined,
          ...(initialData && Object.hasOwn(initialData, 'cost') ? { cost: finalCost || undefined } : {}),
          depositPaid: finalCost || paidRaw ? finalPaid : undefined,
          acconto: finalCost || paidRaw ? finalPaid : undefined,
          amountPaid: finalCost || paidRaw ? finalPaid : undefined,
          paymentStatus: nextStatus,
          status: nextStatus,
          completed: nextStatus === 'saldato',
        };
      } catch {
        setError('Impossibile salvare gli importi. Riprova.');
        setIsGeocoding(false);
        return;
      }
    }
    setIsGeocoding(false);

    await saveCard({
      id: initialData?.id,
      dayId: dayId,
      nome: nome.trim(),
      sottocategoria: sottocategoria || undefined,
      data: data,
      date: data,
      orario: orario || undefined,
      time: orario || undefined,
      timeStatus: orario ? timeStatus : undefined,
      indirizzo: indirizzo.trim() || undefined,
      telefono: telefono.trim() || undefined,
      linkPrenotazione: linkPrenotazione.trim() || undefined,
      ...moneyPatch,
      noteCopilota: noteCopilota.trim() || undefined,
      nota: noteCopilota.trim() || undefined,
      notes: noteCopilota.trim() || undefined,
      copilota: Boolean(noteCopilota.trim()) || initialData?.copilota || undefined,
      attachments: initialData?.attachments,
      mostraNoteInCard: initialData?.mostraNoteInCard,
      _enriched: initialData?._enriched,
      coordinate: finalCoord,
    });
  };

  const handleSelectPlace = (place: PlaceSuggestion) => {
    setNome(place.title);
    if (place.address) {
      setIndirizzo(place.address);
    }
    if (place.coordinate) {
      setCoordinate(place.coordinate);
    }
    if (place.rawLocalItem) {
      const raw = place.rawLocalItem;
      const rawNotes = raw.noteCopilota || raw.nota || raw.notes;
      if (rawNotes && !noteCopilota) setNoteCopilota(rawNotes);
      if (raw.sottocategoria && !sottocategoria) setSottocategoria(raw.sottocategoria);
      if (raw.budget && !budget) { setBudget(raw.budget); setMoneyTouched(true); }
      if (raw.telefono && !telefono) setTelefono(raw.telefono);
      if (raw.orario && !orario) setOrario(raw.orario);
    }
  };

  const replaceUntouchedEstimate = Boolean(initialData && !totalTouched &&
    initialData.costEstimated !== false && initialData.paymentStatus !== 'saldato' && initialData.status !== 'saldato' &&
    !initialData.completed && detectCurrencyFromValue(restaurantPaidAmount(initialData)).amount <= 0);
  const draftPaid = detectCurrencyFromValue(paidAmount);
  const draftTotal = detectCurrencyFromValue(budget);
  const draftHasTotal = /\d/.test(budget);
  const draftCurrencyKnown = !draftPaid.isAmbiguous && (!draftHasTotal || (
    !draftTotal.isAmbiguous && (!draftPaid.currency || !draftTotal.currency || draftPaid.currency === draftTotal.currency)
  ));
  const paymentLabel = (!moneyTouched && Boolean((initialData as {currencyUncertain?: boolean} | null)?.currencyUncertain)) || !draftCurrencyKnown
    ? null
    : draftPaid.amount > 0
      ? (!draftHasTotal || (replaceUntouchedEstimate && !actualConfirmed) || draftPaid.amount >= draftTotal.amount - 0.005 ? 'Saldato' : 'Pagato in parte')
      : draftTotal.amount > 0 ? actualConfirmed ? 'Da saldare' : 'Costo previsto' : null;

  const isStreetFood = sottocategoria === 'Street Food';
  const locationField = (
      <div>
        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
          Indirizzo / Posizione Maps
        </label>
        <input
          type="text"
          placeholder="Via Roma 1, Milano"
          value={indirizzo}
          onChange={(e) => {
            setIndirizzo(e.target.value);
            setCoordinate(undefined);
          }}
          className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#172033] transition-colors placeholder:text-slate-400"
        />
      </div>
  );
  const costDetails = (
    <>
        <div>
          <label htmlFor="restaurant-total-amount" className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">Costo totale / previsto (facoltativo)</label>
          <CurrencyAmountInput id="restaurant-total-amount" value={!BUDGET_OPTIONS.includes(budget) ? budget : ''} onValueChange={value => { setBudget(value); setMoneyTouched(true); setTotalTouched(true); }} placeholder="es. 40,00" className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white" currencyLabel="Valuta costo ristorante" uncertain={Boolean((initialData as {currencyUncertain?:boolean}|null|undefined)?.currencyUncertain)} />
        </div>
        {/\d/.test(budget) && (
          <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={actualConfirmed} className="h-4 w-4 accent-emerald-600"
              onChange={event => { setActualConfirmed(event.target.checked); setMoneyTouched(true); }} />
            Conferma importo effettivo
          </label>
        )}
        {!/\d/.test(budget) && !paidAmount && <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500 dark:text-slate-400">Fascia indicativa:</span>
          {BUDGET_OPTIONS.map(opt => <button key={opt} type="button" onClick={() => { setBudget(budget === opt ? '' : opt); setMoneyTouched(true); setTotalTouched(true); }} className={`min-h-10 rounded-xl border px-3 text-xs font-bold ${budget === opt ? 'bg-[#172033] text-white border-[#172033]' : 'bg-white text-slate-600 border-slate-200 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200'}`}>{opt}</button>)}
        </div>}
    </>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-3 pb-4 card-back-compact" data-testid="ristorante-back-layout">
      {isLockedByOther && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl font-bold flex gap-2 items-center animate-fade-in">
          <span className="text-base animate-pulse">⚠️</span>
          <span>Attenzione: il dispositivo "{lockedBy}" sta già modificando questo elemento. Le tue modifiche potrebbero sovrascriversi.</span>
        </div>
      )}

      {error && (
        <div className="p-3 text-xs rounded-xl bg-rose-50 border border-rose-200 text-rose-700">
          {error}
        </div>
      )}
      
      {conflictWarning && (
        <div className="p-3 text-xs rounded-xl bg-amber-50 border border-amber-200 text-amber-800">
          {conflictWarning}
          <div className="mt-1 font-semibold">Clicca di nuovo Salva per confermare.</div>
        </div>
      )}

      <CardBackSection title={isStreetFood ? "Sosta Street Food" : "Prenotazione"} icon={CalendarDays} tone="itinerary" testId="restaurant-booking-section">
      <PlaceAutocompleteInput
        value={nome}
        onChange={setNome}
        onSelectPlace={handleSelectPlace}
        biasDate={data}
        label="Nome Locale / Ristorante"
        placeholder="es. Da Mario, Pizzeria, Cafè..."
        required
      />

      <div>
        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
          Sottocategoria
        </label>
        <div className="flex flex-wrap gap-2">
          {SOTTOCATEGORIE.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSottocategoria(cat === sottocategoria ? '' : cat)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors border ${
                cat === sottocategoria
                  ? 'bg-[#172033] text-white border-[#172033]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {isStreetFood && <div data-testid="restaurant-location-section">{locationField}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            {isStreetFood ? "Giorno *" : "Data Prenotazione *"}
          </label>
          <input
            type="date"
            aria-label={isStreetFood ? "Giorno Street Food" : "Data prenotazione ristorante"}
            value={data}
            onChange={(e) => setData(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#172033] transition-colors"
            required
          />
        </div>
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
              {isStreetFood ? "Orario" : "Ora Prenotazione"}
            </label>
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800 text-[10px] font-bold">
              <button
                type="button"
                onClick={() => setTimeStatus('confermato')}
                className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                  timeStatus === 'confermato'
                    ? 'bg-white dark:bg-slate-900 text-[#E11D48] dark:text-[#FF6B5F] shadow-xs font-extrabold'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                ✓ Confermato
              </button>
              <button
                type="button"
                onClick={() => setTimeStatus('indicativo')}
                className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                  timeStatus === 'indicativo'
                    ? 'bg-white dark:bg-slate-900 text-amber-600 dark:text-amber-400 shadow-xs'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                ~ Indicativo
              </button>
            </div>
          </div>
          <TimePickerInput value={orario} onChange={setOrario} ariaLabel={isStreetFood ? "Orario Street Food" : "Ora prenotazione ristorante"} />
        </div>
      </div>
      </CardBackSection>
      {!isStreetFood && (
        <CardBackSection title="Indirizzo" icon={MapPin} tone="itinerary" testId="restaurant-location-section">
          {locationField}
        </CardBackSection>
      )}
      <CardBackSection title="Spesa" icon={Wallet} tone="finance" testId="restaurant-economic-section">
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor="restaurant-paid-amount" className="text-xs font-bold text-slate-700 dark:text-slate-200">Quanto hai pagato</label>
            {paymentLabel && <span data-testid="restaurant-back-payment" className={`text-[11px] font-semibold ${paymentLabel === 'Saldato' ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-300'}`}>{paymentLabel}</span>}
          </div>
          <CurrencyAmountInput id="restaurant-paid-amount" value={paidAmount} onValueChange={value => {
            setPaidAmount(value); setMoneyTouched(true);
          }} placeholder="es. 35,50" className="w-full h-10 px-3 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white" currencyLabel="Valuta importo pagato" uncertain={Boolean((initialData as {currencyUncertain?:boolean}|null|undefined)?.currencyUncertain)} />
          {paymentLabel && paymentLabel !== 'Saldato' && draftTotal.amount > 0 && !draftTotal.isAmbiguous && (
            <button type="button" className="min-h-11 text-xs font-bold text-emerald-700 dark:text-emerald-300"
              title="Usa il totale indicato come importo pagato; il dato viene registrato quando salvi"
              onClick={() => { setPaidAmount(budget); setActualConfirmed(true); setMoneyTouched(true); }}>
              Segna saldato
            </button>
          )}
        </div>
        <CardBackSection title="Costo previsto" icon={Wallet} tone="finance" collapsible
          status={budget.trim() && budget !== paidAmount ? 'Presente' : undefined}
          testId="restaurant-cost-details">
          {costDetails}
        </CardBackSection>
      </CardBackSection>
      <CardBackSection title={isStreetFood ? "Contatti e prenotazione" : "Contatti e menu"} icon={Phone} collapsible status={telefono.trim() || linkPrenotazione.trim() ? "Presenti" : undefined} testId="restaurant-contacts-section">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Telefono
          </label>
          <input
            type="tel"
            placeholder="+39 123 456..."
            value={telefono}
            onChange={(e) => setTelefono(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#172033] transition-colors placeholder:text-slate-400"
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            {isStreetFood ? "Link menu o prenotazione (facoltativo)" : "Link Menu / Web"}
          </label>
          <input
            type="url"
            placeholder="https://..."
            value={linkPrenotazione}
            onChange={(e) => setLinkPrenotazione(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#172033] transition-colors placeholder:text-slate-400"
          />
        </div>
      </div>
      </CardBackSection>
      <CardBackSection title="Note Copilota" icon={MessageSquare} tone="notes" collapsible status={noteCopilota.trim() ? "Presenti" : undefined} testId="restaurant-notes-section">
        <textarea aria-label="Note Copilota"
          rows={3}
          placeholder="es. Da assaggiare assolutamente, prenotazione a nome nostro, orario limite tavolo..."
          value={noteCopilota}
          onChange={(e) => setNoteCopilota(e.target.value)}
          className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#172033] placeholder:text-slate-400 resize-none transition-colors"
        />
      </CardBackSection>

      <FormActionButtons
        isEditing={Boolean(initialData)}
          liveShare={initialData?.id ? { cardType: 'ristorante', cardId: String(initialData.id), title: initialData.nome, date: initialData.date || initialData.data || initialData.dayId?.replace(/^day_/, '') } : undefined}
        isSubmitting={isGeocoding || isLiveSaving}
        liveSubmissionRef={liveSubmissionRef}
        submitLabel={initialData ? 'Aggiorna' : 'Salva Ristorante'}
        submittingLabel="Salvataggio..."
        itemName={nome.trim() || initialData?.nome || 'questo ristorante'}
        onCancel={onCancel}
        onDelete={onDelete}
      />
    </form>
  );
}
