import { useRef, useState } from 'react';

import { executeLiveFormSave, type LiveFormIntent, type LiveSavedFields, type LiveAfterSave } from '../utils/liveFormSave';
export { LIVE_FORM_PUBLISHED_EVENT } from '../utils/liveFormSave';
export type { LiveFormIntent, LiveSavedFields, LiveAfterSave } from '../utils/liveFormSave';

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
    locked.current = true;
    setIsLiveSaving(true);
    try {
      return await executeLiveFormSave(data,save,intent,fieldsOf,onError);
    } finally {
      locked.current = false;
      setIsLiveSaving(false);
    }
  };
  return { liveSubmissionRef, isLiveSaving, saveCard };
}
