/** Shared by the entry point and router so every LIVE link opens without the intro overlay. */
export function isExternalLiveLocation({ search, hash }: Pick<Location, 'search' | 'hash'>): boolean {
  const params = new URLSearchParams(search);
  return params.get('live') === '1' || params.get('live') === 'true'
    || params.get('view') === 'live' || hash.toLowerCase().includes('live');
}
