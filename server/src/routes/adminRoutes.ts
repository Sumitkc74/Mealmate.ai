import { Router } from 'express';
import { downloadBackup } from '../controllers/adminController';
import { backupAuth } from '../middleware/backupAuth';

const router = Router();

// Full-database backup download. Owner-only: admin session or the
// X-Backup-Token shared secret (see backupAuth).
router.get('/backup', backupAuth, downloadBackup);

export default router;
