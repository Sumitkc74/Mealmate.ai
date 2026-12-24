import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';
import { verifyAccessToken, type JwtPayload } from '../utils/jwt';
import { User } from '../models/User';
import { DeletionRequest } from '../models/DeletionRequest';
import { AUTH_COOKIE_NAME } from '../utils/authCookie';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

/**
 * Extract the JWT from the request. The httpOnly cookie is the primary
 * source (the browser sends it automatically); the Authorization header is
 * still accepted for API clients and for the transition from localStorage.
 */
/** Exported for logout, which revokes the presented token if valid. */
export function extractToken(req: Request): string | null {
  const fromCookie = (req.cookies as Record<string, unknown> | undefined)?.[AUTH_COOKIE_NAME];
  if (typeof fromCookie === 'string' && fromCookie) return fromCookie;
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  return null;
}

/**
 * Validate a token against live account state and return the payload
 * with the *current* role. The JWT's embedded role is only a snapshot
 * from sign-in: a demoted admin's still-unexpired token must lose admin
 * access immediately (and a promoted user gains it without re-login),
 * so the database role always wins. Likewise, once a scheduled
 * deletion's date has passed (and it is not held for admin review),
 * existing sessions stop working even if the sweep has not run yet —
 * matching the login refusal for due deletions.
 */
async function validateToken(token: string): Promise<JwtPayload | null> {
  const payload = verifyAccessToken(token);
  const [user, due] = await Promise.all([
    User.findById(payload.sub).select('tokenVersion role').lean(),
    DeletionRequest.exists({
      user: payload.sub,
      status: { $in: ['scheduled', 'deleting'] },
      deleteAt: { $lte: new Date() },
      heldForReview: { $ne: true },
    }),
  ]);
  if (!user) return null;
  if ((user.tokenVersion ?? 0) !== payload.tokenVersion) return null;
  if (due) return null;
  return { ...payload, role: user.role ?? 'user' };
}

/**
 * Require a valid JWT (httpOnly cookie or `Authorization: Bearer <token>`).
 *
 * Besides the signature and expiry, this also verifies the token still
 * belongs to a live account: the user must still exist, and the token's
 * tokenVersion must match the user's current one. A password reset bumps
 * tokenVersion, so a token stolen before the reset stops working; deleting
 * the account makes every token fail here immediately.
 */
export async function protect(req: Request, _res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (!token) return next(AppError.unauthorized('Please sign in to continue.'));
  try {
    const payload = await validateToken(token);
    if (!payload) return next(AppError.unauthorized('Your session has ended. Please sign in again.'));
    req.user = payload;
    next();
  } catch {
    next(AppError.unauthorized('Your session is no longer valid. Please sign in again.'));
  }
}

/**
 * Attach the user when a valid JWT is present, but never reject the request.
 * Public read-only endpoints use this so guests can browse while signed-in
 * users still get their personal context (pantry, preferences, allergies).
 * An absent, invalid, or revoked token simply means the caller is a guest.
 */
export async function optionalProtect(req: Request, _res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (!token) return next();
  try {
    const payload = await validateToken(token);
    if (payload) req.user = payload;
  } catch {
    // Invalid or expired token: treat the caller as a guest.
  }
  next();
}

/** Restrict to specific roles (use after `protect`). */
export function requireRole(...roles: Array<'user' | 'admin'>) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(AppError.unauthorized());
    if (!roles.includes(req.user.role)) return next(AppError.forbidden('You do not have permission to do that.'));
    next();
  };
}
