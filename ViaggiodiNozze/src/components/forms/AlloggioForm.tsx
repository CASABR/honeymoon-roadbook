import { formatDraftBalance } from '../../utils/budgetDisplay';
import CurrencyAmountInput from '../common/CurrencyAmountInput';
import React, { useState, useEffect, useRef } from 'react';
import { usePresence } from '../../hooks/usePresence';
import { getCoordinatesFromAddress } from '../../utils/mapsHelper';
import { resolvePaymentInfo, parseCostToNumber } from '../../utils/priceHelper';
import { buildEurSavePatch } from '../../services/currencyService';
import DestinationSearchModal from '../modals/DestinationSearchModal';
import type { Alloggio, Coordinate } from '../../types';
import PlaceAutocompleteInput from '../common/PlaceAutocompleteInput';
import type { PlaceSuggestion } from '../../services/photonService';
import TimeZoneInput from '../common/TimeZoneInput';
import TimePickerInput from '../common/TimePickerInput';
import FormActionButtons from './FormActionButtons';
import CardBackSection from './CardBackSection';
import { CalendarDays, Wallet, KeyRound, MessageSquare, Settings2 } from 'lucide-react';
import { useLiveFormSubmission, type LiveAfterSave } from '../../hooks/useLiveFormSubmission';

interface AlloggioFormProps {
  initialData?: Alloggio | null;
  defaultDate?: string;
  defaultTime?: string;
  onSave: (data: Omit<Alloggio, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }, afterSave?: LiveAfterSave) => void | Promise<void>;
  onCancel: () => void;
  onDelete?: () => void;
}

export default function AlloggioForm({ initialData, defaultDate, defaultTime, onSave, onCancel, onDelete }: AlloggioFormProps) {
  const { isLockedByOther, lockedBy } = usePresence(initialData?.id);

  const [sottocategoria, setSottocategoria] = useState<Alloggio['sottocategoria'] | ''>('');
  const [name, setName] = useState('');
  const [coordinate, setCoordinate] = useState<Coordinate | undefined>(() => initialData?.coordinate);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [checkInTime, setCheckInTime] = useState('');
  const [arrivalTime, setArrivalTime] = useState('');
  const [checkOutTime, setCheckOutTime] = useState('');
  const [timeZone, setTimeZone] = useState('');
  const [address, setAddress] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [phone, setPhone] = useState('');
  const [cost, setCost] = useState('');
  const [acconto, setAcconto] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'saldato' | 'da_saldare'>('saldato');
  const [cancellazioneGratuitaEntro, setCancellazioneGratuitaEntro] = useState('');
  const [noteCopilota, setNoteCopilota] = useState('');
  
  const [error, setError] = useState('');
  const [isGeocoding, setIsGeocoding] = useState(false);

  const SOTTOCATEGORIE: Alloggio['sottocategoria'][] = ['Hotel', 'B&B', 'Appartamento', 'Campeggio/Piazzola', 'Altro'];

  const initializedIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const currentId = initialData?.id || '__new__';
    if (initializedIdRef.current === currentId) {
      return;
    }
    initializedIdRef.current = currentId;

    if (initialData) {
      setSottocategoria(initialData.sottocategoria || '');
      setName(initialData.name || '');
      setCheckIn(initialData.checkIn || '');
      setCheckOut(initialData.checkOut || '');
      setCheckInTime(initialData.checkInTime || '');
      setArrivalTime(initialData.arrivalTime || '');
      setCheckOutTime(initialData.checkOutTime || '');
      setTimeZone(initialData.timeZone || '');
      setAddress(initialData.address || '');
      setPinCode(initialData.pinCode || '');
      setPhone(initialData.phone || '');
      setCost(initialData.cost || '');
      setAcconto(initialData.acconto || initialData.depositPaid || '');
      const pInfo = resolvePaymentInfo({
        cost: initialData.cost,
        depositPaid: initialData.depositPaid || initialData.acconto,
        paymentStatus: initialData.paymentStatus,
        status: initialData.status,
        completed: initialData.completed
      });
      setPaymentStatus(pInfo.isPaid ? 'saldato' : 'da_saldare');
      setCancellazioneGratuitaEntro(initialData.cancellazioneGratuitaEntro || '');
      const existingNotes = [initialData.noteCopilota, initialData.notes].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('\n\n');
      setNoteCopilota(existingNotes);
    } else {
      const today = defaultDate ? new Date(`${defaultDate}T12:00:00`) : new Date();
      const yyyy = today.getFullYear();
      const mm = String(today.getMonth() + 1).padStart(2, '0');
      const dd = String(today.getDate()).padStart(2, '0');
      
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tm_yyyy = tomorrow.getFullYear();
      const tm_mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
      const tm_dd = String(tomorrow.getDate()).padStart(2, '0');
      
      setSottocategoria('');
      setName('');
      setCheckIn(`${yyyy}-${mm}-${dd}`);
      setCheckOut(`${tm_yyyy}-${tm_mm}-${tm_dd}`);
      setCheckInTime(defaultTime || '');
      setCheckOutTime('');
      setTimeZone('');
      setAddress('');
      setPinCode('');
      setPhone('');
      setCost('');
      setAcconto('');
      setPaymentStatus('da_saldare');
      setCancellazioneGratuitaEntro('');
      setNoteCopilota('');
    }
  }, [defaultDate, defaultTime, initialData]);

  const calculateSaldo = () => {
    const c = parseCostToNumber(cost);
    const a = parseCostToNumber(acconto);
    return Math.max(0, c - a);
  };

  const handleSelectPlace = (place: PlaceSuggestion) => {
    setName(place.title);
    if (place.address) {
      setAddress(place.address);
    }
    if (place.coordinate) {
      setCoordinate(place.coordinate);
    }
    if (place.rawLocalItem) {
      const raw = place.rawLocalItem;
      const rawNotes = raw.noteCopilota || raw.notes;
      if (rawNotes && !noteCopilota) setNoteCopilota(rawNotes);
      if (raw.sottocategoria && !sottocategoria) setSottocategoria(raw.sottocategoria);
      if (raw.cost && !cost) setCost(raw.cost);
      if (raw.phone && !phone) setPhone(raw.phone);
    }
  };

  const {liveSubmissionRef,isLiveSaving,saveCard}=useLiveFormSubmission(onSave,data=>({title:data.name,date:data.checkIn}),setError);

  const processSave = async () => {
    setIsGeocoding(true);
    let finalCoord = coordinate;

    if (address && address.trim()) {
      try {
        const coord = await getCoordinatesFromAddress(address);
        if (coord) {
          finalCoord = coord;
        } else if (!finalCoord) {
          const fallbackCoord = await getCoordinatesFromAddress(name);
          if (fallbackCoord) finalCoord = fallbackCoord;
        }
      } catch (e) {
        console.error("Geocoding fallito", e);
      }
    } else if (name.trim() && !finalCoord) {
       try {
         const coord = await getCoordinatesFromAddress(name);
         if (coord) finalCoord = coord;
       } catch(e) {}
    }

    setIsGeocoding(false);

    const normalizedMoney = await buildEurSavePatch({
      costRaw: cost.trim() || undefined,
      depositRaw: acconto.trim() || undefined,
      existingItem: initialData
    });
    const { cost: normCost, depositPaid: normDep, acconto: normAcc, ...normMeta } = normalizedMoney;

    await saveCard({
      id: initialData?.id,
      sottocategoria: sottocategoria || undefined,
      name: name.trim(),
      location: address.trim() || name.trim(),
      checkIn,
      checkOut,
      checkInTime: checkInTime.trim() || undefined,
      arrivalTime: arrivalTime.trim() || undefined,
      checkOutTime: checkOutTime.trim() || undefined,
      timeZone: timeZone.trim() || undefined,
      address: address.trim() || name.trim(),
      pinCode: pinCode.trim() || undefined,
      phone: phone.trim() || undefined,
      ...normMeta,
      cost: normCost ?? (cost.trim() || undefined),
        completed: paymentStatus === 'saldato',
        status: (paymentStatus === 'saldato' ? 'completato' : 'prenotato') as any,
      acconto: normAcc ?? (acconto.trim() || undefined),
      depositPaid: normDep ?? (acconto.trim() || undefined),
      paymentStatus,
      cancellazioneGratuitaEntro: cancellazioneGratuitaEntro.trim() || undefined,
      noteCopilota: noteCopilota.trim() || undefined,
      notes: noteCopilota.trim() || undefined,
      copilota: Boolean(noteCopilota.trim()) || initialData?.copilota || undefined,
      coordinate: finalCoord
    } as any);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !checkIn || !checkOut) {
      setError('Nome struttura e date check-in/check-out sono obbligatori.');
      return;
    }
    if (checkOut < checkIn) {
      setError('La data di check-out non può essere precedente al check-in.');
      return;
    }
    setError('');
    processSave();
  };

  const saldo = calculateSaldo();

  return (
    <form onSubmit={handleSubmit} className="card-back-compact space-y-2.5 pb-4" data-testid="accommodation-back-layout">
      {isLockedByOther && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl font-bold flex gap-2 items-center animate-fade-in">
          <span className="text-base animate-pulse">⚠️</span>
          <span>Attenzione: il dispositivo "{lockedBy}" sta modificando questo elemento. Le modifiche potrebbero sovrascriversi.</span>
        </div>
      )}

      {error && (
        <div className="p-3 text-xs rounded-xl bg-rose-50 border border-rose-200 text-rose-700">
          {error}
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
            Cerca o digita nome
          </span>
          <button
            type="button"
            onClick={() => setIsSearchModalOpen(true)}
            className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 flex items-center gap-1 cursor-pointer"
          >
            <span>🔍</span>
            <span>Ricerca Avanzata &amp; Confronto</span>
          </button>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(6.5rem,0.65fr)] items-end gap-2">
        <div className="min-w-0"><PlaceAutocompleteInput
          value={name}
          onChange={setName}
          onSelectPlace={handleSelectPlace}
          biasDate={checkIn}
          label="Nome Struttura"
          placeholder="es. Grand Hotel, Hilton, Airbnb..."
          required
        /></div>
        <div className="min-w-0"><label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">Tipologia
          <select aria-label="Sottocategoria alloggio" value={sottocategoria} onChange={event=>setSottocategoria(event.target.value as typeof sottocategoria)} className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
            <option value="">Non specificata</option>
            {sottocategoria&&!SOTTOCATEGORIE.includes(sottocategoria)&&<option value={sottocategoria}>{sottocategoria}</option>}
            {SOTTOCATEGORIE.map(cat=><option key={cat} value={cat}>{cat}</option>)}
          </select></label></div>
        </div>
      </div>

      <CardBackSection title="Soggiorno" icon={CalendarDays} tone="itinerary" testId="accommodation-stay">
      <div className="grid grid-cols-2 gap-2 [&>div]:min-w-0">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Data Check-in *
          </label>
          <input
            type="date"
            value={checkIn}
            onChange={(e) => setCheckIn(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F]"
            required
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Data Check-out *
          </label>
          <input
            type="date"
            value={checkOut}
            onChange={(e) => setCheckOut(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F]"
            required
          />
        </div>
      </div>

      {/* Griglia Orari: Check-in struttura, Mio arrivo previsto, Check-out struttura */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 [&>div]:min-w-0">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Check-in struttura
          </label>
          <TimePickerInput value={checkInTime} onChange={setCheckInTime} ariaLabel="Check-in struttura" />
          <span className="text-[10px] text-slate-400 mt-0.5 block">Es. dalle 15:00</span>
        </div>
        <div>
          <label className="block text-xs font-bold text-indigo-700 uppercase tracking-wider mb-1.5 flex items-center gap-1">
            <span>🧳</span>
            <span>Arrivo previsto</span>
          </label>
          <TimePickerInput value={arrivalTime} onChange={setArrivalTime} ariaLabel="Arrivo previsto" className="border-indigo-200 bg-indigo-50/60" />
          <span className="text-[10px] text-indigo-600 font-semibold mt-0.5 block">Mio orario (es. 18:30)</span>
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Check-out struttura
          </label>
          <TimePickerInput value={checkOutTime} onChange={setCheckOutTime} ariaLabel="Check-out struttura" />
          <span className="text-[10px] text-slate-400 mt-0.5 block">Es. entro le 10:00</span>
        </div>
      </div>

      <div>
        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
          Indirizzo / Strada Maps
        </label>
        <input
          type="text"
          placeholder="Via Roma 1, Milano"
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setCoordinate(undefined);
          }}
          className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400"
        />
      </div>

      </CardBackSection>

      <CardBackSection title="Quadro economico" icon={Wallet} tone="finance" testId="accommodation-finance">
        
        <div className="grid grid-cols-2 gap-2 [&>div]:min-w-0">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Costo totale e valuta</label>
            <CurrencyAmountInput
              type="text"
              placeholder="es. 480"
              value={cost}
              onValueChange={(value) => setCost(value)}
              className="w-full h-10 px-3 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:border-[#FF6B5F]"
            uncertain={Boolean((initialData as { currencyUncertain?: boolean } | null | undefined)?.currencyUncertain)} currencyLabel="Valuta costo" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">Acconto versato e valuta</label>
            <CurrencyAmountInput
              type="text"
              placeholder="es. 100"
              value={acconto}
              onValueChange={(value) => setAcconto(value)}
              className="w-full h-10 px-3 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:border-[#FF6B5F]"
            uncertain={Boolean((initialData as { currencyUncertain?: boolean } | null | undefined)?.currencyUncertain)} currencyLabel="Valuta acconto" />
          </div>
        </div>

        <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-200">
          <div className="text-xs font-semibold text-slate-600">
            Saldo Rimanente: <span className={`font-bold ${saldo > 0 ? 'text-amber-600' : 'text-emerald-600'}`}>{formatDraftBalance(cost, acconto)}</span>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="saldato-toggle" className="text-xs font-bold text-slate-700 cursor-pointer">Saldato</label>
            <input
              id="saldato-toggle"
              type="checkbox"
              checked={paymentStatus === 'saldato'}
              onChange={(e) => {
            const checked = e.target.checked;
            setPaymentStatus(checked ? 'saldato' : 'da_saldare');
            if (checked && cost) {
                setAcconto(cost);
            } else {
                setAcconto('0');
            }
        }}
              className="w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
            />
          </div>
        </div>
      </CardBackSection>

      <CardBackSection title={sottocategoria==='Appartamento'?'Accesso e host':sottocategoria==='Campeggio/Piazzola'?'Accesso e campeggio':'Accesso e contatti'} icon={KeyRound} collapsible status={pinCode||phone?'Presenti':'Facoltativo'} testId="accommodation-access">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Codice PIN / Accesso
          </label>
          <input
            type="text"
            placeholder="es. 1234 o #5521"
            value={pinCode}
            onChange={(e) => setPinCode(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400"
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
            Telefono Reception
          </label>
          <input
            type="tel"
            placeholder="+39..."
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400"
          />
        </div>
      </div>

      </CardBackSection>
      <CardBackSection title="Informazioni aggiuntive" icon={Settings2} collapsible status={timeZone||cancellazioneGratuitaEntro?'Presenti':'Facoltative'} testId="accommodation-details">
        <TimeZoneInput value={timeZone} onChange={setTimeZone} label="Fuso orario della struttura" />
      <div>
        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
          <span>🛡️</span> Cancellazione Gratuita Entro Il
        </label>
        <input
          type="text"
          placeholder="es. 11 Dicembre 2026 oppure data ISO"
          value={cancellazioneGratuitaEntro}
          onChange={(e) => setCancellazioneGratuitaEntro(e.target.value)}
          className="w-full h-11 px-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400"
        />
      </div>

      </CardBackSection>
      <CardBackSection title="Note Copilota" icon={MessageSquare} tone="notes" collapsible status={noteCopilota.trim()?'Presenti':'Facoltative'} testId="accommodation-notes">
      <div>
        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
          <span>🧭</span> Note per il Copilota (Istruzioni, Accesso, Parcheggio)
        </label>
        <textarea
          rows={3}
          placeholder="es. Colazione inclusa, codice keybox, parcheggio nel cortile sul retro..."
          value={noteCopilota}
          onChange={(e) => setNoteCopilota(e.target.value)}
          className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:bg-slate-100 focus:border-[#FF6B5F] placeholder:text-slate-400 resize-none"
        />
      </div>

      </CardBackSection>

      <FormActionButtons
        isEditing={Boolean(initialData)}
          liveShare={initialData?.id ? { cardType: 'alloggio', cardId: String(initialData.id), title: initialData.name, date: initialData.checkIn } : undefined}
        isSubmitting={isGeocoding || isLiveSaving}
        liveSubmissionRef={liveSubmissionRef}
        submitLabel={initialData ? 'Aggiorna' : 'Crea Alloggio'}
        submittingLabel="Salvataggio..."
        itemName={name.trim() || initialData?.name || 'questo alloggio'}
        onCancel={onCancel}
        onDelete={onDelete}
      />

      {/* Modale Ricerca Struttura / Alloggio */}
      <DestinationSearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        entityType="alloggio"
        initialQuery={name || address}
        currentValues={{
          name: name,
          address: address,
          coordinate: coordinate
        }}
        onApply={(applied) => {
          if (applied.name) setName(applied.name);
          if (applied.address) setAddress(applied.address);
          if (applied.coordinate) setCoordinate(applied.coordinate);
        }}
      />
    </form>
  );
}
