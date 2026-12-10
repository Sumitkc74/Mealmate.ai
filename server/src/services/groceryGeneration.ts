import { Types } from 'mongoose';
import { GroceryList, type GroceryListDocument, type IGroceryItem } from '../models/GroceryList';
import { AppError } from '../utils/AppError';
import {
  manualItemSignature,
  mergeRegeneratedItems,
  type PantryEntryLike,
} from '../utils/groceryAggregator';
import { logger } from '../config/logger';

/**
 * One generated grocery list per (user, meal plan), enforced by the
 * partial unique index on GroceryList. Generation is an atomic upsert:
 * two concurrent generates can no longer both see "no list" and both
 * create — the loser of the upsert race gets the winner's list back
 * and merges into it. Pre-index duplicate lists (created before the
 * index existed) are consolidated into the oldest list, whose id/link
 * stays valid, before the index is built at startup and whenever a
 * regeneration finds them.
 */

function itemsOf(list: GroceryListDocument): IGroceryItem[] {
  return list.items.map((i) => (i as unknown as { toObject(): IGroceryItem }).toObject());
}

/**
 * Previous user state across a set of duplicate lists for one plan:
 * the oldest list in full, plus duplicate lines that are not exact
 * manual clones of a line already in the oldest.
 */
function previousItemsFrom(lists: GroceryListDocument[]): IGroceryItem[] {
  const [oldest, ...duplicates] = lists;
  const oldestItems = oldest ? itemsOf(oldest) : [];
  const manualSignatures = new Set(
    oldestItems.filter((i) => !i.sources || i.sources.length === 0).map(manualItemSignature)
  );
  return [
    ...oldestItems,
    ...duplicates.flatMap((l) =>
      itemsOf(l).filter(
        (i) => (i.sources && i.sources.length > 0) || !manualSignatures.has(manualItemSignature(i))
      )
    ),
  ];
}

/**
 * Fold every duplicate generated list into the oldest list for its
 * (user, meal plan) and delete the duplicates. Item state is preserved
 * as-is (no re-aggregation): generated lines duplicated across lists
 * keep the oldest copy (checked if either copy was checked), manual
 * lines are kept unless exact clones. Returns groups consolidated.
 * Must run before the unique index is built — index creation fails
 * while duplicates exist.
 */
export async function consolidateDuplicateGroceryLists(): Promise<number> {
  const groups = await GroceryList.aggregate<{
    _id: { user: Types.ObjectId; mealPlan: Types.ObjectId };
    count: number;
  }>([
    { $match: { mealPlan: { $exists: true, $ne: null } } },
    { $group: { _id: { user: '$user', mealPlan: '$mealPlan' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]);
  for (const group of groups) {
    const lists = await GroceryList.find({
      user: group._id.user,
      mealPlan: group._id.mealPlan,
    }).sort({ createdAt: 1 });
    if (lists.length < 2) continue;
    const [oldest, ...duplicates] = lists as [GroceryListDocument, ...GroceryListDocument[]];
    const merged: IGroceryItem[] = [];
    const generatedAt = new Map<string, IGroceryItem>();
    for (const item of previousItemsFrom(lists)) {
      if (!item.sources || item.sources.length === 0) {
        merged.push(item);
        continue;
      }
      const key = [
        item.ingredient,
        ...item.sources.map((s) => String(s.recipe ?? s.title)).sort(),
      ].join('::');
      const prior = generatedAt.get(key);
      if (prior) {
        prior.checked = prior.checked || item.checked;
      } else {
        const copy = { ...item };
        generatedAt.set(key, copy);
        merged.push(copy);
      }
    }
    oldest.items = merged as unknown as typeof oldest.items;
    // save() bumps __v: regeneration's version check relies on
    // every item writer doing so.
    await oldest.save();
    // Only duplicates unchanged since read; an edited one is folded by
    // the next consolidation instead of losing its edit.
    await GroceryList.deleteMany({
      $or: duplicates.map((d) => ({ _id: d._id, __v: d.__v ?? 0 })),
    });
    logger.info(
      {
        user: String(group._id.user),
        mealPlan: String(group._id.mealPlan),
        folded: duplicates.length,
      },
      'Consolidated duplicate generated grocery lists'
    );
  }
  return groups.length;
}

/** Build grocery indexes after duplicate consolidation has made data safe. */
export async function createGroceryListIndexes(): Promise<void> {
  await GroceryList.createIndexes();
}

/**
 * Startup: consolidate pre-index duplicates, then build indexes
 * (including the partial unique generated-list index). GroceryList
 * has autoIndex off so Mongoose cannot race this and fail the index
 * build on duplicate data before consolidation runs.
 */
export async function ensureGroceryListIndexes(): Promise<void> {
  await consolidateDuplicateGroceryLists();
  await createGroceryListIndexes();
}

export interface UpsertGeneratedGroceryListInput {
  userId: string;
  mealPlanId: Types.ObjectId;
  name: string;
  freshItems: IGroceryItem[];
  pantry: PantryEntryLike[];
  /** Rename the reused list when provided (generate endpoint). */
  renameTo?: string;
  /** MealPlan __v aggregated from; a regen from an older snapshot than
   *  the stored one is refused (STALE_PLAN_SNAPSHOT) so it cannot
   *  overwrite a list generated from a newer plan. */
  sourceMealPlanVersion?: number;
}

/**
 * Create or regenerate the generated list for a plan atomically.
 * Existing duplicates are folded in (checked/manual state preserved
 * via mergeRegeneratedItems); creation is a single upsert so
 * concurrent generates yield exactly one list.
 *
 * Regeneration is version-checked: the merged items replace the
 * stored array only if __v is still the version that was read (every
 * item writer bumps __v). An edit saved in another tab between the
 * read and the replace therefore conflicts instead of being
 * overwritten — the merge is recomputed from the fresh state and
 * retried, bounded, so the concurrent checkbox/manual item survives.
 */
const REGENERATE_MAX_ATTEMPTS = 5;

export async function upsertGeneratedGroceryList(
  input: UpsertGeneratedGroceryListInput
): Promise<{ list: GroceryListDocument; created: boolean }> {
  const user = new Types.ObjectId(input.userId);
  for (let attempt = 0; attempt < REGENERATE_MAX_ATTEMPTS; attempt += 1) {
    const existingLists = await GroceryList.find({
      user,
      mealPlan: input.mealPlanId,
    }).sort({ createdAt: 1 });

    if (existingLists.length === 0) {
      let result;
      try {
        result = await GroceryList.findOneAndUpdate(
          { user, mealPlan: input.mealPlanId },
          {
            $setOnInsert: {
              user,
              mealPlan: input.mealPlanId,
              name: input.name,
              items: input.freshItems,
              generatedAt: new Date(),
              ...(input.sourceMealPlanVersion !== undefined
                ? { sourceMealPlanVersion: input.sourceMealPlanVersion }
                : {}),
            },
          },
          { upsert: true, new: true, includeResultMetadata: true }
        );
      } catch (err) {
        // Concurrent create won the unique index: merge into it.
        if ((err as { code?: unknown })?.code === 11000) continue;
        throw err;
      }
      if (result.lastErrorObject?.upserted) {
        return { list: result.value as GroceryListDocument, created: true };
      }
      // Lost the create race: re-read and merge into the winner.
      continue;
    }

    const [oldest, ...duplicates] = existingLists as [
      GroceryListDocument,
      ...GroceryListDocument[],
    ];
    if (
      input.sourceMealPlanVersion !== undefined &&
      oldest.sourceMealPlanVersion !== undefined &&
      oldest.sourceMealPlanVersion > input.sourceMealPlanVersion
    ) {
      throw AppError.conflict('Meal plan changed while generating. Please try again.', {
        code: 'STALE_PLAN_SNAPSHOT',
      });
    }
    const items = mergeRegeneratedItems(
      input.freshItems,
      previousItemsFrom(existingLists),
      input.pantry
    );
    const updated = await GroceryList.findOneAndUpdate(
      {
        _id: oldest._id,
        user,
        __v: oldest.__v ?? 0,
        ...(input.sourceMealPlanVersion !== undefined
          ? {
              $or: [
                { sourceMealPlanVersion: { $exists: false } },
                { sourceMealPlanVersion: { $lte: input.sourceMealPlanVersion } },
              ],
            }
          : {}),
      },
      {
        $set: {
          items,
          generatedAt: new Date(),
          ...(input.renameTo ? { name: input.renameTo } : {}),
          ...(input.sourceMealPlanVersion !== undefined
            ? { sourceMealPlanVersion: input.sourceMealPlanVersion }
            : {}),
        },
        $inc: { __v: 1 },
      },
      { new: true }
    );
    if (!updated) {
      // Version conflict (or the list was deleted): re-read and
      // recompute the merge from the fresh state.
      continue;
    }
    if (duplicates.length > 0) {
      // Delete only duplicates unchanged since the read; one edited
      // mid-regeneration is folded in by the next attempt instead of
      // being discarded with its edit.
      const deleted = await GroceryList.deleteMany({
        $or: duplicates.map((d) => ({ _id: d._id, __v: d.__v ?? 0 })),
      });
      if (deleted.deletedCount < duplicates.length) continue;
    }
    return { list: updated, created: false };
  }
  throw AppError.conflict('Grocery list changed while regenerating. Please try again.');
}
