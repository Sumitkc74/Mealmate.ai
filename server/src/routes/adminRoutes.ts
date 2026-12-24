import { Router } from 'express';
import { downloadBackup } from '../controllers/adminController';
import { restoreBackupHandler } from '../controllers/restoreAdminController';
import {
  getDeletionSettingsHandler,
  updateDeletionSettings,
} from '../controllers/deletionSettingsController';
import {
  getDeletionRequests,
  cancelDeletionHandler,
  releaseDeletionHandler,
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
  getAdminUsers,
  getAdminUser,
  deleteAdminUserHandler,
  changeAdminUserRoleHandler,
  sendAdminPasswordResetHandler,
  signOutAdminUserHandler,
  unlockAdminUserHandler,
} from '../controllers/adminUserController';
import {
  getReviewQueueHandler,
  approveReviewQueueHandler,
} from '../controllers/reviewQueueAdminController';
import { getReverifyStatusHandler } from '../controllers/reverifyAdminController';
import {
  getSecuritySettingsHandler,
  updateSecuritySettings,
} from '../controllers/securitySettingsController';
import {
  getOpsStatusHandler,
  getMetricsSummaryHandler,
  runRagSyncHandler,
  runDeletionSweepHandler,
} from '../controllers/opsAdminController';
import {
  adminRequestIdSchema,
  adminUserIdParamSchema,
  adminUsersQuerySchema,
  adminUserRoleSchema,
  deletionRequestIdParamSchema,
  deletionRequestsQuerySchema,
  deletionSettingsSchema,
  recipeSuggestionIdParamSchema,
  recipeSuggestionsQuerySchema,
  reviewQueueIdParamSchema,
  securitySettingsSchema,
} from '../validators/adminSchemas';
import { protect, requireRole } from '../middleware/authMiddleware';
import { validate } from '../middleware/validate';
import { backupAuth } from '../middleware/backupAuth';
import { restoreBodyParser } from '../middleware/restoreBodyParser';
import { authLimiter } from './authRoutes';

const router = Router();

// Full-database backup download. Owner-only: admin session or the
// X-Backup-Token shared secret (see backupAuth).
router.get('/backup', backupAuth, downloadBackup);

// Restore a backup file (admin session only — no token fallback: the
// backup token is for the unattended script, not for importing data).
// The body is the backup JSON, plain or gzipped for exports over
// the plain limit; the service validates it first. The large-body
// parser sits AFTER auth (and after the global /api rate limiter in
// app.ts): only an authorized admin restore pays the parse or
// decompression cost — see backupLimits for the caps and tradeoff.
router.post(
  '/restore',
  protect,
  requireRole('admin'),
  restoreBodyParser,
  restoreBackupHandler
);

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

// Sign-in lockout policy values (admin session only — same reasoning
// as deletion settings: the backup token is for the unattended script,
// not for policy changes). The login lockout reads the live values.
router.get('/security-settings', protect, requireRole('admin'), getSecuritySettingsHandler);
router.patch(
  '/security-settings',
  protect,
  requireRole('admin'),
  validate({ body: securitySettingsSchema }),
  updateSecuritySettings
);

// Deletion-request list (admin session only): the self-service deletions
// users scheduled from the Privacy page, newest first.
router.get(
  '/deletion-requests',
  protect,
  requireRole('admin'),
  validate({ query: deletionRequestsQuerySchema }),
  getDeletionRequests
);
// Cancel a scheduled deletion (admin only). The owner can also cancel it
// themselves by signing in and recovering (POST /api/auth/cancel-deletion).
router.post(
  '/cancel-deletion',
  protect,
  requireRole('admin'),
  validate({ body: adminRequestIdSchema }),
  cancelDeletionHandler
);
// Release a held deletion (admin only): a restore holds every imported
// `scheduled` / `deleting` request until an admin explicitly releases
// it, so the sweep cannot act on a deletion decision the restore could
// not see. Releasing is that explicit say-so.
router.post(
  '/deletion-requests/:id/release',
  protect,
  requireRole('admin'),
  validate({ params: deletionRequestIdParamSchema }),
  releaseDeletionHandler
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

// Review queue (admin session only). Recipes land here when their
// last verification verdict was needs_review (the tag) or the AI
// check was unavailable when they published (aiReviewPending).
// Approving is the admin's judgment — no AI re-verification runs —
// and it clears the flag and the tag so the recipe leaves the queue.
// Publication is NOT held: these recipes are already published with
// the needs-review tag, and the queue is review + act, not a gate.
router.get(
  '/review-queue',
  protect,
  requireRole('admin'),
  getReviewQueueHandler
);
router.post(
  '/review-queue/:id/approve',
  protect,
  requireRole('admin'),
  validate({ params: reviewQueueIdParamSchema }),
  approveReviewQueueHandler
);

// Re-verify status (admin session only, audit item #4). Recipes still
// waiting for their AI check, newest first, plus the last recorded
// re-verify run — manual trigger or the 10-minute interval. Shown on
// the review-queue page, where the admin also triggers a run now.
router.get('/reverify-status', protect, requireRole('admin'), getReverifyStatusHandler);

// Background-jobs operations view (admin session only, audit item #5).
// The last recorded run of every background job, with run-now triggers
// for the RAG sync and the deletion sweep. Link check and re-verify
// already have their own status pages — the ops view only points at
// them. Run-now reuses the job itself, so a manual run is the same
// run the schedule would do.
router.get('/ops-status', protect, requireRole('admin'), getOpsStatusHandler);
router.get('/metrics-summary', protect, requireRole('admin'), getMetricsSummaryHandler);
router.post('/ops/run-rag-sync', protect, requireRole('admin'), runRagSyncHandler);
router.post(
  '/ops/run-deletion-sweep',
  protect,
  requireRole('admin'),
  runDeletionSweepHandler
);

// User management (admin session only). The list is the admin's view of
// every account; detail adds ownership counts and any scheduled
// deletion. Delete reuses the shared cleanup with recipes left as
// community recipes; role changes and forced sign-outs bump tokenVersion
// so the user's sessions are invalidated at once.
router.get(
  '/users',
  protect,
  requireRole('admin'),
  validate({ query: adminUsersQuerySchema }),
  getAdminUsers
);
router.get(
  '/users/:id',
  protect,
  requireRole('admin'),
  validate({ params: adminUserIdParamSchema }),
  getAdminUser
);
router.delete(
  '/users/:id',
  protect,
  requireRole('admin'),
  validate({ params: adminUserIdParamSchema }),
  deleteAdminUserHandler
);
router.patch(
  '/users/:id/role',
  protect,
  requireRole('admin'),
  validate({ params: adminUserIdParamSchema, body: adminUserRoleSchema }),
  changeAdminUserRoleHandler
);
// Same reset email as forgot-password, same rate limit — but an admin
// session skips it (audit item #6): the admin is authenticated and
// trusted, and managing users can legitimately mean several resets in
// a row. `protect` runs first so the limiter can see the session; a
// signed-out caller gets 401, a non-admin 403, without burning quota.
router.post(
  '/users/:id/send-password-reset',
  protect,
  requireRole('admin'),
  authLimiter,
  validate({ params: adminUserIdParamSchema }),
  sendAdminPasswordResetHandler
);
router.post(
  '/users/:id/sign-out',
  protect,
  requireRole('admin'),
  validate({ params: adminUserIdParamSchema }),
  signOutAdminUserHandler
);
// Clear a login lockout early (audit item #2).
router.post(
  '/users/:id/unlock',
  protect,
  requireRole('admin'),
  validate({ params: adminUserIdParamSchema }),
  unlockAdminUserHandler
);

export default router;
