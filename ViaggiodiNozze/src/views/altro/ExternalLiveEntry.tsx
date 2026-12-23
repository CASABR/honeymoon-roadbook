import { useEffect, useRef, useState } from 'react';
import { isKnownLiveTeamBrowser, isLiveStatsEnabled, readLiveNameChoice, recordLiveOpening } from '../../services/liveInsightsService';
import LiveView from './LiveView';
import LiveVisitPrivacy from '../../components/common/LiveVisitPrivacy';
import HounigoLogo from '../../components/common/HounigoLogo';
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
      {entered && <header className="app-mobile-header live-guest-brand relative w-full pb-2">
        <div className="w-full max-w-md md:max-w-2xl lg:max-w-7xl mx-auto flex items-center justify-between lg:px-4">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
            <p className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">
              Hounigo • Live
            </p>
          </div>
        </div>
      </header>}

      <main className="live-guest-workspace w-full max-w-md md:max-w-2xl lg:max-w-7xl mx-auto flex-1 flex flex-col px-4 lg:px-8 pt-1 pb-4" style={entered ? undefined : { paddingTop: "max(var(--app-safe-top, 0px), 1.25rem)", paddingBottom: "max(var(--app-safe-bottom, 0px), 1.25rem)" }}>
        {entered ? (
          <LiveView isStandaloneExternal tripId={tripId}
            guestTripOffer={!excludeFromInsights && !isKnownLiveTeamBrowser(tripId) && <aside aria-label="Scopri HouniGo" className="flex flex-col gap-1 rounded-2xl border border-[#e7dcd1] bg-[#fffaf4] px-3 py-2 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700 dark:bg-slate-800" data-testid="live-create-trip-offer">
              <div className="min-w-0">
                <p className="text-sm font-bold text-[#172033] dark:text-slate-100">Il prossimo viaggio potrebbe essere il tuo.</p>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">Organizzalo come noi, senza impazzire tra mille app.</p>
              </div>
              <a href={import.meta.env.BASE_URL + '?inizia=viaggio'} referrerPolicy="no-referrer" className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-bold text-[#98372f] underline underline-offset-4 dark:text-[#FF9F95]">Scopri HouniGo <span aria-hidden="true">→</span></a>
            </aside>}
            guestFooter={<LiveVisitPrivacy tripId={tripId} excluded={excludeFromInsights} />} />
        ) : (
          <section data-testid="live-first-entry" aria-labelledby="live-entry-title"
            className="mx-auto my-auto flex w-full max-w-[25rem] flex-col items-center overflow-hidden rounded-[1.75rem] border border-[#e7dcd1] bg-[#fffaf4] px-5 pb-5 pt-4 text-center shadow-[0_12px_42px_-24px_rgba(23,32,51,0.28)] sm:px-7 sm:pb-7 sm:pt-6 dark:border-slate-700 dark:bg-slate-800">
            <HounigoLogo size="lg" />
            <span className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-[#f7e9dd] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8b4e3e] dark:bg-slate-700 dark:text-[#ffd0b6]">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#bd554a]"/> LIVE
            </span>
            <svg aria-hidden="true" focusable="false" viewBox="0 0 280 126" className="my-1 block h-auto w-full max-w-[17rem]" fill="none">
              <path d="M37 92C13 65 36 29 86 24S163 13 206 30s60 51 24 74-144 26-193-12Z" fill="#edddc9" opacity=".55"/>
              <path d="M28 103L82 57l23 18 42-49 61 77H28Z" fill="#e1e9e3"/>
              <path d="m105 75 42-49 16 21-16-8-15 18-8-3-19 21Z" fill="#fffaf4"/>
              <path d="M45 95c35 1 36-49 81-39 42 9 10 54 62 44 24-5 41-23 45-45" stroke="#ad6b57" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="2 7"/>
              <circle cx="45" cy="95" r="7" fill="#fffaf4" stroke="#172033" strokeWidth="2.5"/>
              <circle cx="45" cy="95" r="2" fill="#172033"/>
              <path d="M232 19c-10 0-18 7.8-18 17.4 0 12.2 18 29.6 18 29.6s18-17.4 18-29.6c0-9.6-8-17.4-18-17.4Z" fill="#bd554a"/>
              <circle cx="232" cy="36" r="6" fill="#fffaf4"/>
              <circle cx="63" cy="33" r="10" fill="#e5b46d"/>
              <path d="M180 20h15m-7.5-7.5v15" stroke="#c19b78" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
            <h1 id="live-entry-title" className="mt-1 max-w-[19rem] text-[clamp(1.6rem,6.8vw,2rem)] leading-[1.12] font-extrabold tracking-[-0.035em] text-[#172033] dark:text-slate-100">Viaggia con noi, anche da casa.</h1>
            <p className="mb-5 mt-3 max-w-[17rem] text-sm leading-relaxed text-slate-600 dark:text-slate-300">Foto, tappe e aggiornamenti. Non serve registrarsi.</p>
            <button type="button" onClick={enter}
              className="min-h-12 w-full rounded-xl bg-[#172033] px-4 text-base font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#bd554a] dark:bg-slate-700">
              Entra nel LIVE
            </button>
            <a href={import.meta.env.BASE_URL + 'privacy.html#privacy-e-condizioni-live'}
              className="mt-2 inline-flex min-h-11 items-center px-2 text-sm font-semibold text-slate-700 underline underline-offset-2 dark:text-slate-200">
              Privacy e condizioni
            </a>
          </section>
        )}
      </main>

    </div>
  );
}
