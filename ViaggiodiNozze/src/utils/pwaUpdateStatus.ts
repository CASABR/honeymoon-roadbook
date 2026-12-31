export type PwaUpdateStatus = 'pending' | 'none' | 'unavailable' | 'offline';

// Check the registration itself rather than awaiting ready forever. In auto-update
// mode a worker may install/activate without ever appearing in `waiting`.
export async function checkPwaUpdate(container: ServiceWorkerContainer, online: boolean): Promise<PwaUpdateStatus> {
  if (!online) return 'offline';
  const registration = await container.getRegistration();
  if (!registration) return 'unavailable';
  const previousActive = registration.active;
  const previousController = container.controller;
  let found = Boolean(registration.installing || registration.waiting ||
    (previousActive && previousController && previousActive !== previousController));
  const updateFound = () => { found = true; };
  registration.addEventListener('updatefound', updateFound);
  try {
    await registration.update();
    return found || registration.installing || registration.waiting ||
      registration.active !== previousActive || container.controller !== previousController
      ? 'pending' : 'none';
  } finally {
    registration.removeEventListener('updatefound', updateFound);
  }
}

export function isInstalledPwa(): boolean {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true);
}
