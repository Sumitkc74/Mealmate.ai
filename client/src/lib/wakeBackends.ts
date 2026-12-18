import { getApiBaseUrl } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

/**
 * Wake the Render backends ahead of need.
 *
 * The server and ai-service run on Render's free tier, which spins a
 * service down after ~15 minutes without traffic; a cold start takes
 * 20-60s. A background health ping overlaps that wake-up with the
 * visitor browsing, so the backend is warm (or nearly) by the time
 * they actually use it. Outside the keep-alive window this is the
 * first traffic the services see; inside it they are already awake
 * and the pings are no-ops.
 *
 * The server is pinged on page load — guests use it too (recipes,
 * pantry, planner). The ai-service is only pinged once the user is
 * logged in, since every AI feature is login-gated; anonymous visits
 * should not burn free instance hours waking it.
 *
 * Fire-and-forget: only the request reaching Render matters, the
 * response is never read. `no-cors` keeps the ping working even if
 * CORS would block reading the reply (the ai-service is cross-origin).
 * Failures are swallowed — if the free instance hours are exhausted
 * the services cannot wake at all, and the normal API error handling
 * covers that case.
 */
const PROD_AI_SERVICE_URL = 'https://mealmate-ai-service.onrender.com';

function ping(url: string): void {
  void fetch(url, { mode: 'no-cors' }).catch(() => {
    // Offline or service suspended; nothing to do here.
  });
}

/** Wake the API server. Call once on app load. */
export function wakeServer(): void {
  ping(`${getApiBaseUrl()}/health`);
}

/** Wake the ai-service. Call when the user is (or becomes) logged in. */
export function wakeAiService(): void {
  // In production the client does not otherwise know the ai-service
  // URL (AI calls go through the server), so fall back to the known
  // Render URL — the same way vercel.json hardcodes the server URL.
  // In local dev, only ping when VITE_AI_SERVICE_URL is set, so dev
  // sessions do not wake the production ai-service.
  const aiBase =
    import.meta.env.VITE_AI_SERVICE_URL ??
    (import.meta.env.PROD ? PROD_AI_SERVICE_URL : undefined);
  if (aiBase) ping(`${aiBase.replace(/\/$/, '')}/health`);
}

/**
 * Wake the ai-service when login happens: immediately if a session is
 * already present on load (persisted user / session restore), and on
 * the transition to logged-in for a fresh login or register.
 */
export function wakeAiServiceOnLogin(): () => void {
  if (useAuthStore.getState().user) wakeAiService();
  return useAuthStore.subscribe((state, prev) => {
    if (!prev.user && state.user) wakeAiService();
  });
}
