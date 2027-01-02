import React, { Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import ErrorBoundary from './components/ErrorBoundary';
import HounigoAppSplash from './components/common/HounigoAppSplash';
import StartupStatus from './components/common/StartupStatus';
import StartupReady from './components/common/StartupReady';
import { getFastGuestTripId, isExternalLiveLocation } from './utils/externalLiveLocation';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { initializePushNavigation } from './utils/pushNavigationInbox';

initializePushNavigation();

const OrganizerAppEntry = lazyWithRetry(() => import('./OrganizerAppEntry'), 'OrganizerAppEntry');
const ExternalLiveEntry = lazyWithRetry(() => import('./views/altro/ExternalLiveEntry'), 'ExternalLiveEntry');
const LocalIdentityDiagnostics = lazyWithRetry(() => import('./components/dev/LocalIdentityDiagnostics'), 'LocalIdentityDiagnostics');

const params = new URLSearchParams(window.location.search);
const localDiagnostics = params.get('identityDiagnostics') === '1'
  || (import.meta.env.DEV && params.get('localDiagnostics') === '1');
let startupStorage: Storage | undefined;
try { startupStorage = window.localStorage; } catch { /* blocked by browser policy */ }
const guestTripId = localDiagnostics ? null : getFastGuestTripId(window.location, startupStorage);

if (!localDiagnostics && !guestTripId) {
  void import('./storage/syncService');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {localDiagnostics ? (
        <Suspense fallback={<StartupStatus label="Apertura diagnostica…" />}>
          <StartupReady />
          <LocalIdentityDiagnostics />
        </Suspense>
      ) : guestTripId ? (
        <Suspense fallback={<StartupStatus label="Apertura LIVE…" />}>
          <ExternalLiveEntry tripId={guestTripId} />
        </Suspense>
      ) : (
        <>
          {!isExternalLiveLocation(window.location) && <HounigoAppSplash />}
          <Suspense fallback={<StartupStatus label="Apertura HouniGo…" />}>
            <OrganizerAppEntry />
          </Suspense>
        </>
      )}
    </ErrorBoundary>
  </React.StrictMode>
);
