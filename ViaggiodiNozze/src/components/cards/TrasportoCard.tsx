import CardAtmosphere from './CardAtmosphere';
import GoogleMapsIcon from '../icons/GoogleMapsIcon';
import { createPortal } from 'react-dom';
import React, { useState } from 'react';
import { Handshake, Check, Clock, Armchair, Plane, TrainFront, Ship, Bus, Car, Luggage, Ticket, TicketCheck, Link2, Copy, CalendarClock, ChevronDown, DoorOpen, FileText } from 'lucide-react';
import type { Trasporto, TipoTrasporto, TransportSegmentContext } from '../../types';
import TrasportoTicketsModal from '../modals/TrasportoTicketsModal';
import UniversalCopilotaModal from '../modals/UniversalCopilotaModal';
import TrasportoBagagliModal from '../modals/TrasportoBagagliModal';
import { storageService, notifyDataChanged } from '../../storage/storageService';
import { getTransportMapTargets } from '../../utils/mapsHelper';
import { resolvePaymentInfo } from '../../utils/priceHelper';
import ManagedCardPrice from './ManagedCardPrice';
import { formatDateIT } from '../../utils/tripDates';
import { useDeviceRole } from '../../utils/useDeviceRole';
import CardHeaderTimeBadge from './CardHeaderTimeBadge';
import { confirmCardTime } from '../../utils/cardTimeConfirmation';
import { findFlightContinuation, type FlightContinuation } from '../../utils/flightContinuation';
import { formatFlightDuration, getFlightCardTiming } from '../../utils/flightCardTiming';
import { hasScheduledDepartureElapsed, scheduledDepartureEpoch } from '../../utils/transportDepartureStatus';
import { attachmentAvailability } from '../../utils/fileAttachment';

export interface TrasportoCardProps {
  transport: Trasporto;
  variant?: 'full' | 'compact' | 'standard';
  contextDate?: string;
  segmentContext?: TransportSegmentContext;
  onEdit: () => void;
  onDelete?: () => void;
  onDetail?: () => void;
  onDuplicate?: () => void;
  onUpdate?: (updated: Trasporto) => void;
}

export type CheckinStatus = 'open' | 'closing_soon' | 'closed' | 'scheduled' | 'unknown' | 'elapsed';

export interface CheckinDisplayInfo {
  cutoffTime?: string;
  airportArrivalTime?: string;
  notice?: string;
  status?: CheckinStatus;
  statusBadge?: {
    label: string;
    tone: string;
    icon: string;
  };
}

export function getCheckinDisplayInfo(transport: Trasporto, now = Date.now()): CheckinDisplayInfo {
  const isFlight = transport.type === 'volo';
  const isFerry = transport.type === 'traghetto';

  if (transport.checkInDone) {
    return {
      cutoffTime: transport.checkinCutoff?.trim() || undefined,
      status: 'open',
      notice: 'Check-in completato',
      statusBadge: {
        label: 'Check-in fatto',
        tone: 'text-emerald-800 dark:text-emerald-200 bg-emerald-500/15 border-emerald-500/30',
        icon: '✓'
      }
    };
  }

  if (hasScheduledDepartureElapsed(transport, now)) return { status: 'elapsed', notice: 'Orario di partenza trascorso' };

  if (transport.checkinCutoff && transport.checkinCutoff.trim()) {
    const raw = transport.checkinCutoff.trim();
    let recommendedAirport: string | undefined;
    if (isFlight && transport.departureTime && /^\d{1,2}:\d{2}$/.test(transport.departureTime.trim())) {
      const [h, m] = transport.departureTime.trim().split(':').map(Number);
      const depTotalMin = h * 60 + m;
      const airportMin = (depTotalMin - 180 + 24 * 60) % (24 * 60);
      const airportH = String(Math.floor(airportMin / 60)).padStart(2, '0');
      const airportM = String(airportMin % 60).padStart(2, '0');
      recommendedAirport = `${airportH}:${airportM}`;
    }
    return {
      cutoffTime: raw,
      airportArrivalTime: recommendedAirport,
      status: 'scheduled',
      notice: isFerry ? `Imbarco entro: ${raw}` : `Chiusura check-in: ${raw}`,
      statusBadge: {
        label: isFerry ? 'Imbarco' : 'Chiusura check-in',
        tone: 'text-amber-800 dark:text-amber-200 bg-amber-500/10 border-amber-500/25',
        icon: '⏱️'
      }
    };
  }

  if (!isFlight && !isFerry) {
    return {};
  }

  if (isFlight && transport.departureTime && /^\d{1,2}:\d{2}$/.test(transport.departureTime.trim())) {
    const [h, m] = transport.departureTime.trim().split(':').map(Number);
    const depTotalMin = h * 60 + m;

    const cutoffMin = (depTotalMin - 60 + 24 * 60) % (24 * 60);
    const cutoffH = String(Math.floor(cutoffMin / 60)).padStart(2, '0');
    const cutoffM = String(cutoffMin % 60).padStart(2, '0');
    const calculatedCutoff = `${cutoffH}:${cutoffM}`;

    const airportMin = (depTotalMin - 180 + 24 * 60) % (24 * 60);
    const airportH = String(Math.floor(airportMin / 60)).padStart(2, '0');
    const airportM = String(airportMin % 60).padStart(2, '0');
    const recommendedAirport = `${airportH}:${airportM}`;

    let status: CheckinStatus = 'scheduled';
    let statusBadge = {
      label: 'Programmato',
      tone: 'text-amber-900 dark:text-amber-200 bg-amber-500/10 border-amber-500/20',
      icon: '⏱️'
    };

    const departure = scheduledDepartureEpoch(transport);
    if (departure !== null && now < departure) {
      const remainingMinutes = (departure - now) / 60_000;
      if (remainingMinutes <= 60) {
        status = 'closed';
        statusBadge = { label: 'Check-in stimato chiuso', tone: statusBadge.tone, icon: '🔒' };
      } else if (remainingMinutes <= 180) {
        status = 'closing_soon';
        statusBadge = { label: 'Chiusura stimata a breve', tone: statusBadge.tone, icon: '⚠️' };
      }
    }

    return {
      cutoffTime: calculatedCutoff,
      airportArrivalTime: recommendedAirport,
      notice: `Chiusura check-in entro ${calculatedCutoff} (consigliato in aeroporto: ${recommendedAirport})`,
      status,
      statusBadge
    };
  }

  if (isFerry && transport.departureTime && /^\d{1,2}:\d{2}$/.test(transport.departureTime.trim())) {
    const [h, m] = transport.departureTime.trim().split(':').map(Number);
    const depTotalMin = h * 60 + m;

    const cutoffMin = (depTotalMin - 30 + 24 * 60) % (24 * 60);
    const cutoffH = String(Math.floor(cutoffMin / 60)).padStart(2, '0');
    const cutoffM = String(cutoffMin % 60).padStart(2, '0');
    const calculatedCutoff = `${cutoffH}:${cutoffM}`;

    const portMin = (depTotalMin - 60 + 24 * 60) % (24 * 60);
    const portH = String(Math.floor(portMin / 60)).padStart(2, '0');
    const portM = String(portMin % 60).padStart(2, '0');
    const recommendedPort = `${portH}:${portM}`;

    return {
      cutoffTime: calculatedCutoff,
      airportArrivalTime: recommendedPort,
      notice: `Imbarco entro ${calculatedCutoff} (al porto entro le ${recommendedPort})`,
      status: 'scheduled',
      statusBadge: {
        label: 'Imbarco',
        tone: 'text-sky-800 dark:text-sky-200 bg-sky-500/10 border-sky-500/20',
        icon: '🚢'
      }
    };
  }

  return {};
}

export default function TrasportoCard({
  transport,
  contextDate,
  segmentContext,
  onEdit,
  onDetail,
  onDuplicate,
  onUpdate
}: TrasportoCardProps) {
  const { canEdit, canSeePrivateInfo: deviceCanSeePrivate } = useDeviceRole();
  const isExternalLiveView = typeof window !== 'undefined' && (
    new URLSearchParams(window.location.search).get('live') === '1' ||
    new URLSearchParams(window.location.search).get('live') === 'true' ||
    new URLSearchParams(window.location.search).get('view') === 'live' ||
    (window.location.hash || '').toLowerCase().includes('live')
  );
  const canSeePrivateInfo = !isExternalLiveView && deviceCanSeePrivate;
  const [continuation, setContinuation] = useState<FlightContinuation | null>(null);
  React.useEffect(() => {
    setContinuation(null);
    if (isExternalLiveView || transport.type !== 'volo' || transport.layover) return;
    let cancelled = false;
    const refresh = async () => {
      const flights = await storageService.getTransports();
      if (!cancelled) setContinuation(findFlightContinuation(transport, flights));
    };
    void refresh();
    window.addEventListener('roadbook_data_mutated', refresh);
    window.addEventListener('roadbook_cloud_synced', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('roadbook_data_mutated', refresh);
      window.removeEventListener('roadbook_cloud_synced', refresh);
    };
  }, [transport, isExternalLiveView]);


  const [isTicketsOpen, setIsTicketsOpen] = useState(false);
  const [isPNROpen, setIsPNROpen] = useState(false);
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const initialCopilot = transport.noteCopilota || (typeof transport.copilota === 'string' ? transport.copilota : '') || '';
  const [copilotNotes, setCopilotNotes] = useState<string>(initialCopilot);

  React.useEffect(() => {
    setCopilotNotes(transport.noteCopilota || (typeof transport.copilota === 'string' ? transport.copilota : '') || '');
  }, [transport.noteCopilota, transport.copilota]);

  const hasCopilotNotes = Boolean(copilotNotes.trim());
  const [isBagagliOpen, setIsBagagliOpen] = useState(false);
  const [pnrCopied, setPnrCopied] = useState(false);

  const isRental = transport.type === 'auto' || transport.type === 'camper';
  const isDropoffDay = Boolean(
    isRental && (
      segmentContext === 'dropoff' ||
      (contextDate && transport.dropoffDate === contextDate && transport.dropoffDate !== transport.date)
    )
  );
  const isPickupDay = Boolean(
    isRental && !isDropoffDay && (!contextDate || transport.date === contextDate)
  );

  const mapTargets = getTransportMapTargets(transport);
  const activeMapUrl = isDropoffDay
    ? (mapTargets.dropoffUrl || mapTargets.arrivalUrl || mapTargets.primaryUrl || mapTargets.departureUrl)
    : isPickupDay
    ? (mapTargets.pickupUrl || mapTargets.departureUrl || mapTargets.primaryUrl)
    : (mapTargets.departureUrl || mapTargets.pickupUrl || mapTargets.primaryUrl || mapTargets.arrivalUrl || mapTargets.dropoffUrl);

  const paymentInfo = resolvePaymentInfo({
    cost: transport.cost,
    depositPaid: transport.depositPaid || transport.acconto,
    paymentStatus: transport.paymentStatus,
    status: transport.status,
    completed: transport.completed,
    packageIncluded: transport.packageIncluded,
    currencyUncertain: (transport as any).currencyUncertain,
    conversionType: (transport as any).conversionType,
    depositConversionType: (transport as any).depositConversionType,
    originalCurrency: (transport as any).originalCurrency,
    originalCost: (transport as any).originalCost,
    originalDepositPaid: (transport as any).originalDepositPaid,
    exchangeRate: (transport as any).exchangeRate,
    exchangeRateDate: (transport as any).exchangeRateDate,
    exchangeRateSource: (transport as any).exchangeRateSource
  });


  const supportsCheckIn = ['volo', 'traghetto', 'treno', 'auto', 'camper', 'transfer'].includes(transport.type);
  const isCheckedIn = isRental && isDropoffDay ? Boolean(transport.dropoffDone) : Boolean(transport.checkInDone);
  const departureElapsed = !isRental && hasScheduledDepartureElapsed(transport);
  const checkInBadgeLabel = isRental
    ? isDropoffDay
      ? (isCheckedIn ? 'Riconsegnato' : 'Da riconsegnare')
      : (isCheckedIn ? 'Ritirato' : 'Da ritirare')
    : (isCheckedIn ? 'Check-in fatto' : departureElapsed ? 'Partenza trascorsa' : 'Check-in da fare');

  const handleToggleCheckIn = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canEdit || !supportsCheckIn) return;
    try {
      const now = Date.now();
      const updated: Trasporto = isRental && isDropoffDay
        ? {
            ...transport,
            dropoffDone: !transport.dropoffDone,
            dropoffAt: !transport.dropoffDone ? now : undefined,
            updatedAt: now
          }
        : {
            ...transport,
            checkInDone: !transport.checkInDone,
            checkInAt: !transport.checkInDone ? now : undefined,
            updatedAt: now
          };
      await storageService.saveTransport(updated);
      notifyDataChanged('trasporti', 'save', updated);
      if (typeof onUpdate === 'function') onUpdate(updated);
      window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'trasporti', data: updated } }));
    } catch (err) {
      console.error('Errore toggle check-in trasporto:', err);
    }
  };

  const handleCopyPnr = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!transport.bookingCode) return;
    const text = transport.bookingCode.trim();
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {}
    }
    setPnrCopied(true);
    setTimeout(() => setPnrCopied(false), 2000);
  };

  const isFlight = transport.type === 'volo';
  const routeArrivalTime = isFlight ? transport.arrivalTime : transport.dropoffTime || transport.arrivalTime;

  // Regola FASE 5.A: codici aeroportuali usati SOLO per i voli, mai per stazioni ferroviarie o altri mezzi
  const extractFlightEndpoint = (locationStr: string, explicitIata?: string): string => {
    if (!locationStr) return explicitIata?.trim().toUpperCase() || 'Aeroporto';
    const compact = (value: string) => value.replace(/\s+(?:international|internazionale)(?: airport| aeroporto)?$/i, '').trim();
    const cleanName = compact(locationStr.replace(/\([A-Z]{3,4}\)/gi, '').trim()) || locationStr.trim();
    if (explicitIata && explicitIata.trim()) {
      const code = explicitIata.trim().toUpperCase();
      return cleanName.toUpperCase() === code || cleanName.toUpperCase().startsWith(`${code} ·`) ? cleanName : `${code} · ${cleanName}`;
    }
    const match = locationStr.match(/\(([A-Z]{3,4})\)/i);
    if (match && match[1]) {
      const code = match[1].toUpperCase();
      return `${code} · ${cleanName}`;
    }
    return cleanName;
  };

  const typeConfig: Record<TipoTrasporto, { label: string; icon: string; ticketLabel: string }> = {
    volo: { label: 'Volo', icon: '✈️', ticketLabel: 'Carta imbarco' },
    traghetto: { label: 'Traghetto', icon: '⛴️', ticketLabel: 'Biglietto / QR' },
    camper: { label: 'Campervan', icon: '🚐', ticketLabel: 'Voucher' },
    auto: { label: 'Auto a Noleggio', icon: '🚗', ticketLabel: 'Voucher' },
    transfer: { label: 'Transfer / Bus', icon: '🚐', ticketLabel: 'Voucher' },
    taxi: { label: 'Taxi', icon: '🚕', ticketLabel: 'Ricevuta' },
    treno: { label: 'Treno', icon: '🚆', ticketLabel: 'Biglietto / QR' },
    metro: { label: 'Metro', icon: '🚇', ticketLabel: 'Biglietto / QR' }
  };
  const currentType = typeConfig[transport.type] || typeConfig.transfer;
  const TransportIcon = isFlight ? Plane : transport.type === 'treno' || transport.type === 'metro' ? TrainFront
    : transport.type === 'traghetto' ? Ship : ['auto','camper','taxi'].includes(transport.type) ? Car : Bus;

  const flightTiming = isFlight ? getFlightCardTiming(transport) : null;
  const flightDuration = flightTiming?.elapsedMinutes ? formatFlightDuration(flightTiming.elapsedMinutes) : '';
  const flightDayOffset = flightTiming?.dayOffset || 0;
  const flightOffsetLabel = flightDayOffset ? `${flightDayOffset > 0 ? '+' : '−'}${Math.abs(flightDayOffset)}` : '';
  const isNextDayArrival = !isFlight && Boolean(
    (transport.arrivalDate && transport.date && transport.arrivalDate > transport.date) ||
    (transport.arrivalTime && transport.departureTime && transport.arrivalTime < transport.departureTime && !transport.dropoffDate)
  );

  const checkinInfo = getCheckinDisplayInfo(transport);
  const flightCutoff = isFlight ? checkinInfo.cutoffTime?.match(
    /^(?:Banchi chiudono ore )?(\d{1,2}:\d{2})(?: \(presentarsi entro le ore (\d{1,2}:\d{2})\))?$/i,
  ) : null;
  const hasRouteSchedule = !(isRental && (isPickupDay || isDropoffDay))
    && Boolean(transport.departureTime?.trim() && routeArrivalTime?.trim());
  const hasTimeStatus = transport.timeStatus === 'indicativo' || transport.timeStatus === 'confermato';
  const showHeaderTime = !hasRouteSchedule || hasTimeStatus;
  const flightDetailFields = [transport.terminalGate?.trim() && 'Terminal / Gate', transport.posti?.trim() && 'Posti'].filter(Boolean);

  // Use the same evidence as the ticket modal: a nonempty string can be a
  // placeholder, a truncated PDF or a provider link, not an actual local ticket.
  const ticketAvailability = [transport.ticketUrl, ...(transport.attachments || []).map(item => item.dataUrl)]
    .map(attachmentAvailability);
  const ticketState = ticketAvailability.includes('offline') ? 'offline'
    : ticketAvailability.includes('online') ? 'online' : 'missing';
  const ticketStatusLabel = ticketState === 'offline' ? 'File salvato offline'
    : ticketState === 'online' ? 'Link online, file non salvato offline' : 'Nessun biglietto disponibile';
  const showBags = (!isRental && !['taxi', 'metro'].includes(transport.type)) || Boolean(transport.bagagli?.trim());

  const hasPnr = Boolean(transport.bookingCode && transport.bookingCode.trim() && canSeePrivateInfo);
  const displayDateStr = isDropoffDay && transport.dropoffDate ? transport.dropoffDate : transport.date;

  const headerSubType = isRental && (isPickupDay || isDropoffDay)
    ? isDropoffDay
      ? `Riconsegna ${transport.type === 'camper' ? 'camper' : 'auto'}`
      : `Ritiro ${transport.type === 'camper' ? 'camper' : 'auto'}`
    : currentType.label;

  const resolvedTimeSummary = isRental && isPickupDay
    ? (transport.departureTime ? `Ritiro ore ${transport.departureTime}` : '')
    : isRental && isDropoffDay
    ? ((transport.dropoffTime || transport.arrivalTime) ? `Entro ore ${transport.dropoffTime || transport.arrivalTime}` : '')
    : transport.departureTime && (transport.arrivalTime || transport.dropoffTime)
    ? `${transport.departureTime} → ${transport.arrivalTime || transport.dropoffTime}${flightOffsetLabel ? ` (${flightOffsetLabel})` : isNextDayArrival ? ' (+1)' : ''}`
    : transport.departureTime
    ? `Ore ${transport.departureTime}`
    : '';
  const headerTimeSummary = resolvedTimeSummary || formatDateIT(displayDateStr);

  const hasHeaderNotice = Boolean((!isRental && !departureElapsed && !isCheckedIn && checkinInfo.cutoffTime) || (transport.type === 'volo' && (transport.layover || continuation)));
  const hasSpecCells = Boolean(
    (!isRental && transport.terminalGate) ||
    transport.posti ||
    (isRental && !isPickupDay && !isDropoffDay && transport.dropoffDate)
  );

  const terminalGateLabel = transport.type === 'treno'
    ? 'Binario'
    : transport.type === 'volo'
    ? 'Terminal / Gate'
    : transport.type === 'traghetto'
    ? 'Molo / Imbarco'
    : isRental
    ? 'Desk / Ufficio'
    : 'Riferimento';

  const seatOrVehicleLabel = transport.type === 'treno'
    ? 'Carrozza / Posti'
    : isRental
    ? 'Veicolo'
    : 'Posto assegnato';

  const checkInControl = supportsCheckIn ? (
    <button
      type="button"
      onClick={handleToggleCheckIn}
      disabled={!canEdit}
      data-testid={`transport-checkin-toggle-${transport.id}`}
      className={`inline-flex items-center gap-1 px-2 py-0.5 min-h-[1.5rem] shrink-0 whitespace-nowrap rounded-md text-[11px] font-extrabold border transition-all ${
        isCheckedIn
          ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-700'
          : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
      } ${canEdit ? 'cursor-pointer active:scale-95' : 'cursor-default opacity-80'}`}
      title={canEdit ? (departureElapsed && !isCheckedIn ? 'Orario previsto trascorso. Tocca per registrare un check-in realmente effettuato.' : 'Tocca per aggiornare lo stato di check-in / ritiro') : 'Stato check-in'}
      aria-label={`Stato check-in: ${checkInBadgeLabel}`}
    >
      {isCheckedIn ? (
        <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
      ) : (
        <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
      )}
      <span>{checkInBadgeLabel}</span>
    </button>
  ) : null;

  return (
    <>
      <div
        onClick={canEdit ? onEdit : onDetail}
        data-transport-type={transport.type}
        className="hounigo-ds-card hounigo-ds-cat-trasporto cursor-pointer"
      >
        {/* 1. HEADER: TARGA CATEGORIA E CARTELLINO ORARIO DA TABELLONE */}
        <div className="hounigo-ds-card-header hounigo-ds-header-trasporto">
          <div className="hounigo-ds-header-top">
            <div className="hounigo-ds-header-cat">
              <TransportIcon aria-hidden="true" className="transport-front-category-icon" />
              <span>Trasporto</span>
              <span className="opacity-45">·</span>
              <span className="font-bold tracking-wide break-words">
                {headerSubType}
              </span>
            </div>

            <CardHeaderTimeBadge
              onToggleStatus={canEdit && Boolean(resolvedTimeSummary) && (transport.timeStatus === 'indicativo' || transport.timeStatus === 'confermato') ? async target => {
                const updated = await confirmCardTime(transport, () => storageService.getTransports(), item => storageService.saveTransport(item), item => (item.departureTime || item.arrivalTime || item.dropoffTime || ''), item => [item.departureTime,item.arrivalTime,item.dropoffTime].join('|'), target);
                onUpdate?.(updated);
                window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'trasporti', data: updated } }));
              } : undefined}
              label={showHeaderTime ? headerTimeSummary : undefined}
              statusOnly={hasRouteSchedule && hasTimeStatus}
              status={resolvedTimeSummary && transport.timeStatus === 'indicativo' ? 'indicativo' : resolvedTimeSummary && transport.timeStatus === 'confermato' ? 'confermato' : undefined}
              title={resolvedTimeSummary ? 'Orario trasporto' : undefined}
            />
          </div>

          {hasHeaderNotice && (
            <div className="hounigo-ds-header-subrow flex items-center justify-between gap-3">
              {!isRental && !departureElapsed && !isCheckedIn && checkinInfo.cutoffTime && (isFlight ? (
                <div className="flight-front-notice">
                  <CalendarClock aria-hidden="true" className="flight-front-notice-icon" />
                  <div className="flight-front-notice-content">
                    <span className="flight-front-notice-label">{transport.checkinCutoff?.trim() ? 'Chiusura check-in' : 'Chiusura check-in stimata'}</span>{' '}
                    <strong className="flight-front-notice-text">{flightCutoff?.[1] || checkinInfo.cutoffTime}</strong>
                    {flightCutoff?.[2]
                      ? <span className="flight-front-notice-arrival">Presentarsi entro {flightCutoff[2]}</span>
                      : checkinInfo.airportArrivalTime && <span className="flight-front-notice-arrival">In aeroporto consigliato: {checkinInfo.airportArrivalTime}</span>}
                  </div>
                </div>
              ) : (
                /^\d{1,2}:\d{2}$/.test(checkinInfo.cutoffTime) ? (
                  <span>{transport.type === 'traghetto' ? 'Imbarco entro' : 'Presentarsi entro'} <strong>{checkinInfo.cutoffTime}</strong>{checkinInfo.airportArrivalTime ? ` · In porto ore ${checkinInfo.airportArrivalTime}` : ''}</span>
                ) : <details className="transport-front-notice" onClick={event => event.stopPropagation()}>
                  <summary>{transport.type === 'traghetto' ? 'Istruzioni imbarco' : 'Istruzioni di accesso'}<ChevronDown size={14} aria-hidden="true" /></summary>
                  <div>{checkinInfo.cutoffTime}{checkinInfo.airportArrivalTime ? ` · In porto ore ${checkinInfo.airportArrivalTime}` : ''}</div>
                </details>
              ))}
              {transport.type === 'volo' && transport.layover && (
                <span className="flight-front-layover">
                  SCALO: <strong>{transport.layover.airport}</strong>
                  {transport.layover.duration ? ` (${transport.layover.duration})` : ''}
                </span>
              )}
              {transport.type === 'volo' && !transport.layover && continuation && (
                <div data-testid="flight-onward-connection" className="flight-front-layover flex flex-col gap-1">
                  <span>SCALO PREVISTO: <strong>{continuation.airport}</strong> · {Math.floor(continuation.minutes / 60)}h {continuation.minutes % 60}m</span>
                  <span>Proseguimento {continuation.carrier || 'volo'} → {continuation.destination} · {formatDateIT(continuation.date)} ore {continuation.time}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. BODY: OPERATORE, CHECK-IN, TRACCIATO PARTENZA/ARRIVO E CASELLARIO OPERATIVO */}
        <div className="hounigo-ds-card-body">
          <CardAtmosphere kind="transport" />
          <div className={`transport-front-heading flex flex-wrap items-start justify-between gap-x-2 gap-y-1.5 ${isFlight ? 'flight-front-heading' : ''}`}>
            <h3 className="min-w-[140px] flex-1 font-extrabold text-base sm:text-[17px] leading-snug tracking-tight text-slate-900 dark:text-white break-words">
              {transport.carrier || currentType.label}
            </h3>

            {!isRental || (!isPickupDay && !isDropoffDay) ? checkInControl : null}
          </div>

          {/* Tracciato di tratta (Segnaletica Partenza → Arrivo) */}
          {isRental && (isPickupDay || isDropoffDay) ? (
            <div className="rental-front-summary" data-testid="rental-front-summary">
              <div className="rental-front-status-row">
                <span className="hounigo-ds-route-kicker">{isDropoffDay ? 'Sede di riconsegna' : 'Sede di ritiro'}</span>
                {checkInControl}
              </div>
              <div className="rental-front-location" data-testid="rental-primary-location">
                {isDropoffDay
                  ? transport.dropoffLocation || transport.arrivalLocation || transport.departureLocation || 'Deposito di riconsegna'
                  : transport.departureLocation || 'Deposito di ritiro'}
              </div>
              {!isDropoffDay && transport.terminalGate && <span className="text-xs text-slate-600 dark:text-slate-300 break-words">{transport.terminalGate}</span>}
              {(transport.checkinCutoff?.trim() || (isDropoffDay ? transport.date || transport.departureLocation : transport.dropoffDate || transport.dropoffLocation || transport.arrivalLocation)) && (
                <details className="rental-front-details flight-front-details" onClick={event => event.stopPropagation()}>
                  <summary data-testid="rental-details-toggle">
                    <FileText size={14} aria-hidden="true" />
                    <span>{transport.checkinCutoff?.trim() ? 'Istruzioni e dettagli noleggio' : 'Dettagli noleggio'}{isDropoffDay && transport.date ? ` · Ritiro ${formatDateIT(transport.date)}` : !isDropoffDay && transport.dropoffDate ? ` · Riconsegna ${formatDateIT(transport.dropoffDate)}${transport.dropoffTime ? ` ore ${transport.dropoffTime}` : ''}` : ''}</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </summary>
                  <div className="rental-front-details-content">
                    {transport.checkinCutoff?.trim() && <p data-testid="rental-operational-note">{transport.checkinCutoff.trim()}</p>}
                    {isDropoffDay ? <p><strong>Ritiro:</strong> {formatDateIT(transport.date)}{transport.departureLocation ? ` · ${transport.departureLocation}` : ''}</p>
                      : <p><strong>Riconsegna:</strong> {transport.dropoffDate ? formatDateIT(transport.dropoffDate) : ''}{(transport.dropoffTime || transport.arrivalTime) ? ` ore ${transport.dropoffTime || transport.arrivalTime}` : ''}{(transport.dropoffLocation || transport.arrivalLocation) ? ` · ${transport.dropoffLocation || transport.arrivalLocation}` : ''}</p>}
                  </div>
                </details>
              )}
            </div>
          ) : (
            <div className={`rounded-xl bg-[#F8F7F3]/85 dark:bg-slate-900/55 border border-[#E2E6EE] dark:border-slate-700/80 px-3 py-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 transport-front-route ${isFlight ? 'flight-front-route' : ''}`}>
              <div className="transport-front-endpoint min-w-0 text-left">
                {transport.departureTime?.trim() && (
                  <div className="transport-front-time font-mono tabular-nums text-base sm:text-[17px] font-extrabold leading-none text-slate-900 dark:text-white mb-1">
                    {transport.departureTime.trim()}
                  </div>
                )}
                <div className="transport-front-place text-xs font-bold text-slate-800 dark:text-slate-100 break-words leading-tight" title={isFlight ? transport.departureLocation : undefined}>
                  {isFlight
                    ? extractFlightEndpoint(transport.departureLocation, transport.departureIata)
                    : (transport.departureLocation || 'Origine')}
                </div>
              </div>

              {isFlight ? (
                <div className="flight-front-center">
                  <Plane aria-hidden="true" size={16} className="flight-front-plane" />
                  {flightDuration && (
                    <span className="flight-front-duration" data-testid="flight-card-duration">
                      <span className="sr-only">{transport.layover ? 'Durata totale con scalo: ' : 'Durata del volo: '}</span>
                      {flightDuration.split(/(\d+)/).map((part,i)=>/^\d+$/.test(part)?<span key={i} className="flight-front-duration-number">{part}</span>:<React.Fragment key={i}>{part}</React.Fragment>)}
                    </span>
                  )}
                  {flightDuration && transport.layover && <span className="flight-front-duration-kind">con scalo</span>}
                </div>
              ) : (
                <div className="transport-front-center nonflight-route-center shrink-0 flex items-center gap-1 self-center" aria-hidden="true">
                  <span className="transport-front-route-line" />
                  {transport.type === 'treno' || transport.type === 'metro' ? (
                    <TrainFront className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                  ) : transport.type === 'traghetto' ? (
                    <Ship className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                  ) : transport.type === 'auto' || transport.type === 'camper' || transport.type === 'taxi' ? (
                    <Car className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                  ) : (
                    <Bus className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                  )}
                  <span className="transport-front-route-line" />
                </div>
              )}

              <div className="transport-front-endpoint min-w-0 text-right">
                {routeArrivalTime?.trim() && (
                  <div className="transport-front-time transport-front-arrival flex flex-wrap items-baseline justify-end gap-1 font-mono tabular-nums text-base sm:text-[17px] font-extrabold leading-none text-slate-900 dark:text-white mb-1">
                    {(isNextDayArrival || flightOffsetLabel) && (
                      <span aria-label={flightOffsetLabel ? `${flightOffsetLabel} giorni rispetto alla partenza` : 'Giorno successivo'} className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                        {flightOffsetLabel || '+1'}g
                      </span>
                    )}
                    <span>{routeArrivalTime.trim()}</span>
                  </div>
                )}
                <div className="transport-front-place text-xs font-bold text-slate-800 dark:text-slate-100 break-words leading-tight" title={isFlight ? transport.arrivalLocation : undefined}>
                  {isFlight
                    ? extractFlightEndpoint(transport.arrivalLocation, transport.arrivalIata)
                    : (transport.dropoffLocation || transport.arrivalLocation || 'Destinazione')}
                </div>
              </div>
            </div>
          )}

          {/* Casellario Tecnico Operativo (Zero emoji decorative) */}
          {isFlight && flightDetailFields.length > 0 && (
            <details className="flight-front-details" onClick={event => event.stopPropagation()}>
              <summary>
                <DoorOpen aria-hidden="true" size={15} />
                <span>{flightDetailFields.join(' · ')}</span>
                <ChevronDown aria-hidden="true" size={15} />
              </summary>
              <div className="hounigo-ds-spec-grid flight-front-spec-grid">
                {transport.terminalGate?.trim() && <div className="hounigo-ds-spec-cell flight-front-spec">
                  <DoorOpen aria-hidden="true" className="flight-front-spec-icon" />
                  <div className="flight-front-spec-content">
                    <span className="hounigo-ds-spec-label">Terminal / Gate</span>
                    <span className="hounigo-ds-spec-value flight-front-terminal-value">{transport.terminalGate.replace(/\s+\|\s+/g, '\n')}</span>
                  </div>
                </div>}
                {transport.posti?.trim() && <div className="hounigo-ds-spec-cell flight-front-spec flight-front-seats">
                  <Armchair aria-hidden="true" className="flight-front-spec-icon" />
                  <div className="flight-front-spec-content">
                    <span className="hounigo-ds-spec-label">Posti</span>
                    <span className="hounigo-ds-spec-value flight-front-seat-value">{transport.posti.replace(/\s+\|\s+/g, '\n')}</span>
                  </div>
                </div>}
              </div>
            </details>
          )}
          {!isFlight && hasSpecCells && (
            <div className="hounigo-ds-spec-grid">
              {transport.terminalGate && !isRental && (
                <div className="hounigo-ds-spec-cell">
                  <span className="hounigo-ds-spec-label">{terminalGateLabel}</span>
                  <span className="hounigo-ds-spec-value font-mono">{transport.terminalGate}</span>
                </div>
              )}

              {transport.posti && (
                transport.type === 'treno' || isRental ? (
                  <div className="hounigo-ds-spec-cell">
                    <span className="hounigo-ds-spec-label">{seatOrVehicleLabel}</span>
                    <span className="hounigo-ds-spec-value">{transport.posti}</span>
                  </div>
                ) : (
                  <div
                    className={`inline-flex items-center flex-nowrap gap-1.5 h-7 max-w-full px-2.5 rounded-lg bg-[#F8F7F3] dark:bg-slate-900/60 border border-[#E2E6EE] dark:border-slate-700 self-center whitespace-nowrap overflow-hidden ${isFlight ? 'flight-front-seats' : ''}`}
                    title={`Posto assegnato: ${transport.posti}`}
                    aria-label={`Posto assegnato: ${transport.posti}`}
                  >
                    <Armchair className="w-3.5 h-3.5 shrink-0 text-sky-600/80 dark:text-sky-400/80" aria-hidden="true" />
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 shrink-0">
                      Posto
                    </span>
                    <span className="text-xs font-semibold font-mono text-slate-900 dark:text-slate-100 truncate min-w-0">
                      {transport.posti}
                    </span>
                  </div>
                )
              )}

              {isRental && !isPickupDay && !isDropoffDay && transport.dropoffDate && (
                <div className="hounigo-ds-spec-cell">
                  <span className="hounigo-ds-spec-label">Riconsegna prevista</span>
                  <span className="hounigo-ds-spec-value font-mono">
                    {formatDateIT(transport.dropoffDate)} {transport.dropoffTime || ''}
                  </span>
                </div>
              )}

            </div>
          )}

          {hasCopilotNotes && transport.mostraNoteInCard && (
            <p className="hounigo-ds-note line-clamp-2">
              {copilotNotes.trim()}
            </p>
          )}
        </div>

        {/* 3. FOOTER: TAGLIANDO STATO ECONOMICO & AZIONI OPERATIVE */}
        <div className="hounigo-ds-card-footer">
          <div className="flex items-center gap-1.5 flex-wrap">
            {canSeePrivateInfo && <ManagedCardPrice category="trasporti" entity={transport} canEdit={canEdit} onUpdate={onUpdate} raw={transport.cost} paymentInfo={paymentInfo} allowToggle />}
          </div>

          <div className="hounigo-ds-actions-group">
            {/* Pulsante dedicato Bagagli nel footer (Verde se sono presenti informazioni) */}
            {showBags && <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsBagagliOpen(true); }}
              data-action-color="bags"
              className={`hounigo-ds-action-btn ${transport.bagagli?.trim() ? 'hounigo-ds-action-btn-active-green' : ''}`}
              title={transport.bagagli?.trim() ? `Bagagli registrati: ${transport.bagagli}` : 'Gestisci informazioni bagagli'}
              aria-label="Informazioni bagagli"
            >
              {isFlight ? <Luggage className="flight-front-action-icon" aria-hidden="true" /> : <span aria-hidden="true">🧳</span>}
              <span className="hounigo-ds-btn-text">Bagagli</span>
            </button>}

            {hasPnr && (
              <button
                type="button"
                onClick={handleCopyPnr}
                data-action-color="code"
                className={`hounigo-ds-action-btn hounigo-ds-pnr-quick font-mono transition-all ${
                  pnrCopied
                    ? 'hounigo-ds-action-btn-active-green scale-105'
                    : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                }`}
                title={pnrCopied ? `PNR: ${transport.bookingCode} (Copiato!)` : 'Copia codice prenotazione (PNR)'}
                aria-label="Codice PNR"
              >
                {pnrCopied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="hounigo-ds-btn-text font-bold text-emerald-700 dark:text-emerald-300">Copiato!</span>
                  </>
                ) : (
                  <>
                    {isFlight ? <Copy className="flight-front-action-icon" aria-hidden="true" /> : <span aria-hidden="true">🎫</span>}
                    <span className="hounigo-ds-btn-text font-bold">PNR</span>
                  </>
                )}
              </button>
            )}

            {hasCopilotNotes && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setIsCopilotOpen(true); }}
                data-action-color="copilot"
                className={`hounigo-ds-action-btn ${hasCopilotNotes ? 'hounigo-ds-action-btn-active-green' : ''}`}
                title="Note per il Copilota"
                aria-label="Note per il Copilota"
              >
                <span className="relative inline-flex items-center">
                  <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-500 ring-1.5 ring-white dark:ring-slate-900" />
                </span>
                <span className="hounigo-ds-btn-text">Copilota</span>
              </button>
            )}

            {canSeePrivateInfo && <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsTicketsOpen(true); }}
              data-action-color="ticket"
              data-ticket-state={ticketState}
              className={`hounigo-ds-action-btn ${ticketState === 'offline' ? 'hounigo-ds-action-btn-highlight' : ''}`}
              title={`${currentType.ticketLabel} · ${ticketStatusLabel}`}
              aria-label={currentType.ticketLabel}
              aria-description={ticketStatusLabel}
            >
              {ticketState === 'offline' ? <TicketCheck className="w-4 h-4 shrink-0" aria-hidden="true" /> : ticketState === 'online' ? <Link2 className="w-4 h-4 shrink-0" aria-hidden="true" /> : <Ticket className="w-4 h-4 shrink-0" aria-hidden="true" />}
              <span className="hounigo-ds-btn-text">{currentType.ticketLabel}</span>
            </button>}

            {onDuplicate && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onDuplicate(); }}
                data-action-color="duplicate"
                className="hounigo-ds-action-btn hounigo-ds-duplicate-icon hidden md:inline-flex"
                title="Duplica questo trasporto"
                aria-label="Duplica trasporto"
              >
                {isFlight ? <FileText className="flight-front-action-icon" aria-hidden="true" /> : <span aria-hidden="true">📄</span>}
                
              </button>
            )}

            {activeMapUrl && (
              <a
                href={activeMapUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                data-action-color="maps"
                className="hounigo-ds-action-btn"
                title="Apri navigazione su Google Maps"
                aria-label="Apri navigazione su Google Maps"
              >
                <GoogleMapsIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="hounigo-ds-btn-text">Maps</span>
                <span className="hounigo-ds-btn-arrow text-[10px] opacity-70">↗</span>
              </a>
            )}
          </div>
        </div>
      </div>

      {/* MODALI OPERATIVI */}
      <TrasportoTicketsModal
        isOpen={isTicketsOpen}
        onClose={() => setIsTicketsOpen(false)}
        transport={transport}
        showPrivateTicketUrl={canSeePrivateInfo}
        onCopyBookingCode={hasPnr ? handleCopyPnr : undefined}
        bookingCodeCopied={pnrCopied}
        onUpdateTransport={(updated) => { if (onUpdate) onUpdate(updated); }}
      />

      <TrasportoBagagliModal
        isOpen={isBagagliOpen}
        onClose={() => setIsBagagliOpen(false)}
        transport={transport}
        onUpdateTransport={(updated) => { if (onUpdate) onUpdate(updated); }}
      />

      <UniversalCopilotaModal
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        title={transport.carrier || currentType.label}
        noteCopilota={copilotNotes}
        mostraNoteInCard={transport.mostraNoteInCard}
        canEdit={true}
        onSave={async (notes, showOnCard) => {
          try {
            const clean = notes.trim();
            setCopilotNotes(clean);
            const updated: Trasporto = {
              ...transport,
              noteCopilota: clean,
              mostraNoteInCard: Boolean(showOnCard),
              copilota: Boolean(clean) || transport.copilota,
              updatedAt: Date.now()
            };
            await storageService.saveTransport(updated);
            if (typeof onUpdate === 'function') onUpdate(updated);
            window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'trasporti', data: updated } }));
            setIsCopilotOpen(false);
          } catch (e) {
            console.error(e);
          }
        }}
      />

      {isPNROpen && transport.bookingCode && canSeePrivateInfo && typeof document !== 'undefined' && document.body && createPortal(
        <div
          className="app-modal-overlay fixed inset-0 z-[100000] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm animate-fade-in"
          onClick={(e) => { e.stopPropagation(); setIsPNROpen(false); }}
        >
          <div
            className="app-modal-panel overflow-y-auto w-full max-w-sm bg-white dark:bg-[#172033] rounded-3xl p-5 shadow-2xl border border-slate-200 dark:border-slate-800 text-center relative"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400 flex items-center justify-center text-2xl mx-auto mb-3 shadow-2xs">
              🎟️
            </div>
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">Codice PNR</h3>
            <div className="my-4 p-3.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl">
              <span className="font-mono text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-wider select-all break-all">
                {transport.bookingCode}
              </span>
            </div>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsPNROpen(false); }}
              className="py-3 px-4 rounded-xl text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors w-full cursor-pointer"
            >
              Chiudi
            </button>
          </div>
        </div>, document.body)}

    </>
  );
}
