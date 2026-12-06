import { asyncHandler } from '../utils/asyncHandler';
import { listReviewQueue, approveReviewQueueItem } from '../services/reviewQueue';

/** Admin review queue: recipes with a needs-review verdict or a pending AI check, newest first. */
export const getReviewQueueHandler = asyncHandler(async (_req, res) => {
  const items = await listReviewQueue();
  res.json({ success: true, items });
});

/**
 * Approve a queued recipe (admin only). No AI re-verification runs —
 * approval is the admin's judgment: the pending flag is cleared and
 * the needs-review tag removed, so the recipe leaves the queue.
 */
export const approveReviewQueueHandler = asyncHandler<{ id: string }>(async (req, res) => {
  const ifMatch = req.headers['if-match'];
  const expected =
    typeof ifMatch === 'string' && /^"?\d+"?$/.test(ifMatch.trim())
      ? Number(ifMatch.trim().replace(/"/g, ''))
      : undefined;
  const recipe = await approveReviewQueueItem(req.params.id, expected);
  res.json({
    success: true,
    message: `"${recipe.title}" approved and removed from the review queue.`,
    recipe,
  });
});
