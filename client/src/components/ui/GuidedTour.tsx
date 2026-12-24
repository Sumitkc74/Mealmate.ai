import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/stores/authStore';
import { useUpdateProfile } from '@/hooks/useProfile';

/** Footer "How it works" dispatches this to replay the tour. */
export const TOUR_REPLAY_EVENT = 'mealmate:replay-tour';
/** Cookie banner hides while the tour dialog is open (it covers the
 * mobile bottom nav the tour highlights). */
export const TOUR_OPEN_EVENT = 'mealmate:tour-open';

const TOUR_SEEN_KEY = 'mealmate.tourSeen';
const TOUR_HINT_KEY = 'guided-tour';
/**
 * Page-tour eligibility, decided once: '1' = this browser started as a
 * new visitor (page cards may show), 'legacy' = the main tour was
 * already seen/dismissed before page cards existed, so an existing
 * user is not suddenly given a popup on every page.
 */
const PAGE_TOURS_KEY = 'mealmate.pageTours';
const pageTourSeenKey = (id: string) => `mealmate.pageTourSeen.${id}`;
const pageTourHintKey = (id: string) => `page-tour:${id}`;

const STEPS = [
  {
    target: '/pantry',
    title: 'Pantry',
    line: 'Start here: add what you already have at home. Next, recipes are matched against it.',
  },
  {
    target: '/recipes',
    title: 'Recipes',
    line: 'Pick what to cook — suggestions show why they match your pantry — or add your own.',
  },
  {
    target: '/planner',
    title: 'Planner',
    line: 'Put your picks into the next 7 days, then turn the plan into a grocery list.',
  },
  {
    target: '/grocery',
    title: 'Grocery',
    line: 'Shop only for what is missing — pantry items stay marked \u201cIn pantry\u201d. Check items off, then add them to your pantry.',
  },
  {
    target: '/nutrition',
    title: 'Nutrition',
    line: 'See calories, protein, carbs and fat for the days you planned.',
  },
] as const;

/**
 * One short card on the first visit to each main page, in the same
 * style as the navbar tour, so a new user learns what the page has
 * without description paragraphs on the page itself. `target` is the
 * navbar entry highlighted behind the card.
 */
const PAGE_TOURS = [
  {
    id: 'recipes',
    target: '/recipes',
    title: 'Recipes',
    line: 'Search and filter the library, tap the heart to save Favorites, or add and import your own. “Suggested for you” sits at the top.',
    match: (path: string) => path === '/recipes',
  },
  {
    id: 'recipe',
    target: '/recipes',
    title: 'Recipe',
    line: 'Ingredients, steps and nutrition for this dish. “Add ingredients to pantry” stocks what you need; “Mark as cooked” saves it to your history.',
    match: (path: string) =>
      /^\/recipes\/[^/]+$/.test(path) && path !== '/recipes/new',
  },
  {
    id: 'planner',
    target: '/planner',
    title: 'Planner',
    line: 'Tap + Add in a box, or use “Fill with AI” after signing in. Then make a grocery list or PDF from the 7 days shown.',
    match: (path: string) => path === '/planner',
  },
  {
    id: 'pantry',
    target: '/pantry',
    title: 'Pantry',
    line: 'Add what you already have at home. Suggestions and grocery lists use it, so you don’t buy duplicates.',
    match: (path: string) => path === '/pantry',
  },
  {
    id: 'grocery',
    target: '/grocery',
    title: 'Grocery',
    line: 'Shopping lists made from your planner live here. Open one to check items off as you shop, then add the checked items to your pantry.',
    match: (path: string) => path === '/grocery' || /^\/grocery\/[^/]+$/.test(path),
  },
  {
    id: 'nutrition',
    target: '/nutrition',
    title: 'Nutrition',
    line: 'Pick Next 7 days, This week or Last 7 days. You will see calories, protein, carbs and fat for each planned day.',
    match: (path: string) => path === '/nutrition',
  },
] as const;

type PageTour = (typeof PAGE_TOURS)[number];

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode etc. — the account flags still cover signed-in users.
  }
}

function tourSeenLocally(): boolean {
  return storageGet(TOUR_SEEN_KEY) === '1';
}

function markTourSeenLocally() {
  storageSet(TOUR_SEEN_KEY, '1');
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
 * Guided tour: highlights each navbar section in workflow order
 * (pantry, recipes, planner, grocery, nutrition), with one short line instead of description paragraphs on
 * every page. Since the homepage exists, a new visitor is asked
 * there (non-modal prompt, so the pantry preview stays usable)
 * whether they want the tour; accepting starts it
 * it, declining is remembered. It can also be replayed any time
 * from the footer's "How it works". Existing users (tour already
 * seen/dismissed) get no prompt. Shown once (localStorage, plus the
 * account's dismissedHints when signed in).
 *
 * After it, a new user also gets one short card on the first visit to
 * each main page (see PAGE_TOURS), each remembered separately
 * (localStorage, plus a `page-tour:<id>` account hint when signed in).
 * Users who had already finished or skipped the main tour before page
 * cards existed are not given them.
 */
export function GuidedTour() {
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [promptAnswered, setPromptAnswered] = useState(false);
  // A freshly switched-to account that never dismissed the tour is a
  // new visitor for prompt purposes even if this browser saw it under
  // the previous account.
  const [promptForNewAccount, setPromptForNewAccount] = useState(false);
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [pageEligible, setPageEligible] = useState(false);
  const [seenPages, setSeenPages] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        PAGE_TOURS.filter((p) => storageGet(pageTourSeenKey(p.id)) === '1').map(
          (p) => p.id
        )
      )
  );
  // Finishing/skipping the main tour in this session is what makes a
  // new user eligible for page cards; an account dismissal that shows
  // up without it means an existing user on a fresh browser.
  const mainFinishedThisSession = useRef(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const prevUserId = useRef<string | null>(null);

  const dismissedHints = user?.dismissedHints ?? [];
  const dismissedOnAccount = dismissedHints.includes(TOUR_HINT_KEY);

  // Decide page-card eligibility on mount. The main tour does NOT
  // auto-open: a new visitor is asked on the homepage (prompt below)
  // and accepting starts it at Recipes; "How it works" replays it.
  // Page cards wait until the main tour has been finished/skipped,
  // so nothing pops up before then.
  useEffect(() => {
    const pageState = storageGet(PAGE_TOURS_KEY);
    if (pageState === '1') {
      if (tourSeenLocally()) setPageEligible(true);
    } else if (pageState !== 'legacy') {
      if (!tourSeenLocally()) {
        // Brand-new visitor: page cards may follow the main tour.
        storageSet(PAGE_TOURS_KEY, '1');
      } else {
        storageSet(PAGE_TOURS_KEY, 'legacy');
      }
    }
    // Only the initial mount decides eligibility.
  }, []);

  // If the account loads after mount and already dismissed the tour,
  // don't keep showing it. Unless page cards are already under way on
  // the account, that also means an existing user: no page cards.
  useEffect(() => {
    if (!dismissedOnAccount) return;
    setOpen(false);
    const pageCardsUnderWay = dismissedHints.some((h) =>
      h.startsWith('page-tour:')
    );
    if (!mainFinishedThisSession.current && !pageCardsUnderWay) {
      storageSet(PAGE_TOURS_KEY, 'legacy');
      setPageEligible(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dismissedOnAccount]);

  // Account switch without unmount (sign out/in as someone else):
  // eligibility is per account, not per browser. A new account that
  // never dismissed the tour gets it (and page cards), even if the
  // previous account finished it on this browser; an account that
  // dismissed it does not inherit the previous account's page cards.
  useEffect(() => {
    const id = user?.id ?? null;
    if (!id) return; // keep last account id across the sign-out gap
    const prev = prevUserId.current;
    prevUserId.current = id;
    if (!prev || prev === id) return;
    mainFinishedThisSession.current = false;
    const hints = user?.dismissedHints ?? [];
    setSeenPages(
      new Set(
        PAGE_TOURS.filter((p) => hints.includes(pageTourHintKey(p.id))).map(
          (p) => p.id
        )
      )
    );
    if (hints.includes(TOUR_HINT_KEY)) {
      setOpen(false);
      setPromptForNewAccount(false);
      const underway = hints.some((h) => h.startsWith('page-tour:'));
      setPageEligible(underway);
      storageSet(PAGE_TOURS_KEY, underway ? '1' : 'legacy');
    } else {
      storageSet(PAGE_TOURS_KEY, '1');
      // Page cards wait for the main tour. The new account is asked
      // on the homepage like any new visitor. "How it works" also
      // replays it.
      setPageEligible(false);
      setPromptAnswered(false);
      setPromptForNewAccount(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Page cards dismissed on the account (another browser/device) count
  // as seen here too.
  useEffect(() => {
    const fromAccount = PAGE_TOURS.filter((p) =>
      dismissedHints.includes(pageTourHintKey(p.id))
    ).map((p) => p.id);
    if (fromAccount.length === 0) return;
    setSeenPages((prev) => {
      if (fromAccount.every((id) => prev.has(id))) return prev;
      return new Set([...prev, ...fromAccount]);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    function replay() {
      setStep(0);
      setOpen(true);
    }
    window.addEventListener(TOUR_REPLAY_EVENT, replay);
    return () => window.removeEventListener(TOUR_REPLAY_EVENT, replay);
  }, []);

  const activePage: PageTour | null =
    !open && pageEligible
      ? (PAGE_TOURS.find((p) => p.match(pathname) && !seenPages.has(p.id)) ??
        null)
      : null;

  const highlightTarget = open ? STEPS[step]!.target : activePage?.target;

  const measure = useCallback(() => {
    setRect(highlightTarget ? findTarget(highlightTarget) : null);
  }, [highlightTarget]);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  function finish() {
    mainFinishedThisSession.current = true;
    setOpen(false);
    if (storageGet(PAGE_TOURS_KEY) !== 'legacy') setPageEligible(true);
    markTourSeenLocally();
    if (user && !dismissedOnAccount) {
      updateProfile.mutate({
        dismissedHints: [...(user.dismissedHints ?? []), TOUR_HINT_KEY],
      });
    }
  }

  function dismissPage(ids: string[]) {
    for (const id of ids) storageSet(pageTourSeenKey(id), '1');
    setSeenPages((prev) => new Set([...prev, ...ids]));
    if (user) {
      const next = [...(user.dismissedHints ?? [])];
      for (const id of ids) {
        const hint = pageTourHintKey(id);
        if (!next.includes(hint)) next.push(hint);
      }
      if (next.length !== (user.dismissedHints ?? []).length) {
        updateProfile.mutate({ dismissedHints: next });
      }
    }
  }

  // First-time users may land on any page (shared link, search result):
  // offer the tour there, then start it from the homepage. Auth and
  // admin pages are excluded so the offer never interrupts sign-in.
  const showPrompt =
    !/^\/(login|register|forgot-password|reset-password|admin)(\/|$)/.test(
      pathname
    ) &&
    !open &&
    !activePage &&
    !promptAnswered &&
    !dismissedOnAccount &&
    storageGet(PAGE_TOURS_KEY) !== 'legacy' &&
    (promptForNewAccount || !tourSeenLocally());

  function acceptPrompt() {
    setPromptAnswered(true);
    setPromptForNewAccount(false);
    setStep(0);
    navigate('/');
    setOpen(true);
  }

  function declinePrompt() {
    setPromptAnswered(true);
    setPromptForNewAccount(false);
    // Remembered like a finished tour, and page cards stay off too:
    // declining the tour means no explanation popups. "How it works"
    // in the footer can still replay it later.
    storageSet(PAGE_TOURS_KEY, 'legacy');
    setPageEligible(false);
    markTourSeenLocally();
    if (user && !dismissedOnAccount) {
      updateProfile.mutate({
        dismissedHints: [...(user.dismissedHints ?? []), TOUR_HINT_KEY],
      });
    }
  }

  const tourVisible = open || Boolean(activePage);

  // The cookie banner hides while any tour surface is up — the offer
  // prompt included, so the two never stack on a first visit. The
  // prompt itself stays non-modal (no focus trap); only the banner
  // signal includes it. Re-announced on navigation in case the banner
  // remounted after the first dispatch.
  const tourOrPromptVisible = tourVisible || showPrompt;
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent(TOUR_OPEN_EVENT, { detail: tourOrPromptVisible })
    );
  }, [tourOrPromptVisible, pathname]);
  useEffect(
    () => () => {
      window.dispatchEvent(
        new CustomEvent(TOUR_OPEN_EVENT, { detail: false })
      );
    },
    []
  );
  const activePageId = activePage?.id;

  // Modal behaviour: move focus into the card, trap Tab inside it,
  // Escape closes it, and focus returns to where it was on close.
  useEffect(() => {
    if (!tourVisible) return;
    if (!restoreFocusRef.current) {
      restoreFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    const card = cardRef.current;
    const focusables = () =>
      card
        ? [...card.querySelectorAll<HTMLElement>('button:not([disabled])')]
        : [];
    // Focus the primary action (last button) so keyboard users land
    // on Next/Done/Got it.
    const buttons = focusables();
    (buttons[buttons.length - 1] ?? card)?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (open) finish();
        else if (activePageId) dismissPage([activePageId]);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
    // finish/dismissPage are stable enough for this listener; re-arm
    // when the visible card or step changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourVisible, open, step, activePageId]);

  useEffect(() => {
    if (tourVisible) return;
    const restore = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (restore && document.contains(restore)) restore.focus();
  }, [tourVisible]);

  if (!open && !activePage) {
    if (!showPrompt) return null;
    // Non-modal ask on the landing page: the page underneath
    // stays usable and focus is not stolen.
    return (
      <div
        role="region"
        aria-label="Guided tour offer"
        className="fixed inset-x-4 top-20 z-40 mx-auto max-h-[calc(100dvh-6rem)] max-w-md overflow-y-auto rounded-2xl border border-line bg-card p-4 shadow-soft"
      >
        <h2 className="font-serif text-lg font-semibold text-ink">
          Want a guided tour?
        </h2>
        <p className="mt-1 text-sm text-ink-soft">
          A quick look at Pantry, Recipes, Planner, Grocery and Nutrition — in the order you use them.
          We'll start from the homepage.
        </p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={declinePrompt}
            className="min-h-[44px] px-2 text-sm font-medium text-ink-mute hover:text-ink"
          >
            No thanks
          </button>
          <Button type="button" size="sm" onClick={acceptPrompt}>
            Start guided tour
          </Button>
        </div>
      </div>
    );
  }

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

  const overlay = (children: React.ReactNode, label: string) => (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={label}>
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
        ref={cardRef}
        tabIndex={-1}
        className="fixed max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-2xl border border-line bg-card p-4 shadow-soft outline-none"
        style={cardStyle}
      >
        {children}
      </div>
    </div>
  );

  if (!open && activePage) {
    return overlay(
      <>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-mute">
          This page
        </p>
        <h2 className="mt-1 font-serif text-lg font-semibold text-ink">
          {activePage.title}
        </h2>
        <p className="mt-1 text-sm text-ink-soft">{activePage.line}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => dismissPage(PAGE_TOURS.map((p) => p.id))}
            className="min-h-[44px] px-2 text-sm font-medium text-ink-mute hover:text-ink"
          >
            Skip all
          </button>
          <Button
            type="button"
            size="sm"
            onClick={() => dismissPage([activePage.id])}
          >
            Got it
          </Button>
        </div>
      </>,
      `About the ${activePage.title} page`
    );
  }

  const current = STEPS[step]!;
  const isLast = step === STEPS.length - 1;

  return overlay(
    <>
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
    </>,
    'How MealMate works'
  );
}
