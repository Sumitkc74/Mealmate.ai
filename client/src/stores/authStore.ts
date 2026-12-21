import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ScheduledDeletion, User } from '@/types';

/**
 * Auth state. The JWT lives in an httpOnly cookie set by the server — it is
 * never stored here (localStorage is readable by any script, so a stored
 * token is one XSS away from full account takeover). The client only keeps
 * the user profile; "signed in" means a user is present, and the server
 * re-validates the cookie on every request.
 */
interface AuthState {
  user: User | null;
  /**
   * The caller's scheduled self-deletion, if one exists — from GET
   * /auth/me. The recovery banner reads this. Null when nothing is
   * scheduled (or signed out). Persisted with the user so a reload
   * keeps the banner until /me re-validates.
   */
  scheduledDeletion: ScheduledDeletion | null;
  /**
   * Timestamp (ms) of the last successful login/register. The api 401
   * interceptor uses it to avoid destroying a just-established session on
   * a transient 401 from the immediate post-auth /me validation (cookie /
   * proxy timing, cold Render): the server just proved the session valid
   * by setting the cookie and returning the user, so a 401 in the first
   * seconds after auth cannot mean the session is dead. Not persisted —
   * the grace only applies within the page session that just authed.
   */
  authedAt: number | null;
  setAuth: (payload: { user: User }) => void;
  setUser: (user: User | null) => void;
  setScheduledDeletion: (scheduledDeletion: ScheduledDeletion | null) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      scheduledDeletion: null,
      authedAt: null,
      setAuth: ({ user }) => set({ user, authedAt: Date.now() }),
      setUser: (user) => set({ user }),
      setScheduledDeletion: (scheduledDeletion) => set({ scheduledDeletion }),
      logout: () => set({ user: null, scheduledDeletion: null, authedAt: null }),
    }),
    {
      name: 'mealmate.auth',
      partialize: (state) => ({ user: state.user, scheduledDeletion: state.scheduledDeletion }),
    }
  )
);

export const selectIsAuthenticated = (state: AuthState): boolean => Boolean(state.user);
