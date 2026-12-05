export type LiveSavedFields = { title: string; date?: string };
export type LiveAfterSave = () => Promise<boolean>;
export type LiveFormIntent = { enabled: boolean; ready: boolean; label: string; run: (fields: LiveSavedFields) => Promise<boolean> };
export const LIVE_FORM_PUBLISHED_EVENT = 'hounigo_live_form_published';

export async function executeLiveFormSave<T>(data: T, save: (data:T, gate?:LiveAfterSave)=>void|Promise<void>,
  intent: LiveFormIntent|null, fieldsOf: (data:T)=>LiveSavedFields,
  onError: (message:string)=>void): Promise<boolean> {
  if (intent?.enabled && !intent.ready) {
    onError('Verifica la connessione e lo stato LIVE, oppure disattiva la condivisione.');
    return false;
  }
  let gateResult: Promise<boolean>|undefined;
  const gate = intent?.enabled ? () => {
    if (!gateResult) gateResult = (async()=>{
      try {
        const published=await intent.run(fieldsOf(data));
        if (!published) onError('Card salvata nel viaggio; pubblicazione LIVE non confermata. Controlla il messaggio nella sezione LIVE.');
        return published;
      } catch {
        onError('Card salvata nel viaggio; pubblicazione LIVE non riuscita. Riprova dalla sezione LIVE.');
        return false;
      }
    })();
    return gateResult;
  } : undefined;
  try {
    await save(data,gate);
    if (gate && !gateResult) {
      onError('Salvataggio terminato, pubblicazione LIVE non avviata. Riapri la card e riprova.');
      return false;
    }
    const published=gateResult ? await gateResult : true;
    if (gateResult && published && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LIVE_FORM_PUBLISHED_EVENT));
    return published;
  } catch (error) {
    onError(error instanceof Error ? error.message : 'Salvataggio non riuscito.');
    return false;
  }
}

