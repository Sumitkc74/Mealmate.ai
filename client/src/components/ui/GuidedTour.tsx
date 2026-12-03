import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/stores/authStore';
import { useUpdateProfile } from '@/hooks/useProfile';

/** Footer "How it works" dispatches this to replay the tour. */
export const TOUR_REPLAY_EVENT = 'mealmate:replay-tour';

const TOUR_SEEN_KEY = 'mealmate.tourSeen';
const TOUR_HINT_KEY = 'guided-tour';

const STEPS = [
  {
    target: '/recipes',
    title: 'Recipes',
    line: 'Start here — pick what to cook, or add your own.',
  },
  {
    target: '/planner',
    title: 'Planner',
    line: 'Put recipes into your week, then turn the week into a grocery list.',
  },
  {
    target: '/pantry',
    title: 'Pantry',
    line: 'What you already have at home, so suggestions and lists skip it.',
  },
  {
    target: '/grocery',
    title: 'Grocery',
    line: 'Your shopping list from the planner — check items off, then add them to your pantry.',
  },
  {
    target: '/nutrition',
    title: 'Nutrition',
    line: 'See the week’s calories and macros from what you planned.',
  },
] as const;

function tourSeenLocally(): boolean {
  try {
    return localStorage.getItem(TOUR_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markTourSeenLocally() {
  try {
    localStorage.setItem(TOUR_SEEN_KEY, '1');
  } catch {
    // Private mode etc. — the account flag still covers signed-in users.
  }
}

/** The visible navbar entry for a step (desktop link or mobile bottom
 * bar item — only one is rendered visibly at a given width). */
function findTarget(path: string): DOMRect | null {
  const els = document.querySelectorAll(`[data-tour="${path}"]`);
  for (const el of els) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return rect;
  }
  return null;
}

/**
 * First-visit guided tour: highlights each navbar section in order with
 * one short line, instead of description paragraphs on every page.
 * Shown once (localStorage, plus the account's dismissedHints when
 * signed in); replayable from the footer's "How it works".
 */
export function GuidedTour() {
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const dismissedOnAccount = (user?.dismissedHints ?? []).includes(TOUR_HINT_KEY);

  // Auto-open once for new visitors.
  useEffect(() => {
    if (!tourSeenLocally() && !dismissedOnAccount) {
      setStep(0);
      setOpen(true);
    }
    // Only the initial mount decides; a later sign-in must not reopen it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // If the account loads after mount and already dismissed the tour,
  // don't keep showing it.
  useEffect(() => {
    if (dismissedOnAccount) setOpen(false);
  }, [dismissedOnAccount]);

  useEffect(() => {
    function replay() {
      setStep(0);
      setOpen(true);
    }
    window.addEventListener(TOUR_REPLAY_EVENT, replay);
    return () => window.removeEventListener(TOUR_REPLAY_EVENT, replay);
  }, []);

  const measure = useCallback(() => {
    if (!open) return;
    setRect(findTarget(STEPS[step]!.target));
  }, [open, step]);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  if (!open) return null;

  function finish() {
    setOpen(false);
    markTourSeenLocally();
    if (user && !dismissedOnAccount) {
      updateProfile.mutate({
        dismissedHints: [...(user.dismissedHints ?? []), TOUR_HINT_KEY],
      });
    }
  }

  const current = STEPS[step]!;
  const isLast = step === STEPS.length - 1;
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;

  // Card placement: anchored above the mobile bottom bar on small
  // screens; near the highlighted link on desktop (below the top
  // navbar, clamped to the viewport).
  const cardStyle: React.CSSProperties = isMobile
    ? { left: 16, right: 16, bottom: 88 }
    : rect
      ? {
          top: rect.bottom + 12,
          left: Math.min(
            Math.max(16, rect.left + rect.width / 2 - 160),
            Math.max(16, window.innerWidth - 336)
          ),
          width: 320,
        }
      : { top: 80, left: 16, width: 320 };

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="How MealMate works">
      <div className="absolute inset-0 bg-ink/40" />
      {rect && (
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-full border-2 border-brand-500 bg-brand-50/20"
          style={{
            top: rect.top - 4,
            left: rect.left - 4,
            width: rect.width + 8,
            height: rect.height + 8,
          }}
        />
      )}
      <div
        className="fixed rounded-2xl border border-line bg-card p-4 shadow-soft"
        style={cardStyle}
      >
        <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-mute">
          {step + 1} of {STEPS.length}
        </p>
        <h2 className="mt-1 font-serif text-lg font-semibold text-ink">
          {current.title}
        </h2>
        <p className="mt-1 text-sm text-ink-soft">{current.line}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={finish}
            className="min-h-[44px] px-2 text-sm font-medium text-ink-mute hover:text-ink"
          >
            Skip
          </button>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
            >
              Back
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => (isLast ? finish() : setStep((s) => s + 1))}
            >
              {isLast ? 'Done' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
