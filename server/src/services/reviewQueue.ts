import { Types } from 'mongoose';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { User } from '../models/User';
import { NEEDS_REVIEW_TAG, applyVerificationTag } from './recipeVerifier';
import { AppError } from '../utils/AppError';

/**
 * One recipe awaiting admin review (audit item #3).
 *
 * The verification verdict, score, issues and suggestions are NOT
 * stored on the recipe — verifyRecipe returns them transiently and
 * only two facts persist: the 'needs-review' tag (applied when the
 * last verification verdict was needs_review, removed on 'verified')
 * and aiReviewPending (true when the AI check was unavailable at the
 * last verification). So the queue is derived from those two stored
 * facts, and the verdict is 'needs_review' for every queued recipe
 * by definition. `reason` says which of the two facts queued it.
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
    reason:
      recipe.aiReviewPending === true ? 'ai-unavailable' : 'needs-review',
    aiReviewPending: recipe.aiReviewPending === true,
    createdAt: recipe.createdAt.toISOString(),
  };
}

/**
 * Recipes needing review: the needs-review tag OR a pending AI check.
 * Newest first, capped at 100 — the same guard as the other admin
 * lists. Publication is NOT held by this queue: these recipes are
 * already published with the needs-review tag, and this list is
 * review + act, not a publish gate.
 */
export async function listReviewQueue(): Promise<ReviewQueueItem[]> {
  const recipes = await Recipe.find({
    $or: [{ tags: NEEDS_REVIEW_TAG }, { aiReviewPending: true }],
  })
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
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
  return recipes.map((r) =>
    toItem(r as unknown as QueuedRecipeLean, byId)
  );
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
  id: string
): Promise<ReviewQueueItem> {
  const recipe = await Recipe.findById(id);
  if (!recipe) throw AppError.notFound('No recipe with that id.');
  const inQueue =
    recipe.aiReviewPending === true ||
    (recipe.tags ?? []).includes(NEEDS_REVIEW_TAG);
  if (!inQueue) {
    throw AppError.badRequest('This recipe does not need review.');
  }
  recipe.aiReviewPending = false;
  recipe.tags = applyVerificationTag(recipe.tags, 'verified');
  await recipe.save();

  const owners = new Map<string, { email: string; name: string }>();
  if (
    recipe.createdBy &&
    String(recipe.createdBy) !== String(COMMUNITY_OWNER_ID)
  ) {
    const owner = await User.findById(recipe.createdBy)
      .select('email name')
      .lean();
    if (owner) owners.set(String(recipe.createdBy), owner);
  }
  return toItem(
    {
      _id: recipe._id,
      title: recipe.title,
      slug: recipe.slug,
      createdBy: recipe.createdBy,
      tags: recipe.tags,
      aiReviewPending: recipe.aiReviewPending,
      createdAt: recipe.createdAt,
    },
    owners
  );
}
