import { useEffect } from 'react';

/** Report actual route commit, not the mounting of a Suspense spinner. */
export default function StartupReady() {
  useEffect(() => {
    window.dispatchEvent(new Event('hounigo:startup-ready'));
  }, []);
  return null;
}
