import { useEffect, useRef, useState } from 'react';
import { isKnownLiveTeamBrowser, isLiveStatsEnabled, readLiveNameChoice, recordLiveOpening } from '../../services/liveInsightsService';
import LiveView from './LiveView';
import LiveVisitPrivacy from '../../components/common/LiveVisitPrivacy';
import StartupReady from '../../components/common/StartupReady';

export default function ExternalLiveEntry({ tripId, excludeFromInsights = false }: { tripId: string; excludeFromInsights?: boolean }) {
  return <GuestLive key={tripId} tripId={tripId} excludeFromInsights={excludeFromInsights} />;
}

function GuestLive({ tripId, excludeFromInsights }: { tripId: string; excludeFromInsights: boolean }) {
  const entryKey = `hounigo_live_guest_entered_v1:${tripId}`;
  const [entered, setEntered] = useState(() => {
    if (excludeFromInsights || isKnownLiveTeamBrowser(tripId)) return true;
    try { return localStorage.getItem(entryKey) === '1'; } catch { return false; }
  });
  const statsOnEntry = useRef(isLiveStatsEnabled(tripId));
  const namedChoiceOnEntry = useRef(Boolean(readLiveNameChoice(tripId)?.confirmedForStats));
  const enter = () => {
    try { localStorage.setItem(entryKey, '1'); } catch { /* Storage is not required to view the LIVE. */ }
    setEntered(true);
  };

  const lastRecorded = useRef<string | null>(null);
  useEffect(() => {
    if (!entered || excludeFromInsights || !statsOnEntry.current) return;
    const whenVisible = () => {
      if (excludeFromInsights || document.visibilityState !== 'visible' || !navigator.onLine || lastRecorded.current === tripId) return;
      if (isKnownLiveTeamBrowser(tripId)) return;
      lastRecorded.current = tripId;
      void recordLiveOpening(tripId, namedChoiceOnEntry.current).catch(() => undefined);
    };
    document.addEventListener('visibilitychange',whenVisible);
    window.addEventListener('online',whenVisible);
    const timer = window.setTimeout(whenVisible, 600);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',whenVisible);
      window.removeEventListener('online',whenVisible);
    };
  },[tripId,excludeFromInsights,entered]);

  return (
    <div className="app-safe-shell min-h-screen bg-slate-50 dark:bg-slate-900 text-slate-900 dark:text-slate-100 flex flex-col items-center selection:bg-rose-500 selection:text-white font-sans antialiased live-guest-shell">
      <StartupReady />
      <div aria-hidden="true" className="live-guest-safe-mask" />
      <header className="app-mobile-header live-guest-brand relative w-full pb-2">
        <div className="w-full max-w-md md:max-w-2xl lg:max-w-7xl mx-auto flex items-center justify-between lg:px-4">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
            <p className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">
              Hounigo • Live
            </p>
          </div>
        </div>
      </header>

      <main className="live-guest-workspace w-full max-w-md md:max-w-2xl lg:max-w-7xl mx-auto flex-1 flex flex-col px-4 lg:px-8 pt-1 pb-4">
        {entered ? (
          <LiveView isStandaloneExternal tripId={tripId}
            guestFooter={<LiveVisitPrivacy tripId={tripId} excluded={excludeFromInsights} />} />
        ) : (
          <section data-testid="live-first-entry" aria-label="Ingresso LIVE"
            className="mx-auto mt-8 flex w-full max-w-sm flex-col items-center gap-1 rounded-2xl border border-slate-200 bg-white px-4 py-4 text-center dark:border-slate-700 dark:bg-slate-800">
            <button type="button" onClick={enter}
              className="min-h-11 w-full rounded-xl bg-[#172033] px-4 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#bd554a] dark:bg-slate-700">
              Entra nel LIVE
            </button>
            <a href={import.meta.env.BASE_URL + 'privacy.html#privacy-e-condizioni-live'}
              className="inline-flex min-h-11 items-center px-2 text-xs font-semibold text-slate-700 underline dark:text-slate-200">
              Privacy e condizioni
            </a>
          </section>
        )}
      </main>

    </div>
  );
}
