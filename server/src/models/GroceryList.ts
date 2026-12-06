import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

export const GROCERY_CATEGORIES = [
  'produce',
  'dairy',
  'meat',
  'seafood',
  'bakery',
  'pantry',
  'frozen',
  'beverages',
  'snacks',
  'spices',
  'other',
] as const;
export type GroceryCategory = (typeof GROCERY_CATEGORIES)[number];

/**
 * Per-item provenance — which recipe(s) contributed this ingredient and
 * how much from each. Populated by the aggregator so the grocery list UI
 * can show "for Beef Bulgogi · Chicken Biryani" under each line.
 */
export interface IGroceryItemSource {
  recipe?: Types.ObjectId;
  title: string;
  quantity?: number;
  unit?: string;
}

export interface IGroceryPortionAmount {
  quantity: number;
  unit?: string;
}

export interface IGroceryItem {
  ingredient: string;
  quantity?: number;
  unit?: string;
  /** How many portions of this line (recipe planned N times, or manual adds). */
  portions?: number;
  /**
   * Portions the meal plan itself calls for. Regeneration recomputes this
   * from the plan, so a plan that shrinks shrinks the line.
   */
  plannedPortions?: number;
  /**
   * Extra portions the user added by hand beyond the planned count.
   * Tracked separately so regeneration yields planned + manualExtra
   * instead of freezing the old total (which could never shrink).
   */
  manualExtraPortions?: number;
  /** Per-portion amounts per unit, so portions can scale quantity exactly. */
  portionAmounts?: IGroceryPortionAmount[];
  category: GroceryCategory;
  checked: boolean;
  /**
   * Pantry already holds enough of this (quantity/expiry-aware where the
   * pantry data allows) — shown with a badge, never dropped, and excluded
   * from left-to-buy counts, select-all, and pantry transfer.
   */
  inPantry?: boolean;
  /**
   * Why a pantry match is NOT sufficient: 'insufficient' (pantry quantity
   * clearly below the amount needed) or 'expired' (only expired stock).
   * Absent when there is no pantry match or the match is sufficient.
   */
  pantryStatus?: 'insufficient' | 'expired';
  estimatedPrice?: number;
  sources?: IGroceryItemSource[];
}

export interface IGroceryList {
  user: Types.ObjectId;
  mealPlan?: Types.ObjectId;
  /** MealPlan __v the generated items were aggregated from (stale-regen guard). */
  sourceMealPlanVersion?: number;
  name?: string;
  items: IGroceryItem[];
  generatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type GroceryListDocument = HydratedDocument<IGroceryList>;
export type GroceryListModel = Model<IGroceryList>;

const GroceryItemSourceSchema = new Schema<IGroceryItemSource>(
  {
    recipe: { type: Schema.Types.ObjectId, ref: 'Recipe' },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    quantity: { type: Number, min: 0 },
    unit: { type: String, trim: true, lowercase: true, maxlength: 20 },
  },
  { _id: false }
);

const GroceryItemSchema = new Schema<IGroceryItem>(
  {
    ingredient: { type: String, required: true, trim: true, lowercase: true, maxlength: 100 },
    quantity: { type: Number, min: 0 },
    unit: { type: String, trim: true, lowercase: true, maxlength: 20 },
    portions: { type: Number, min: 1, default: 1 },
    plannedPortions: { type: Number, min: 0 },
    manualExtraPortions: { type: Number, min: 0, default: 0 },
    portionAmounts: {
      type: [
        new Schema<IGroceryPortionAmount>(
          {
            quantity: { type: Number, required: true, min: 0 },
            unit: { type: String, trim: true, lowercase: true, maxlength: 20 },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    category: { type: String, enum: GROCERY_CATEGORIES, default: 'other' },
    checked: { type: Boolean, default: false },
    inPantry: { type: Boolean, default: false },
    pantryStatus: { type: String, enum: ['insufficient', 'expired'] },
    estimatedPrice: { type: Number, min: 0 },
    sources: { type: [GroceryItemSourceSchema], default: undefined },
  },
  { _id: true }
);

const GroceryListSchema = new Schema<IGroceryList, GroceryListModel>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    mealPlan: { type: Schema.Types.ObjectId, ref: 'MealPlan', index: true },
    sourceMealPlanVersion: { type: Number, min: 0 },
    name: { type: String, trim: true, maxlength: 100 },
    items: { type: [GroceryItemSchema], default: [] },
    generatedAt: { type: Date, default: Date.now },
  },
  {
    // Indexes are built at startup after duplicate generated lists are
    // consolidated (see services/groceryGeneration): autoIndex would
    // race that and fail the unique-index build on pre-existing
    // duplicates.
    autoIndex: false,
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        ret.version = ret.__v;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

GroceryListSchema.index({ user: 1, createdAt: -1 });

// Exactly one generated list per (user, meal plan). Partial: manual
// lists have no mealPlan and stay unrestricted. Generation upserts
// against this index, so concurrent generates cannot both create.
GroceryListSchema.index(
  { user: 1, mealPlan: 1 },
  {
    unique: true,
    partialFilterExpression: { mealPlan: { $exists: true, $type: 'objectId' } },
    name: 'unique_generated_list_per_plan',
  }
);

export const GroceryList =
  (mongoose.models.GroceryList as GroceryListModel) ||
  mongoose.model<IGroceryList, GroceryListModel>('GroceryList', GroceryListSchema);

export default GroceryList;
