import LiveView from './LiveView';
import StartupReady from '../../components/common/StartupReady';

export default function ExternalLiveEntry({ tripId }: { tripId: string }) {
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
      </main>
    </div>
  );
}
