const KEY = 'hounigo_guest_author_name';
let memoryName = '';
export function cleanGuestName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0,40) : '';
}
export function readGuestName(): string {
  if (typeof window === 'undefined') return '';
  try { const saved = window.localStorage.getItem(KEY); if (saved !== null) return memoryName = cleanGuestName(saved); } catch {}
  try { const saved = window.sessionStorage.getItem(KEY); if (saved !== null) return memoryName = cleanGuestName(saved); } catch {}
  return memoryName;
}
export function rememberGuestName(value: string): string {
  const name = cleanGuestName(value);
  memoryName = name;
  if (typeof window !== 'undefined') {
    // Browser-local only; no cross-device fingerprinting or public name directory.
    try { window.localStorage.setItem(KEY,name); } catch {}
    try { window.sessionStorage.setItem(KEY,name); } catch {}
  }
  return name;
}
export const GUEST_NAME_STORAGE_KEY = KEY;
