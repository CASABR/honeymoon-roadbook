import type { MouseEventHandler } from 'react';
import { formatRecordedCardPrice, resolveCardPaymentBadge, type PricePaymentInfo } from '../../utils/priceHelper';

interface Props {
  raw: string | number | null | undefined;
  paymentInfo: PricePaymentInfo;
  onTogglePayment?: MouseEventHandler<HTMLButtonElement>;
  label?: string;
  showFree?: boolean;
  cancelled?: boolean;
}

export default function CardRecordedPrice({ raw, paymentInfo, onTogglePayment, label, showFree = true, cancelled = false }: Props) {
  const price = formatRecordedCardPrice(raw, paymentInfo);
  if (!price && paymentInfo.isPackageIncluded) {
    return <span className="text-xs font-extrabold uppercase tracking-wide text-sky-800 dark:text-sky-300">Incluso</span>;
  }
  if (!price && showFree && /^(gratis|gratuito|free)$/i.test(String(raw ?? '').trim())) {
    return <span className="text-xs font-extrabold uppercase tracking-wide text-slate-600 dark:text-slate-300">Gratuito</span>;
  }
  if (!price) return null;
  const badge = resolveCardPaymentBadge(paymentInfo);
  const resolvedPrice = !paymentInfo.isCurrencyUnresolved && !paymentInfo.isFree && paymentInfo.costNum > 0;
  const base = 'hounigo-ds-pay-badge font-mono';
  if (cancelled) {
    const status = paymentInfo.isCurrencyUnresolved ? 'Attività annullata. Valuta o cambio da verificare' : 'Attività annullata';
    return <span className={`${base} cursor-default! border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300`}
      title={status} aria-label={`${price}. ${status}`} data-testid="card-recorded-price">{price}</span>;
  }
  if (resolvedPrice && onTogglePayment) return (
    <button type="button" className={`${base} ${badge.className}`} aria-label={`${price}. ${badge.accessibleLabel}`}
      title="Tocca per invertire stato: Saldato / Da saldare" onClick={onTogglePayment} data-testid="card-recorded-price">
      {price}
    </button>
  );
  const description = paymentInfo.isCurrencyUnresolved ? 'Valuta o cambio da verificare' : label;
  return <span className={`${base} ${resolvedPrice && !label ? badge.className : 'border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'}`}
    title={description} aria-label={description ? `${price}. ${description}` : price} data-testid="card-recorded-price">{price}</span>;
}
