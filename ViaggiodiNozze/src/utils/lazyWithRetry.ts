import React, { lazy } from 'react';

/** A failed module is cached by WebKit for this document. Retry once with a fresh document,
 * exclusively for the public LIVE page. Never clear offline data or restart an editor. */
export function recoverGuestModuleFailure(error: unknown): boolean {
  if (typeof window === 'undefined' || !navigator.onLine) return false;
  const url = new URL(window.location.href);
  const external = ['1', 'true'].includes(url.searchParams.get('live') || '') ||
    url.searchParams.get('view') === 'live';
  if (!external || !(url.searchParams.get('tripId') || url.searchParams.get('trip'))) return false;
  const message = error instanceof Error ? error.message : String(error || '');
  if (!/importing a module script failed|failed to fetch dynamically imported module|error loading dynamically imported module|loading chunk [\w-]+ failed|unable to preload css/i.test(message)) return false;
  try {
    const key = 'hounigo_guest_module_recovery_at';
    const now = Date.now();
    const previous = Number(sessionStorage.getItem(key) || 0);
    if (previous > 0 && now - previous < 120_000) return false;
    sessionStorage.setItem(key, String(now));
    url.searchParams.set('_liveRefresh', String(now));
    window.location.replace(url.href);
    return true;
  } catch {
    // If session storage is unavailable, do not risk an automatic reload loop.
    return false;
  }
}

/**
 * Wrapper attorno a React.lazy con meccanismo di retry automatico.
 * Risolve i fallimenti temporanei di dynamic import (es. network jitter,
 * invalidazione cache Vite o chunk splitting asincrono).
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  componentImport: () => Promise<{ default: T }>,
  componentName: string = 'Modulo'
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await componentImport();
    } catch (error) {
      console.warn(`[Hounigo] Primo tentativo di caricamento fallito per ${componentName}, retry in corso...`, error);
      try {
        // Breve pausa prima del retry per consentire la sincronizzazione del bundler/rete
        await new Promise((resolve) => setTimeout(resolve, 250));
        return await componentImport();
      } catch (retryError) {
        console.error(`[Hounigo] Impossibile caricare il componente ${componentName} dopo il retry:`, retryError);
        recoverGuestModuleFailure(retryError);
        throw retryError;
      }
    }
  });
}
