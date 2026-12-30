import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import { skipAdminRateLimit } from './rateLimitSkip';
import { PersistentRateLimitStore } from '../services/persistentRateLimitStore';

/**
 * Key the AI cost limit per account, not per IP: production traffic
 * arrives through Vercel's shared egress IPs, so an IP key would let
 * one abuser throttle everyone behind the same egress address (and a
 * single account could dodge the limit by switching networks).
 * Signed-in callers are keyed by user id; guests (the optionalProtect
 * mounts) fall back to their IP. The prefixes keep the two namespaces
 * from ever colliding.
 *
 * Every mount runs `protect` (or `optionalProtect`) first, so
 * `req.user` is already attached when this runs.
 */
export function aiCostLimitKey(req: Request): string {
  return req.user ? `user:${req.user.sub}` : `ip:${req.ip ?? 'unknown'}`;
}

/**
 * Tiered rate limit on resource- and LLM-heavy AI endpoints to prevent cost
 * spikes and compute exhaustion. Shared by aiRoutes (chat, RAG, plan, ...)
 * and recipeRoutes (verify, generate, bulk, ...), so a single account cannot
 * burn the Gemini quota through any one of them.
 *
 * Signed-in admins skip it (audit item #6): every mount runs `protect`
 * (or `optionalProtect`) first, so the role is known by the time the
 * limiter runs. Guests and non-admin users are still limited.
 */
export const aiCostLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: aiCostLimitKey,
  // Mongo-backed so restarts/instances share counts; memory
  // fallback only while Mongo is briefly unreachable.
  store: new PersistentRateLimitStore('ai-cost'),
  passOnStoreError: true,
  skip: skipAdminRateLimit,
  message: {
    success: false,
    message: 'You have used the AI limit for now. Please wait a few minutes and try again.',
  },
});
