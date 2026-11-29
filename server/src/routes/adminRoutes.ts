import { Router } from 'express';
import { downloadBackup } from '../controllers/adminController';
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
  adminEmailSchema,
  deletionSettingsSchema,
} from '../validators/adminSchemas';
import { protect, requireRole } from '../middleware/authMiddleware';
import { validate } from '../middleware/validate';
import { backupAuth } from '../middleware/backupAuth';

const router = Router();

// Full-database backup download. Owner-only: admin session or the
// X-Backup-Token shared secret (see backupAuth).
router.get('/backup', backupAuth, downloadBackup);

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

export default router;
