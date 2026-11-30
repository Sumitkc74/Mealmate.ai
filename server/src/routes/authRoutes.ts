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
import { protect } from '../middleware/authMiddleware';
import { getDeletionPolicy } from '../controllers/deletionSettingsController';
import { env } from '../config/env';
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  updateProfileSchema,
  deleteAccountSchema,
} from '../validators/authSchemas';

const router = Router();

// Tighter rate limit on auth endpoints to deter brute-force. The test
// suite exercises these endpoints heavily from one IP, so the limit is
// relaxed there only; production stays at 20. Exported for the admin
// send-password-reset endpoint, which sends the same reset email and
// gets the same protection.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: env.NODE_ENV === 'test' ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many auth attempts, please try again later' },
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
router.get('/me', protect, me);
router.patch('/me', protect, validate({ body: updateProfileSchema }), updateProfile);
router.get('/me/export', protect, exportData);
// Self-service delete: schedules the deletion for the end of the grace
// period (see deleteAccount). Recovering a scheduled deletion is the
// matching protected endpoint — only the caller's own request.
router.delete('/me', protect, validate({ body: deleteAccountSchema }), deleteAccount);
router.post('/cancel-deletion', authLimiter, protect, cancelDeletion);

export default router;
