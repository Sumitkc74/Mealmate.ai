import { lazy, Suspense, useEffect } from 'react';
import { Outlet, useLocation, Link } from 'react-router-dom';
import { Navbar } from './Navbar';
const AiAssistant = lazy(() =>
  import('@/components/ai/AiAssistant').then((m) => ({ default: m.AiAssistant }))
);
import { CookieConsentBanner } from '@/components/ui/CookieConsentBanner';
import { ScheduledDeletionBanner } from '@/components/ui/ScheduledDeletionBanner';
import { openCookiePreferencesModal } from '@/components/ui/cookiePreferences';
import { GuidedTour, TOUR_REPLAY_EVENT } from '@/components/ui/GuidedTour';
import { UserNotices } from '@/components/ui/UserNotices';
import { OfflineSyncNotice } from '@/components/ui/OfflineSyncNotice';
import { PageSkeleton } from '@/components/ui/Skeleton';

export function AppLayout() {
  const location = useLocation();
  // New page opens at the top, not where the previous list was scrolled.
  useEffect(() => {
    if (!location.hash) window.scrollTo(0, 0);
  }, [location.pathname, location.hash]);
  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-canvas"
      >
        Skip to main content
      </a>
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-32 focus:outline-none sm:px-6 sm:py-8 sm:pb-28 md:pb-10"
      >
        <ScheduledDeletionBanner />
        <UserNotices />
        <OfflineSyncNotice />
        {/* Reserve a full viewport of content height (100dvh minus the
            navbar and main padding) so the footer starts below the
            fold on short pages. Without it, a tall loading skeleton
            pushes the footer down and the short final page (e.g. an
            empty Nutrition/Grocery state) pulls it back into view —
            that footer jump was the pages' CLS. */}
        <div
          key={location.pathname}
          className="mm-page-enter min-h-[calc(100dvh-13.5625rem)] sm:min-h-[calc(100dvh-13.0625rem)] md:min-h-[calc(100dvh-8.5625rem)]"
        >
            {/* Inner boundary: a lazy route chunk loading must not
                unmount the navbar/footer shell (the root boundary in
                App would blank the whole page until the chunk lands).
                Tabs stay usable; only the content area shows skeletons. */}
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
        </div>
      </main>

      <footer style={{ marginBottom: 'var(--cookie-banner-height, 0px)' }} className="border-t border-line bg-canvas-soft px-4 pb-32 pt-10 text-center space-y-5 sm:px-6 sm:pb-28 md:pb-10">
        <div className="mx-auto max-w-4xl flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-ink-soft">
          <Link to="/about" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            About
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/evaluation" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            Evaluation
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/status" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            Service status
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/privacy" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            Privacy Policy
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/terms" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            Terms of Service
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/attributions" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            Licenses &amp; Attribution
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/privacy/manage" className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline">
            Manage Personal Data
          </Link>
          <span className="text-line-strong">·</span>
          <button
            type="button"
            onClick={openCookiePreferencesModal}
            className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline text-xs"
          >
            Cookie Preferences
          </button>
          <span className="text-line-strong">·</span>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(TOUR_REPLAY_EVENT))}
            className="inline-flex min-h-[44px] items-center px-2 py-2 hover:text-ink hover:underline text-xs"
          >
            How it works
          </button>
        </div>

        <div className="mx-auto max-w-2xl text-xs text-ink-soft flex flex-wrap items-center justify-center gap-3">
          <span>
            Contact:{' '}
            <a href="mailto:mealmate.ai1@gmail.com" className="inline-flex min-h-[44px] items-center px-2 py-2 text-terracotta hover:underline">
              mealmate.ai1@gmail.com
            </a>
          </span>
        </div>

        <p className="mx-auto max-w-2xl text-[11px] text-ink-mute leading-relaxed">
          <strong>Notice:</strong> MealMate is a learning project. Nutrition values and suggestions are estimates, not medical advice. Always check food labels if you have a severe allergy.
        </p>

        <p className="text-xs tracking-wide text-ink-mute">
          <span className="font-serif italic text-ink-soft">MealMate</span> · CS628 Team T03 ·{' '}
          {new Date().getFullYear()}
        </p>
      </footer>

      {/* The assistant renders for guests too: chat and Q&A show a sign-in
          notice, while the Swaps tab works without an account. */}
      <Suspense fallback={null}>
        <AiAssistant />
      </Suspense>
      <CookieConsentBanner />
      <GuidedTour />
    </div>
  );
}
