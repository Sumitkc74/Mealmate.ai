import { asyncHandler } from '../utils/asyncHandler';
import { getReverifyStatus } from '../services/reverifyStatus';

/**
 * Admin re-verify status (audit item #4): recipes still waiting for
 * their AI check (aiReviewPending), newest first, plus the last
 * recorded re-verify run — manual trigger or the 10-minute interval.
 * Before any run there is no report: lastRun is null and the page
 * says no run has been recorded yet.
 */
export const getReverifyStatusHandler = asyncHandler(async (_req, res) => {
  const status = await getReverifyStatus();
  res.json({ success: true, status });
});
