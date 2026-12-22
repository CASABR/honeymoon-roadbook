import { useState } from 'react';
import type { MouseEventHandler } from 'react';
import { canQuickCancelActivity, cancellationPayment, priceEntityAsActivity, type PriceCategory, type PriceEntity } from '../../utils/activityCancellation';
import type { PricePaymentInfo } from '../../utils/priceHelper';
import { storageService } from '../../storage/storageService';
import CardRecordedPrice from './CardRecordedPrice';
import ActivityCancellationDialog from '../modals/ActivityCancellationDialog';

/** A single price gesture for every privately visible itinerary or expense amount. */
export default function ManagedCardPrice<T extends PriceEntity>({ category, entity, raw, paymentInfo, canEdit, onUpdate, onTogglePayment, toggleLabel, toggleTitle, togglePressed, displayPrice }: {
  category: PriceCategory; entity: T; raw: string | number | null | undefined; paymentInfo?: PricePaymentInfo;
  canEdit: boolean; onUpdate?: (updated: T) => void; onTogglePayment?: MouseEventHandler<HTMLButtonElement>;
  toggleLabel?: string; toggleTitle?: string; togglePressed?: boolean; displayPrice?: string;
}) {
  const [opened, setOpened] = useState<T | null>(null);
  const adapted = priceEntityAsActivity(category, entity);
  const payment = paymentInfo ?? cancellationPayment(adapted);
  const quickRestore = entity.cancellation?.refundStatus === 'nessun_addebito' &&
    canQuickCancelActivity({ ...adapted, cancellation: null }) &&
    !entity.cancellation.paidEurCents && !entity.cancellation.refundEurCents;
  const restore = async () => {
    if (!canEdit || !entity.cancellation) return;
    if (!quickRestore) { setOpened(entity); return; }
    const updated = await storageService.setPriceCancellation(category, entity, null);
    onUpdate?.(updated);
  };
  const cancel = async () => {
    if (!canEdit || entity.cancellation) return;
    if (!canQuickCancelActivity(adapted)) { setOpened(entity); return; }
    const updated = await storageService.setPriceCancellation(category, entity, { reason: 'viaggiatore', refundStatus: 'nessun_addebito' }, { requireUnpaid: true });
    onUpdate?.(updated);
  };
  return <>
    <CardRecordedPrice raw={raw} paymentInfo={payment} cancelled={Boolean(entity.cancellation)}
      cancelledNoCharge={entity.cancellation?.refundStatus === 'nessun_addebito'}
      quickRestore={quickRestore}
      onOpenCancellation={canEdit && entity.cancellation ? restore : undefined}
      onTogglePayment={canEdit && !entity.cancellation ? onTogglePayment : undefined}
      onLongPress={canEdit && !entity.cancellation && !payment.isFree && !payment.isPackageIncluded ? cancel : undefined}
      toggleLabel={toggleLabel} toggleTitle={toggleTitle} togglePressed={togglePressed} displayPrice={displayPrice} />
    {opened && canEdit && <ActivityCancellationDialog activity={priceEntityAsActivity(category, opened)} genericPrice={category !== 'attivita'}
      onClose={() => setOpened(null)} saveCancellation={async value => {
        const updated = await storageService.setPriceCancellation(category, opened, value);
        onUpdate?.(updated);
        return priceEntityAsActivity(category, updated);
      }} onSaved={() => setOpened(null)} />}
  </>;
}
