import rateLimit from 'express-rate-limit';
import { skipAdminRateLimit } from './rateLimitSkip';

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
  skip: skipAdminRateLimit,
  message: {
    success: false,
    message: 'AI generation quota reached. Please try again shortly.',
  },
});
