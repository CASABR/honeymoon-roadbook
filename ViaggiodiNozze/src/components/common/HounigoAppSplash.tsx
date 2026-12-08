import { useCallback, useEffect, useRef, useState } from 'react';
import HounigoMotionLogo from './HounigoMotionLogo';

const SPLASH_SEEN_KEY = 'hounigo_motion_splash_seen_v1';

function shouldPlaySplash(): boolean {
  if (typeof window === 'undefined' || new URLSearchParams(window.location.search).get('identityDiagnostics') === '1') return false;
  try {
    // Migrate earlier installs without replaying the introduction after the update.
    return localStorage.getItem(SPLASH_SEEN_KEY) !== '1' &&
      localStorage.getItem('houni_onboarding_completed_v1') !== 'true' &&
      localStorage.getItem('walkthrough_seen') !== 'true' &&
      sessionStorage.getItem(SPLASH_SEEN_KEY) !== '1';
  } catch {
    // Storage denied: navigating straight to the app is safer than replaying.
    return false;
  }
}

export default function HounigoAppSplash() {
  const [isVisible, setIsVisible] = useState(shouldPlaySplash);
  const [isLeaving, setIsLeaving] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isVisible) return;
    try {
      localStorage.setItem(SPLASH_SEEN_KEY, '1');
      sessionStorage.setItem(SPLASH_SEEN_KEY, '1');
    } catch {}
  }, [isVisible]);

  useEffect(() => () => {
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
  }, []);

  const finish = useCallback(() => {
    setIsLeaving(true);
    if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    exitTimerRef.current = window.setTimeout(() => setIsVisible(false), 180);
  }, []);

  if (!isVisible) return null;

  return (
    <div className={`hounigo-app-splash ${isLeaving ? 'is-leaving' : ''}`} data-testid="hounigo-app-splash">
      <div className="hounigo-app-splash__brand">
        <HounigoMotionLogo animate theme="inherit" label="Hounigo" onFinished={finish} />
      </div>
      <button type="button" onClick={finish} className="hounigo-app-splash__skip" aria-label="Salta animazione iniziale">
        Salta
      </button>
    </div>
  );
}
