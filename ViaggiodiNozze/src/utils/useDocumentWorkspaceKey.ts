import { useLayoutEffect, useState } from 'react';
import { getActiveTripId } from '../storage/indexedDB';
import { canMutateLocally, useAuthIdentity } from './useAuthIdentity';
import { auth } from '../firebase';
import { useDeviceRole } from './useDeviceRole';

/** Remount transient private document UI on any workspace or authority change.
 * The generation also covers A→B→A changes that React batches together. */
export function useWorkspaceBoundaryGeneration() {
  const [generation, setGeneration] = useState(0);
  useLayoutEffect(() => {
    let lastTrip = getActiveTripId();
    const onTrip = () => {
      const next = getActiveTripId();
      if (lastTrip !== next) { lastTrip = next; setGeneration(n => n + 1); }
    };
    // A routine online→verified-offline transition must not discard a draft
    // if the same account retains its local edit authorization.
    let authority = JSON.stringify([auth?.currentUser?.uid, canMutateLocally()]);
    const onRole = () => {
      const next = JSON.stringify([auth?.currentUser?.uid, canMutateLocally()]);
      if (authority !== next) { authority = next; setGeneration(n => n + 1); }
    };
    window.addEventListener('trip_config_changed', onTrip);
    window.addEventListener('houni_cloud_role_changed', onRole);
    window.addEventListener('houni_simulated_role_changed', onRole);
    return () => {
      window.removeEventListener('trip_config_changed', onTrip);
      window.removeEventListener('houni_cloud_role_changed', onRole);
      window.removeEventListener('houni_simulated_role_changed', onRole);
    };
  }, []);
  return generation;
}

export function useDocumentWorkspaceKey() {
  const { currentUid, tripId } = useAuthIdentity();
  const { canEdit, canSeePrivateInfo } = useDeviceRole();
  const generation = useWorkspaceBoundaryGeneration();
  const key = JSON.stringify([getActiveTripId(), tripId, currentUid, canEdit, canSeePrivateInfo, generation]);
  return { key, currentUid, tripId, canEdit, canSeePrivateInfo };
}
