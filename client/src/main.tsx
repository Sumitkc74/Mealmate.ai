import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';
import { reloadForSwUpdate, trackDirtyEdits } from './lib/swUpdateReload';
import { wakeAiServiceOnLogin, wakeServer } from './lib/wakeBackends';

// Start waking the Render server immediately, in parallel with first
// paint, so its cold start overlaps the visitor reading the homepage.
// The ai-service wakes on login instead — AI features are login-gated,
// so anonymous visits should not burn hours waking it.
wakeServer();
wakeAiServiceOnLogin();

// Service worker updates: without this, an open tab keeps running the old
// build after a deploy; once the new SW activates and cleans the old
// precache, lazy route chunks (e.g. Planner) 404 until a hard reload.
// Reload exactly once when a new SW takes control. The first install also
// fires controllerchange (clientsClaim) but must not reload — there was no
// previous controller and the page is already on the current build.
trackDirtyEdits();
let reloading = false;
const reloadOnce = () => {
  if (reloading) return;
  // Defer/prompt instead of reloading mid-edit (dirty form or focused
  // editable field); reload immediately when idle.
  reloadForSwUpdate(() => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
};

if ('serviceWorker' in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      // First install claiming this page, not an update.
      hadController = true;
      return;
    }
    reloadOnce();
  });
}

// Register after first paint so workbox-window stays out of the critical
// chain; update handling below is unchanged once registration happens.
const registerServiceWorker = () => {
  void import('virtual:pwa-register').then(({ registerSW }) =>
    registerSW({
      immediate: true,
      // In autoUpdate mode the plugin calls this instead of reloading itself
      // when an updated SW activates; route it through the same guard so the
      // activated and controllerchange paths can't double-reload.
      onNeedReload: reloadOnce,
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        // Long-lived tabs otherwise only discover a new deploy on navigation.
        // Check hourly, and when the tab becomes visible / regains focus
        // (throttled so focus toggling doesn't spam update checks).
        let lastCheck = Date.now();
        const checkForUpdate = () => {
          if (Date.now() - lastCheck < 5 * 60_000) return;
          lastCheck = Date.now();
          registration.update().catch(() => {
            // Offline or transient failure; the next check will retry.
          });
        };
        setInterval(checkForUpdate, 60 * 60_000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') checkForUpdate();
        });
        window.addEventListener('focus', checkForUpdate);
      },
    })
  );
};
if (document.readyState === 'complete') {
  registerServiceWorker();
} else {
  window.addEventListener('load', registerServiceWorker, { once: true });
}

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');

createRoot(rootEl).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>
);
