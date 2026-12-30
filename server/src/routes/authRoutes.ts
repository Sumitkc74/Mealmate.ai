import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  register,
  login,
  logout,
  forgotPassword,
  resetPassword,
  me,
  updateProfile,
  exportData,
  deleteAccount,
  cancelDeletion,
} from '../controllers/authController';
import { validate } from '../middleware/validate';
import { optionalProtect, protect } from '../middleware/authMiddleware';
import { skipAdminRateLimit } from '../middleware/rateLimitSkip';
import { PersistentRateLimitStore } from '../services/persistentRateLimitStore';
import { getDeletionPolicy } from '../controllers/deletionSettingsController';
import { env } from '../config/env';
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  updateProfileSchema,
  deleteAccountSchema,
  exportDataSchema,
} from '../validators/authSchemas';

const router = Router();

// Tighter rate limit on auth endpoints to deter brute-force. The test
// suite exercises these endpoints heavily from one IP, so the limit is
// relaxed there only; production stays at 20. Exported for the admin
// send-password-reset endpoint, which sends the same reset email and
// gets the same protection.
//
// Signed-in admins skip it (audit item #6): an admin managing users
// hits the same endpoints an attacker would, but from an authenticated,
// trusted session. On the public endpoints below there is no session
// yet, so the limit applies unchanged.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  // Mongo-backed so a restart cannot reset the brute-force count;
  // memory fallback only while Mongo is briefly unreachable.
  store: new PersistentRateLimitStore('auth'),
  passOnStoreError: true,
  skip: skipAdminRateLimit,
  message: { success: false, message: 'Too many tries. Please wait a few minutes and try again.' },
});

router.post('/register', authLimiter, validate({ body: registerSchema }), register);
router.post('/login', authLimiter, validate({ body: loginSchema }), login);
router.post(
  '/forgot-password',
  authLimiter,
  validate({ body: forgotPasswordSchema }),
  forgotPassword
);
router.post(
  '/reset-password',
  authLimiter,
  validate({ body: resetPasswordSchema }),
  resetPassword
);
router.post('/logout', logout);
// The grace period the delete page promises ("deleted N days later").
// Public — the number is already disclosed in the deletion emails, so
// there is nothing to protect here.
router.get('/deletion-policy', getDeletionPolicy);
router.get('/me', optionalProtect, me);
router.patch('/me', protect, validate({ body: updateProfileSchema }), updateProfile);
// Data export requires password re-confirmation (see exportData):
// POST with { password } in the body, or the legacy GET with an
// X-Password-Confirmation header. authLimiter bounds password guessing
// with a stolen cookie.
router.get('/me/export', protect, authLimiter, exportData);
router.post('/me/export', protect, authLimiter, validate({ body: exportDataSchema }), exportData);
// Self-service delete: schedules the deletion for the end of the grace
// period (see deleteAccount). Recovering a scheduled deletion is the
// matching protected endpoint — only the caller's own request.
// `protect` runs first so the admin skip on the limiter can see the
// session (audit item #6); a signed-out caller gets 401 here instead
// of burning limiter quota on a request that could never succeed.
router.delete('/me', protect, authLimiter, validate({ body: deleteAccountSchema }), deleteAccount);
router.post('/cancel-deletion', protect, authLimiter, cancelDeletion);

export default router;
