import { Router } from 'express';
import {
  listRecipes,
  getRecipe,
  getRecipeImage,
  createRecipe,
  bulkCreateRecipes,
  updateRecipe,
  deleteRecipe,
  archiveRecipe,
  unarchiveRecipe,
  scheduleRecipeDeletion,
  cancelRecipeDeletion,
  generateRecipe,
  verifyRecipeController,
  estimateNutritionController,
  reverifyPendingRecipesController,
  addFavoriteRecipe,
  removeFavoriteRecipe,
} from '../controllers/recipeController';
import { validate } from '../middleware/validate';
import { protect, optionalProtect, requireRole } from '../middleware/authMiddleware';
import { aiCostLimiter } from '../middleware/aiCostLimiter';
import {
  createRecipeSchema,
  bulkCreateRecipeSchema,
  updateRecipeSchema,
  listRecipesQuerySchema,
  recipeIdParamSchema,
  recipeIdOrSlugParamSchema,
  generateRecipeSchema,
  verifyRecipeSchema,
  estimateNutritionSchema,
} from '../validators/recipeSchemas';

const router = Router();

router.get('/', optionalProtect, validate({ query: listRecipesQuerySchema }), listRecipes);
// The image proxy must come before `/:id` or "image" would be read as a
// recipe id/slug.
router.get('/image', getRecipeImage);
router.post('/verify', protect, aiCostLimiter, validate({ body: verifyRecipeSchema }), verifyRecipeController);
router.post(
  '/estimate-nutrition',
  protect,
  aiCostLimiter,
  validate({ body: estimateNutritionSchema }),
  estimateNutritionController
);
router.post('/generate', protect, aiCostLimiter, validate({ body: generateRecipeSchema }), generateRecipe);
router.post('/bulk', protect, aiCostLimiter, validate({ body: bulkCreateRecipeSchema }), bulkCreateRecipes);
// Admin only (audit item #4): any signed-in user could previously burn
// Gemini calls re-verifying pending recipes. The 10-minute interval run
// in server.ts is the system's own schedule and is unchanged.
router.post('/reverify-pending', protect, requireRole('admin'), aiCostLimiter, reverifyPendingRecipesController);
router.get('/:id', optionalProtect, validate({ params: recipeIdOrSlugParamSchema }), getRecipe);
// Create/update run AI verification (assertRecipeSafe) like /verify, so
// they share the AI cost limiter — without it they were the bypass
// around the quota every other AI-backed route enforces.
router.post('/', protect, aiCostLimiter, validate({ body: createRecipeSchema }), createRecipe);
router.patch(
  '/:id',
  protect,
  aiCostLimiter,
  validate({ params: recipeIdParamSchema, body: updateRecipeSchema }),
  updateRecipe
);
router.delete('/:id', protect, validate({ params: recipeIdParamSchema }), deleteRecipe);
router.post('/:id/archive', protect, validate({ params: recipeIdParamSchema }), archiveRecipe);
router.post('/:id/unarchive', protect, validate({ params: recipeIdParamSchema }), unarchiveRecipe);
router.post('/:id/schedule-deletion', protect, validate({ params: recipeIdParamSchema }), scheduleRecipeDeletion);
router.post('/:id/cancel-deletion', protect, validate({ params: recipeIdParamSchema }), cancelRecipeDeletion);
router.post('/:id/favorite', protect, validate({ params: recipeIdParamSchema }), addFavoriteRecipe);
router.delete('/:id/favorite', protect, validate({ params: recipeIdParamSchema }), removeFavoriteRecipe);

export default router;
