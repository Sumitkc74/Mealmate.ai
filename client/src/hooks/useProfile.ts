import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { MeResponse, PantryItem, User, CookingHistoryEntry } from '@/types';

interface UpdateProfileInput {
  name?: string;
  pantry?: PantryItem[];
  cookingHistory?: CookingHistoryEntry[];
  dietaryPreferences?: string[];
  allergies?: string[];
  dismissedHints?: string[];
}

export function useUpdateProfile() {
  const setUser = useAuthStore((s) => s.setUser);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateProfileInput): Promise<User> => {
      const { data } = await api.patch<{ user: User }>('/auth/me', input);
      return data.user;
    },
    onSuccess: (user) => {
      setUser(user);
      // Keep the ['me'] cache shape ({ user, scheduledDeletion }): a
      // bare user here would drop the scheduled deletion the banner
      // reads until the next refetch.
      const prev = qc.getQueryData<MeResponse>(['me']);
      qc.setQueryData<MeResponse>(['me'], {
        user,
        scheduledDeletion: prev?.scheduledDeletion ?? null,
      });
    },
  });
}
