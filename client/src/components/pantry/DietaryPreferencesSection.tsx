import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { DIET_PRESETS } from './dietPresets';

interface Props {
  preferences: string[];
  onToggle: (preference: string) => Promise<void> | void;
  onAdd: (preference: string) => Promise<void> | void;
  onRemove: (preference: string) => Promise<void> | void;
  isUpdating?: boolean;
}

export function DietaryPreferencesSection({
  preferences,
  onToggle,
  onAdd,
  onRemove,
  isUpdating = false,
}: Props) {
  const [customInput, setCustomInput] = useState('');
  const [emptyError, setEmptyError] = useState(false);

  const normalizedPrefs = preferences.map((p) => p.toLowerCase().trim());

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

  const customActive = preferences.filter(
    (p) => !DIET_PRESETS.some((preset) => preset.id === p.toLowerCase() || preset.label.toLowerCase() === p.toLowerCase())
  );

  return (
    <section aria-label="Dietary preferences" className="mm-card p-5 sm:p-6 flex flex-col justify-between">
      <div>
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line pb-4">
          <div>
            <h2 className="text-lg font-serif font-semibold text-text">
              Dietary preferences
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Vegan, vegetarian, pescatarian, gluten-free and dairy-free are always followed. Other preferences just help MealMate rank suggestions for you.
            </p>
          </div>
          <span className="shrink-0 rounded border border-line bg-canvas px-3 py-1 text-xs font-mono text-text-muted">
            {preferences.length} active
          </span>
        </div>

        {/* Minimalist Toggle Pills Cloud */}
        <div className="mt-4">
          <span className="text-[11px] font-mono text-text-muted uppercase tracking-wider block mb-3">
            Tap to add or remove:
          </span>

          <div className="flex flex-wrap gap-2.5">
            {DIET_PRESETS.map((preset) => {
              const isSelected =
                normalizedPrefs.includes(preset.id) ||
                normalizedPrefs.includes(preset.label.toLowerCase());

              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isSelected}
                  disabled={isUpdating}
                  onClick={() => onToggle(preset.id)}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs transition border ${
                    isSelected
                      ? 'bg-ink text-canvas border-ink font-medium'
                      : 'bg-card text-text-muted border-line hover:border-text-muted hover:text-text'
                  }`}
                >
                  <span>{preset.label}</span>
                  {isSelected && <span className="text-[10px] ml-0.5 font-mono font-bold">+</span>}
                </button>
              );
            })}

            {/* Custom active tags that were added manually */}
            {customActive.map((custom) => (
              <span
                key={custom}
                className="inline-flex items-center gap-1.5 rounded bg-canvas border border-line text-text px-3 py-1.5 text-xs font-medium"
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
            aria-label="Custom dietary preference"
            placeholder="Add custom preference (e.g. low-sodium, high-protein)..."
            value={customInput}
            onChange={(e) => { setCustomInput(e.target.value); setEmptyError(false); }}
            className="w-full rounded bg-card"
          />
        </div>
        <Button type="submit" loading={isUpdating} className="h-11 px-4 text-xs shrink-0 bg-ink hover:bg-terracotta text-canvas">
          + Add
        </Button>
      </form>
      {emptyError && (
        <p role="alert" className="mt-2 text-xs font-medium text-terracotta">
          Type a preference first, then tap Add.
        </p>
      )}
    </section>
  );
}
