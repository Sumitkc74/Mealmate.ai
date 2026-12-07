import { asyncHandler } from '../utils/asyncHandler';
import { getReverifyStatus } from '../services/reverifyStatus';
import { parsePagination } from '../utils/pagination';

/**
 * Admin re-verify status (audit item #4): recipes still waiting for
 * their AI check (aiReviewPending), newest first, plus the last
 * recorded re-verify run — manual trigger or the 10-minute interval.
 * Before any run there is no report: lastRun is null and the page
 * says no run has been recorded yet.
 */
export const getReverifyStatusHandler = asyncHandler(async (req, res) => {
  const query = req.query as Record<string, string | undefined>;
  const status = await getReverifyStatus(parsePagination(query, 100));
  res.json({ success: true, status });
});
