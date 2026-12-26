import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import {
  isSubstitutionSafe,
  substitutionAllergenWarnings,
} from '@/lib/substitutions';

interface SubstitutionItem {
  target: string;
  substitute: string;
  ratio: string;
  context: string;
  notes: string;
}

interface SubstitutesResponse {
  success: boolean;
  ingredient: string;
  substitutions: SubstitutionItem[];
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  initialIngredient?: string;
}

export function IngredientSubstituteModal({ isOpen, onClose, initialIngredient = '' }: Props) {
  const [query, setQuery] = useState(initialIngredient);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [substitutions, setSubstitutions] = useState<SubstitutionItem[]>([]);
  const [searchedIngredient, setSearchedIngredient] = useState('');
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const guestAllergies = useGuestStore((s) => s.allergies);
  const userAllergies = useAuthStore((s) => s.user?.allergies);
  const guestDietary = useGuestStore((s) => s.dietaryPreferences);
  const userDietary = useAuthStore((s) => s.user?.dietaryPreferences);
  const savedAllergies = useMemo(
    () => (isAuthed ? (userAllergies ?? []) : guestAllergies),
    [guestAllergies, isAuthed, userAllergies]
  );

  const fetchSubstitutes = useCallback(async (ingredientName: string) => {
    const clean = ingredientName.trim();
    if (!clean) return;
    setLoading(true);
    setError(null);
    try {
      // 30s so the call can outlast a sleeping free-tier AI service waking up.
      const res = await api.get<SubstitutesResponse>('/ai/knowledge/substitutes', {
        params: {
          ingredient: clean,
          // Guests send local allergies and dietary rules so
          // substitutes are screened; signed-in profiles are read
          // server-side.
          ...(!isAuthed && guestAllergies.length > 0
            ? { allergies: guestAllergies.join(',') }
            : {}),
          ...(!isAuthed && guestDietary.length > 0
            ? { dietary_preferences: guestDietary.join(',') }
            : {}),
        },
        timeout: 30_000,
      });
      // The server screens swaps against saved allergies and hard
      // dietary rules; check again here (substitute, context and any
      // instruction in the notes), so a conflicting swap is never
      // shown whatever the service returned.
      const savedDietary = isAuthed ? (userDietary ?? []) : guestDietary;
      setSubstitutions(
        (res.data.substitutions || []).filter((sub) =>
          isSubstitutionSafe(sub, savedAllergies, savedDietary)
        )
      );
      setSearchedIngredient(clean);
    } catch (err) {
      // A failed request (timeout, network error, or 5xx) means the AI
      // service is unreachable — usually still waking from sleep — not that
      // the ingredient has no substitutions. Only a 4xx means the lookup
      // itself was rejected.
      const unreachable =
        !axios.isAxiosError(err) || !err.response || err.response.status >= 500;
      setError(
        unreachable
          ? 'Ingredient swaps are unavailable right now. Please try again in a moment.'
          : `No swaps found for "${clean}". Try a common ingredient like buttermilk, egg, butter, or soy sauce.`
      );
      setSubstitutions([]);
    } finally {
      setLoading(false);
    }
  }, [guestAllergies, guestDietary, isAuthed, savedAllergies, userDietary]);

  useEffect(() => {
    if (isOpen && initialIngredient) {
      setQuery(initialIngredient);
      void fetchSubstitutes(initialIngredient);
    }
  }, [fetchSubstitutes, isOpen, initialIngredient]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="substitute-modal-title"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-lg border border-line bg-card p-5 shadow-lg sm:p-6">
        <div className="flex items-center justify-between border-b border-line pb-3">
          <div>
            <h2 id="substitute-modal-title" className="text-lg font-bold text-ink">
              Ingredient swaps
            </h2>
            <p className="text-xs text-ink-soft">Find a substitute for an ingredient. Swaps are checked against your saved allergies and dietary rules, but always read the label yourself.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-xs font-semibold text-ink-soft hover:bg-canvas-soft hover:text-ink"
            aria-label="Close"
          >
            Close
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            fetchSubstitutes(query);
          }}
          className="mt-4 flex flex-col gap-2.5 sm:flex-row"
        >
          <input
          name="substitute-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. buttermilk, egg, butter, heavy cream..."
            className="flex-1 h-11 rounded border border-line bg-card px-3.5 text-base sm:text-sm text-ink focus:border-brand-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="rounded bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50"
          >
            {loading ? 'Searching...' : 'Search'}
          </button>
        </form>

        <div className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto">
          {error && (
            <div className="rounded bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">
              {error}
            </div>
          )}

          {!loading && !error && substitutions.length === 0 && searchedIngredient && (
            <p className="text-center text-sm text-ink-soft py-4">
              No swaps found for <strong>{searchedIngredient}</strong>.
            </p>
          )}

          {substitutions.map((sub, idx) => (
            <div
              key={idx}
              className="rounded border border-line bg-canvas-soft p-3.5 transition hover:border-brand-500"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-semibold text-ink">{sub.substitute}</span>
                <span className="rounded bg-card border border-line px-2.5 py-0.5 text-xs font-semibold text-brand-700">
                  Ratio: {sub.ratio}
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-soft leading-relaxed">{sub.notes}</p>
              {substitutionAllergenWarnings(sub, savedAllergies).map((warning) => (
                <p
                  key={warning.allergen}
                  role="alert"
                  className="mt-2 rounded bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs font-medium text-amber-800"
                >
                  {warning.message}
                </p>
              ))}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <span className="rounded bg-card border border-line px-2 py-0.5 text-[11px] font-medium text-ink capitalize">
                  {sub.context}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end border-t border-gray-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-gray-300 px-4 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

