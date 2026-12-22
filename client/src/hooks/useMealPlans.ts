import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { MealPlan, MealPlanDay, GroceryList } from '@/types';
import {
  normalizeMealPlan,
  normalizeMealPlans,
  planDaysPayload,
} from '@/lib/mealPlanSlots';
import { useAuthStore } from '@/stores/authStore';
import { mealPlanQueryKey, mealPlansQueryKey } from '@/lib/accountScope';

export function useMealPlans(enabled = true) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: mealPlansQueryKey(userId),
    enabled,
    queryFn: async (): Promise<MealPlan[]> => {
      // The API pages at 20 by default; fetch every page so older weeks
      // are not silently missing from planner/nutrition.
      const { data } = await api.get<{
        items: MealPlan[];
        totalPages?: number;
      }>('/mealplans');
      const items = [...(data.items ?? [])];
      for (let page = 2; page <= (data.totalPages ?? 1); page += 1) {
        const next = await api.get<{ items: MealPlan[] }>(
          `/mealplans?page=${page}`
        );
        items.push(...(next.data.items ?? []));
      }
      return normalizeMealPlans(items);
    },
  });
}

export function useMealPlan(id: string | undefined) {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: mealPlanQueryKey(userId, id),
    enabled: Boolean(id),
    queryFn: async (): Promise<MealPlan> => {
      const { data } = await api.get<{ plan: MealPlan }>(`/mealplans/${id}`);
      return normalizeMealPlan(data.plan);
    },
  });
}

export function useCreateMealPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { weekStartDate: string; name?: string }): Promise<MealPlan> => {
      const { data } = await api.post<{ plan: MealPlan }>('/mealplans', input);
      return normalizeMealPlan(data.plan);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mealplans'] }),
  });
}

export interface UpdatePlanDaysInput {
  planId: string;
  /** The full updated week (all boxes, as recipe arrays). */
  days: MealPlanDay[];
  /** Plan version for the optimistic-concurrency check, when known. */
  version?: number;
}

/**
 * Save the full updated week through the plan update endpoint. Add and
 * remove both send the whole days array (recipe-id arrays per box), so
 * the client never depends on single-slot assign semantics.
 */
export function useUpdatePlanDays() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId, days, version }: UpdatePlanDaysInput): Promise<MealPlan> => {
      const { data } = await api.patch<{ plan: MealPlan }>(
        `/mealplans/${planId}`,
        { days: planDaysPayload(days) },
        typeof version === 'number'
          ? { headers: { 'If-Match': String(version) } }
          : undefined
      );
      return normalizeMealPlan(data.plan);
    },
    onSuccess: (plan) => {
      const userId = useAuthStore.getState().user?.id;
      qc.setQueryData(mealPlanQueryKey(userId, plan.id), plan);
      qc.invalidateQueries({ queryKey: ['mealplans'] });
      qc.invalidateQueries({ queryKey: mealPlanQueryKey(userId, plan.id) });
      qc.invalidateQueries({ queryKey: ['nutrition', plan.id] });
    },
  });
}

export function useDeleteMealPlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/mealplans/${id}`);
      return id;
    },
    onSuccess: (_data, id) => {
      qc.removeQueries({
        queryKey: mealPlanQueryKey(useAuthStore.getState().user?.id, id),
      });
      void qc.invalidateQueries({ queryKey: ['mealplans'] });
    },
  });
}

export function useGenerateGrocery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      mealPlanId?: string;
      mealPlanIds?: string[];
      dates?: string[];
      usePantry?: boolean;
    }): Promise<GroceryList> => {
      const { data } = await api.post<{ list: GroceryList }>('/grocery/generate', input);
      return data.list;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['grocery'] }),
  });
}
