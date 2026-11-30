import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** The deletion-flow policy value, in days. */
export interface DeletionSettings {
  graceDays: number;
}

export const DELETION_SETTINGS_QUERY_KEY = ['admin', 'deletion-settings'];

/** Read the deletion-flow policy values (admin only). */
export function useDeletionSettings() {
  return useQuery({
    queryKey: DELETION_SETTINGS_QUERY_KEY,
    queryFn: async (): Promise<DeletionSettings> => {
      const { data } = await api.get<{ settings: DeletionSettings }>(
        '/admin/deletion-settings'
      );
      return data.settings;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Save (partial) deletion-flow policy values (admin only). */
export function useUpdateDeletionSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: Partial<DeletionSettings>
    ): Promise<DeletionSettings> => {
      const { data } = await api.patch<{ settings: DeletionSettings }>(
        '/admin/deletion-settings',
        input
      );
      return data.settings;
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(DELETION_SETTINGS_QUERY_KEY, settings);
    },
  });
}
