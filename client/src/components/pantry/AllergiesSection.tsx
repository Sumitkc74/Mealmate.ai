import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ALLERGEN_PRESETS } from './allergenPresets';

interface Props {
  allergies: string[];
  onToggle: (allergy: string) => Promise<void> | void;
  onAdd: (allergy: string) => Promise<void> | void;
  onRemove: (allergy: string) => Promise<void> | void;
  isUpdating?: boolean;
}

export function AllergiesSection({
  allergies,
  onToggle,
  onAdd,
  onRemove,
  isUpdating = false,
}: Props) {
  const [customInput, setCustomInput] = useState('');
  const [emptyError, setEmptyError] = useState(false);

  const normalizedAllergies = allergies.map((a) => a.toLowerCase().trim());

  const handleCustomSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const val = customInput.trim();
    if (!val) {
      setEmptyError(true);
      return;
    }
    setEmptyError(false);
    await onAdd(val);
    setCustomInput('');
  };

  const customActive = allergies.filter(
    (a) => !ALLERGEN_PRESETS.some((preset) => preset.id === a.toLowerCase() || preset.label.toLowerCase() === a.toLowerCase())
  );

  return (
    <section aria-label="Allergies" className="mm-card p-5 sm:p-6 flex flex-col justify-between">
      <div>
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line pb-4">
          <div>
            <h2 className="text-lg font-serif font-semibold text-text">
              Allergies &amp; Intolerances
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Recipes with these are always left out of suggestions, search and AI plans. MealMate also warns you before you add one yourself.
            </p>
          </div>
          <span
            className="shrink-0 rounded border border-line bg-canvas px-3 py-1 text-xs font-mono text-text-muted"
          >
            {allergies.length} {allergies.length === 1 ? 'allergy saved' : 'allergies saved'}
          </span>
        </div>

        {/* Minimalist Allergen Toggle Pills Cloud */}
        <div className="mt-4">
          <span className="text-[11px] font-mono text-text-muted uppercase tracking-wider block mb-3">
            Tap to add or remove:
          </span>

          <div className="flex flex-wrap gap-2.5">
            {ALLERGEN_PRESETS.map((preset) => {
              const isSelected =
                normalizedAllergies.includes(preset.id) ||
                normalizedAllergies.includes(preset.label.toLowerCase());

              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={isUpdating}
                  onClick={() => onToggle(preset.id)}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs transition border ${
                    isSelected
                      ? 'bg-canvas border-terracotta text-terracotta font-medium'
                      : 'bg-card text-text-muted border-line hover:border-text-muted hover:text-text'
                  }`}
                >
                  <span>{preset.label}</span>
                  {isSelected && <span className="text-[10px] ml-0.5 font-mono font-bold text-terracotta">[saved]</span>}
                </button>
              );
            })}

            {/* Custom active allergies that were added manually */}
            {customActive.map((custom) => (
              <span
                key={custom}
                className="inline-flex items-center gap-1.5 rounded bg-canvas border border-terracotta text-terracotta px-3 py-1.5 text-xs font-medium"
              >
                <span className="capitalize">{custom}</span>
                <button
                  type="button"
                  onClick={() => onRemove(custom)}
                  aria-label={`Remove ${custom}`}
                  className="ml-0.5 text-text-muted hover:text-terracotta font-mono text-xs"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Inline Custom Input — full-width and the same slight rounding
          as the option chips above, so the whole placeholder (examples
          included) stays visible instead of clipping. */}
      <form onSubmit={handleCustomSubmit} className="mt-5 pt-4 border-t border-line flex gap-3">
        <div className="min-w-0 flex-1">
          <Input
            aria-label="Custom food allergy"
            placeholder="Add custom allergy (e.g. strawberries, kiwi, nightshades)..."
            value={customInput}
            onChange={(e) => { setCustomInput(e.target.value); setEmptyError(false); }}
            className="w-full rounded bg-card focus:border-terracotta"
          />
        </div>
        <Button
          type="submit"
          loading={isUpdating}
          className="h-11 px-4 text-xs shrink-0 bg-ink hover:bg-terracotta text-canvas"
        >
          + Add Allergy
        </Button>
      </form>
      {emptyError && (
        <p role="alert" className="mt-2 text-xs font-medium text-terracotta">
          Type an allergy first, then tap Add.
        </p>
      )}
    </section>
  );
}
