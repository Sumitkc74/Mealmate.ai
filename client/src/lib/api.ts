import axios, { AxiosError, type AxiosInstance } from 'axios';
import { useAuthStore } from '@/stores/authStore';
import {
  AUTH_STORAGE_KEY,
  clearAccountQueryCache,
  clearGroceryCache,
  persistedIdentityDiffers,
} from '@/lib/accountScope';
import { queryClient } from '@/lib/queryClient';
import { disconnectRealtimeSocket } from '@/lib/realtime';

/**
 * API base URL, resolved at call time so tests can stub the env.
 *
 * In production the client is served by Vercel and the API is proxied
 * through the same origin (/api → Render, /static → Render — see
 * client/vercel.json), so the auth cookie is first-party and the browser
 * reliably stores and sends it. A cross-site Render URL here would make
 * the session depend on third-party cookie support, which browsers
 * increasingly block — that is what broke sign-in on the live site (the
 * server was fine; the browser never held the session). In local dev,
 * VITE_API_URL (http://localhost:5000/api) is honoured, falling back to
 * the Vite proxy on /api.
 */
export function getApiBaseUrl(): string {
  if (import.meta.env.PROD) return '/api';
  return import.meta.env.VITE_API_URL ?? '/api';
}

/**
 * Hosts whose images may be served through the server's image proxy
 * (`GET /api/recipes/image?src=...`). Must match the server's
 * `ALLOWED_IMAGE_HOSTS` (server/src/services/imageCache.ts): the proxy
 * rejects anything else with a 400, so only these hosts go through it.
 * Any other https URL passes through unchanged.
 */
const IMAGE_PROXY_HOSTS = new Set([
  'image.pollinations.ai',
  'upload.wikimedia.org',
  'en.wikipedia.org',
  'commons.wikimedia.org',
]);

/**
 * Resolve a recipe image URL for display.
 *
 * The stored imageUrl is always a remote URL now (the server disk is
 * only an image cache, never persistent storage). Remote images on a
 * proxy host resolve through the server's image endpoint, which serves
 * the fast cached copy when it is on disk and 302-redirects to the
 * remote original when the cache was wiped by a deploy — so a deploy
 * can never break an image. Other https URLs pass through unchanged.
 * Server-relative paths such as `/static/recipe-images/<hash>.jpg`
 * (legacy rows, before the cache-only change) are hosted by the API
 * server, so they must be resolved against the API origin — used
 * verbatim they would hit the Vercel origin instead, which answers
 * with the SPA HTML and the image silently fails to load. In production
 * the API origin is the page origin itself (the /static rewrite proxies
 * to Render); in dev it is VITE_API_URL.
 */
export function resolveImageUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  if (/^(data:|blob:)/i.test(url)) return url;
  if (/^https?:/i.test(url)) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (IMAGE_PROXY_HOSTS.has(host)) {
        const api = new URL(getApiBaseUrl(), window.location.origin);
        const base = `${api.origin}${api.pathname.replace(/\/$/, '')}`;
        return `${base}/recipes/image?src=${encodeURIComponent(url)}`;
      }
    } catch {
      /* unparseable URL: fall through and return it unchanged */
    }
    return url;
  }
  if (url.startsWith('/')) {
    try {
      return new URL(getApiBaseUrl(), window.location.origin).origin + url;
    } catch {
      return url;
    }
  }
  return url;
}

export const api: AxiosInstance = axios.create({
  baseURL: getApiBaseUrl(),
  timeout: 15_000,
  // Send the httpOnly auth cookie on every request (the JWT lives in the
  // cookie, not in JS). In production this is now same-origin (Vercel
  // frontend, proxied API), so the cookie is first-party.
  withCredentials: true,
});

// Only the session check (GET /auth/me) is authoritative for "are we signed
// in". A 401 from any other call (migration, recipes, plans, AI) must not
// sign the user out — it may be transient, and useMe re-validates the
// session on the next load. Previously any 401 while a user was present
// logged them out, so one failed background call nuked the session.
function isSessionCheck(error: AxiosError): boolean {
  const url = error.config?.url ?? '';
  const path = url.split('?')[0] ?? '';
  const method = (error.config?.method ?? '').toLowerCase();
  return method === 'get' && (path === '/auth/me' || path.endsWith('/auth/me'));
}

// Grace period after a successful login/register: the server just proved
// the session valid (it set the cookie and returned the user), so a 401
// from the immediate post-auth /me validation is transient — cookie/proxy
// timing or a cold Render — not a dead session. Logging out on it destroys
// a session that was just established (seen live: registration drops the
// session on first navigation while sign-in works). The window covers the
// 15s axios timeout, so even a slow validation response is protected.
// After the window, a 401 is treated as a real session failure again.
const POST_AUTH_GRACE_MS = 20_000;

/**
 * Requests that are allowed to run while this tab's identity disagrees
 * with the persisted identity: the session check itself (it resolves
 * which account the cookie actually holds) and the public auth flows
 * that establish/replace a session. Everything else would read or write
 * the cookie account's data while this tab still displays (and would
 * cache under) the previous account.
 */
const IDENTITY_EXEMPT_PATHS = [
  '/auth/me', // GET only; checked below
  '/auth/login',
  '/auth/register',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/deletion-policy',
];

function isIdentityExempt(url: string, method: string): boolean {
  const path = url.split('?')[0] ?? '';
  return IDENTITY_EXEMPT_PATHS.some((exempt) => {
    if (!(path === exempt || path.endsWith(exempt))) return false;
    // PATCH/DELETE /auth/me act on the signed-in account: never exempt.
    if (exempt === '/auth/me') return method === 'get';
    return true;
  });
}

export class AccountSwitchedError extends Error {
  readonly code = 'ACCOUNT_SWITCHED';
  constructor() {
    super('Account changed in another tab; request blocked to avoid mixing accounts.');
    this.name = 'AccountSwitchedError';
  }
}

// Cross-tab guard: another tab may have signed in as a different account
// (new cookie + new persisted identity) while this tab still shows the
// previous account. Sending this tab's requests would PATCH the previous
// account's data onto the new cookie account, or cache the new account's
// data under the old identity. Block the request and trigger the same
// storage sync the cross-tab listener runs (rehydrate + cache clear +
// reload), so the tab converges on the real account instead.
api.interceptors.request.use((config) => {
  const method = (config.method ?? 'get').toLowerCase();
  const url = config.url ?? '';
  // AI calls ride out a sleeping free-tier service plus the server's
  // bounded wake/retry (up to ~65s). The 15s default (and older 30s
  // call-site timeouts) would give up before that finishes, turning a
  // slow success into a failure, so AI paths get a 70s floor.
  if (/(^|\/)ai\//.test(url.split('?')[0] ?? '')) {
    config.timeout = Math.max(config.timeout ?? 0, 70_000);
  }
  if (!isIdentityExempt(url, method)) {
    const tabUserId = useAuthStore.getState().user?.id ?? null;
    if (persistedIdentityDiffers(tabUserId)) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: AUTH_STORAGE_KEY,
            newValue: localStorage.getItem(AUTH_STORAGE_KEY),
          })
        );
      }
      return Promise.reject(new AccountSwitchedError());
    }
  }
  return config;
});

// Auto-logout on a 401 from the session check, and surface a friendly message.
api.interceptors.response.use(
  (res) => res,
  (error: AxiosError<{ message?: string }>) => {
    if (error.response?.status === 401 && isSessionCheck(error)) {
      const { user, logout, authedAt } = useAuthStore.getState();
      const inGrace = authedAt !== null && Date.now() - authedAt < POST_AUTH_GRACE_MS;
      // Only force logout if we actually had a user (not for failed login attempts),
      // and not within the post-auth grace window.
      if (user && !inGrace) {
        logout();
        // A 401-logout must drop account caches exactly like an explicit
        // logout; otherwise the next account (or guest) on this browser
        // reads the previous account's cached queries/grocery lists.
        clearAccountQueryCache(queryClient);
        clearGroceryCache();
        disconnectRealtimeSocket();
      }
    }
    return Promise.reject(error);
  }
);

const STATUS_MESSAGES: Record<number, string> = {
  400: 'That did not look right. Please check what you entered and try again.',
  401: 'Please sign in to continue.',
  403: 'You do not have permission to do that.',
  404: 'We could not find what you were looking for.',
  409: 'That changed while you were working. Please reload and try again.',
  413: 'That file is too large. Please try a smaller one.',
  429: 'Too many requests right now. Please wait a moment and try again.',
  502: 'That feature is unavailable right now. Please try again in a moment.',
  503: 'That feature is unavailable right now. Please try again in a moment.',
  504: 'That took too long. Please try again in a moment.',
};

/** Server text that is technical, not a plain message for the user. */
const TECHNICAL_MESSAGE =
  /status code|network error|timeout|econn|fetch failed|invalid (json|gzip|token)|authorization header|cross-site|concurrently|insufficient role|route not found|too large$|malformed|stack|undefined|null/i;

function plainServerMessage(message: unknown): string | null {
  if (typeof message !== 'string') return null;
  const text = message.trim();
  if (!text || text.length > 200 || TECHNICAL_MESSAGE.test(text)) return null;
  return text;
}

/**
 * One clear message for the user — never raw status/axios text like
 * "Request failed with status code 429". A plain server message (most
 * validation errors) is kept; anything technical becomes a friendly
 * line for that status, or the caller's fallback.
 */
export function extractErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    const data = err.response?.data as { message?: string } | undefined;
    const serverMessage = plainServerMessage(data?.message);
    // Rate-limit and server errors always get the friendly line: the
    // server text there is generic/technical, not user guidance.
    if (status === 429) return STATUS_MESSAGES[429]!;
    if (serverMessage && (status === undefined || status < 500)) return serverMessage;
    if (status !== undefined) {
      return STATUS_MESSAGES[status] ?? (status >= 500
        ? 'Something went wrong on our side. Please try again in a moment.'
        : fallback);
    }
    // No response: offline, timeout, or the server is waking up.
    // (A response object with no status is not a network failure.)
    if (!err.response) {
      return 'We could not reach MealMate. Check your connection and try again.';
    }
    return fallback;
  }
  if (err instanceof AccountSwitchedError) {
    return 'Your account changed in another tab. Please reload this page.';
  }
  // Plain errors thrown by our own code with a written message are
  // fine; anything that looks technical becomes the fallback.
  if (err instanceof Error) return plainServerMessage(err.message) ?? fallback;
  return fallback;
}

/**
 * Whether the failed request can be retried by submitting a new one.
 * The server sets `details.retryable` on deletion-link failures (unknown,
 * expired, or cancelled links); already-approved and already-deleted
 * links are not retryable. Anything without that flag is not retryable.
 */
export function extractErrorRetryable(err: unknown): boolean {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as
      | { details?: { retryable?: boolean } }
      | undefined;
    return data?.details?.retryable === true;
  }
  return false;
}

/**
 * The HTTP status of a failed request, or null when there is none (a
 * network failure, a plain Error). The review page uses it to tell a
 * missing admin session (401 → go sign in) from a signed-in non-admin
 * (403 → explain that deletion reviews need the admin account).
 */
export function extractErrorStatus(err: unknown): number | null {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    return typeof status === 'number' ? status : null;
  }
  return null;
}

/**
 * The `details` object of a failed request, or null when there is none.
 * The server attaches machine-readable extras here — e.g. a 409 from
 * editing a recipe carries `details.existingRecipe`, so the form can
 * link to the recipe the title collides with.
 */
export function extractErrorDetails<T>(err: unknown): T | null {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { details?: T } | undefined;
    return data?.details ?? null;
  }
  return null;
}
