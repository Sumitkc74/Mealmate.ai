import { asyncHandler } from '../utils/asyncHandler';
import { restoreBackup } from '../services/restoreBackup';
import { syncRecipesToRag } from '../services/ragSync';

/**
 * Restore a backup file (admin session only). The request body IS the
 * backup JSON from GET /api/admin/backup — the service validates the
 * format version and the per-collection counts before importing
 * anything, runs the import + reconcile in one transaction, verifies
 * every restored document landed, and pauses the deletion worker for
 * the restore. A validation failure imports nothing; an import failure
 * rolls the database back.
 */
export const restoreBackupHandler = asyncHandler(async (req, res) => {
  const report = await restoreBackup(req.body);
  res.json({ success: true, ...report });
  // Post-commit: restored recipes replace the library the AI index
  // was built from, so re-index (retry-on-failed covers failures).
  void syncRecipesToRag();
});
