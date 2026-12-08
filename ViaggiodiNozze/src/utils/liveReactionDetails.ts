export type LiveReactionNames = { names: Array<{ name: string; source: string }>; truncated: boolean };

type ResponseLike = Pick<Response, 'ok' | 'status' | 'json'>;
type ReadOptions = {
  fetchAuthorized: (signal: AbortSignal) => Promise<ResponseLike>;
  readLegacy?: () => Promise<LiveReactionNames>;
  checkSession: () => void;
  expectedCount: number;
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** The server checks privileges; a local Firestore lookup must not delay it.
 * One deadline covers token, network, JSON and the optional legacy fallback.
 * An authorization or rate-limit refusal is final. */
export async function readLiveReactionNames(options: ReadOptions): Promise<LiveReactionNames> {
  const request = new AbortController();
  const cancel = () => request.abort();
  const timeoutMessage = 'Il LIVE non ha risposto in tempo. Riprova.';
  const expired = () => new Error(options.signal?.aborted ? 'Richiesta chiusa.' : timeoutMessage);
  options.signal?.addEventListener('abort',cancel,{once:true});
  if (options.signal?.aborted) cancel();
  const timer = setTimeout(cancel, options.timeoutMs ?? 8000);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(expired());
    if (request.signal.aborted) onAbort();
    else request.signal.addEventListener('abort',onAbort,{once:true});
  });
  const result = (value: LiveReactionNames) => {
    options.checkSession();
    return {...value,truncated:value.truncated || value.names.length < options.expectedCount};
  };
  let primary: LiveReactionNames | undefined;
  try {
    let response: ResponseLike | undefined;
    let backendError: unknown;
    try {
      response = await Promise.race([Promise.resolve().then(() => {
        if (request.signal.aborted) throw expired();
        return options.fetchAuthorized(request.signal);
      }),aborted]);
      const body = await Promise.race([response.json(),aborted]).catch(error => {
        if(request.signal.aborted) throw error;
        return {};
      });
      if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : 'Elenco reazioni non disponibile.');
      if (!Array.isArray(body?.names)) throw new Error('Risposta del LIVE incompleta.');
      primary = {
        names:body.names.filter((row: any) => typeof row?.name==='string' && typeof row?.source==='string'),
        truncated:body.truncated===true,
      };
      if (!options.readLegacy || (primary.names.length >= options.expectedCount && primary.names.every(row => Boolean(row.name)))) {
        return result(primary);
      }
    } catch (error) {
      if (request.signal.aborted) throw expired();
      options.checkSession();
      if ((response && [400,401,403,429].includes(response.status)) || !options.readLegacy) throw error;
      backendError = error;
    }
    options.checkSession();
    try {
      const legacy = await Promise.race([options.readLegacy!(),aborted]);
      if (primary && primary.names.length >= legacy.names.length
        && primary.names.filter(row=>row.name).length >= legacy.names.filter(row=>row.name).length) return result(primary);
      return result(legacy);
    } catch (error) {
      options.checkSession();
      if (primary && !options.signal?.aborted) return result(primary);
      throw request.signal.aborted ? expired() : backendError || error;
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort',cancel);
    if (onAbort) request.signal.removeEventListener('abort',onAbort);
  }
}
