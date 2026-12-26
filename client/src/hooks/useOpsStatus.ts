import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** 'ok' ran clean; 'partial' ran but left work undone or errored on some items; 'failed' the run itself failed. */
export type OpsOutcome = 'ok' | 'partial' | 'failed';

export interface RagSyncLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
  synced: number;
  skipped: number;
  failed: number;
}

export interface ImageRepairLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
  legacyChecked: number;
  repaired: number;
  skipped: number;
  normalizeChecked: number;
  normalized: number;
  stillBroken: number;
}

export interface DeletionSweepLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
  due: number;
  claimed: number;
  deleted: number;
  failed: number;
}

export interface OpsStatus {
  ragSync: { lastRun: RagSyncLastRun | null };
  imageRepair: { lastRun: ImageRepairLastRun | null };
  deletionSweep: { lastRun: DeletionSweepLastRun | null };
  linkCheck: {
    lastRun: { ranAt: string; outcome: OpsOutcome } | null;
    href: '/admin/link-health';
  };
  reverify: {
    lastRun: { ranAt: string; outcome: OpsOutcome } | null;
    href: '/admin/recipe-review';
  };
}

export const OPS_STATUS_QUERY_KEY = ['admin', 'ops-status'];

/** Background-jobs operations status: the last recorded run of every job (admin only). */
export function useOpsStatus() {
  return useQuery({
    queryKey: OPS_STATUS_QUERY_KEY,
    queryFn: async (): Promise<OpsStatus> => {
      const { data } = await api.get<{ status: OpsStatus }>('/admin/ops-status');
      return data.status;
    },
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Run the RAG sync now (admin only). Awaits the run and returns the
 * summary it just recorded. Refetches the status when the call
 * settles — including on a client timeout, so a slow cold-service run
 * still lands on the recorded run once it finishes.
 */
export function useRunRagSync() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { data } = await api.post<{ summary: RagSyncLastRun }>(
        '/admin/ops/run-rag-sync'
      );
      return data.summary;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: OPS_STATUS_QUERY_KEY,
      });
    },
  });
}

/**
 * Run the deletion sweep now (admin only). The sweep's atomic claim
 * means a manual run cannot double-process a request the interval run
 * already claimed. Refetches the status when the call settles.
 */
export function useRunDeletionSweep() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { data } = await api.post<{ summary: DeletionSweepLastRun }>(
        '/admin/ops/run-deletion-sweep'
      );
      return data.summary;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: OPS_STATUS_QUERY_KEY,
      });
    },
  });
}

export interface AiMonitoringSummary {
  reachable: boolean;
  checkedAt: string;
  probeLatencyMs: number | null;
  llm: { available: boolean | null; provider: string | null; model: string | null };
  totalRequests: number | null;
  failedRequests: number | null;
  failureRate: number | null;
  slowestEndpoints: Array<{
    endpoint: string;
    requests: number;
    failures: number;
    meanSeconds: number | null;
  }>;
  llmCalls: {
    total: number;
    ok: number;
    failed: number;
    byOutcome: Record<string, number>;
  } | null;
  /** Alert states from the server; absent on older payloads. */
  alerts?: Array<{
    id: string;
    severity: 'warning' | 'critical';
    message: string;
  }>;
  history: {
    samples: number;
    availabilityPercent: number | null;
    lastFailureAt: string | null;
    consecutiveFailures: number;
    meanProbeLatencyMs: number | null;
    p95ProbeLatencyMs: number | null;
    recent: Array<{ at: string; ok: boolean; latencyMs: number | null }>;
  };
}

export interface MetricsSummary {
  available: boolean;
  totalRequests: number;
  byStatusClass: Record<string, number>;
  slowestRoutes: Array<{
    method: string;
    route: string;
    count: number;
    meanSeconds: number;
  }>;
  uptimeSeconds: number;
  /** AI-service availability/latency/failures (admin metrics summary). */
  ai?: AiMonitoringSummary;
}

/** Request/latency summary from the server Prometheus registry (admin only). */
export function useMetricsSummary() {
  return useQuery({
    queryKey: ['admin', 'metrics-summary'],
    queryFn: async (): Promise<MetricsSummary> => {
      const { data } = await api.get<{
        metrics: MetricsSummary;
        ai?: AiMonitoringSummary;
      }>('/admin/metrics-summary');
      return { ...data.metrics, ai: data.ai };
    },
    retry: false,
    staleTime: 60_000,
  });
}
