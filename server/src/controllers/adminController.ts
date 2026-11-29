import type { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';

/**
 * Full-database backup download (owner-only, see `backupAuth`).
 *
 * Dumps every collection as JSON so the data can be restored if the free
 * Atlas cluster is ever lost: Atlas M0 has no backups of its own, and it
 * pauses after 30 days with zero connections. Users are selected with
 * `+password` so a restore preserves logins (the bcrypt hashes); the
 * password-reset token hash/expiry and lockout counters are `select: false`
 * and stay out — they are single-use or transient and have no restore
 * value.
 */
export const downloadBackup = asyncHandler(async (_req: Request, res: Response) => {
  const [users, recipes, mealPlans, groceryLists, deletionRequests] = await Promise.all([
    User.find().select('+password').lean(),
    Recipe.find().lean(),
    MealPlan.find().lean(),
    GroceryList.find().lean(),
    DeletionRequest.find().lean(),
  ]);

  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="mealmate-backup-${date}.json"`);
  res.json({
    success: true,
    exportedAt: new Date().toISOString(),
    counts: {
      users: users.length,
      recipes: recipes.length,
      mealPlans: mealPlans.length,
      groceryLists: groceryLists.length,
      deletionRequests: deletionRequests.length,
    },
    collections: { users, recipes, mealPlans, groceryLists, deletionRequests },
  });
});
