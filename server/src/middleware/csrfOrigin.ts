import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';
import { AUTH_COOKIE_NAME } from '../utils/authCookie';

/**
 * CSRF defence for the SameSite=None auth cookie.
 *
 * In production the frontend (Vercel) and API (Render) are cross-site, so
 * the auth cookie must be SameSite=None — which means the browser sends
 * it on cross-site requests initiated by ANY site, and SameSite gives
 * no CSRF protection at all. CORS does not help either: it only stops
 * the attacker reading the response, not the request landing.
 *
 * So for every mutating request that carries the auth cookie, the
 * Origin (falling back to Referer) must be one of the configured
 * frontend origins (CORS_ORIGIN list + FRONTEND_URL) or same-origin
 * with the API itself. Browsers always send Origin on cross-site
 * mutating requests (fetch/XHR and form posts alike), so a forged
 * cross-site request is reliably caught.
 *
 * Deliberately allowed through:
 * - Safe methods (GET/HEAD/OPTIONS): no state change to forge.
 * - Requests without the auth cookie (Bearer-token API clients,
 *   login/register before a session exists): there is no ambient
 *   credential for a forged request to ride on — a cross-site form
 *   cannot set an Authorization header.
 * - Cookie requests with neither Origin nor Referer: non-browser
 *   clients (curl, tests, server-to-server) send neither, and a real
 *   browser cannot suppress Origin on a cross-site mutation. Blocking
 *   these would break API clients without stopping any browser CSRF.
 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Configured frontend origins, normalised to scheme://host[:port]. */
export function allowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const candidates = [
    ...env.CORS_ORIGIN.split(',').map((s) => s.trim()),
    ...(env.FRONTEND_URL ? [env.FRONTEND_URL] : []),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      origins.add(new URL(candidate).origin);
    } catch {
      // A malformed configured origin simply never matches; CORS would
      // reject it too. Never let config parsing break every request.
    }
  }
  return origins;
}

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function csrfOriginCheck(req: Request, _res: Response, next: NextFunction): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) return next();

  const cookie = (req.cookies as Record<string, unknown> | undefined)?.[AUTH_COOKIE_NAME];
  if (typeof cookie !== 'string' || !cookie) return next();

  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer ?? req.headers.referrer;
  const presented =
    originOf(typeof originHeader === 'string' ? originHeader : undefined) ??
    originOf(typeof refererHeader === 'string' ? refererHeader : undefined);

  // No Origin and no Referer: non-browser client (see header comment).
  // A present-but-unparseable Origin/Referer is NOT this case: originOf
  // returns null for garbage too, so distinguish by header presence —
  // garbage from a browser-shaped request is rejected below.
  if (!presented) {
    if (!originHeader && !refererHeader) return next();
    return next(AppError.forbidden('That request could not be verified. Please reload the page and try again.'));
  }

  if (allowedOrigins().has(presented)) return next();

  // Same-origin with the API itself (single-origin deployment, or the
  // API serving its own pages): the Origin host equals our Host.
  // Behind the Vercel rewrite the API sees its own Render host; the
  // browser-facing host arrives as X-Forwarded-Host. A same-origin
  // request from the custom domain matches that, while a cross-site
  // form post carries the attacker's Origin and still fails.
  const forwardedHost = req.headers['x-forwarded-host'];
  const hosts = [
    req.headers.host,
    ...(typeof forwardedHost === 'string' ? forwardedHost.split(',') : []),
  ]
    .map((h) => h?.trim())
    .filter(Boolean);
  try {
    if (hosts.includes(new URL(presented).host)) return next();
  } catch {
    // fall through to rejection
  }

  return next(AppError.forbidden('That request could not be verified. Please reload the page and try again.'));
}
