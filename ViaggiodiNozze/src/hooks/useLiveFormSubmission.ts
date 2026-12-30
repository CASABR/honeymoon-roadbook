import { useRef, useState, useLayoutEffect } from 'react';
import { storageService, type TripWriteScope } from '../storage/storageService';
import { canMutateLocally } from '../utils/useAuthIdentity';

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
  // Capture when the form is mounted, not after geocoding/FX requests.
  // A late callback may otherwise enter storageService in a different trip.
  const formScope=useRef<TripWriteScope|null>(null);
  useLayoutEffect(()=>{
    let captured:TripWriteScope;
    try{captured=storageService.captureTripWriteScope('itinerary-form');}catch{return;}
    formScope.current=captured;
    return()=>{captured.dispose();if(formScope.current===captured)formScope.current=null;};
  },[]);
  const [isLiveSaving, setIsLiveSaving] = useState(false);

  const saveCard = async (data: T, save: typeof onSave = onSave): Promise<boolean> => {
    const captured=formScope.current;
    const current=()=>!!captured&&formScope.current===captured&&captured.isCurrent();
    if (!current()){if(captured)onError('Viaggio o autorizzazione cambiati. Riapri la scheda.');return false;}
    if (locked.current) return false;
    const workspaceKey=storageService.getScheduleScopeKey();
    const mayNotify=()=>storageService.getScheduleScopeKey()===workspaceKey&&canMutateLocally();
    const intent = liveSubmissionRef.current;
    locked.current = true;
    setIsLiveSaving(true);
    try {
      return await executeLiveFormSave(data,async(payload,gate)=>{
        if(!current())throw new Error('Viaggio o autorizzazione cambiati. Riapri la scheda.');
        // All itinerary callers use this gate after the private commit and
        // before close, refresh or follow-up events. Check even without LIVE.
        await save(payload,async()=>{
          if(!current())return false;
          const published=gate?await gate():true;
          return published&&current();
        });
      },intent,fieldsOf,message=>{if(current())onError(message)},current,mayNotify);
    } finally {
      locked.current = false;
      if(current())setIsLiveSaving(false);
    }
  };
  return { liveSubmissionRef, isLiveSaving, saveCard };
}
