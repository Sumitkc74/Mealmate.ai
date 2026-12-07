import { timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';
import { protect, requireRole } from './authMiddleware';

/**
 * Backup downloads are owner-only, by either of two credentials:
 *
 * - an admin JWT session (`protect` + `requireRole('admin')`), for a
 *   manual download in the browser, or
 * - the `X-Backup-Token` shared secret (`BACKUP_TOKEN` env var), for the
 *   unattended weekly backup download. Constant-time compare, same
 *   pattern as the ai-service key.
 *
 * When BACKUP_TOKEN is unset, token auth is off — a missing, empty, or
 * wrong token never authenticates, and the request falls through to the
 * admin-session check.
 */
export const MIN_BACKUP_TOKEN_LENGTH = 32;

export function backupAuth(req: Request, res: Response, next: NextFunction) {
  // Defence in depth alongside the env schema: a too-short configured
  // token (e.g. injected past validation) never authenticates.
  const configured =
    env.BACKUP_TOKEN && env.BACKUP_TOKEN.length >= MIN_BACKUP_TOKEN_LENGTH
      ? env.BACKUP_TOKEN
      : undefined;
  const presented = req.headers['x-backup-token'];
  if (configured && typeof presented === 'string' && presented.length > 0) {
    const a = Buffer.from(presented);
    const b = Buffer.from(configured);
    if (a.length === b.length && timingSafeEqual(a, b)) return next();
  }
  // Fall through to the admin session check.
  protect(req, res, (err?: unknown) => {
    if (err) return next(err);
    requireRole('admin')(req, res, next);
  });
}
