// Social apps append attribution fields to public links. Permit only known
// campaign keys, never invitation, trip, role, or token parameters.
const socialTrackingKeys = new Set(['fbclid', 'igsh', 'igshid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id']);
export function isPublicTripEntry(search: string, hash: string): boolean {
  const params = new URLSearchParams(search);
  return !hash && params.getAll('inizia').length === 1 && params.get('inizia') === 'viaggio' &&
    Array.from(params.keys()).every(key => key === 'inizia' || socialTrackingKeys.has(key));
}

// Deliberately recognize only named social webviews, not Safari/Chrome or PWA.
export function isEmbeddedSocialBrowser(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /Instagram|FBAN|FBAV|FB_IAB|FB4A|FBAN\/Messenger/i.test(userAgent);
}

export const SOCIAL_BROWSER_HELP = 'Per accedere con Google, apri questa pagina nel browser del telefono: tocca ⋯ in alto in Instagram o Facebook e scegli “Apri nel browser esterno” (Safari o Chrome).';
