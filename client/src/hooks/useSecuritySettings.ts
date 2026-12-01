import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** The sign-in lockout policy values. */
export interface SecuritySettings {
  maxFailedLogins: number;
  lockDurationMinutes: number;
}

export const SECURITY_SETTINGS_QUERY_KEY = ['admin', 'security-settings'];

/** Read the sign-in lockout policy values (admin only). */
export function useSecuritySettings() {
  return useQuery({
    queryKey: SECURITY_SETTINGS_QUERY_KEY,
    queryFn: async (): Promise<SecuritySettings> => {
      const { data } = await api.get<{ settings: SecuritySettings }>(
        '/admin/security-settings'
      );
      return data.settings;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Save (partial) sign-in lockout policy values (admin only). */
export function useUpdateSecuritySettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      input: Partial<SecuritySettings>
    ): Promise<SecuritySettings> => {
      const { data } = await api.patch<{ settings: SecuritySettings }>(
        '/admin/security-settings',
        input
      );
      return data.settings;
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(SECURITY_SETTINGS_QUERY_KEY, settings);
    },
  });
}
