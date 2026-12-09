import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  grantLiveNameChoice, isKnownLiveTeamBrowser, liveStatsPrivacyRestricted,
  LIVE_INSIGHTS_OPT_OUT, readLiveNameChoice, recordLiveOpening,
} from '../../services/liveInsightsService';
import { cleanGuestName, readGuestName } from '../../utils/liveGuestIdentity';
import LiveView from './LiveView';
import LiveVisitPrivacy from '../../components/common/LiveVisitPrivacy';
import StartupReady from '../../components/common/StartupReady';

export default function ExternalLiveEntry({ tripId, excludeFromInsights = false }: { tripId: string; excludeFromInsights?: boolean }) {
  return <GuestLive key={tripId} tripId={tripId} excludeFromInsights={excludeFromInsights} />;
}

function GuestLive({ tripId, excludeFromInsights }: { tripId: string; excludeFromInsights: boolean }) {
  const welcomeKey = `hounigo_live_welcome_v1:${tripId}`;
  const [welcome, setWelcome] = useState(() => {
    if (excludeFromInsights || isKnownLiveTeamBrowser(tripId) || readLiveNameChoice(tripId)) return false;
    try {
      return localStorage.getItem(welcomeKey) !== '1' && localStorage.getItem(LIVE_INSIGHTS_OPT_OUT) !== '1';
    } catch { return false; }
  });
  const firstEntry = useRef(welcome);
  const allowShare = !liveStatsPrivacyRestricted();
  const [share, setShare] = useState(false);
  const [name, setName] = useState(() => welcome && allowShare ? cleanGuestName(readGuestName()) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!welcome || !element || element.open) return;
    if (typeof element.showModal === 'function') {
      element.showModal();
      heading.current?.focus();
    } else {
      // Older browsers can still open the shared trip.
      setWelcome(false);
    }
  }, [welcome]);

  const enter = () => {
    try { localStorage.setItem(welcomeKey, '1'); } catch {}
    dialog.current?.close();
    setWelcome(false);
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving.current) return;
    if (!share || !allowShare) { enter(); return; }
    const clean = cleanGuestName(name);
    if (!clean) { setError('Scrivi il nome da mostrare, oppure togli la spunta.'); return; }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await grantLiveNameChoice(tripId, clean);
      enter();
    } catch {
      setError('Non siamo riusciti a salvare il nome. Togli la spunta per entrare subito.');
    } finally { saving.current = false; setBusy(false); }
  };

  const lastRecorded = useRef<string | null>(null);
  useEffect(() => {
    if (welcome) return;
    const whenVisible = () => {
      if (excludeFromInsights || document.visibilityState !== 'visible' || !navigator.onLine || lastRecorded.current === tripId) return;
      if (isKnownLiveTeamBrowser(tripId)) return;
      lastRecorded.current = tripId;
      void recordLiveOpening(tripId, !firstEntry.current).catch(() => undefined);
    };
    document.addEventListener('visibilitychange',whenVisible);
    window.addEventListener('online',whenVisible);
    const timer = window.setTimeout(whenVisible, 600);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',whenVisible);
      window.removeEventListener('online',whenVisible);
    };
  },[tripId,excludeFromInsights,welcome]);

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
        {!welcome && <LiveVisitPrivacy tripId={tripId} excluded={excludeFromInsights} />}
      </main>

      {welcome && <dialog ref={dialog} aria-labelledby="live-welcome-title" aria-describedby="live-welcome-intro"
        onCancel={event => { event.preventDefault(); if (!saving.current) enter(); }}
        className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-sm overflow-y-auto overscroll-contain rounded-2xl bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-50"
      >
        <form onSubmit={submit} className="space-y-3">
          <h1 id="live-welcome-title" ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">Benvenuto nel LIVE</h1>
          <p id="live-welcome-intro" className="text-sm leading-5">
            Puoi guardare tutto senza inserire il nome. Per commentare, scrivere o lasciare una reazione, ti chiederemo il nome quando lo fai.
          </p>
          {allowShare && <>
            <label className="flex min-h-11 items-center gap-3 rounded-xl bg-slate-100 px-3 py-2 text-sm dark:bg-slate-800">
              <input type="checkbox" className="size-5 shrink-0" checked={share} disabled={busy}
                onChange={event => { setShare(event.currentTarget.checked); setError(''); }} />
              <span>Mostra il mio nome a chi organizza quando apro il LIVE <span className="text-xs">(facoltativo)</span></span>
            </label>
            {share && <div className="space-y-1">
              <label className="block text-sm" htmlFor="live-welcome-name">Nome da mostrare</label>
              <input id="live-welcome-name" type="text" value={name} onChange={event => setName(event.currentTarget.value)}
                maxLength={40} disabled={busy} autoComplete="nickname"
                className="min-h-11 w-full rounded-lg border border-slate-400 bg-transparent px-3 text-base" />
              <p className="text-xs leading-4">Solo nelle statistiche, dalle prossime visite. Puoi cambiare scelta in «Privacy delle visite».</p>
            </div>}
          </>}
          {error && <p role="alert" className="text-sm font-semibold text-rose-700 dark:text-rose-300">{error}</p>}
          <button type="submit" disabled={busy} className="min-h-11 w-full rounded-xl bg-slate-900 px-4 font-bold text-white disabled:opacity-60 dark:bg-white dark:text-slate-900">
            {busy ? 'Salvataggio…' : 'Entra nel LIVE'}
          </button>
          <a className="block w-fit text-xs underline" href={import.meta.env.BASE_URL+'privacy.html#statistiche-live'} target="_blank" rel="noopener noreferrer">Privacy delle visite</a>
        </form>
      </dialog>}
    </div>
  );
}
