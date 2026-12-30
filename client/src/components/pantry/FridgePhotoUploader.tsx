import { useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  useParsePantryImage,
  type ParsedPantryItem,
} from '@/hooks/useAiPlanner';
import { extractErrorMessage } from '@/lib/api';
import type { PantryItem } from '@/types';
import { importedPantryItem } from '@/lib/pantryItems';

interface Props {
  /** Existing pantry - we de-dupe by ingredient name. */
  existing: PantryItem[];
  /** Called once with the merged pantry. */
  onAdd: (next: PantryItem[]) => Promise<void> | void;
}

const MAX_BYTES = 6 * 1024 * 1024; // 6 MB matches the AI service guard

/**
 * Drag-drop / click-to-upload component that POSTs a fridge / pantry photo
 * (encoded as base64) to `/ai/pantry/vision`. Gemini extracts a structured
 * ingredient list which the user can preview and merge into their pantry.
 *
 * Gracefully shows a "not configured" empty state when the AI service responds
 * with `available: false` (i.e. Gemini key is missing).
 */
export function FridgePhotoUploader({ existing, onAdd }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [hint, setHint] = useState('');
  const [preview, setPreview] = useState<ParsedPantryItem[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [available, setAvailable] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const vision = useParsePantryImage();

  function pickFile() {
    inputRef.current?.click();
  }

  async function handleFile(file: File) {
    setError(null);
    setPreview([]);
    setSelected(new Set());
    setAvailable(null);
    setMessage(null);
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/heic'].includes(file.type)) {
      setError('Please choose a JPEG, PNG, WebP, or HEIC photo.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(`That photo is larger than ${MAX_BYTES / (1024 * 1024)} MB. Please choose a smaller one.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result ?? '');
      setImagePreview(dataUrl);
      const base64 = dataUrl.split(',', 2)[1] ?? '';
      try {
        const res = await vision.mutateAsync({ imageBase64: base64, hint: hint || undefined });
        setAvailable(res.available);
        setMessage(res.message ?? null);
        setPreview(res.items);
        // Uncertain identifications start unchecked: the user
        // confirms them explicitly instead of bulk-adding guesses.
        setSelected(new Set(res.items.flatMap((item, idx) => item.uncertain ? [] : [idx])));
      } catch (err) {
        setError(extractErrorMessage(err, 'Could not read that photo. Please try again.'));
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleAdd() {
    setError(null);
    setAdding(true);
    try {
      const have = new Set(existing.map((p) => p.ingredient.toLowerCase()));
      const merged: PantryItem[] = [...existing];
      for (const [idx, p] of preview.entries()) {
        if (!selected.has(idx)) continue;
        const name = p.ingredient.trim().toLowerCase();
        if (!name || have.has(name)) continue;
        have.add(name);
        merged.push(importedPantryItem(name, p.quantity ?? undefined, p.unit ?? undefined));
      }
      await onAdd(merged);
      setPreview([]);
      setSelected(new Set());
      setImagePreview(null);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not save'));
    } finally {
      setAdding(false);
    }
  }

  return (
    <section className="rounded-lg border border-line bg-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">
            Add items from a photo
          </h2>
          <p className="mt-1 text-xs text-ink-soft">
            Upload a photo of your fridge or pantry shelf. AI finds the ingredients it can see, then shows them for you to check.
          </p>
        </div>
      </div>

      <div
        className="mt-3 flex cursor-pointer items-center justify-center rounded-lg border-2 border-dashed border-line bg-canvas-soft p-6 text-sm text-ink-soft transition hover:bg-canvas"
        role="button"
        tabIndex={0}
        onClick={pickFile}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') pickFile();
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file) void handleFile(file);
        }}
      >
        {imagePreview ? (
          <img
            src={imagePreview}
            alt="Pantry ingredient preview"
            width={400}
            height={192}
            loading="lazy"
            decoding="async"
            className="max-h-48 rounded-md shadow object-contain"
          />
        ) : (
          <span>Drop a photo here or click to choose</span>
        )}
      </div>

      <input
        ref={inputRef}
        name="fridge-photo"
        aria-label="Fridge photo"
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />

      <input
        name="fridge-photo-hint"
        aria-label="Fridge photo hint"
        type="text"
        className="mt-3 h-11 w-full rounded-md border border-gray-200 px-3.5 text-base sm:text-sm focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-200"
        placeholder="Optional hint (e.g. 'leftovers from Sunday roast')"
        value={hint}
        onChange={(e) => setHint(e.target.value)}
      />

      {error && (
        <p role="alert" className="mt-3 text-xs text-red-700">
          {error}
        </p>
      )}
      {available === false && message && (
        <div className="mt-3 space-y-3">
          <p className="rounded-md bg-amber-50 p-3.5 text-xs text-amber-900 ring-1 ring-amber-200">
            {message} — You can add items manually below.
          </p>
          <ManualEntryFallback existing={existing} onAdd={onAdd} />
        </div>
      )}

      {preview.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium text-gray-900">Items found</h3>
          <p className="mt-1 text-xs text-ink-soft">
            Items marked “check this one” were less clear in the photo. They start unticked — tick only the ones you can confirm.
          </p>
          <ul className="mt-3 flex flex-wrap gap-2.5">
            {preview.map((item, idx) => (
              <li key={`${item.ingredient}-${idx}`}>
                <label className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs text-gray-800 ring-1 ${item.uncertain ? 'bg-amber-50 ring-amber-300' : 'bg-white ring-emerald-200'}`}>
                  <input
                    type="checkbox"
                    checked={selected.has(idx)}
                    onChange={(e) => setSelected((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(idx); else next.delete(idx);
                      return next;
                    })}
                  />
                  {item.ingredient}
                  {item.quantity ? ` · ${item.quantity}${item.unit ? ' ' + item.unit : ''}` : ''}
                  {item.uncertain ? ' · check this one' : ''}
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <Button onClick={handleAdd} loading={adding} disabled={selected.size === 0}>
              Add to pantry ({selected.size})
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Simple manual pantry entry form — shown when AI vision is unavailable.
 * Accepts one ingredient per line in the format: "name, quantity unit"
 * e.g. "eggs, 6" or "chicken breast, 200 g"
 */
function ManualEntryFallback({
  existing,
  onAdd,
}: {
  existing: PantryItem[];
  onAdd: (next: PantryItem[]) => Promise<void> | void;
}) {
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleManualAdd() {
    const lines = text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    const have = new Set(existing.map((p) => p.ingredient.toLowerCase()));
    const merged: PantryItem[] = [...existing];
    for (const line of lines) {
      const [rawName, rest] = line.split(',');
      const name = (rawName ?? '').trim().toLowerCase();
      if (!name || have.has(name)) continue;
      have.add(name);
      const parts = (rest ?? '').trim().split(/\s+/);
      const hasQty = parts[0] && !isNaN(Number(parts[0]));
      const quantity: string | undefined = hasQty ? parts[0] : undefined;
      const unit: string | undefined = hasQty ? parts.slice(1).join(' ') || undefined : undefined;
      merged.push(importedPantryItem(name, quantity, unit));
    }

    setAdding(true);
    setError(null);
    try {
      await onAdd(merged);
      setText('');
      setSuccess(true);
      setTimeout(() => setSuccess(false), 2000);
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Could not save. Please try again.'));
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="rounded-md border border-line bg-canvas-soft p-4">
      <p className="text-xs font-medium text-ink mb-2">Add items manually</p>
      <p className="text-[11px] text-ink-soft mb-2">
        One item per line: <span className="font-mono">eggs, 6</span> or <span className="font-mono">chicken breast, 200 g</span>
      </p>
      <textarea
        name="manual-pantry-items"
        aria-label="Add pantry items manually"
        rows={4}
        className="min-h-28 w-full rounded border border-gray-200 bg-white px-3.5 py-2.5 text-base sm:text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200"
        placeholder={`eggs, 6\nmilk, 1 liter\nbutter, 250 g`}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
      {success && <p className="mt-1 text-xs text-green-700">Added to pantry.</p>}
      <Button
        className="mt-2"
        onClick={handleManualAdd}
        loading={adding}
        disabled={!text.trim()}
      >
        Add to pantry
      </Button>
    </div>
  );
}
