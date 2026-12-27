import { useEffect, useState } from 'react';
import {
  fetchGuestGenDemoStatus,
  runGuestGenDemo,
  type GuestGenDemoStatus,
} from '@/lib/guestGenDemo';

interface Props {
  pantryIngredients: string[];
  allergies: string[];
  dietaryPreferences: string[];
}

/**
 * Generative demo prompts for guests. Renders nothing while the
 * server flag is off (the default), so enabling the demo is only
 * the server env flip. Styling reuses the local demo card's classes.
 */
export function GuestGenDemo({ pantryIngredients, allergies, dietaryPreferences }: Props) {
  const [status, setStatus] = useState<GuestGenDemoStatus | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ label: string; text: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchGuestGenDemoStatus().then((result) => {
      if (!cancelled) setStatus(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!status?.enabled || status.prompts.length === 0) return null;

  const ask = async (promptId: string) => {
    setLoadingId(promptId);
    setMessage(null);
    const result = await runGuestGenDemo({
      promptId,
      pantry: pantryIngredients,
      allergies,
      dietaryPreferences,
    });
    setLoadingId(null);
    if (result.ok) {
      setAnswer({ label: result.label, text: result.answer });
      setStatus((prev) =>
        prev ? { ...prev, remainingToday: result.remainingToday } : prev
      );
    } else {
      setAnswer(null);
      setMessage(result.message);
    }
  };

  return (
    <div className="rounded-md bg-white p-3 text-sm text-gray-600 shadow-sm">
      <p className="font-medium text-gray-800 mb-1">Try live Gemini</p>
      <p className="text-xs text-gray-500">
        Fixed questions answered live by Gemini, limited daily to protect the free quota.{' '}
        {status.remainingToday} of today&rsquo;s AI demo answers left.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {status.prompts.map((prompt) => (
          <button
            key={prompt.id}
            type="button"
            disabled={loadingId !== null}
            onClick={() => void ask(prompt.id)}
            className="rounded-full bg-brand-50 px-2 py-1 text-xs text-brand-700 transition hover:bg-brand-100 disabled:opacity-50"
          >
            {loadingId === prompt.id ? 'Asking Gemini…' : prompt.label}
          </button>
        ))}
      </div>
      {answer && (
        <div aria-live="polite" className="mt-2">
          <span className="mb-1 inline-block rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
            {answer.label}
          </span>
          <p className="text-gray-800">{answer.text}</p>
        </div>
      )}
      {message && (
        <p role="alert" className="mt-2">
          {message}
        </p>
      )}
    </div>
  );
}
