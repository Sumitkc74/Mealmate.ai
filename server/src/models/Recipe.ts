import mongoose, { Schema, Model, HydratedDocument, Types } from 'mongoose';

/**
 * Sentinel owner for community recipes. When an account is deleted, its
 * recipes are reassigned here instead of being deleted, so the shared
 * library keeps them. Any signed-in user may edit a community recipe, and
 * editing transfers ownership to the editor.
 */
export const COMMUNITY_OWNER_ID = new Types.ObjectId('000000000000000000000000');

export interface IRecipeIngredient {
  name: string;
  quantity?: number;
  unit?: string;
}

export interface IRecipeVerificationIssue {
  severity: 'error' | 'warning' | 'info';
  category: string;
  message: string;
  field?: string;
}

/** The last gatekeeper verification result, persisted for the review queue. */
export interface IRecipeVerification {
  score: number;
  verdict: 'verified' | 'needs_review' | 'rejected';
  summary: string;
  issues: IRecipeVerificationIssue[];
  aiUnavailable: boolean;
  checkedAt: Date;
}

export interface IImageCredit {
  title?: string;
  creator?: string;
  license?: string;
  licenseUrl?: string;
  sourceUrl?: string;
}

export interface INutrition {
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  fiber?: number;
  sugar?: number;
  sodium?: number;
}

export interface IRecipe {
  title: string;
  /** slugifyRecipeTitle(title); unique (partial) — duplicate-title guard. Absent when title slugifies empty. */
  normalizedTitle?: string;
  slug: string;
  description?: string;
  ingredients: IRecipeIngredient[];
  instructions: string[];
  cuisine?: string;
  tags: string[];
  prepTime: number;
  cookTime: number;
  servings: number;
  nutrition: INutrition;
  imageUrl?: string;
  /**
   * Where the recipe photo came from: 'wikimedia' (CC-licensed, needs
   * attribution), 'pollinations' (AI-generated), or 'user' (pasted by the
   * author). Derived from the image URL host at write time, before the
   * image cache rewrites the URL to a local path.
   */
  imageSource?: 'wikimedia' | 'pollinations' | 'user';
  imageCredit?: IImageCredit;
  source?: string;
  difficulty: 'easy' | 'medium' | 'hard';
  createdBy?: Types.ObjectId;
  /** True when the recipe was published while the AI check was unavailable, so it still needs an AI review once the service is back. */
  aiReviewPending?: boolean;
  /** Archived by admin: hidden from library/search/AI, existing refs keep working. */
  archivedAt?: Date | null;
  /** When scheduled hard deletion happens; hidden from library immediately. */
  deletionScheduledAt?: Date | null;
  deletionRequestedAt?: Date | null;
  /** Set atomically when the deletion job claims this recipe. */
  deletionClaimedAt?: Date | null;
  /** Was archived before deletion was scheduled (cancel restores that). */
  archivedBeforeDeletion?: boolean;
  /** Last gatekeeper result; absent on recipes verified before this was stored. */
  verification?: IRecipeVerification;
  createdAt: Date;
  updatedAt: Date;
}

export interface IRecipeVirtuals {
  totalTime: number;
}

export type RecipeDocument = HydratedDocument<IRecipe, Record<string, never>, IRecipeVirtuals>;
export type RecipeModel = Model<
  IRecipe,
  Record<string, never>,
  Record<string, never>,
  IRecipeVirtuals
>;

export const IngredientSchema = new Schema<IRecipeIngredient>(
  {
    name: { type: String, required: true, trim: true, lowercase: true, maxlength: 100 },
    quantity: { type: Number, min: 0 },
    unit: { type: String, trim: true, lowercase: true, maxlength: 20 },
  },
  { _id: false }
);

export const ImageCreditSchema = new Schema<IImageCredit>(
  {
    title: { type: String, trim: true, maxlength: 300 },
    creator: { type: String, trim: true, maxlength: 300 },
    license: { type: String, trim: true, maxlength: 100 },
    licenseUrl: { type: String, trim: true, maxlength: 1000 },
    sourceUrl: { type: String, trim: true, maxlength: 1000 },
  },
  { _id: false }
);

export const NutritionSchema = new Schema<INutrition>(
  {
    calories: { type: Number, min: 0 },
    protein: { type: Number, min: 0 },
    carbs: { type: Number, min: 0 },
    fat: { type: Number, min: 0 },
    fiber: { type: Number, min: 0 },
    sugar: { type: Number, min: 0 },
    sodium: { type: Number, min: 0 },
  },
  { _id: false }
);

/**
 * The slug base derived from a title. The stored slug is NOT this value:
 * the pre-validate hook appends a timestamp (`slugify(title)-<base36>`),
 * and AI-generated recipes store this value bare — so a duplicate check
 * can never compare against the stored slug directly. Recompute from
 * the title instead, with this exact function, so the check agrees with
 * how the slug was derived.
 */
export function slugifyRecipeTitle(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
}

function slugify(text: string): string {
  return slugifyRecipeTitle(text);
}

const RecipeSchema = new Schema<
  IRecipe,
  RecipeModel,
  Record<string, never>,
  Record<string, never>,
  IRecipeVirtuals
>(
  {
    title: { type: String, required: true, trim: true, minlength: 2, maxlength: 200 },
    normalizedTitle: { type: String, lowercase: true, trim: true },
    slug: { type: String, unique: true, lowercase: true, trim: true, index: true },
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
    tags: { type: [String], default: [], index: true },
    prepTime: { type: Number, required: true, min: 0, max: 1440 },
    cookTime: { type: Number, required: true, min: 0, max: 1440 },
    servings: { type: Number, required: true, min: 1, max: 100 },
    nutrition: { type: NutritionSchema, default: () => ({}) },
    imageUrl: { type: String, trim: true },
    imageSource: { type: String, enum: ['wikimedia', 'pollinations', 'user'] },
    imageCredit: { type: ImageCreditSchema, default: undefined },
    source: { type: String, trim: true },
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    aiReviewPending: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    deletionScheduledAt: { type: Date, default: null },
    deletionRequestedAt: { type: Date, default: null },
    deletionClaimedAt: { type: Date, default: null },
    archivedBeforeDeletion: { type: Boolean, default: false },
    verification: {
      type: new Schema<IRecipeVerification>(
        {
          score: { type: Number, required: true, min: 0, max: 100 },
          verdict: { type: String, enum: ['verified', 'needs_review', 'rejected'], required: true },
          summary: { type: String, required: true },
          issues: {
            type: [
              new Schema<IRecipeVerificationIssue>(
                {
                  severity: { type: String, enum: ['error', 'warning', 'info'], required: true },
                  category: { type: String, required: true },
                  message: { type: String, required: true },
                  field: { type: String },
                },
                { _id: false }
              ),
            ],
            default: [],
          },
          aiUnavailable: { type: Boolean, default: false },
          checkedAt: { type: Date, required: true },
        },
        { _id: false }
      ),
      default: undefined,
    },
  },
  {
    // Indexes built at startup after duplicate titles are consolidated
    // and normalizedTitle backfilled (services/recipeDuplicates
    // ensureRecipeIndexes, wired in server.ts like grocery): autoIndex
    // would race that and fail the unique build on pre-existing dups.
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
    toObject: { virtuals: true },
  }
);

// Virtual: total time (prep + cook)
RecipeSchema.virtual('totalTime').get(function (this: RecipeDocument) {
  return (this.prepTime ?? 0) + (this.cookTime ?? 0);
});

// Full-text index on title + description + tags + ingredient names
RecipeSchema.index(
  { title: 'text', description: 'text', tags: 'text', 'ingredients.name': 'text' },
  {
    weights: { title: 10, tags: 5, 'ingredients.name': 3, description: 1 },
    name: 'recipe_text_index',
  }
);
RecipeSchema.index({ cuisine: 1 });
// One recipe per normalized title. Partial: titles that slugify empty
// store no normalizedTitle and stay unrestricted.
RecipeSchema.index(
  { normalizedTitle: 1 },
  {
    unique: true,
    partialFilterExpression: { normalizedTitle: { $type: 'string' } },
    name: 'unique_normalized_title',
  }
);
RecipeSchema.index({ createdAt: -1 });

// Auto-slug from title; normalizedTitle always tracks the title so
// create/save/rename/suggestion-apply all maintain the unique key.
// (Query updates bypass hooks — writers that rename via updateOne must
// set normalizedTitle themselves; none currently do.)
RecipeSchema.pre('validate', function (next) {
  if (this.title) {
    this.normalizedTitle = slugify(this.title) || undefined;
  }
  if (!this.slug && this.title) {
    this.slug = `${slugify(this.title)}-${Date.now().toString(36)}`;
  }
  next();
});

/** Library-visible: not archived, no deletion scheduled. Null matches absent on old docs. */
export const RECIPE_VISIBLE_FILTER = { archivedAt: null, deletionScheduledAt: null } as const;

export const Recipe =
  (mongoose.models.Recipe as RecipeModel) ||
  mongoose.model<IRecipe, RecipeModel>('Recipe', RecipeSchema);

export default Recipe;
