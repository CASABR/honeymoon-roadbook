import { useEffect, useRef, useState } from 'react';
import { recordLiveOpening, LIVE_INSIGHTS_OPT_OUT } from '../../services/liveInsightsService';
import { getVerifiedTripAuth } from '../../utils/useAuthIdentity';
import LiveView from './LiveView';
import StartupReady from '../../components/common/StartupReady';

export default function ExternalLiveEntry({ tripId, excludeFromInsights = false }: { tripId: string; excludeFromInsights?: boolean }) {
  const [optedOut, setOptedOut] = useState(() => {
    try { return localStorage.getItem(LIVE_INSIGHTS_OPT_OUT) === '1'; } catch { return true; }
  });
  const lastRecorded = useRef<string | null>(null);
  useEffect(() => {
    const whenVisible = () => {
      if (excludeFromInsights || document.visibilityState !== 'visible' || !navigator.onLine || lastRecorded.current === tripId) return;
      const verifiedRole = getVerifiedTripAuth(tripId)?.role;
      if (verifiedRole === 'owner' || verifiedRole === 'copilota') return;
      lastRecorded.current = tripId;
      void recordLiveOpening(tripId).catch(() => undefined);
    };
    document.addEventListener('visibilitychange',whenVisible);
    window.addEventListener('online',whenVisible);
    const timer = window.setTimeout(whenVisible, 600);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',whenVisible);
      window.removeEventListener('online',whenVisible);
    };
  },[tripId,excludeFromInsights]);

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

      <main className="live-guest-workspace w-full max-w-md md:max-w-2xl lg:max-w-7xl mx-auto flex-1 flex flex-col px-4 lg:px-8 pt-1 pb-10">
        <LiveView isStandaloneExternal tripId={tripId} />
        <details className="mt-4 text-xs text-slate-500 dark:text-slate-400">
          <summary className="min-h-11 cursor-pointer py-3">Privacy delle statistiche LIVE</summary>
          <p>HouniGo conta le aperture di questa pagina e stima il numero di browser diversi con un codice casuale dedicato al viaggio, usato per 7 giorni. L’organizzatore vede solo totali per giorno. Il codice non è collegato a nomi, account, messaggi o visite ad altri siti. <a className="font-semibold underline" href={import.meta.env.BASE_URL + 'privacy.html#statistiche-live'}>Informativa completa</a>.</p>
          <label className="mt-1 flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={optedOut} onChange={(event) => {
              const next=event.currentTarget.checked;
              try {
                if (next) {
                  localStorage.setItem(LIVE_INSIGHTS_OPT_OUT,'1');
                  localStorage.removeItem(`hounigo_live_visit_v1:${tripId}`);
                } else localStorage.removeItem(LIVE_INSIGHTS_OPT_OUT);
                setOptedOut(next);
              } catch {}
            }} /> Escludi le mie visite future
          </label>
        </details>
      </main>
    </div>
  );
}
