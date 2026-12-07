import { lazy, Suspense } from 'react';
import { Outlet, useLocation, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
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

export function AppLayout() {
  const location = useLocation();
  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <Navbar />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-28 sm:px-6 sm:py-10 md:pb-10">
        <ScheduledDeletionBanner />
        <UserNotices />
        <OfflineSyncNotice />
        <AnimatePresence mode="wait">
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          >
            {/* Inner boundary: a lazy route chunk loading must not
                unmount the navbar/footer shell (the root boundary in
                App would blank the whole page until the chunk lands). */}
            <Suspense
              fallback={
                <div
                  className="flex h-64 w-full items-center justify-center gap-3 text-sm text-ink-soft"
                  aria-label="Loading page"
                >
                  <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-200 border-t-brand-600" />
                  Loading…
                </div>
              }
            >
              <Outlet />
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </main>

      <footer className="border-t border-line bg-canvas-soft px-4 pb-28 pt-8 text-center space-y-4 sm:px-6 md:pb-8">
        <div className="mx-auto max-w-4xl flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-ink-soft">
          <Link to="/privacy" className="hover:text-ink hover:underline">
            Privacy Policy
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/terms" className="hover:text-ink hover:underline">
            Terms of Service
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/attributions" className="hover:text-ink hover:underline">
            Licenses &amp; Attribution
          </Link>
          <span className="text-line-strong">·</span>
          <Link to="/privacy/manage" className="hover:text-ink hover:underline">
            Manage Personal Data
          </Link>
          <span className="text-line-strong">·</span>
          <button
            type="button"
            onClick={openCookiePreferencesModal}
            className="hover:text-ink hover:underline text-xs"
          >
            Cookie Preferences
          </button>
          <span className="text-line-strong">·</span>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event(TOUR_REPLAY_EVENT))}
            className="hover:text-ink hover:underline text-xs"
          >
            How it works
          </button>
        </div>

        <div className="mx-auto max-w-2xl text-xs text-ink-soft flex flex-wrap items-center justify-center gap-3">
          <span>
            Contact:{' '}
            <a href="mailto:mealmate.ai1@gmail.com" className="text-terracotta hover:underline">
              mealmate.ai1@gmail.com
            </a>
          </span>
        </div>

        <p className="mx-auto max-w-2xl text-[11px] text-ink-mute leading-relaxed">
          <strong>Notice:</strong> MealMate is an educational AI research prototype. Nutritional calculations and ingredient recommendations are computational estimates and do not replace professional medical or nutritional advice. Verify ingredients if managing severe allergies.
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
