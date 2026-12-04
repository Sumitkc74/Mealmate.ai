import { Router } from 'express';
import {
  listGroceryLists,
  getGroceryList,
  generateFromPlan,
  addGroceryItem,
  updateGroceryItem,
  setAllGroceryItemsChecked,
  transferCheckedToPantry,
  deleteGroceryList,
} from '../controllers/groceryController';
import { protect } from '../middleware/authMiddleware';
import { validate } from '../middleware/validate';
import {
  generateFromPlanSchema,
  addGroceryItemSchema,
  updateGroceryItemSchema,
  setAllGroceryItemsCheckedSchema,
  idParamSchema,
} from '../validators/grocerySchemas';

const router = Router();
router.use(protect);

router.get('/', listGroceryLists);
router.post('/generate', validate({ body: generateFromPlanSchema }), generateFromPlan);
router.post('/:id/items', validate({ params: idParamSchema, body: addGroceryItemSchema }), addGroceryItem);
router.get('/:id', validate({ params: idParamSchema }), getGroceryList);
router.patch(
  '/:id/items',
  validate({ params: idParamSchema, body: updateGroceryItemSchema }),
  updateGroceryItem
);
router.patch(
  '/:id/items/bulk',
  validate({ params: idParamSchema, body: setAllGroceryItemsCheckedSchema }),
  setAllGroceryItemsChecked
);
router.post(
  '/:id/transfer-to-pantry',
  validate({ params: idParamSchema }),
  transferCheckedToPantry
);
router.delete('/:id', validate({ params: idParamSchema }), deleteGroceryList);

export default router;
