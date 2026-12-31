export const APP_UPDATE_STATE_EVENT = 'hounigo_app_update_state';

let updateAvailable = false;

export function isAppUpdateAvailable(): boolean {
  return updateAvailable;
}

export function setAppUpdateAvailable(available: boolean): void {
  updateAvailable = available;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(APP_UPDATE_STATE_EVENT, { detail: { available } }));
  }
}

export const APP_RELOAD_PENDING_EVENT = 'hounigo_app_reload_pending';
export const APP_APPLY_UPDATE_EVENT = 'hounigo_app_apply_update';

let reloadPending = false;
export function isAppReloadPending(): boolean {
  return reloadPending;
}
export function setAppReloadPending(pending: boolean): void {
  if (reloadPending === pending) return;
  reloadPending = pending;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(APP_RELOAD_PENDING_EVENT, { detail: { pending } }));
  }
}

// Only App owns the actual reload, including its LIVE and editor safeguards.
export function requestAppUpdateApply(reloadCurrent = false): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(APP_APPLY_UPDATE_EVENT, { detail: { reloadCurrent } }));
  }
}
