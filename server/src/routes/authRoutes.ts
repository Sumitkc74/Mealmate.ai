import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  register,
  login,
  logout,
  forgotPassword,
  resetPassword,
  requestDeletion,
  confirmDeletion,
  verifyContactEmail,
  approveDeletion,
  previewDeletionRequest,
  rejectDeletion,
  flagDeletion,
  reportDeletion,
  previewReportDeletion,
  me,
  updateProfile,
  exportData,
  deleteAccount,
} from '../controllers/authController';
import { validate } from '../middleware/validate';
import { protect, optionalProtect, requireRole } from '../middleware/authMiddleware';
import { getDeletionPolicy } from '../controllers/deletionSettingsController';
import { env } from '../config/env';
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  requestDeletionSchema,
  deletionTokenSchema,
  updateProfileSchema,
  deleteAccountSchema,
} from '../validators/authSchemas';

const router = Router();

// Tighter rate limit on auth endpoints to deter brute-force. The test
// suite exercises these endpoints heavily from one IP, so the limit is
// relaxed there only; production stays at 20.
const authLimiter = rateLimit({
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
// Locked-out deletion requests are public and unauthenticated, so they use
// the same tight auth limiter as the other auth endpoints (and the same
// generic, non-enumerating responses) to deter inbox spam and probing.
// optionalProtect only: a signed-in requester is recorded on the request
// (requesterId), but a missing or invalid token must never reject the
// form — the requester may have lost access to everything.
router.post(
  '/request-deletion',
  authLimiter,
  optionalProtect,
  validate({ body: requestDeletionSchema }),
  requestDeletion
);
router.post(
  '/confirm-deletion',
  authLimiter,
  validate({ body: deletionTokenSchema }),
  confirmDeletion
);
// The contact-email verification link sent with every deletion request:
// the requester proves they control the contact address, so a flag on
// the request can count as a strike. Public link, same limiter and token
// shape as the other deletion links — but a signed-in non-admin session
// is refused (409, see verifyContactEmail), so the link is only usable
// signed out or as the admin.
router.post(
  '/verify-contact-email',
  authLimiter,
  optionalProtect,
  validate({ body: deletionTokenSchema }),
  verifyContactEmail
);
// The owner's decision endpoints: the link token only identifies WHICH
// request is being reviewed — deciding it requires the signed-in admin
// account (mealmate.ai1@gmail.com, role 'admin'). Without the session the
// link alone opens nothing, so a forwarded or leaked review email cannot
// approve, decline, or flag a deletion on its own. The victim's report
// link and the account owner's own confirm link stay public (below).
router.post(
  '/approve-deletion',
  authLimiter,
  protect,
  requireRole('admin'),
  validate({ body: deletionTokenSchema }),
  approveDeletion
);
router.post(
  '/deletion-request-preview',
  authLimiter,
  protect,
  requireRole('admin'),
  validate({ body: deletionTokenSchema }),
  previewDeletionRequest
);
router.post(
  '/reject-deletion',
  authLimiter,
  protect,
  requireRole('admin'),
  validate({ body: deletionTokenSchema }),
  rejectDeletion
);
router.post(
  '/flag-deletion',
  authLimiter,
  protect,
  requireRole('admin'),
  validate({ body: deletionTokenSchema }),
  flagDeletion
);
// The victim's report link: same token shape and limiter as the other
// deletion links, but a separate token from the owner's approve link.
router.post(
  '/report-deletion',
  authLimiter,
  validate({ body: deletionTokenSchema }),
  reportDeletion
);
router.post(
  '/deletion-report-preview',
  authLimiter,
  validate({ body: deletionTokenSchema }),
  previewReportDeletion
);
router.post('/logout', logout);
// The two day values the public deletion pages promise (request page
// intro: "deleted N days later"). Public — the numbers are already
// disclosed in the deletion emails, so there is nothing to protect here.
router.get('/deletion-policy', getDeletionPolicy);
router.get('/me', protect, me);
router.patch('/me', protect, validate({ body: updateProfileSchema }), updateProfile);
router.get('/me/export', protect, exportData);
router.delete('/me', protect, validate({ body: deleteAccountSchema }), deleteAccount);

export default router;
