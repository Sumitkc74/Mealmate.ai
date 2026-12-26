import { useState, useRef, type ChangeEvent, type DragEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { useBulkCreateRecipes, type RecipeInput } from '@/hooks/useRecipes';
import {
  parseRecipeSpreadsheet,
  downloadSampleCsvTemplate,
  downloadSampleExcelTemplate,
  type RecipeImportParseResult,
  MAX_IMPORT_RECIPES,
  SAMPLE_TEMPLATE_ROWS,
} from '@/lib/recipeImportParser';
import { extractErrorMessage } from '@/lib/api';
import { allergyConflictMessage, findAllergyConflict } from '@/lib/allergens';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export function RecipeImportModal({ open, onClose, onSuccess }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [parseResult, setParseResult] = useState<RecipeImportParseResult | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const bulkCreate = useBulkCreateRecipes();
  const userAllergies = useAuthStore((s) => s.user?.allergies);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const savedAllergies = userAllergies ?? guestAllergies;
  // Same allergy check as the manual form and AI draft: flag rows that
  // conflict with saved allergies. Import is still allowed.
  const conflictFor = (recipe: { ingredients: Array<{ name: string }> } | null | undefined) =>
    recipe && savedAllergies.length > 0
      ? findAllergyConflict(recipe.ingredients.map((i) => i.name), savedAllergies)
      : null;

  if (!open) return null;

  const handleFileProcess = async (selectedFile: File) => {
    setFile(selectedFile);
    setParseError(null);
    setSuccessMessage(null);
    setIsParsing(true);

    try {
      const buffer = await selectedFile.arrayBuffer();
      const result = parseRecipeSpreadsheet(buffer);
      if (result.totalRows === 0) {
        setParseError('That file looks empty, or it has no recipes in it.');
        setParseResult(null);
      } else {
        setParseResult(result);
      }
    } catch (err) {
      console.error('Failed to parse spreadsheet', err);
      setParseError('Could not read that spreadsheet. Please use a CSV, XLSX, or XLS file.');
      setParseResult(null);
    } finally {
      setIsParsing(false);
    }
  };

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (selected) {
      void handleFileProcess(selected);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      void handleFileProcess(dropped);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleImportSubmit = async () => {
    if (!parseResult) return;
    const validRecipes = parseResult.results
      .filter((r) => r.isValid && r.recipe)
      .map((r) => r.recipe as unknown as RecipeInput);

    if (validRecipes.length === 0) return;

    try {
      const res = await bulkCreate.mutateAsync(validRecipes);
      setSuccessMessage(
        `Successfully imported ${res.count} recipes to your library!` +
          (res.skipped?.length
            ? ` ${res.skipped.length} skipped — already in the library.`
            : '')
      );
      setTimeout(() => {
        onSuccess?.();
        handleReset();
        onClose();
      }, 1800);
    } catch (err) {
      setParseError(extractErrorMessage(err, 'Failed to import recipes into database'));
    }
  };

  const handleReset = () => {
    setFile(null);
    setParseResult(null);
    setParseError(null);
    setSuccessMessage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-fadeIn"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-lg bg-card border border-line shadow-lg overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
          <div>
            <h2 id="import-modal-title" className="text-xl font-bold text-ink">
              Import Recipes from CSV or Excel
            </h2>
            <p className="text-xs text-ink-soft">
              Upload a spreadsheet to add many recipes to your library at once.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-xs font-semibold text-ink-soft hover:bg-canvas-soft hover:text-ink"
            aria-label="Close modal"
          >
            Close
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 sm:p-6">
          {/* Templates Help Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-canvas-soft p-4 text-xs text-ink">
            <div>
              <p className="font-semibold text-sm">Need a spreadsheet template to get started?</p>
              <p className="mt-0.5 text-ink-soft leading-relaxed">
                Download a ready-made template. It has columns for the title, ingredients, steps, image link (required — replace the example links), optional photo credit, prep time, and nutrition.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={downloadSampleCsvTemplate}
                className="rounded bg-card border border-line px-3 py-1.5 font-medium text-ink shadow-sm hover:bg-canvas transition"
              >
                CSV Template
              </button>
              <button
                type="button"
                onClick={downloadSampleExcelTemplate}
                className="rounded bg-card border border-line px-3 py-1.5 font-medium text-ink shadow-sm hover:bg-canvas transition"
              >
                Excel (.xlsx) Template
              </button>
            </div>
          </div>

          {/* Sample sheet preview: headers + one example row */}
          <details className="rounded border border-line bg-card p-4 text-xs text-ink">
            <summary className="cursor-pointer text-sm font-semibold">
              See a sample sheet
            </summary>
            <p className="mt-1 text-ink-soft">
              The first row is the headings. Each row after that is one recipe, with ingredients separated by semicolons.
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-[900px] border-collapse text-left text-[11px]">
                <thead>
                  <tr>
                    {SAMPLE_TEMPLATE_ROWS[0]!.map((h) => (
                      <th key={h} className="border border-line bg-canvas-soft px-2 py-1.5 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {SAMPLE_TEMPLATE_ROWS[1]!.map((cell, i) => (
                      <td key={i} className="max-w-[180px] truncate border border-line px-2 py-1.5 text-ink-soft" title={String(cell)}>
                        {String(cell)}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </details>

          {/* Upload Dropzone */}
          {!parseResult && !isParsing && (
            <div
              onDrop={handleDrop}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onClick={() => fileInputRef.current?.click()}
              className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-center cursor-pointer transition ${
                isDragging
                  ? 'border-brand-500 bg-canvas-soft'
                  : 'border-line hover:border-brand-500 bg-canvas-soft'
              }`}
            >
              <input
          name="recipe-import-file"
                ref={fileInputRef}
                type="file"
                accept=".csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel"
                className="hidden"
                onChange={handleInputChange}
              />
              <p className="text-sm font-semibold text-ink">
                Click to choose or drag &amp; drop your spreadsheet here
              </p>
              <p className="mt-1 text-xs text-ink-soft">
                Supports Microsoft Excel (<strong>.xlsx</strong>, <strong>.xls</strong>) and <strong>.csv</strong> files (up to {MAX_IMPORT_RECIPES} recipes per file)
              </p>
            </div>
          )}

          {/* Loading parsing */}
          {isParsing && (
            <div className="flex flex-col items-center justify-center py-12 text-center space-y-3">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-500 border-t-transparent" />
              <p className="text-sm text-gray-600 font-medium">Reading and validating spreadsheet rows…</p>
            </div>
          )}

          {/* Parse error alert */}
          {parseError && (
            <div className="rounded-lg bg-red-50 p-4 text-xs text-red-700 border border-red-200" role="alert">
              <span className="font-semibold">Error: </span>
              {parseError}
            </div>
          )}

          {/* Success flash */}
          {successMessage && (
            <div className="rounded-lg bg-emerald-50 p-4 text-xs font-semibold text-emerald-800 border border-emerald-200">
              {successMessage}
            </div>
          )}

          {/* Validation & Preview Table */}
          {parseResult && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-canvas-soft p-3.5 rounded border border-line">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-semibold text-sm text-ink">
                    File: {file?.name}
                  </span>
                  <span className="rounded bg-card border border-line px-2.5 py-0.5 text-xs font-semibold text-brand-700">
                    {parseResult.validCount} Valid
                  </span>
                  {parseResult.errorCount > 0 && (
                    <span className="rounded bg-rose-50 border border-rose-200 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
                      {parseResult.errorCount} Errors
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-xs font-medium text-brand-600 hover:text-brand-800 underline"
                >
                  Choose a different file
                </button>
              </div>

              {parseResult.validCount > MAX_IMPORT_RECIPES && (
                <p className="rounded-lg bg-amber-50 p-3 text-xs font-medium text-amber-800 border border-amber-200" role="alert">
                  {parseResult.validCount} valid recipes is over the {MAX_IMPORT_RECIPES}-recipe
                  import limit. Split the file into batches of {MAX_IMPORT_RECIPES} or fewer.
                </p>
              )}

              {(() => {
                const flagged = parseResult.results.filter(
                  (r) => r.isValid && conflictFor(r.recipe)
                ).length;
                return flagged > 0 ? (
                  <p className="rounded-lg bg-amber-50 p-3 text-xs font-medium text-amber-800 border border-amber-200" role="alert">
                    {flagged} recipe{flagged === 1 ? '' : 's'} in this file
                    conflict{flagged === 1 ? 's' : ''} with your saved
                    allergies. They are marked below. You can still import
                    them.
                  </p>
                ) : null;
              })()}

              {/* Parsed Rows List */}
              <div className="max-h-72 overflow-y-auto rounded border border-line divide-y divide-line text-xs bg-card">
                {parseResult.results.map((r) => (
                  <div
                    key={r.rowNumber}
                    className={`p-3.5 flex items-start justify-between gap-3 ${
                      !r.isValid ? 'bg-rose-50/40' : 'hover:bg-canvas-soft'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="text-ink-soft font-mono text-[11px]">#{r.rowNumber}</span>
                        <span className="font-semibold text-ink text-sm">{r.rawTitle}</span>
                        {r.recipe?.cuisine && (
                          <span className="rounded bg-canvas-soft border border-line px-1.5 py-0.5 text-[10px] text-ink-soft">
                            {r.recipe.cuisine}
                          </span>
                        )}
                        {r.recipe && (
                          <span className="rounded bg-canvas-soft border border-line px-1.5 py-0.5 text-[10px] text-brand-700 capitalize">
                            {r.recipe.difficulty}
                          </span>
                        )}
                      </div>

                      {r.recipe && (
                        <p className="text-ink-soft text-[11px] leading-relaxed">
                          {r.recipe.ingredients.length} ingredients ({r.recipe.ingredients.slice(0, 3).map((i) => i.name).join(', ')}{r.recipe.ingredients.length > 3 ? '…' : ''})
                          · {r.recipe.prepTime + r.recipe.cookTime}m total
                          · {r.recipe.servings} servings
                        </p>
                      )}

                      {r.errors.length > 0 && (
                        <p className="text-rose-700 font-medium text-[11px]">
                          Error: {r.errors.join('; ')}
                        </p>
                      )}

                      {r.warnings.length > 0 && (
                        <p className="text-amber-800 text-[11px]">
                          Warning: {r.warnings.join('; ')}
                        </p>
                      )}

                      {(() => {
                        const conflict = conflictFor(r.recipe);
                        return conflict ? (
                          <p className="text-amber-800 font-medium text-[11px]">
                            {allergyConflictMessage(conflict)}
                          </p>
                        ) : null;
                      })()}
                    </div>

                    <div className="shrink-0 pt-0.5">
                      {r.isValid ? (
                        <span className="rounded bg-card border border-line px-2 py-0.5 text-[11px] font-semibold text-brand-700">
                          Ready
                        </span>
                      ) : (
                        <span className="rounded bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                          Will be skipped
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-canvas px-5 py-4 sm:px-6">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>

          {parseResult && parseResult.validCount > 0 ? (
            <Button
              size="sm"
              loading={bulkCreate.isPending}
              onClick={handleImportSubmit}
              disabled={Boolean(successMessage) || parseResult.validCount > MAX_IMPORT_RECIPES}
            >
              Import {parseResult.validCount} Recipe{parseResult.validCount > 1 ? 's' : ''}
            </Button>
          ) : (
            <span className="text-xs text-gray-500">
              Choose a spreadsheet to import
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
