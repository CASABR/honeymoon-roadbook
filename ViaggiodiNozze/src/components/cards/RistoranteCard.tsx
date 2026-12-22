import { Handshake } from 'lucide-react';
import GoogleMapsIcon from '../icons/GoogleMapsIcon';
import type { Ristorante } from '../../types';
import { useRef, useState } from 'react';
import UniversalCopilotaModal from '../modals/UniversalCopilotaModal';
import UniversalAttachmentModal from '../modals/UniversalAttachmentModal';
import { storageService } from '../../storage/storageService';
import { resolveEntityMapUrl } from '../../utils/mapsHelper';
import { resolvePaymentInfo } from '../../utils/priceHelper';
import { formatDateIT } from '../../utils/tripDates';
import { useDeviceRole } from '../../utils/useDeviceRole';
import CardHeaderTimeBadge from './CardHeaderTimeBadge';
import { confirmCardTime } from '../../utils/cardTimeConfirmation';
import { restaurantPaidAmount, restaurantRecordedCost } from '../../utils/restaurantMoney';
import CardRecordedPrice from './CardRecordedPrice';
import { detectCurrencyFromValue } from '../../services/currencyService';

interface RistoranteCardProps {
  ristorante: Ristorante;
  onEdit: () => void;
  onDelete?: () => void;
  onDetail?: () => void;
  onDuplicate?: () => void;
  onUpdate?: (updated: Ristorante) => void;
  variant?: 'compact' | 'full';
}

export default function RistoranteCard({ ristorante, onEdit, onDetail, onDuplicate, onUpdate, variant = 'full' }: RistoranteCardProps) {
  const { canEdit, canSeePrivateInfo } = useDeviceRole();
  const [isCopilotOpen, setIsCopilotOpen] = useState(false);
  const [isAttachmentOpen, setIsAttachmentOpen] = useState(false);
  const confirmingPrice = useRef(false);
  const [priceBusy, setPriceBusy] = useState(false);
  const [priceError, setPriceError] = useState('');
  const copilotData = (ristorante as any).noteCopilota || (ristorante as any).nota || (ristorante as any).notes || '';
  const hasCopilotNotes = Boolean(copilotData.trim());
  const isCompact = variant === 'compact';

  const restaurantAmounts = ristorante as Ristorante & Parameters<typeof restaurantRecordedCost>[0];
  const recordedCost = restaurantRecordedCost(restaurantAmounts);
  const recordedPaid = restaurantPaidAmount(restaurantAmounts);
  const paymentInfo = resolvePaymentInfo({
    budget: recordedCost,
    depositPaid: recordedPaid,
    paymentStatus: (ristorante as any).paymentStatus || (ristorante.status === 'saldato' ? 'saldato' : 'da_saldare'),
    status: ristorante.status,
    completed: (ristorante as any).completed,
    currencyUncertain: (ristorante as any).currencyUncertain,
    conversionType: (ristorante as any).conversionType,
    originalCurrency: (ristorante as any).originalCurrency,
    originalCost: (ristorante as any).originalCost,
    exchangeRate: (ristorante as any).exchangeRate,
    exchangeRateDate: (ristorante as any).exchangeRateDate,
    exchangeRateSource: (ristorante as any).exchangeRateSource
  });

  const { paidNum } = paymentInfo;
  const frontPrice = paymentInfo.isCurrencyUnresolved
    ? (detectCurrencyFromValue(recordedPaid).amount > 0 ? recordedPaid : recordedCost)
    : paidNum > 0 ? paidNum : recordedCost;
  const paymentLabel = paymentInfo.isCurrencyUnresolved || paymentInfo.isFree || paymentInfo.isPackageIncluded || paymentInfo.costNum <= 0
    ? null : paymentInfo.isPaid ? 'Saldato' : paidNum > 0 ? 'Pagato in parte' : ristorante.costEstimated === false ? 'Da saldare' : 'Costo previsto';

  const mapUrl = resolveEntityMapUrl({
    coordinate: ristorante.coordinate,
    indirizzo: ristorante.indirizzo,
    nome: ristorante.nome,
  });
  const mapTarget = mapUrl;
  const displayAddress = ristorante.indirizzo?.trim() || '';
  const time = ristorante.orario || (ristorante as any).time;
  const hasQrOrAttachment = Boolean(
    (ristorante as any).qrCode?.trim() ||
    ristorante.attachments?.some((attachment) => Boolean(attachment.dataUrl?.trim()))
  );

  const isConfirmed = Boolean(time) && ristorante.timeStatus === 'confermato';
  const headerTimeSummary = time
    ? `Ore ${time}`
    : (!isCompact && (ristorante.data || ristorante.date) ? formatDateIT((ristorante.data || ristorante.date)!) : '');

  return (
    <div
      onClick={canEdit ? onEdit : onDetail}
      className="hounigo-ds-card hounigo-ds-cat-ristorante cursor-pointer"
    >
      {/* 1. HEADER: TARGA CATEGORIA OCRA/AMBRA E CARTELLINO ORARIO PRENOTAZIONE */}
      <div className="hounigo-ds-card-header hounigo-ds-header-ristorante">
        <div className="hounigo-ds-header-top">
          <div className="hounigo-ds-header-cat">
            <span aria-hidden="true" className="text-xs">🍽️</span>
            <span>Ristorante</span>
            {ristorante.sottocategoria && (
              <>
                <span className="opacity-45">·</span>
                <span className="font-bold tracking-wide break-words">
                  {ristorante.sottocategoria}
                </span>
              </>
            )}
          </div>

          <CardHeaderTimeBadge
              onToggleStatus={canEdit && Boolean(time) ? async target => {
                const updated = await confirmCardTime(ristorante, () => storageService.getRistoranti(), item => storageService.saveRistorante(item), item => (item.orario || item.time || ''), item => [item.orario,item.time].join('|'), target);
                onUpdate?.(updated);
                window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'ristoranti', data: updated } }));
              } : undefined}
            label={headerTimeSummary}
            status={time ? (isConfirmed ? 'confermato' : 'indicativo') : undefined}
            title={time ? (isConfirmed ? 'Orario confermato' : 'Orario indicativo') : undefined}
          />
        </div>
      </div>

      {/* 2. BODY: NOME LOCALE, TRACCIATO INDIRIZZO E NOTA PRENOTAZIONE */}
      <div className="hounigo-ds-card-body">
        <h3 className="text-base sm:text-[17px] font-extrabold text-slate-900 dark:text-white leading-snug tracking-tight break-words">
          {ristorante.nome}
        </h3>

        {displayAddress && (
          <div className="hounigo-ds-route-track">
            <div className="hounigo-ds-route-stop hounigo-ds-route-stop-end">
              <span className="hounigo-ds-route-kicker">Luogo</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 break-words">
                {displayAddress}
              </span>
            </div>
          </div>
        )}

        {hasCopilotNotes && ristorante.mostraNoteInCard && (
          <p className="hounigo-ds-note line-clamp-2">
            {copilotData.trim()}
          </p>
        )}
      </div>

      {/* 3. FOOTER: TAGLIANDO STATO ECONOMICO & AZIONI OPERATIVE */}
      <div className="hounigo-ds-card-footer">
        <div className="flex items-center gap-1.5 flex-wrap">
          {canSeePrivateInfo && (
            <>
              {canEdit && (paymentLabel === 'Costo previsto' || paymentLabel === 'Da saldare') ? (
                <button type="button" aria-label={ristorante.costEstimated === false ? 'Torna al costo previsto' : 'Conferma importo effettivo'}
                  title={ristorante.costEstimated === false ? 'Tocca per tornare alla stima' : 'Tocca per confermare il costo, senza segnarlo pagato'}
                  aria-pressed={ristorante.costEstimated === false} aria-busy={priceBusy} aria-disabled={priceBusy}
                  className="rounded-md cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-500"
                  onClick={async (event) => {
                    event.stopPropagation();
                    if (confirmingPrice.current) return;
                    confirmingPrice.current = true;
                    setPriceBusy(true); setPriceError('');
                    try {
                      const updated = await storageService.toggleRestaurantPriceConfirmation(ristorante);
                      onUpdate?.(updated);
                    }
                    catch (err) { setPriceError(err instanceof Error ? err.message : 'Prezzo non aggiornato. Riprova.'); }
                    finally { confirmingPrice.current = false; setPriceBusy(false); }
                  }}>
                  <CardRecordedPrice raw={frontPrice} paymentInfo={paymentInfo} />
                </button>
              ) : <CardRecordedPrice raw={frontPrice} paymentInfo={paymentInfo} />}
              {priceError && <span role="alert" className="text-[10px] text-rose-700 dark:text-rose-300">{priceError}</span>}
              {paymentLabel && <span data-testid="restaurant-front-payment" className={`text-[11px] font-semibold ${paymentInfo.isPaid ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-800 dark:text-amber-300'}`}>{paymentLabel}</span>}
            </>
          )}
        </div>

        <div className="hounigo-ds-actions-group">
          {hasCopilotNotes && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsCopilotOpen(true); }}
              className={`hounigo-ds-action-btn ${hasCopilotNotes ? 'hounigo-ds-action-btn-active-green' : ''}`}
              title="Note per il Copilota"
              aria-label="Note Copilota"
            >
              <span className="relative inline-flex items-center">
                <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-emerald-500 ring-1.5 ring-white dark:ring-slate-900" />
              </span>
              <span className="hounigo-ds-btn-text">Copilota</span>
            </button>
          )}

          {ristorante.telefono && (
            <a
              href={`tel:${ristorante.telefono}`}
              onClick={(e) => e.stopPropagation()}
              className="hounigo-ds-action-btn"
              title={`Chiama il ristorante: ${ristorante.telefono}`}
              aria-label="Chiama il ristorante"
            >
              <span aria-hidden="true">📞</span>
              <span className="hounigo-ds-btn-text">Chiama</span>
            </a>
          )}

          {ristorante.linkPrenotazione && (
            <a
              href={ristorante.linkPrenotazione}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="hounigo-ds-action-btn"
              title="Apri prenotazione tavolo"
              aria-label="Apri prenotazione"
            >
              <span aria-hidden="true">🍽️</span>
              <span className="hounigo-ds-btn-text">Prenota</span>
              <span className="hounigo-ds-btn-arrow text-[10px] opacity-70">↗</span>
            </a>
          )}

          {hasQrOrAttachment && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsAttachmentOpen(true);
              }}
              className="hounigo-ds-action-btn hounigo-ds-action-btn-highlight"
              title="Voucher / Ricevuta prenotazione"
              aria-label="Voucher / Ricevuta prenotazione"
            >
              <span aria-hidden="true">🎟️</span>
              <span className="hounigo-ds-btn-text">Voucher</span>
            </button>
          )}
          {onDuplicate && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onDuplicate(); }}
              className="hounigo-ds-action-btn hounigo-ds-duplicate-icon hidden md:inline-flex"
              title="Duplica questo ristorante"
              aria-label="Duplica ristorante"
            >
              <span aria-hidden="true">📄</span>
              
            </button>
          )}
          {mapTarget && (
            <a
              href={mapUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="hounigo-ds-action-btn"
              title="Apri su Google Maps"
              aria-label="Apri su Google Maps"
            >
              <GoogleMapsIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="hounigo-ds-btn-text">Maps</span>
              <span className="hounigo-ds-btn-arrow text-[10px] opacity-70">↗</span>
            </a>
          )}
        </div>
      </div>

      <UniversalCopilotaModal
        isOpen={isCopilotOpen}
        onClose={() => setIsCopilotOpen(false)}
        title={ristorante.nome || 'Dettaglio'}
        noteCopilota={copilotData}
        mostraNoteInCard={ristorante.mostraNoteInCard}
        canEdit={true}
        onSave={async (notes, showOnCard) => {
          try {
            const updated = {
              ...ristorante,
              noteCopilota: notes.trim(),
              mostraNoteInCard: Boolean(showOnCard),
              updatedAt: Date.now()
            } as any;
            await storageService.saveRistorante(updated);
            if (typeof onUpdate === 'function') onUpdate(updated);
            window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'ristoranti', data: updated } }));
            setIsCopilotOpen(false);
          } catch (e) { console.error(e); }
        }}
      />
      <UniversalAttachmentModal
        isOpen={isAttachmentOpen}
        onClose={() => setIsAttachmentOpen(false)}
        title={`Voucher / Ricevute - ${ristorante.nome}`}
        attachments={ristorante.attachments || []}
        onSave={async (newAttachments) => {
          const updated: Ristorante = {
            ...ristorante,
            attachments: newAttachments,
            updatedAt: Date.now()
          };
          await storageService.saveRistorante(updated);
          if (typeof onUpdate === 'function') onUpdate(updated);
          window.dispatchEvent(new CustomEvent('roadbook_data_mutated', { detail: { action: 'update', entityType: 'ristoranti', data: updated } }));
        }}
      />
    </div>
  );
}
