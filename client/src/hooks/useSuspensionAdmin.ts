import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** One suspended account, as the admin list shows it. */
export interface SuspendedUser {
  id: string;
  email: string;
  name: string;
  /** ISO date string. */
  suspendedUntil: string;
  /** Live abuse-flag count (after any forgiveness — see the server). */
  flagCount: number;
}

/** One blocked unregistered contact, as the admin list shows it. */
export interface BlockedContact {
  contactEmail: string;
  /** Live abuse-flag count (after any forgiveness — see the server). */
  flagCount: number;
}

export const SUSPENDED_USERS_QUERY_KEY = ['admin', 'suspended-users'];
export const BLOCKED_CONTACTS_QUERY_KEY = ['admin', 'blocked-contacts'];

/** Accounts currently suspended (admin only). */
export function useSuspendedUsers() {
  return useQuery({
    queryKey: SUSPENDED_USERS_QUERY_KEY,
    queryFn: async (): Promise<SuspendedUser[]> => {
      const { data } = await api.get<{ suspendedUsers: SuspendedUser[] }>(
        '/admin/suspended-users'
      );
      return data.suspendedUsers;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Lift a suspension (admin only). Refetches both lists: the account leaves
 * the suspended list, and it was never in the blocked list. */
export function useLiftSuspension() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (email: string) => {
      const { data } = await api.post<{ user: { email: string; suspended: boolean } }>(
        '/admin/lift-suspension',
        { email }
      );
      return data.user;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SUSPENDED_USERS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: BLOCKED_CONTACTS_QUERY_KEY });
    },
  });
}

/** Unregistered contact emails blocked from new deletion requests (admin only). */
export function useBlockedContacts() {
  return useQuery({
    queryKey: BLOCKED_CONTACTS_QUERY_KEY,
    queryFn: async (): Promise<BlockedContact[]> => {
      const { data } = await api.get<{ blockedContacts: BlockedContact[] }>(
        '/admin/blocked-contacts'
      );
      return data.blockedContacts;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Unblock a contact (admin only). Refetches the blocked list. */
export function useUnblockContact() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (email: string) => {
      const { data } = await api.post<{
        contact: { contactEmail: string; blocked: boolean; flagCount: number };
      }>('/admin/unblock-contact', { email });
      return data.contact;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BLOCKED_CONTACTS_QUERY_KEY });
    },
  });
}
