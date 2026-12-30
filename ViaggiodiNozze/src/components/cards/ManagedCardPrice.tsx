import { useState } from 'react';
import { useConfirmedPriceEntity } from './useConfirmedPriceEntity';
import type { Ristorante } from '../../types';
import { canQuickCancelActivity, cancellationPayment, priceEntityAsActivity, type PriceCategory, type PriceEntity } from '../../utils/activityCancellation';
import type { PricePaymentInfo } from '../../utils/priceHelper';
import { storageService } from '../../storage/storageService';
import CardRecordedPrice from './CardRecordedPrice';
import ActivityCancellationDialog from '../modals/ActivityCancellationDialog';

/** A single price gesture for every privately visible itinerary or expense amount. */
export default function ManagedCardPrice<T extends PriceEntity>({ category, entity, raw, paymentInfo, canEdit, onUpdate, allowToggle, toggleLabel, toggleTitle, togglePressed, displayPrice }: {
  category: PriceCategory; entity: T; raw: string | number | null | undefined; paymentInfo?: PricePaymentInfo;
  canEdit: boolean; onUpdate?: (updated: T) => void; allowToggle?: boolean;
  toggleLabel?: string; toggleTitle?: string; togglePressed?: boolean; displayPrice?: string;
}) {
  const [opened, setOpened] = useState<T | null>(null);
  const [current,commitLocal,isCurrentScope,resetLocal] = useConfirmedPriceEntity(entity, category);
  const publish = (updated:T) => { commitLocal(updated); onUpdate?.(updated); };
  const adapted = priceEntityAsActivity(category, current);
  const payment = current === entity && paymentInfo ? paymentInfo : cancellationPayment(adapted);
  const restaurantConfirm = category === 'ristoranti' && !payment.isPaid && payment.paidNum === 0;
  const toggle = async () => {
    try {
      const updated = restaurantConfirm
        ? await storageService.toggleRestaurantPriceConfirmation(current as Ristorante) as T
        : await storageService.togglePricePayment(category,current);
      publish(updated);
    } catch (error) { resetLocal(); throw error; }
  };
  const quickRestore = current.cancellation?.refundStatus === 'nessun_addebito' &&
    canQuickCancelActivity({ ...adapted, cancellation: null }) &&
    !current.cancellation.paidEurCents && !current.cancellation.refundEurCents;
  const restore = async () => {
    if (!canEdit || !current.cancellation) return;
    if (!quickRestore) { setOpened(current); return; }
    try {
      const updated = await storageService.setPriceCancellation(category, current, null, { restorePaid: true });
      publish(updated);
    } catch (error) { resetLocal(); throw error; }
  };
  const cancel = async () => {
    if (!canEdit || current.cancellation) return;
    if (!canQuickCancelActivity(adapted)) { setOpened(current); return; }
    try {
      const updated = await storageService.setPriceCancellation(category, current, { reason: 'viaggiatore', refundStatus: 'nessun_addebito' }, { requireUnpaid: true });
      publish(updated);
    } catch (error) { resetLocal(); throw error; }
  };
  return <>
    <CardRecordedPrice raw={raw} paymentInfo={payment} isCurrentScope={isCurrentScope} cancelled={Boolean(current.cancellation)}
      cancelledNoCharge={current.cancellation?.refundStatus === 'nessun_addebito'}
      quickRestore={quickRestore}
      onOpenCancellation={canEdit && current.cancellation ? restore : undefined}
      onTogglePayment={canEdit && !current.cancellation && allowToggle && !payment.isTotalUnknown ? toggle : undefined}
      onLongPress={canEdit && !current.cancellation && !payment.isFree && !payment.isPackageIncluded ? cancel : undefined}
      toggleLabel={current === entity ? toggleLabel : undefined} toggleTitle={current === entity ? toggleTitle : undefined} togglePressed={current === entity ? togglePressed : restaurantConfirm ? (current as Ristorante).costEstimated === false : payment.isPaid} displayPrice={displayPrice} />
    {opened && canEdit && <ActivityCancellationDialog activity={priceEntityAsActivity(category, opened)} genericPrice={category !== 'attivita'}
      onClose={() => setOpened(null)} saveCancellation={async value => {
        const updated = await storageService.setPriceCancellation(category, opened, value);
        publish(updated);
        return priceEntityAsActivity(category, updated);
      }} onSaved={() => setOpened(null)} />}
  </>;
}
