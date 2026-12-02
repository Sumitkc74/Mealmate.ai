import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** One deletion request, as the admin list shows it. */
export interface DeletionRequestItem {
  id: string;
  /** Null when the account is already gone. */
  accountEmail: string | null;
  accountDeleted: boolean;
  status: string;
  /** ISO date string. */
  createdAt: string;
  updatedAt: string;
  /** ISO date string, set once the request is scheduled. */
  deleteAt: string | null;
  /**
   * The recipe choice made when the account was deleted: true removes the
   * account's recipes with it, false leaves them as community recipes.
   */
  deleteRecipes: boolean;
  /**
   * True while the restore hold is in force: the sweep skips the
   * request until an admin releases it.
   */
  heldForReview: boolean;
  claimed: boolean;
}

/** The four request statuses, plus "all" for the unfiltered list. */
export const DELETION_REQUEST_STATUSES = [
  'scheduled',
  'deleting',
  'cancelled',
  'completed',
] as const;

export const DELETION_REQUESTS_QUERY_KEY = ['admin', 'deletion-requests'];

/** All deletion requests, newest first (admin only). */
export function useDeletionRequests(status?: string) {
  return useQuery({
    queryKey: [...DELETION_REQUESTS_QUERY_KEY, status ?? 'all'],
    queryFn: async (): Promise<DeletionRequestItem[]> => {
      const { data } = await api.get<{ requests: DeletionRequestItem[] }>(
        status
          ? `/admin/deletion-requests?status=${status}`
          : '/admin/deletion-requests'
      );
      return data.requests;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Cancel a scheduled deletion (admin only). Refetches the list: the
 * request moves to the completed group, and the notice confirms it. */
export function useCancelDeletion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (requestId: string) => {
      const { data } = await api.post<{
        request: { id: string; status: string };
      }>('/admin/cancel-deletion', { requestId });
      return data.request;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: DELETION_REQUESTS_QUERY_KEY,
      });
    },
  });
}

/** Release a held deletion (admin only): clear the restore hold so the
 * sweep can process the request on its normal schedule. Refetches the
 * list, like the cancel above. */
export function useReleaseDeletion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (requestId: string) => {
      const { data } = await api.post<{
        request: { id: string; status: string; heldForReview: boolean };
      }>(`/admin/deletion-requests/${requestId}/release`);
      return data.request;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: DELETION_REQUESTS_QUERY_KEY,
      });
    },
  });
}
