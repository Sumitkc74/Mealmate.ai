import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** One checked link or image, as the admin link-health page shows it. */
export interface LinkCheckItem {
  kind: 'recipe-image' | 'site-page' | 'external-link';
  label: string;
  url: string;
  /** HTTP status, or 'error' when the request threw / timed out. */
  status: number | 'error';
  ok: boolean;
  /** True when the run healed this item (Pollinations URL → bare form). */
  fixed?: boolean;
}

/** The latest stored link-check report. */
export interface LinkCheckReport {
  /** ISO date string, null when the check has never run. */
  lastCheckedAt: string | null;
  items: LinkCheckItem[];
}

export const LINK_HEALTH_QUERY_KEY = ['admin', 'link-health'];

/** The latest link-check report (admin only). */
export function useLinkHealth() {
  return useQuery({
    queryKey: LINK_HEALTH_QUERY_KEY,
    queryFn: async (): Promise<LinkCheckReport> => {
      const { data } = await api.get<{ report: LinkCheckReport }>(
        '/admin/link-check'
      );
      return data.report;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Trigger a fresh check run (admin only). The run takes ~30-60s on the
 * server and does not block the request, so the page refetches once
 * after a delay to pick up the fresh report. Deliberately no
 * onSuccess invalidation: an immediate refetch would only return the
 * stale report (the run has not finished yet).
 */
export function useRunLinkCheck() {
  return useMutation({
    mutationFn: async () => {
      const { data } = await api.post<{ started: boolean; report: LinkCheckReport }>(
        '/admin/link-check/run'
      );
      return data;
    },
  });
}
