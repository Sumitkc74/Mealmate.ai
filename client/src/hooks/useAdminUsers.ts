import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Role } from '@/types';

/** One user, as the admin list shows it. */
export interface AdminUserItem {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** ISO date string. */
  createdAt: string;
  /** ISO date string, null when the user has never signed in. */
  lastSignInAt: string | null;
  /** True while the login lockout is still in force. */
  locked: boolean;
  failedLoginAttempts: number;
}

/** One user with ownership counts and any scheduled deletion. */
export interface AdminUserDetail extends AdminUserItem {
  recipeCount: number;
  mealPlanCount: number;
  groceryListCount: number;
  /** Null when no deletion is scheduled for this account. */
  scheduledDeletion: { deleteAt: string; heldForReview: boolean } | null;
}

export const ADMIN_USERS_QUERY_KEY = ['admin', 'users'];

/** All users, newest first (admin only). `search` matches email or name. */
export function useAdminUsers(search?: string) {
  const q = search?.trim();
  return useQuery({
    queryKey: [...ADMIN_USERS_QUERY_KEY, q ?? ''],
    queryFn: async (): Promise<AdminUserItem[]> => {
      const { data } = await api.get<{ users: AdminUserItem[] }>(
        q ? `/admin/users?search=${encodeURIComponent(q)}` : '/admin/users'
      );
      return data.users;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** One user with ownership counts (admin only). Fetched lazily, when a
 * row is expanded — the list itself does not need the counts. */
export function useAdminUser(id: string | null) {
  return useQuery({
    queryKey: [...ADMIN_USERS_QUERY_KEY, 'detail', id ?? ''],
    queryFn: async (): Promise<AdminUserDetail> => {
      const { data } = await api.get<{ user: AdminUserDetail }>(
        `/admin/users/${id}`
      );
      return data.user;
    },
    enabled: !!id,
    retry: false,
    staleTime: 60_000,
  });
}

function useInvalidateAdminUsers() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ADMIN_USERS_QUERY_KEY });
  };
}

/** Delete a user (admin only). Refetches the list: the row disappears. */
export function useDeleteAdminUser() {
  const invalidate = useInvalidateAdminUsers();
  return useMutation({
    mutationFn: async (userId: string) => {
      const { data } = await api.delete<{ message: string }>(
        `/admin/users/${userId}`
      );
      return data;
    },
    onSuccess: invalidate,
  });
}

/** Change a user's role (admin only). The user is signed out by the
 * change — their sessions are invalidated server-side. */
export function useChangeAdminUserRole() {
  const invalidate = useInvalidateAdminUsers();
  return useMutation({
    mutationFn: async (input: { userId: string; role: Role }) => {
      const { data } = await api.patch<{ user: AdminUserItem }>(
        `/admin/users/${input.userId}/role`,
        { role: input.role }
      );
      return data.user;
    },
    onSuccess: invalidate,
  });
}

/** Send a user a password-reset email (admin only). */
export function useSendAdminPasswordReset() {
  return useMutation({
    mutationFn: async (userId: string) => {
      const { data } = await api.post<{ message: string }>(
        `/admin/users/${userId}/send-password-reset`
      );
      return data;
    },
  });
}

/** Force sign-out: invalidates every session the user holds. */
export function useSignOutAdminUser() {
  const invalidate = useInvalidateAdminUsers();
  return useMutation({
    mutationFn: async (userId: string) => {
      const { data } = await api.post<{
        message: string;
        user: AdminUserItem;
      }>(`/admin/users/${userId}/sign-out`);
      return data;
    },
    onSuccess: invalidate,
  });
}

/** Clear a login lockout early (admin only). */
export function useUnlockAdminUser() {
  const invalidate = useInvalidateAdminUsers();
  return useMutation({
    mutationFn: async (userId: string) => {
      const { data } = await api.post<{
        message: string;
        user: AdminUserItem;
      }>(`/admin/users/${userId}/unlock`);
      return data;
    },
    onSuccess: invalidate,
  });
}
