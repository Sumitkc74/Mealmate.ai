import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore, isGuestId } from '@/stores/guestStore';
import {
  useCreateRecipe,
  useRecipe,
  useUpdateRecipe,
  useVerifyRecipe,
  useEstimateNutrition,
  type ExistingRecipeRef,
  type RecipeInput,
  type VerifyRecipeResponse,
} from '@/hooks/useRecipes';
const RecipeImportModal = lazy(() =>
  import('@/components/recipes/RecipeImportModal').then((m) => ({
    default: m.RecipeImportModal,
  }))
);
import { RecipeVerificationModal } from '@/components/recipes/RecipeVerificationModal';
import {
  extractErrorDetails,
  extractErrorMessage,
  extractErrorStatus,
} from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { parseInstructionsString } from '@/lib/recipeImportParser';
import type { Difficulty } from '@/types';
import { allergyConflictMessage, findAllergyConflict } from '@/lib/allergens';
import { validateRecipeData } from '@/lib/recipeValidation';

const ShieldCheckIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
  </svg>
);


interface IngredientRow {
  name: string;
  quantity: string;
  unit: string;
}

const emptyIngredient: IngredientRow = { name: '', quantity: '', unit: '' };

interface FormState {
  title: string;
  description: string;
  cuisine: string;
  tags: string;
  difficulty: Difficulty;
  prepTime: string;
  cookTime: string;
  servings: string;
  imageUrl: string;
  imageCreditCreator: string;
  imageCreditLicense: string;
  imageCreditLicenseUrl: string;
  imageCreditSourceUrl: string;
  calories: string;
  protein: string;
  carbs: string;
  fat: string;
  ingredients: IngredientRow[];
  instructions: string[];
}

const initialState: FormState = {
  title: '',
  description: '',
  cuisine: '',
  tags: '',
  difficulty: 'medium',
  prepTime: '10',
  cookTime: '20',
  servings: '2',
  imageUrl: '',
  imageCreditCreator: '',
  imageCreditLicense: '',
  imageCreditLicenseUrl: '',
  imageCreditSourceUrl: '',
  calories: '',
  protein: '',
  carbs: '',
  fat: '',
  ingredients: [{ ...emptyIngredient }],
  instructions: [''],
};

function toNum(v: string): number | undefined {
  if (v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

interface RecipeFormPageProps {
  mode: 'create' | 'edit';
}

export function RecipeFormPage({ mode }: RecipeFormPageProps) {
  const userRole = useAuthStore((s) => s.user?.role);
  const userAllergies = useAuthStore((s) => s.user?.allergies);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const { id: routeId } = useParams<{ id: string }>();
  const isSuggestEdit =
    mode === 'edit' &&
    Boolean(userRole) &&
    userRole !== 'admin' &&
    !(routeId && isGuestId(routeId));
  usePageMetadata({
    title:
      mode === 'edit'
        ? isSuggestEdit
          ? 'Suggest an edit | MealMate'
          : 'Edit Recipe | MealMate'
        : 'New Recipe | MealMate',
    description:
      'Create or edit your recipe details, ingredient quantities, preparation times, and step-by-step kitchen instructions with automated nutrition analysis.',
  });

  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isEdit = mode === 'edit';
  const isAuthed = useAuthStore((s) => Boolean(s.user));

  // Guests edit only their own local recipes (id starts with "guest-").
  // A guest opening the edit route for a server recipe is asked to sign in.
  const isGuestRecipeEdit = isEdit && !!id && isGuestId(id);
  const { data: serverExisting, isLoading: loadingExisting } = useRecipe(
    isAuthed && isEdit && !isGuestRecipeEdit ? id : undefined
  );
  const guestExisting = useGuestStore((s) =>
    isGuestRecipeEdit && id ? s.recipes.find((r) => r.id === id) : undefined
  );
  const guestAddRecipe = useGuestStore((s) => s.addRecipe);
  const guestUpdateRecipe = useGuestStore((s) => s.updateRecipe);
  const existing = isGuestRecipeEdit ? guestExisting : serverExisting;
  const guestEditBlocked = !isAuthed && isEdit && !isGuestRecipeEdit;
  const create = useCreateRecipe();
  const update = useUpdateRecipe(id ?? '');
  const verify = useVerifyRecipe();
  const estimateNutrition = useEstimateNutrition();

  const [form, setForm] = useState<FormState>(initialState);
  const [error, setError] = useState<string | null>(null);
  const [nutritionWarning, setNutritionWarning] = useState<string | null>(null);
  // A duplicate create (info) or a 409 on edit (error), both with a link
  // to the existing recipe the title collides with.
  const [existingRecipeNotice, setExistingRecipeNotice] = useState<{
    variant: 'info' | 'error';
    message: string;
    existingRecipe: ExistingRecipeRef;
  } | null>(null);
  // A successful save whose title is close to recipes already in the
  // library — shown instead of navigating away, with a link to the
  // saved recipe.
  const [saveNotice, setSaveNotice] = useState<{
    recipeId: string;
    warnings: ExistingRecipeRef[];
  } | null>(null);
  const [suggestionSent, setSuggestionSent] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isVerificationModalOpen, setIsVerificationModalOpen] = useState(false);
  const [verificationResult, setVerificationResult] = useState<VerifyRecipeResponse | null>(null);
  const [pendingPayload, setPendingPayload] = useState<RecipeInput | null>(null);

  useEffect(() => {
    if (isEdit && existing) {
      setForm({
        title: existing.title,
        description: existing.description ?? '',
        cuisine: existing.cuisine ?? '',
        tags: (existing.tags ?? []).join(', '),
        difficulty: existing.difficulty,
        prepTime: String(existing.prepTime),
        cookTime: String(existing.cookTime),
        servings: String(existing.servings),
        imageUrl: existing.imageUrl ?? '',
        imageCreditCreator: existing.imageCredit?.creator ?? '',
        imageCreditLicense: existing.imageCredit?.license ?? '',
        imageCreditLicenseUrl: existing.imageCredit?.licenseUrl ?? '',
        imageCreditSourceUrl: existing.imageCredit?.sourceUrl ?? '',
        calories: existing.nutrition?.calories?.toString() ?? '',
        protein: existing.nutrition?.protein?.toString() ?? '',
        carbs: existing.nutrition?.carbs?.toString() ?? '',
        fat: existing.nutrition?.fat?.toString() ?? '',
        ingredients: existing.ingredients.map((i) => ({
          name: i.name,
          quantity: i.quantity?.toString() ?? '',
          unit: i.unit ?? '',
        })),
        instructions: existing.instructions.length ? existing.instructions : [''],
      });
    }
  }, [isEdit, existing]);

  function update_<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function setIngredient(idx: number, patch: Partial<IngredientRow>) {
    setForm((f) => ({
      ...f,
      ingredients: f.ingredients.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
    }));
  }
  function addIngredient() {
    setForm((f) => ({ ...f, ingredients: [...f.ingredients, { ...emptyIngredient }] }));
  }
  function removeIngredient(idx: number) {
    setForm((f) => ({
      ...f,
      ingredients: f.ingredients.length === 1 ? f.ingredients : f.ingredients.filter((_, i) => i !== idx),
    }));
  }

  function setInstruction(idx: number, value: string) {
    setForm((f) => ({
      ...f,
      instructions: f.instructions.map((s, i) => (i === idx ? value : s)),
    }));
  }
  function addInstruction() {
    setForm((f) => ({ ...f, instructions: [...f.instructions, ''] }));
  }
  function removeInstruction(idx: number) {
    setForm((f) => ({
      ...f,
      instructions: f.instructions.length === 1 ? f.instructions : f.instructions.filter((_, i) => i !== idx),
    }));
  }

  function buildPayload(): RecipeInput | null {
    const ingredients = form.ingredients
      .filter((i) => i.name.trim().length > 0)
      .map((i) => ({
        name: i.name.trim(),
        quantity: toNum(i.quantity),
        unit: i.unit.trim() || undefined,
      }));
    const instructions = form.instructions.flatMap((s) => parseInstructionsString(s));

    if (!form.title.trim() || form.title.trim().length < 2) {
      setError('Please provide a recipe title (at least 2 characters long).');
      return null;
    }
    if (ingredients.length === 0) {
      setError('Please add at least one ingredient with a valid name.');
      return null;
    }
    if (instructions.length === 0) {
      setError('Please add at least one step in the cooking instructions.');
      return null;
    }
    if (!form.imageUrl.trim()) {
      setError('Please add an image URL — recipes without images are not accepted.');
      return null;
    }
    for (const creditUrl of [form.imageCreditLicenseUrl, form.imageCreditSourceUrl]) {
      if (creditUrl.trim()) {
        let isHttps = false;
        try {
          isHttps = new URL(creditUrl.trim()).protocol === 'https:';
        } catch {
          isHttps = false;
        }
        if (!isHttps) {
          setError('Image credit links must start with https://.');
          return null;
        }
      }
    }

    const enteredCredit = {
      creator: form.imageCreditCreator.trim() || undefined,
      license: form.imageCreditLicense.trim() || undefined,
      licenseUrl: form.imageCreditLicenseUrl.trim() || undefined,
      sourceUrl: form.imageCreditSourceUrl.trim() || undefined,
    };
    const hasEnteredCredit = Object.values(enteredCredit).some(Boolean);
    const imageUnchanged =
      Boolean(existing) && form.imageUrl.trim() === (existing?.imageUrl ?? '');
    // Credit belongs to the old file: if the image changed and the
    // credit fields still hold the old file's credit untouched, drop
    // it instead of attaching it to the new image. Edited fields are
    // the user's credit for the new image and are kept.
    const creditUntouched =
      Boolean(existing?.imageCredit) &&
      enteredCredit.creator === (existing?.imageCredit?.creator ?? undefined) &&
      enteredCredit.license === (existing?.imageCredit?.license ?? undefined) &&
      enteredCredit.licenseUrl === (existing?.imageCredit?.licenseUrl ?? undefined) &&
      enteredCredit.sourceUrl === (existing?.imageCredit?.sourceUrl ?? undefined);
    const imageCredit =
      hasEnteredCredit && (imageUnchanged || !creditUntouched)
        ? {
            // The stored file title only fits the same image.
            ...(imageUnchanged && existing?.imageCredit?.title
              ? { title: existing.imageCredit.title }
              : {}),
            ...enteredCredit,
          }
        : undefined;

    const nutrition = {
      calories: toNum(form.calories),
      protein: toNum(form.protein),
      carbs: toNum(form.carbs),
      fat: toNum(form.fat),
    };
    const hasNutrition = Object.values(nutrition).some((v) => v !== undefined);

    const payload: RecipeInput = {
      title: form.title.trim(),
      description: form.description.trim() || undefined,
      cuisine: form.cuisine.trim() || undefined,
      tags: form.tags
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
      difficulty: form.difficulty,
      prepTime: toNum(form.prepTime) ?? 0,
      cookTime: toNum(form.cookTime) ?? 0,
      servings: toNum(form.servings) ?? 1,
      imageUrl: form.imageUrl.trim() || undefined,
      imageCredit,
      ingredients,
      instructions,
      nutrition: hasNutrition ? nutrition : undefined,
    };
    // Block impossible nutrition and free-from tags the ingredients
    // contradict (e.g. "gluten-free" with flour) before any save or
    // AI verification runs. Macro/calorie mismatches only warn.
    const check = validateRecipeData({
      tags: payload.tags,
      ingredientNames: ingredients.map((i) => i.name),
      nutrition: payload.nutrition,
    });
    if (check.errors.length > 0) {
      setError(check.errors[0]!);
      return null;
    }
    if (check.warnings.length > 0) {
      setNutritionWarning(check.warnings[0]!);
    }
    return payload;
  }

  async function executeSave(payload: RecipeInput) {
    // Guests save locally, with no AI verification (it runs after sign-in).
    // The store builds the guest Recipe (id + slug) from the payload.
    if (!isAuthed || isGuestRecipeEdit) {
      if (isEdit && id) {
        guestUpdateRecipe(id, payload);
        navigate(`/recipes/${id}`);
      } else {
        const recipe = guestAddRecipe(payload);
        navigate(`/recipes/${recipe.id}`);
      }
      return;
    }
    try {
      if (isEdit) {
        const result = await update.mutateAsync(payload);
        if (result.suggestion) {
          setSuggestionSent(true);
          return;
        }
        navigate(`/recipes/${result.recipe.id}`);
      } else {
        const result = await create.mutateAsync(payload);
        if (result.duplicate) {
          setExistingRecipeNotice({
            variant: 'info',
            message:
              'A recipe with this title already exists — your version was sent to the admin as a suggestion.',
            existingRecipe: result.existingRecipe,
          });
          return;
        }
        if (result.warnings.length > 0) {
          setSaveNotice({
            recipeId: result.recipe.id,
            warnings: result.warnings,
          });
          return;
        }
        navigate(`/recipes/${result.recipe.id}`);
      }
    } catch (err) {
      // Editing to a title another recipe already has is a 409, with
      // the existing recipe in the details so the form can link to it.
      if (extractErrorStatus(err) === 409) {
        const details = extractErrorDetails<{
          existingRecipe?: ExistingRecipeRef;
        }>(err);
        if (details?.existingRecipe) {
          setExistingRecipeNotice({
            variant: 'error',
            message: extractErrorMessage(err, 'Could not save recipe'),
            existingRecipe: details.existingRecipe,
          });
          return;
        }
      }
      setError(extractErrorMessage(err, 'Could not save recipe'));
    }
  }

  async function runVerification(payload: RecipeInput): Promise<VerifyRecipeResponse | null> {
    try {
      setIsVerificationModalOpen(true);
      const res = await verify.mutateAsync({
        title: payload.title,
        description: payload.description,
        cuisine: payload.cuisine,
        ingredients: payload.ingredients.map((i) => ({
          name: i.name,
          quantity: i.quantity,
          unit: i.unit,
        })),
        instructions: payload.instructions,
        prepTime: payload.prepTime,
        cookTime: payload.cookTime,
        servings: payload.servings,
        imageUrl: payload.imageUrl,
      });
      setVerificationResult(res);
      return res;
    } catch (err) {
      setError(extractErrorMessage(err, 'The AI check could not run. Please try again.'));
      setIsVerificationModalOpen(false);
      return null;
    }
  }

  async function handleVerifyClick() {
    // AI verification is login-only for guests.
    if (!isAuthed) {
      navigate('/login', {
        state: { from: '/recipes/new', message: 'Sign in to check a recipe with AI.' },
      });
      return;
    }
    setError(null);
    setNutritionWarning(null);
    setExistingRecipeNotice(null);
    setSaveNotice(null);
    setSuggestionSent(false);
    const payload = buildPayload();
    if (!payload) return;
    setPendingPayload(payload);
    await runVerification(payload);
  }

  async function handleEstimateNutrition() {
    // AI nutrition estimates are login-only for guests.
    if (!isAuthed) {
      navigate('/login', {
        state: { from: '/recipes/new', message: 'Sign in to calculate nutrition estimates.' },
      });
      return;
    }
    setError(null);
    const validIngredients = form.ingredients
      .filter((i) => i.name.trim().length > 0)
      .map((i) => ({
        name: i.name.trim(),
        quantity: toNum(i.quantity),
        unit: i.unit.trim() || undefined,
      }));

    if (validIngredients.length === 0) {
      setError('Please add at least one ingredient to estimate nutrition.');
      return;
    }

    try {
      const result = await estimateNutrition.mutateAsync({
        title: form.title.trim(),
        ingredients: validIngredients,
        servings: toNum(form.servings) || 2,
      });

      if (result.success) {
        update_('calories', String(Math.round(result.calories)));
        update_('protein', String(Math.round(result.protein)));
        update_('carbs', String(Math.round(result.carbs)));
        update_('fat', String(Math.round(result.fat)));
      }
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not estimate nutrition. Please try again.'));
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setExistingRecipeNotice(null);
    setSaveNotice(null);
    setSuggestionSent(false);

    const payload = buildPayload();
    if (!payload) return;

    setPendingPayload(payload);
    // Guests skip AI verification (login-only) and save straight to the
    // browser; AI verification runs after they sign in and migrate.
    if (!isAuthed) {
      await executeSave(payload);
      return;
    }
    // Verify recipe before saving: edibility, allergens, and quality
    await runVerification(payload);
  }

  if (guestEditBlocked) {
    return (
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
        <h1 className="text-2xl font-bold text-gray-900">Sign in to suggest an edit</h1>
        <p className="text-sm text-gray-600">
          The admin reviews suggested edits. Guests can add and edit
          their own recipes in this browser.
        </p>
        <Link to="/login" className="inline-block rounded-md bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700">
          Sign in
        </Link>
      </div>
    );
  }

  if (isEdit && loadingExisting) {
    return (
      <div aria-busy="true" aria-label="Loading recipe" className="space-y-6">
        <div>
          <Skeleton className="h-4 w-16" />
          <Skeleton className="mt-2 h-9 w-64 max-w-full" />
        </div>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} aria-hidden="true">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-2 h-11 w-full" />
          </div>
        ))}
        <Skeleton className="h-11 w-36" />
      </div>
    );
  }

  const submitting = create.isPending || update.isPending;
  // Same allergy check as the recipe page, AI draft and import: warn
  // while typing, using the saved allergies (account or guest). Saving
  // is still allowed — the recipe may be for someone else.
  const savedAllergies = isAuthed ? (userAllergies ?? []) : guestAllergies;
  const allergyConflict =
    savedAllergies.length > 0
      ? findAllergyConflict(
          form.ingredients.map((i) => i.name.trim()).filter(Boolean),
          savedAllergies
        )
      : null;

  return (
    <>
      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
      <div>
        <Link to={isEdit && id ? `/recipes/${id}` : '/recipes'} className="text-sm text-brand-700 hover:underline">
          ← Cancel
        </Link>
        <h1 className="mt-1 text-3xl font-bold text-gray-900">
          {isSuggestEdit ? 'Suggest an edit' : isEdit ? 'Edit recipe' : 'New recipe'}
        </h1>
        {isSuggestEdit && (
          <p className="mt-1 text-sm text-gray-600">
            Change what you like below. Your suggestion goes to the admin
            for review — the recipe stays as it is until they approve it.
          </p>
        )}
      </div>

      {suggestionSent && (
        <Alert variant="success">
          <span>
            Your edit was sent to the admin for review.{' '}
            {id && (
              <Link to={`/recipes/${id}`} className="font-semibold underline">
                Back to the recipe
              </Link>
            )}
          </span>
        </Alert>
      )}

      {nutritionWarning && (
        <Alert variant="warning">{nutritionWarning} You can still save it.</Alert>
      )}

      {allergyConflict && (
        <Alert variant="warning">
          {allergyConflictMessage(allergyConflict)} You can still save it.
        </Alert>
      )}

      {existingRecipeNotice && (
        <Alert variant={existingRecipeNotice.variant}>
          <span>
            {existingRecipeNotice.message}{' '}
            <Link
              to={`/recipes/${existingRecipeNotice.existingRecipe._id}`}
              className="font-semibold underline"
            >
              View {existingRecipeNotice.existingRecipe.title}
            </Link>
          </span>
        </Alert>
      )}

      {saveNotice && (
        <Alert variant="info">
          <span>
            Your recipe was saved. Similar recipes already exist:{' '}
            {saveNotice.warnings.map((w, i) => (
              <span key={w._id}>
                {i > 0 && ', '}
                <Link to={`/recipes/${w._id}`} className="font-semibold underline">
                  {w.title}
                </Link>
              </span>
            ))}
            {' — '}
            <Link to={`/recipes/${saveNotice.recipeId}`} className="font-semibold underline">
              View your recipe
            </Link>
          </span>
        </Alert>
      )}

      {!isEdit && isAuthed && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-lg border border-line bg-card p-4 text-sm text-ink shadow-xs sm:p-5">
          <div className="flex items-center gap-3">
            <div>
              <p className="font-semibold text-ink">Have multiple recipes to add?</p>
              <p className="text-ink-soft text-xs sm:text-sm">
                Add many recipes at once from a CSV or Excel (.xlsx) spreadsheet.
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="shrink-0 bg-white hover:bg-brand-50 self-start sm:self-auto"
            onClick={() => setIsImportModalOpen(true)}
          >
            Import spreadsheet
          </Button>
        </div>
      )}

      <section className="grid gap-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:grid-cols-2 sm:p-6">
        <Input
          label="Title"
          name="title"
          required
          value={form.title}
          onChange={(e) => update_('title', e.target.value)}
        />
        <Input
          label="Cuisine"
          name="cuisine"
          value={form.cuisine}
          onChange={(e) => update_('cuisine', e.target.value)}
          placeholder="italian, asian, mexican…"
        />
        <div className="sm:col-span-2">
          <label htmlFor="description" className="mb-2 block text-sm font-medium text-gray-700">Description</label>
          <textarea
            id="description"
            rows={3}
            value={form.description}
            onChange={(e) => update_('description', e.target.value)}
            className="min-h-24 w-full rounded-md border border-gray-300 bg-white px-3.5 py-2.5 text-base sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          />
        </div>
        <Input
          label="Tags (comma-separated)"
          name="tags"
          value={form.tags}
          onChange={(e) => update_('tags', e.target.value)}
          placeholder="vegetarian, quick, gluten-free"
        />
        <div className="flex flex-col gap-2">
          <label htmlFor="difficulty" className="text-sm font-medium text-gray-700">Difficulty</label>
          <select
            id="difficulty"
            value={form.difficulty}
            onChange={(e) => update_('difficulty', e.target.value as Difficulty)}
            className="h-11 rounded-md border border-gray-300 bg-white px-3 text-base sm:text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
          >
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </div>
        <Input
          type="number"
          min={0}
          label="Prep time (min)"
          name="prepTime"
          value={form.prepTime}
          onChange={(e) => update_('prepTime', e.target.value)}
        />
        <Input
          type="number"
          min={0}
          label="Cook time (min)"
          name="cookTime"
          value={form.cookTime}
          onChange={(e) => update_('cookTime', e.target.value)}
        />
        <Input
          type="number"
          min={1}
          label="Servings"
          name="servings"
          value={form.servings}
          onChange={(e) => update_('servings', e.target.value)}
        />
        <Input
          label="Image URL"
          name="imageUrl"
          value={form.imageUrl}
          onChange={(e) => update_('imageUrl', e.target.value)}
          placeholder="https://…"
          required
        />
        {form.imageUrl.trim() && (
          <>
            <p className="text-sm text-gray-600 sm:col-span-2">
              If this photo is not yours, credit the photographer here.
              Leave these blank for your own photo.
            </p>
            <Input
              label="Image creator (optional)"
              name="imageCreditCreator"
              value={form.imageCreditCreator}
              onChange={(e) => update_('imageCreditCreator', e.target.value)}
              placeholder="Photographer's name"
            />
            <Input
              label="Image license (optional)"
              name="imageCreditLicense"
              value={form.imageCreditLicense}
              onChange={(e) => update_('imageCreditLicense', e.target.value)}
              placeholder="CC BY 4.0"
            />
            <Input
              label="Image license URL (optional)"
              name="imageCreditLicenseUrl"
              value={form.imageCreditLicenseUrl}
              onChange={(e) => update_('imageCreditLicenseUrl', e.target.value)}
              placeholder="https://…"
            />
            <Input
              label="Image source URL (optional)"
              name="imageCreditSourceUrl"
              value={form.imageCreditSourceUrl}
              onChange={(e) => update_('imageCreditSourceUrl', e.target.value)}
              placeholder="https://…"
            />
          </>
        )}
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900">Ingredients</h2>
          <Button type="button" variant="secondary" size="sm" onClick={addIngredient}>
            + Add
          </Button>
        </div>
        <div className="space-y-3">
          {form.ingredients.map((ing, idx) => (
            <div key={idx} className="grid grid-cols-[1fr,1fr,auto] gap-2.5 sm:grid-cols-[1fr,90px,90px,auto]">
              <div className="col-span-3 min-w-0 sm:col-span-1">
              <Input
                aria-label={`Ingredient ${idx + 1} name`}
                placeholder="e.g. chicken"
                value={ing.name}
                onChange={(e) => setIngredient(idx, { name: e.target.value })}
              />
              </div>
              <Input
                aria-label={`Ingredient ${idx + 1} quantity`}
                placeholder="qty"
                type="number"
                value={ing.quantity}
                onChange={(e) => setIngredient(idx, { quantity: e.target.value })}
              />
              <Input
                aria-label={`Ingredient ${idx + 1} unit`}
                placeholder="g / cup"
                value={ing.unit}
                onChange={(e) => setIngredient(idx, { unit: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => removeIngredient(idx)}
                aria-label={`Remove ingredient ${idx + 1}`}
                className="text-xs text-ink-soft hover:text-red-700"
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-line bg-card p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink">Instructions</h2>
          <Button type="button" variant="secondary" size="sm" onClick={addInstruction}>
            + Add step
          </Button>
        </div>
        <div className="space-y-3">
          {form.instructions.map((step, idx) => (
            <div key={idx} className="flex gap-2.5">
              <span className="mt-2 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-bold text-brand-700">
                {idx + 1}
              </span>
              <textarea
          name="instruction-step"
                rows={2}
                value={step}
                onChange={(e) => setInstruction(idx, e.target.value)}
                onBlur={(e) => {
                  const parts = parseInstructionsString(e.target.value);
                  if (parts.length > 1) {
                    setForm((f) => ({
                      ...f,
                      instructions: [
                        ...f.instructions.slice(0, idx),
                        ...parts,
                        ...f.instructions.slice(idx + 1),
                      ],
                    }));
                  }
                }}
                aria-label={`Step ${idx + 1}`}
                placeholder={`Step ${idx + 1}`}
                className="min-h-20 w-full rounded border border-line bg-card px-3.5 py-2.5 text-base sm:text-sm text-ink focus:border-brand-500 focus:outline-none"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => removeInstruction(idx)}
                aria-label={`Remove step ${idx + 1}`}
                className="text-xs text-ink-soft hover:text-red-700"
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section className="grid gap-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:grid-cols-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between sm:col-span-4 gap-3">
          <h2 className="text-lg font-semibold text-gray-900">
            Nutrition <span className="text-sm font-normal text-gray-500">(per serving, optional)</span>
          </h2>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleEstimateNutrition}
            loading={estimateNutrition.isPending}
            className="text-xs flex items-center gap-1.5 border-emerald-200 text-emerald-800 hover:bg-emerald-50"
          >
            Estimate nutrition
          </Button>
        </div>
        <Input
          type="number"
          min={0}
          label="Calories (kcal)"
          name="calories"
          value={form.calories}
          onChange={(e) => update_('calories', e.target.value)}
        />
        <Input
          type="number"
          min={0}
          label="Protein (g)"
          name="protein"
          value={form.protein}
          onChange={(e) => update_('protein', e.target.value)}
        />
        <Input
          type="number"
          min={0}
          label="Carbs (g)"
          name="carbs"
          value={form.carbs}
          onChange={(e) => update_('carbs', e.target.value)}
        />
        <Input
          type="number"
          min={0}
          label="Fat (g)"
          name="fat"
          value={form.fat}
          onChange={(e) => update_('fat', e.target.value)}
        />
      </section>

      {error && (
        <div role="alert" className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pt-3">
        <div className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
          <ShieldCheckIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <span>
            {isSuggestEdit
              ? 'Your suggestion is checked, then sent to the admin for review'
              : isAuthed
                ? 'AI checks this recipe before it is published'
                : 'Saved in this browser only — AI checks it after you sign in'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link to={isEdit && id ? `/recipes/${id}` : '/recipes'}>
            <Button type="button" variant="secondary">
              Cancel
            </Button>
          </Link>
          {isAuthed && (
            <Button
              type="button"
              variant="secondary"
              onClick={handleVerifyClick}
              loading={verify.isPending}
              className="border-emerald-200 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center gap-1.5"
            >
              <ShieldCheckIcon className="w-4 h-4 text-emerald-600" />
              Check recipe with AI
            </Button>
          )}
          <Button type="submit" loading={submitting || verify.isPending}>
            {isSuggestEdit ? 'Send suggestion' : isEdit ? 'Save changes' : 'Create recipe'}
          </Button>
        </div>
      </div>
    </form>

    <RecipeVerificationModal
      isOpen={isVerificationModalOpen}
      onClose={() => setIsVerificationModalOpen(false)}
      onConfirmPublish={() => {
        setIsVerificationModalOpen(false);
        if (pendingPayload) {
          void executeSave(pendingPayload);
        }
      }}
      isLoading={verify.isPending}
      confirmLabel={isSuggestEdit ? 'Send to admin' : undefined}
      verification={verificationResult}
      recipeTitle={form.title}
    />

    {isImportModalOpen && (
      <Suspense fallback={null}>
        <RecipeImportModal
          open={isImportModalOpen}
          onClose={() => setIsImportModalOpen(false)}
          onSuccess={() => navigate('/recipes')}
        />
      </Suspense>
    )}
  </>
  );
}
