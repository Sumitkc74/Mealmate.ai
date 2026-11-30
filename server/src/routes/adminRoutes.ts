import { Router } from 'express';
import { downloadBackup } from '../controllers/adminController';
import { restoreBackupHandler } from '../controllers/restoreAdminController';
import {
  getDeletionSettingsHandler,
  updateDeletionSettings,
} from '../controllers/deletionSettingsController';
import {
  getBlockedContacts,
  getSuspendedUsers,
  liftSuspensionHandler,
  unblockContactHandler,
} from '../controllers/suspensionAdminController';
import {
  getDeletionRequests,
  resendDeletionReviewHandler,
  cancelDeletionHandler,
} from '../controllers/deletionRequestAdminController';
import {
  getLinkCheckReportHandler,
  runLinkCheckHandler,
} from '../controllers/linkCheckAdminController';
import {
  applyRecipeSuggestionHandler,
  discardRecipeSuggestionHandler,
  getRecipeSuggestions,
} from '../controllers/recipeSuggestionAdminController';
import {
  adminEmailSchema,
  adminRequestIdSchema,
  deletionRequestsQuerySchema,
  deletionSettingsSchema,
  recipeSuggestionIdParamSchema,
  recipeSuggestionsQuerySchema,
} from '../validators/adminSchemas';
import { protect, requireRole } from '../middleware/authMiddleware';
import { validate } from '../middleware/validate';
import { backupAuth } from '../middleware/backupAuth';

const router = Router();

// Full-database backup download. Owner-only: admin session or the
// X-Backup-Token shared secret (see backupAuth).
router.get('/backup', backupAuth, downloadBackup);

// Restore a backup file (admin session only — no token fallback: the
// backup token is for the unattended script, not for importing data).
// The body is the backup JSON; the service validates it first.
router.post('/restore', protect, requireRole('admin'), restoreBackupHandler);

// Deletion-flow policy values (admin session only — no token fallback:
// the backup token is for the unattended script, not for policy changes).
router.get('/deletion-settings', protect, requireRole('admin'), getDeletionSettingsHandler);
router.patch(
  '/deletion-settings',
  protect,
  requireRole('admin'),
  validate({ body: deletionSettingsSchema }),
  updateDeletionSettings
);

// Suspension management (admin session only). Lifting and unblocking used
// to need a hand edit in Atlas; the flagged requests themselves stay as
// the audit trail — only the flag count restarts (see accountDeletion).
router.get('/suspended-users', protect, requireRole('admin'), getSuspendedUsers);
router.post(
  '/lift-suspension',
  protect,
  requireRole('admin'),
  validate({ body: adminEmailSchema }),
  liftSuspensionHandler
);
router.get('/blocked-contacts', protect, requireRole('admin'), getBlockedContacts);
router.post(
  '/unblock-contact',
  protect,
  requireRole('admin'),
  validate({ body: adminEmailSchema }),
  unblockContactHandler
);

// Deletion-request list (admin session only). Until this existed the only
// way to see a request was the review email; re-send covers a missed or
// lost one (it rotates the approve token — the raw token is never stored).
router.get(
  '/deletion-requests',
  protect,
  requireRole('admin'),
  validate({ query: deletionRequestsQuerySchema }),
  getDeletionRequests
);
router.post(
  '/resend-review',
  protect,
  requireRole('admin'),
  validate({ body: adminRequestIdSchema }),
  resendDeletionReviewHandler
);
// Cancel a scheduled deletion (admin only). A new public request can no
// longer displace an approved deletion, so this is the admin's cancel
// path alongside the owner signing in.
router.post(
  '/cancel-deletion',
  protect,
  requireRole('admin'),
  validate({ body: adminRequestIdSchema }),
  cancelDeletionHandler
);

// Link health (admin session only). The daily in-process check stores
// its report; the page reads it here, and "Check now" triggers a fresh
// run in the background (the run takes ~30-60s, so the endpoint does
// not wait for it).
router.get('/link-check', protect, requireRole('admin'), getLinkCheckReportHandler);
router.post('/link-check/run', protect, requireRole('admin'), runLinkCheckHandler);

// Recipe suggestions (admin session only). A duplicate submission never
// becomes a second public recipe — it lands here, and the admin applies
// its content onto the existing recipe or discards it.
router.get(
  '/recipe-suggestions',
  protect,
  requireRole('admin'),
  validate({ query: recipeSuggestionsQuerySchema }),
  getRecipeSuggestions
);
router.post(
  '/recipe-suggestions/:id/apply',
  protect,
  requireRole('admin'),
  validate({ params: recipeSuggestionIdParamSchema }),
  applyRecipeSuggestionHandler
);
router.post(
  '/recipe-suggestions/:id/discard',
  protect,
  requireRole('admin'),
  validate({ params: recipeSuggestionIdParamSchema }),
  discardRecipeSuggestionHandler
);

export default router;
