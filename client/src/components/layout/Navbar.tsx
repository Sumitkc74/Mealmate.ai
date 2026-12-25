import { useState, useEffect, useRef, type ReactNode } from 'react';
import { NavLink, Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useLogout } from '@/hooks/useAuth';
import { cn } from '@/lib/cn';

const links = [
  { to: '/recipes', label: 'Recipes' },
  { to: '/planner', label: 'Planner' },
  { to: '/pantry', label: 'Pantry' },
  { to: '/grocery', label: 'Grocery' },
  { to: '/nutrition', label: 'Nutrition' },
];

const mobileIcons: Record<string, ReactNode> = {
  '/pantry': (
    <>
      <path d="M4 10h16l-1.4 9.2a2 2 0 0 1-2 1.8H7.4a2 2 0 0 1-2-1.8L4 10Z" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </>
  ),
  '/recipes': (
    <>
      <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5v-15Z" />
      <path d="M5 18.5A1.5 1.5 0 0 1 6.5 17H19v4H6.5A1.5 1.5 0 0 1 5 19.5v-1Z" />
    </>
  ),
  '/planner': (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </>
  ),
  '/grocery': (
    <>
      <circle cx="9" cy="20" r="1" />
      <circle cx="18" cy="20" r="1" />
      <path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.9a2 2 0 0 0 2-1.6L21 8H6" />
    </>
  ),
  '/nutrition': (
    <>
      <path d="M4 20V10M10 20V4M16 20v-8M22 20H2" />
    </>
  ),
};

/** Admin-only nav entries — shown only while the admin account is signed in. */
const adminLinks = [
  { to: '/admin/users', label: 'Users' },
  { to: '/admin/settings', label: 'Deletion settings' },
  { to: '/admin/deletion-requests', label: 'Deletion requests' },
  { to: '/admin/link-health', label: 'Link health' },
  { to: '/admin/recipe-suggestions', label: 'Recipe suggestions' },
  { to: '/admin/recipe-review', label: 'Review queue' },
  { to: '/admin/operations', label: 'Operations' },
];

export function Navbar() {
  const user = useAuthStore((s) => s.user);
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const logout = useLogout();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [adminMenuOpen, setAdminMenuOpen] = useState(false);
  const adminMenuRef = useRef<HTMLLIElement>(null);
  const isAdmin = user?.role === 'admin';
  const onAdminRoute = location.pathname.startsWith('/admin');

  // Close menus whenever location changes
  useEffect(() => {
    setMobileMenuOpen(false);
    setAdminMenuOpen(false);
  }, [location.pathname]);

  // Pre-load the tab page chunks during idle time, so tapping a tab
  // navigates immediately instead of waiting on a chunk download.
  // Data still loads on arrival (skeletons cover that wait); this only
  // removes the code-download part of it. Same import paths as the
  // lazy routes in App, so Vite serves the already-fetched chunks.
  useEffect(() => {
    // Prefetching must never compete with the landing page's own
    // LCP: five tab chunks (Planner alone pulls in framer-motion)
    // starting at 1.5-3s on a slow connection delayed first paint
    // content on text pages like /privacy. Wait for window load,
    // then idle, skip data-saver / 2G connections, and fetch the
    // chunks one at a time instead of five in parallel.
    let cancelled = false;
    let idleId: number | undefined;
    let timerId: number | undefined;
    const prefetchTabs = async () => {
      const connection = (
        navigator as { connection?: { saveData?: boolean; effectiveType?: string } }
      ).connection;
      if (
        connection?.saveData ||
        connection?.effectiveType === '2g' ||
        connection?.effectiveType === 'slow-2g'
      ) {
        return;
      }
      const loaders = [
        () => import('@/pages/RecipesPage'),
        () => import('@/pages/PlannerPage'),
        () => import('@/pages/PantryPage'),
        () => import('@/pages/GroceryPage'),
        () => import('@/pages/NutritionPage'),
      ];
      for (const load of loaders) {
        if (cancelled) return;
        try {
          await load();
        } catch {
          // Prefetch is best-effort; navigation retries the chunk.
        }
      }
    };
    const schedule = () => {
      const idleWindow = window as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (idleWindow.requestIdleCallback) {
        idleId = idleWindow.requestIdleCallback(() => void prefetchTabs(), {
          timeout: 5000,
        });
      } else {
        timerId = window.setTimeout(() => void prefetchTabs(), 2000);
      }
    };
    if (document.readyState === 'complete') {
      schedule();
    } else {
      window.addEventListener('load', schedule, { once: true });
    }
    return () => {
      cancelled = true;
      window.removeEventListener('load', schedule);
      const idleWindow = window as {
        cancelIdleCallback?: (id: number) => void;
      };
      if (idleId !== undefined) idleWindow.cancelIdleCallback?.(idleId);
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, []);

  // Close the admin dropdown on Escape key press
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (mobileMenuOpen) setMobileMenuOpen(false);
        if (adminMenuOpen) setAdminMenuOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen, adminMenuOpen]);

  // Close the admin dropdown when clicking outside it
  useEffect(() => {
    if (!adminMenuOpen) return;
    function handlePointerDown(e: MouseEvent) {
      if (
        adminMenuRef.current &&
        !adminMenuRef.current.contains(e.target as Node)
      ) {
        setAdminMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [adminMenuOpen]);

  async function handleLogout() {
    setMobileMenuOpen(false);
    // Await the logout (it clears the server cookie first) before
    // navigating, so the login page does not see a stale signed-in user
    // and bounce back.
    await logout();
    navigate('/login', { replace: true });
  }

  return (
    <nav className="sticky top-0 z-30 border-b border-line bg-canvas">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Mobile Menu Hamburger Button (Items 3 & 4) */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-menu"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="flex h-11 w-11 items-center justify-center rounded-md border border-line bg-card text-ink transition-colors hover:bg-canvas md:hidden"
          >
            {mobileMenuOpen ? (
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            ) : (
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="18" x2="20" y2="18" />
              </svg>
            )}
          </button>

          {/* Brand Logo */}
          <Link to="/" className="group flex items-center gap-2.5">
            <span
              aria-hidden
              className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 font-serif text-sm font-semibold text-white shadow-soft transition group-hover:bg-brand-700"
            >
              M
            </span>
            <span className="font-serif text-lg font-semibold tracking-tight text-ink sm:text-xl">
              Meal<span className="text-brand-700">Mate</span>
            </span>
          </Link>
        </div>

        {/* Desktop Navigation Links — all pages are public; only adding needs an account */}
        <ul className="hidden items-center gap-0.5 md:flex">
          {links.map((l) => (
            <li key={l.to}>
              <NavLink
                to={l.to}
                data-tour={l.to}
                className={({ isActive }) =>
                  cn(
                    'rounded-full px-3.5 py-2 text-sm font-medium transition-colors min-h-[44px] inline-flex items-center',
                    isActive
                      ? 'bg-brand-50 text-brand-800'
                      : 'text-ink-soft hover:bg-canvas-soft hover:text-ink'
                  )
                }
              >
                {l.label}
              </NavLink>
            </li>
          ))}
          {isAdmin && (
            <li className="relative" ref={adminMenuRef}>
              <button
                type="button"
                onClick={() => setAdminMenuOpen((open) => !open)}
                aria-expanded={adminMenuOpen}
                aria-haspopup="true"
                className={cn(
                  'inline-flex min-h-[44px] items-center gap-1 rounded-full px-3.5 py-2 text-sm font-medium transition-colors',
                  onAdminRoute || adminMenuOpen
                    ? 'bg-brand-50 text-brand-800'
                    : 'text-ink-soft hover:bg-canvas-soft hover:text-ink'
                )}
              >
                Admin
                <svg
                  aria-hidden
                  className={cn(
                    'h-3.5 w-3.5 transition-transform',
                    adminMenuOpen && 'rotate-180'
                  )}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {adminMenuOpen && (
                <ul className="absolute right-0 z-40 mt-2 w-56 rounded-xl border border-line bg-card p-1.5 shadow-soft">
                  {adminLinks.map((l) => (
                    <li key={l.to}>
                      <NavLink
                        to={l.to}
                        className={({ isActive }) =>
                          cn(
                            'flex min-h-[44px] w-full items-center rounded-md px-3.5 py-2 text-sm font-medium transition-colors',
                            isActive
                              ? 'bg-brand-50 font-semibold text-brand-800'
                              : 'text-ink-soft hover:bg-canvas-soft hover:text-ink'
                          )
                        }
                      >
                        {l.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )}
        </ul>

        {/* Desktop Auth Controls */}
        <div className="flex items-center gap-1 sm:gap-2">
          {isAuthed ? (
            <>
              <span className="hidden text-sm text-ink-soft sm:inline">
                Hi, <span className="font-medium text-ink">{user?.name ?? 'there'}</span>
              </span>
              <button
                onClick={handleLogout}
                className="inline-flex min-h-[44px] items-center rounded-full px-3.5 py-2 text-sm font-medium text-ink-soft hover:bg-canvas-soft hover:text-ink"
              >
                Sign out
              </button>
            </>
          ) : (
            <>
              <Link
                to="/login"
                className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-full px-2 py-2 text-sm font-medium text-ink-soft hover:bg-canvas-soft hover:text-ink sm:px-3.5"
              >
                Sign in
              </Link>
              <Link
                to="/register"
                className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-full bg-ink px-3 py-2 text-sm font-semibold text-canvas shadow-soft transition hover:bg-brand-700 sm:px-4"
              >
                Get started
              </Link>
            </>
          )}
        </div>
      </div>

      {/* Accessible Mobile Menu Drawer (Items 3 & 4) */}
      {mobileMenuOpen && (
        <div
          id="mobile-nav-menu"
          className="border-b border-line bg-card px-4 py-4 md:hidden animate-fadeIn"
        >
          {isAuthed ? (
            <div className="space-y-3">
              <div className="border-b border-line pb-2 text-xs text-ink-mute">
                Signed in as <span className="font-medium text-ink">{user?.name ?? user?.email}</span>
              </div>
              <ul className="flex flex-col gap-1">
                {links.map((l) => (
                  <li key={l.to}>
                    <NavLink
                      to={l.to}
                      onClick={() => setMobileMenuOpen(false)}
                      className={({ isActive }) =>
                        cn(
                          'flex min-h-[44px] w-full items-center rounded-md px-3.5 py-2 text-sm font-medium transition-colors',
                          isActive
                            ? 'bg-brand-50 text-brand-800 font-semibold'
                            : 'text-ink-soft hover:bg-canvas-soft hover:text-ink'
                        )
                      }
                    >
                      {l.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
              {isAdmin && (
                <div className="border-t border-line pt-3">
                  <p className="px-3.5 pb-1 text-xs font-semibold uppercase tracking-wide text-ink-mute">
                    Admin
                  </p>
                  <ul className="flex flex-col gap-1">
                    {adminLinks.map((l) => (
                      <li key={l.to}>
                        <NavLink
                          to={l.to}
                          onClick={() => setMobileMenuOpen(false)}
                          className={({ isActive }) =>
                            cn(
                              'flex min-h-[44px] w-full items-center rounded-md px-3.5 py-2 text-sm font-medium transition-colors',
                              isActive
                                ? 'bg-brand-50 text-brand-800 font-semibold'
                                : 'text-ink-soft hover:bg-canvas-soft hover:text-ink'
                            )
                          }
                        >
                          {l.label}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="border-t border-line pt-2">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex min-h-[44px] w-full items-center rounded-md px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-50 transition-colors"
                >
                  Sign out
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 pt-1">
              <ul className="flex flex-col gap-1">
                {links.map((l) => (
                  <li key={l.to}>
                    <NavLink
                      to={l.to}
                      onClick={() => setMobileMenuOpen(false)}
                      className={({ isActive }) =>
                        cn(
                          'flex min-h-[44px] w-full items-center rounded-md px-3.5 py-2 text-sm font-medium transition-colors',
                          isActive
                            ? 'bg-brand-50 text-brand-800 font-semibold'
                            : 'text-ink-soft hover:bg-canvas-soft hover:text-ink'
                        )
                      }
                    >
                      {l.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
              <Link
                to="/login"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] w-full items-center justify-center rounded-md border border-line bg-canvas px-4 py-2.5 text-sm font-medium text-ink hover:bg-canvas-soft"
              >
                Sign in
              </Link>
              <Link
                to="/register"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] w-full items-center justify-center rounded-md bg-ink px-4 py-2.5 text-sm font-semibold text-canvas hover:bg-brand-700"
              >
                Create account
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Mobile workflow bar: the core path stays one tap away instead of
          hiding behind the hamburger menu. */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        <ul className="mx-auto grid max-w-xl grid-cols-5">
          {links.map((l) => (
            <li key={l.to}>
              <NavLink
                to={l.to}
                data-tour={l.to}
                className={({ isActive }) =>
                  cn(
                    'flex min-h-[60px] flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-medium transition-colors',
                    isActive ? 'text-brand-800' : 'text-ink-mute hover:text-ink'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span
                      className={cn(
                        'flex h-7 w-10 items-center justify-center rounded-full transition-colors',
                        isActive && 'bg-brand-50'
                      )}
                    >
                      <svg
                        aria-hidden
                        className="h-5 w-5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        {mobileIcons[l.to]}
                      </svg>
                    </span>
                    <span>{l.label}</span>
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
