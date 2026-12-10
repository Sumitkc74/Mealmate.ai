import { asyncHandler } from '../utils/asyncHandler';
import { getLinkCheckReport, runLinkCheck } from '../services/linkCheck';

/**
 * The latest stored link-check report (admin only). Before the first
 * run there is no report: lastCheckedAt is null and items is empty,
 * and the page says the check has never run.
 */
export const getLinkCheckReportHandler = asyncHandler(async (_req, res) => {
  const report = await getLinkCheckReport();
  res.json({ success: true, report });
});

/**
 * Trigger a check run (admin only). The run takes ~30-60s, so it is
 * fire-and-forget: this returns immediately with the current stored
 * report, and the page refetches after a delay to pick up the fresh
 * one. A run already in progress is a no-op (the in-flight run's
 * result is what lands).
 */
export const runLinkCheckHandler = asyncHandler(async (_req, res) => {
  const report = await getLinkCheckReport();
  void runLinkCheck({ force: true });
  res.json({ success: true, started: true, report });
});
