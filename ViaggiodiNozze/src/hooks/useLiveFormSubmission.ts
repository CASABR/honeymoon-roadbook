import { useRef, useState } from 'react';

export type LiveSavedFields = { title: string; date?: string };
export type LiveAfterSave = () => Promise<boolean>;
export type LiveFormIntent = { enabled: boolean; ready: boolean; label: string; run: (fields: LiveSavedFields) => Promise<boolean> };

/** The caller runs the optional gate only after the private save commits, before
 * closing the form. Failure leaves the LIVE draft and selected files available. */
export function useLiveFormSubmission<T>(
  onSave: (data: T, afterSave?: LiveAfterSave) => void | Promise<void>,
  fieldsOf: (data: T) => LiveSavedFields,
  onError: (message: string) => void
) {
  const liveSubmissionRef = useRef<LiveFormIntent | null>(null);
  const locked = useRef(false);
  const [isLiveSaving, setIsLiveSaving] = useState(false);

  const saveCard = async (data: T, save: typeof onSave = onSave): Promise<boolean> => {
    if (locked.current) return false;
    const intent = liveSubmissionRef.current;
    if (intent?.enabled && !intent.ready) {
      onError('Verifica la connessione e lo stato LIVE, oppure disattiva la condivisione.');
      return false;
    }
    locked.current = true;
    setIsLiveSaving(true);
    let gateCalled = false;
    let published = false;
    try {
      const afterSave = intent?.enabled ? async () => {
        if (gateCalled) return published;
        gateCalled = true;
        published = await intent.run(fieldsOf(data));
        if (!published) onError('Card salvata nel viaggio; pubblicazione LIVE non confermata. Controlla il messaggio nella sezione LIVE.');
        return published;
      } : undefined;
      await save(data, afterSave);
      if (afterSave && !gateCalled) {
        onError('Salvataggio terminato, pubblicazione LIVE non avviata. Riapri la card e riprova.');
        return false;
      }
      return !afterSave || published;
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Salvataggio non riuscito.');
      return false;
    } finally {
      locked.current = false;
      setIsLiveSaving(false);
    }
  };
  return { liveSubmissionRef, isLiveSaving, saveCard };
}
