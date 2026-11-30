import { asyncHandler } from '../utils/asyncHandler';
import { restoreBackup } from '../services/restoreBackup';

/**
 * Restore a backup file (admin session only). The request body IS the
 * backup JSON from GET /api/admin/backup — the service validates the
 * format version and the per-collection counts before importing
 * anything, pauses the deletion worker for the restore, reconciles
 * scheduled deletions, and reissues outstanding links. A validation
 * failure imports nothing.
 */
export const restoreBackupHandler = asyncHandler(async (req, res) => {
  const report = await restoreBackup(req.body);
  res.json({ success: true, ...report });
});
