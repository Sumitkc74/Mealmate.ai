import { Types } from 'mongoose';
import { Recipe, COMMUNITY_OWNER_ID, type IRecipeVerification } from '../models/Recipe';
import { User } from '../models/User';
import { NEEDS_REVIEW_TAG, applyVerificationTag } from './recipeVerifier';
import { AppError } from '../utils/AppError';
import { normalizePagination, type Pagination, type PagedResult } from '../utils/pagination';
import { syncRecipesToRag } from './ragSync';

/**
 * One recipe awaiting admin review (audit item #3).
 *
 * Queue membership is derived from two stored facts: the
 * 'needs-review' tag (applied when the last verification verdict was
 * needs_review, removed on 'verified') and aiReviewPending (true when
 * the AI check was unavailable at the last verification). The verdict
 * is 'needs_review' for every queued recipe by definition; `reason`
 * says which of the two facts queued it. The last gatekeeper result
 * is also persisted on the recipe (`verification`) and carried here
 * so the admin sees the score and issues — null for recipes verified
 * before that was stored.
 */
export interface ReviewQueueItem {
  id: string;
  title: string;
  slug: string;
  /** Null when the recipe has no recorded submitter. */
  submitter: { name: string; email: string | null } | null;
  /** Always 'needs_review' — membership in the queue implies it. */
  verdict: 'needs_review';
  /** Which stored fact queued the recipe. */
  reason: 'ai-unavailable' | 'needs-review';
  aiReviewPending: boolean;
  /** Recipe __v, for If-Match approve precondition. */
  version: number;
  /** Last stored gatekeeper result; null for legacy recipes. */
  verification: {
    score: number;
    verdict: 'verified' | 'needs_review' | 'rejected';
    summary: string;
    issues: Array<{
      severity: 'error' | 'warning' | 'info';
      category: string;
      message: string;
      field?: string;
    }>;
    aiUnavailable: boolean;
    /** ISO date string. */
    checkedAt: string;
  } | null;
  /** ISO date string. */
  createdAt: string;
}

interface QueuedRecipeLean {
  _id: Types.ObjectId;
  title: string;
  slug: string;
  createdBy?: Types.ObjectId;
  tags?: string[];
  aiReviewPending?: boolean;
  __v?: number;
  verification?: IRecipeVerification;
  createdAt: Date;
}

function toItem(
  recipe: QueuedRecipeLean,
  owners: Map<string, { email: string; name: string }>
): ReviewQueueItem {
  let submitter: ReviewQueueItem['submitter'] = null;
  if (recipe.createdBy) {
    const id = String(recipe.createdBy);
    if (id === String(COMMUNITY_OWNER_ID)) {
      submitter = { name: 'Community', email: null };
    } else {
      const owner = owners.get(id);
      submitter = owner
        ? { name: owner.name, email: owner.email }
        : { name: 'Unknown', email: null };
    }
  }
  return {
    id: String(recipe._id),
    title: recipe.title,
    slug: recipe.slug,
    submitter,
    verdict: 'needs_review',
    reason: recipe.aiReviewPending === true ? 'ai-unavailable' : 'needs-review',
    aiReviewPending: recipe.aiReviewPending === true,
    version: recipe.__v ?? 0,
    verification: recipe.verification
      ? {
          score: recipe.verification.score,
          verdict: recipe.verification.verdict,
          summary: recipe.verification.summary,
          issues: recipe.verification.issues.map((issue) => ({
            severity: issue.severity,
            category: issue.category,
            message: issue.message,
            ...(issue.field ? { field: issue.field } : {}),
          })),
          aiUnavailable: recipe.verification.aiUnavailable === true,
          checkedAt: new Date(recipe.verification.checkedAt).toISOString(),
        }
      : null,
    createdAt: recipe.createdAt.toISOString(),
  };
}

/**
 * Recipes needing review: the needs-review tag OR a pending AI check.
 * Newest first; default page is the historical 100, limit/offset
 * reach beyond it and `total` says how many are queued. Publication
 * is NOT held by this queue: these recipes are already published
 * with the needs-review tag, and this list is review + act, not a
 * publish gate.
 */
export async function listReviewQueue(
  pagination?: Partial<Pagination>
): Promise<PagedResult<ReviewQueueItem>> {
  const { limit, offset } = normalizePagination(pagination, 100);
  const filter = {
    $or: [{ tags: NEEDS_REVIEW_TAG }, { aiReviewPending: true }],
  };
  const [recipes, total] = await Promise.all([
    Recipe.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
    Recipe.countDocuments(filter),
  ]);
  const ownerIds = [
    ...new Set(
      recipes
        .map((r) => r.createdBy)
        .filter((id): id is Types.ObjectId => !!id)
        .map(String)
    ),
  ];
  const owners =
    ownerIds.length > 0
      ? await User.find({ _id: { $in: ownerIds } })
          .select('email name')
          .lean()
      : [];
  const byId = new Map(owners.map((u) => [String(u._id), u]));
  return {
    items: recipes.map((r) => toItem(r as unknown as QueuedRecipeLean, byId)),
    total,
    limit,
    offset,
  };
}

/**
 * Approve a queued recipe: the admin has reviewed it and it leaves
 * the queue. No AI re-verification runs — approval is the admin's
 * judgment, recorded by clearing the pending flag and removing the
 * needs-review tag (the same state a 'verified' verdict would have
 * produced). 404 when unknown, 400 when the recipe is not in a
 * reviewable state.
 */
export async function approveReviewQueueItem(
  id: string,
  expectedVersion?: number
): Promise<ReviewQueueItem> {
  const recipe = await Recipe.findById(id);
  if (!recipe) throw AppError.notFound('No recipe with that id.');
  const inQueue = recipe.aiReviewPending === true || (recipe.tags ?? []).includes(NEEDS_REVIEW_TAG);
  if (!inQueue) {
    throw AppError.badRequest('This recipe does not need review.');
  }
  if (expectedVersion !== undefined && (recipe.__v ?? 0) !== expectedVersion) {
    throw AppError.conflict('Recipe changed since it was loaded. Reload and try again.');
  }
  // Version-conditional update: a concurrent edit/approve between read
  // and write 409s instead of being silently overwritten; __v bumps.
  const updated = await Recipe.findOneAndUpdate(
    {
      _id: recipe._id,
      __v: recipe.__v ?? 0,
      $or: [{ aiReviewPending: true }, { tags: NEEDS_REVIEW_TAG }],
    },
    {
      $set: {
        aiReviewPending: false,
        tags: applyVerificationTag(recipe.tags, 'verified'),
      },
      $inc: { __v: 1 },
    },
    { new: true }
  );
  if (!updated) {
    const current = await Recipe.findById(id).select('aiReviewPending tags').lean();
    if (!current) throw AppError.notFound('No recipe with that id.');
    if (current.aiReviewPending !== true && !(current.tags ?? []).includes(NEEDS_REVIEW_TAG)) {
      throw AppError.badRequest('This recipe does not need review.');
    }
    throw AppError.conflict('Recipe changed since it was loaded. Reload and try again.');
  }
  void syncRecipesToRag();
  const owners = new Map<string, { email: string; name: string }>();
  if (updated.createdBy && String(updated.createdBy) !== String(COMMUNITY_OWNER_ID)) {
    const owner = await User.findById(updated.createdBy).select('email name').lean();
    if (owner) owners.set(String(updated.createdBy), owner);
  }
  return toItem(
    {
      _id: updated._id,
      title: updated.title,
      slug: updated.slug,
      createdBy: updated.createdBy,
      tags: updated.tags,
      aiReviewPending: updated.aiReviewPending,
      __v: updated.__v,
      verification: updated.verification ?? undefined,
      createdAt: updated.createdAt,
    },
    owners
  );
}
