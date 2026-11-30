import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** One deletion request, as the admin list shows it. */
export interface DeletionRequestItem {
  id: string;
  /** Null when the account is already gone. */
  accountEmail: string | null;
  accountDeleted: boolean;
  contactEmail: string;
  claimedName: string;
  status: string;
  /** ISO date string. */
  createdAt: string;
  updatedAt: string;
  /** ISO date string, set once the request is scheduled. */
  deleteAt: string | null;
  /** Live abuse-flag count for the contact (see the server). */
  flagCount: number;
  /**
   * The signed-in account that submitted the request, when the form was
   * submitted with a session — and its email. Both null for signed-out
   * submissions.
   */
  requesterId: string | null;
  requesterEmail: string | null;
}

/** The eight request statuses, plus "all" for the unfiltered list. */
export const DELETION_REQUEST_STATUSES = [
  'pending-confirmation',
  'pending-approval',
  'scheduled',
  'deleting',
  'cancelled',
  'rejected',
  'flagged',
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

/** Re-send the review email for a request awaiting review (admin only).
 * Refetches the list: the request stays pending-approval, and the notice
 * confirms the new link went out. */
export function useResendReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (requestId: string) => {
      const { data } = await api.post<{
        request: { id: string; status: string };
      }>('/admin/resend-review', { requestId });
      return data.request;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: DELETION_REQUESTS_QUERY_KEY,
      });
    },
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
