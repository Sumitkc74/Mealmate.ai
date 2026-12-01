import type { Request } from 'express';

/**
 * Skip a per-IP rate limit for a signed-in admin session.
 *
 * Admin work (bulk AI checks, re-verifying pending recipes, sending
 * password resets while managing users) legitimately bursts past the
 * per-IP limits that protect the public endpoints — and the admin is
 * already authenticated and trusted. The limit still applies to
 * everyone else: signed-out callers and signed-in non-admins.
 *
 * This only works where the limiter runs after `protect` (or
 * `optionalProtect`) has attached the user: every aiCostLimiter mount
 * already does, and the two authLimiter mounts that need it
 * (cancel-deletion, admin send-password-reset) run `protect` first.
 * On the public auth endpoints (register, login, forgot/reset
 * password) there is no session yet, so `req.user` is unset and the
 * limit applies unchanged.
 */
export function skipAdminRateLimit(req: Request): boolean {
  return req.user?.role === 'admin';
}
