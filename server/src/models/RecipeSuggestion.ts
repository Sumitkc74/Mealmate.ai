import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';
import {
  IngredientSchema,
  NutritionSchema,
  ImageCreditSchema,
  type IImageCredit,
  type IRecipeIngredient,
  type INutrition,
} from './Recipe';

/**
 * A recipe change held for the admin: either a duplicate submission
 * (instead of a second public recipe) or a regular user's edit to an
 * existing recipe (only the admin edits the library directly).
 *
 * When a signed-in user submits a recipe whose title already exists,
 * createRecipe does NOT create a recipe; when a non-admin edits a
 * recipe, updateRecipe does NOT apply it. Both store the full proposed
 * payload here (targetRecipeId points at the existing recipe). The
 * admin reviews it at /admin/recipe-suggestions and either applies it
 * — copying the fields, title included, onto the existing recipe,
 * keeping its slug, _id and createdBy — or discards it. Either
 * decision is terminal.
 *
 * Bulk imports never create suggestions: a duplicate in an import is
 * skipped and reported instead (see bulkCreateRecipes).
 */
export type RecipeSuggestionStatus = 'pending' | 'applied' | 'discarded';

export interface IRecipeSuggestion {
  /** The existing recipe this suggestion would change. */
  targetRecipeId: Types.ObjectId;
  /**
   * The target recipe's updatedAt when this suggestion was made. If the
   * recipe has changed since, applying would overwrite newer edits, so
   * apply refuses (stale). Absent on suggestions made before this field
   * existed; those fall back to the suggestion's createdAt.
   */
  baseRecipeUpdatedAt?: Date;
  /** The target recipe's __v when this suggestion was made. */
  baseRecipeVersion?: number;
  /** Who submitted the suggested version. */
  suggestedBy: Types.ObjectId;
  status: RecipeSuggestionStatus;
  /** Atomic apply claim (token + expiry); cleared on decision/release. */
  claimToken?: string;
  claimedAt?: Date;
  claimExpiresAt?: Date;
  /** The submitted recipe, exactly as the user sent it. */
  title: string;
  description?: string;
  ingredients: IRecipeIngredient[];
  instructions: string[];
  cuisine?: string;
  tags: string[];
  prepTime: number;
  cookTime: number;
  servings: number;
  nutrition?: INutrition;
  imageUrl?: string;
  imageSource?: 'wikimedia' | 'pollinations' | 'user';
  imageCredit?: IImageCredit;
  difficulty: 'easy' | 'medium' | 'hard';
  createdAt: Date;
  updatedAt: Date;
}

export type RecipeSuggestionDocument = HydratedDocument<IRecipeSuggestion>;
export type RecipeSuggestionModel = Model<IRecipeSuggestion>;

const RecipeSuggestionSchema = new Schema<IRecipeSuggestion>(
  {
    targetRecipeId: { type: Schema.Types.ObjectId, ref: 'Recipe', required: true, index: true },
    baseRecipeUpdatedAt: { type: Date },
    baseRecipeVersion: { type: Number },
    suggestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: {
      type: String,
      enum: ['pending', 'applied', 'discarded'],
      default: 'pending',
      index: true,
    },
    claimToken: { type: String },
    claimedAt: { type: Date },
    claimExpiresAt: { type: Date },
    title: { type: String, required: true, trim: true, minlength: 2, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 2000 },
    ingredients: {
      type: [IngredientSchema],
      validate: {
        validator: (arr: IRecipeIngredient[]) => arr.length > 0,
        message: 'Recipe must have at least one ingredient',
      },
    },
    instructions: {
      type: [String],
      validate: {
        validator: (arr: string[]) => arr.length > 0,
        message: 'Recipe must have at least one instruction',
      },
    },
    cuisine: { type: String, trim: true, lowercase: true, maxlength: 50 },
    tags: { type: [String], default: [] },
    prepTime: { type: Number, required: true, min: 0, max: 1440 },
    cookTime: { type: Number, required: true, min: 0, max: 1440 },
    servings: { type: Number, required: true, min: 1, max: 100 },
    nutrition: { type: NutritionSchema, default: () => ({}) },
    imageUrl: { type: String, trim: true },
    imageSource: { type: String, enum: ['wikimedia', 'pollinations', 'user'] },
    imageCredit: { type: ImageCreditSchema, default: undefined },
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

export const RecipeSuggestion =
  (mongoose.models.RecipeSuggestion as RecipeSuggestionModel) ||
  mongoose.model<IRecipeSuggestion, RecipeSuggestionModel>(
    'RecipeSuggestion',
    RecipeSuggestionSchema
  );

export default RecipeSuggestion;
