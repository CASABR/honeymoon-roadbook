import { useRef, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';

// A single preference for this browser, not a visit counter or a trip identifier.
const DISMISSED_UNTIL_KEY = 'hounigo_live_invitation_dismissed_until_v1';
const DISMISS_FOR_MS = 4 * 24 * 60 * 60 * 1000;

function wasRecentlyDismissed(): boolean {
  try {
    const until = Number(localStorage.getItem(DISMISSED_UNTIL_KEY));
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

/** A non-blocking invitation in the guest LIVE's scrolling content. */
export default function LiveTripInvitation() {
  const [dismissed, setDismissed] = useState(wasRecentlyDismissed);
  const linkRef = useRef<HTMLAnchorElement>(null);

  const dismiss = (keyboard: boolean) => {
    try {
      localStorage.setItem(DISMISSED_UNTIL_KEY, String(Date.now() + DISMISS_FOR_MS));
    } catch { /* The invitation remains dismissible even without browser storage. */ }
    if (keyboard) linkRef.current?.focus({ preventScroll: true });
    setDismissed(true);
  };

  const href = import.meta.env.BASE_URL + '?inizia=viaggio';
  return (
    <aside aria-label="Scopri HouniGo" data-testid="live-create-trip-offer" data-mode={dismissed ? 'compact' : 'banner'}
      className={dismissed
        ? 'flex justify-end text-slate-600 dark:text-slate-300'
        : 'flex min-w-0 items-center gap-1 rounded-2xl border border-[#172033]/15 bg-[#172033] p-1.5 text-white shadow-sm dark:border-slate-600'}>
      <a ref={linkRef} href={href} referrerPolicy="no-referrer" aria-label="Crea il tuo viaggio con HouniGo"
        className={dismissed
          ? 'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-bold text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#98372f] dark:text-slate-200'
          : 'flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl p-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF9F95] sm:gap-3'}>
        <img src={`${import.meta.env.BASE_URL}pwa-192x192.png`} alt="" width={dismissed ? 18 : 34} height={dismissed ? 18 : 34}
          className={dismissed ? 'size-[18px] shrink-0 rounded-[5px]' : 'size-[34px] shrink-0 rounded-lg bg-white'} />
        <span className={dismissed ? '' : 'min-w-0 flex-1'}>
          {!dismissed && <span className="block text-sm font-extrabold leading-tight text-white">Il prossimo viaggio è il tuo.</span>}
          <span className={dismissed ? 'underline underline-offset-2' : 'mt-0.5 inline-flex flex-wrap items-center gap-1 text-[13px] font-bold leading-tight text-[#FFB3A7]'}>
            Crea il tuo viaggio
          </span>
        </span>
        <ArrowUpRight aria-hidden="true" className={`shrink-0 ${dismissed ? 'size-3.5' : 'size-4 text-[#FFB3A7]'}`} />
      </a>
      {!dismissed && <button type="button" aria-label="Nascondi l’invito per quattro giorni" onClick={event => dismiss(event.detail === 0)}
        className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-xl text-slate-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF9F95]">
        <X aria-hidden="true" className="size-5" />
      </button>}
    </aside>
  );
}
