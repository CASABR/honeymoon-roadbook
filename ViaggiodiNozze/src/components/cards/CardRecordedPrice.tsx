import { useEffect, useRef, useState, type MouseEventHandler } from 'react';
import { formatRecordedCardPrice, resolveCardPaymentBadge, type PricePaymentInfo } from '../../utils/priceHelper';
import { getActiveTripId } from '../../storage/indexedDB';
import { auth } from '../../firebase';

interface Props {
  raw: string | number | null | undefined;
  paymentInfo: PricePaymentInfo;
  onTogglePayment?: MouseEventHandler<HTMLButtonElement>;
  onLongPress?: () => void | Promise<void>;
  label?: string;
  showFree?: boolean;
  cancelled?: boolean;
  cancelledNoCharge?: boolean;
  onOpenCancellation?: () => void | Promise<void>;
  quickRestore?: boolean;
  toggleLabel?: string;
  toggleTitle?: string;
  togglePressed?: boolean;
  displayPrice?: string;
}

/** A completed hold may change layout before the finger releases. The browser
 * can then synthesize a click on the ancestor card rather than this button.
 * Suppress that continuation in capture phase, even if React remounts the badge.
 * A new pointerdown always clears the guard, so the next intentional tap works. */
function protectHoldRelease(pointerId: number) {
  if (typeof window === 'undefined') return;
  let timeout: ReturnType<typeof setTimeout>;
  const cleanup = () => {
    clearTimeout(timeout);
    window.removeEventListener('pointerdown', cleanup, true);
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('pointercancel', released, true);
    window.removeEventListener('click', suppress, true);
    window.removeEventListener('blur', cleanup);
  };
  const released = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    clearTimeout(timeout);
    timeout = setTimeout(cleanup, 1000);
  };
  const suppress = (event: MouseEvent) => {
    // Keyboard activation is not a continuation of the touch.
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    cleanup();
  };
  window.addEventListener('pointerdown', cleanup, true);
  window.addEventListener('pointerup', released, true);
  window.addEventListener('pointercancel', released, true);
  window.addEventListener('click', suppress, true);
  window.addEventListener('blur', cleanup);
  timeout = setTimeout(cleanup, 15000);
}

export default function CardRecordedPrice({ raw, paymentInfo, onTogglePayment, onLongPress, label, showFree = true, cancelled = false, cancelledNoCharge = false, onOpenCancellation, quickRestore = false, toggleLabel, toggleTitle, togglePressed, displayPrice }: Props) {
  const hold = useRef<{ pointer: number; x: number; y: number; start: number } | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipClick = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const renderedTripId = getActiveTripId();
  const renderedUid = auth?.currentUser?.uid;
  const run = async (action: () => void | Promise<void>) => {
    if (pending.current || getActiveTripId() !== renderedTripId || auth?.currentUser?.uid !== renderedUid) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Prezzo non aggiornato. Riprova.'); }
    finally { pending.current = false; setBusy(false); }
  };
  const clearHoldTimer = () => { if (holdTimer.current !== null) clearTimeout(holdTimer.current); holdTimer.current = null; };
  useEffect(() => () => { if (holdTimer.current !== null) clearTimeout(holdTimer.current); }, []);
  const cancelHold = () => { if (hold.current) skipClick.current = true; hold.current = null; clearHoldTimer(); };
  const price = displayPrice ?? formatRecordedCardPrice(raw, paymentInfo);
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
    const status = cancelledNoCharge ? 'Spesa effettiva: zero euro' : paymentInfo.isCurrencyUnresolved ? 'Prezzo annullato. Valuta o cambio da verificare' : 'Prezzo annullato';
    const className = `${base} border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300`;
    if (onOpenCancellation) return <span className="inline-flex min-w-0 flex-col items-start">
      <button type="button" className={className} title={`${status}. ${quickRestore ? 'Tocca per ripristinare e segnare pagato' : 'Tocca per gestire il rimborso'}`}
        aria-label={status + (quickRestore ? '. Ripristina prezzo e segna pagato' : '. Gestisci annullamento')} aria-busy={busy} aria-disabled={busy} data-testid="card-recorded-price"
        style={{ touchAction: 'pan-y', WebkitTouchCallout: 'none', userSelect: 'none' }}
        onContextMenu={event=>{event.preventDefault();event.stopPropagation();}}
        onPointerDown={event => { if (event.isPrimary && event.button === 0 && !pending.current) skipClick.current = false; }}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') skipClick.current = false; }}
        onClick={event => { event.stopPropagation(); if (skipClick.current || pending.current) { skipClick.current = false; return; } void run(onOpenCancellation); }}>
        <span className={cancelledNoCharge ? 'line-through' : undefined}>{price}</span>
      </button>
      {error && <span role="alert" className="text-[10px] text-rose-700 dark:text-rose-300">{error}</span>}
    </span>;
    return <span className={`${base} cursor-default! border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300`}
      title={status} aria-label={`${price}. ${status}`} data-testid="card-recorded-price">{price}</span>;
  }
  const toggle = resolvedPrice ? onTogglePayment : undefined;
  if (toggle || onLongPress) {
    const title = [toggle && (toggleTitle || 'Tocca per confermare o revocare il pagamento'), onLongPress && 'Tieni premuto per annullare il prezzo'].filter(Boolean).join('. ');
    return <span className="inline-flex min-w-0 flex-col items-start">
      <button type="button" className={`${base} ${resolvedPrice ? badge.className : 'border-slate-200 bg-slate-50 text-slate-700'}`}
        aria-label={toggleLabel || `${price}. ${badge.accessibleLabel}`} aria-pressed={toggle ? togglePressed ?? paymentInfo.isPaid : undefined}
        aria-busy={busy} aria-disabled={busy} title={title} aria-description={title}
        aria-keyshortcuts={onLongPress ? 'Shift+Enter' : undefined}
        style={onLongPress ? { touchAction: 'pan-y', WebkitTouchCallout: 'none', userSelect: 'none' } : undefined}
        data-testid="card-recorded-price"
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || pending.current) return;
          skipClick.current = false;
          clearHoldTimer();
          hold.current = onLongPress ? { pointer: event.pointerId, x: event.clientX, y: event.clientY, start: performance.now() } : null;
          if (onLongPress) {
            const started = hold.current;
            holdTimer.current = setTimeout(() => {
              if (!started || hold.current !== started) return;
              hold.current = null;
              holdTimer.current = null;
              skipClick.current = true;
              protectHoldRelease(started.pointer);
              void run(onLongPress);
            }, 650);
          }
        }}
        onPointerMove={event => {
          const start = hold.current;
          if (start?.pointer === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancelHold();
        }}
        onPointerCancel={cancelHold} onPointerLeave={cancelHold}
        onPointerUp={event => {
          const start = hold.current;
          hold.current = null;
          clearHoldTimer();
          if (!onLongPress || start?.pointer !== event.pointerId || performance.now() - start.start < 650) return;
          skipClick.current = true;
          protectHoldRelease(event.pointerId);
          event.stopPropagation();
          void run(onLongPress);
        }}
        onContextMenu={event => {
          if (!onLongPress) return;
          event.preventDefault(); event.stopPropagation();
          if (event.button === 2 && !hold.current) { skipClick.current = true; void run(onLongPress); }
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') skipClick.current = false;
          if (!onLongPress || !event.shiftKey || event.key !== 'Enter' || event.repeat) return;
          event.preventDefault(); event.stopPropagation();
          void run(onLongPress);
        }}
        onClick={event => {
          event.stopPropagation();
          if (pending.current || skipClick.current) { skipClick.current = false; return; }
          if (toggle) void run(() => toggle(event));
        }}>
        {price}
      </button>
      {error && <span role="alert" className="text-[10px] text-rose-700 dark:text-rose-300">{error}</span>}
    </span>;
  }
  const description = paymentInfo.isCurrencyUnresolved ? 'Valuta o cambio da verificare' : label;
  return <span className={`${base} ${resolvedPrice && !label ? badge.className : 'border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'}`}
    title={description} aria-label={description ? `${price}. ${description}` : price} data-testid="card-recorded-price">{price}</span>;
}
