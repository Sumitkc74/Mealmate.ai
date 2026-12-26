import {
  aiHealthHistorySummary,
  evaluateAiAlerts,
  getAiMonitoring,
  parsePrometheusText,
  recordAiHealth,
  resetAiHealthHistory,
  summarizeAiMetrics,
} from '../services/aiMonitoring';

const METRICS_TEXT = [
  '# HELP ai_requests_total Total AI service requests',
  '# TYPE ai_requests_total counter',
  'ai_requests_total{endpoint="/chat",status="200"} 40',
  'ai_requests_total{endpoint="/chat",status="500"} 2',
  'ai_requests_total{endpoint="/recommend",status="200"} 58',
  'ai_request_duration_seconds_sum{endpoint="/chat"} 84',
  'ai_request_duration_seconds_count{endpoint="/chat"} 42',
  'ai_request_duration_seconds_sum{endpoint="/recommend"} 5.8',
  'ai_request_duration_seconds_count{endpoint="/recommend"} 58',
  'llm_calls_total{provider="gemini",operation="chat",outcome="ok"} 35',
  'llm_calls_total{provider="gemini",operation="chat",outcome="quota_exceeded"} 3',
  'llm_calls_total{provider="gemini",operation="text",outcome="api_error"} 2',
  'unrelated_metric{label="x"} 9',
].join('\n');

describe('AI monitoring', () => {
  beforeEach(() => resetAiHealthHistory());

  it('parses Prometheus samples and ignores comments', () => {
    const samples = parsePrometheusText(METRICS_TEXT);
    expect(samples).toHaveLength(11);
    expect(samples[0]).toEqual({
      name: 'ai_requests_total',
      labels: { endpoint: '/chat', status: '200' },
      value: 40,
    });
  });

  it('summarizes failures, slowest endpoints and LLM outcomes', () => {
    const summary = summarizeAiMetrics(METRICS_TEXT);
    expect(summary.totalRequests).toBe(100);
    expect(summary.failedRequests).toBe(2);
    expect(summary.slowestEndpoints[0]).toEqual({
      endpoint: '/chat',
      requests: 42,
      failures: 2,
      meanSeconds: 2,
    });
    expect(summary.llmCalls).toEqual({
      total: 40,
      ok: 35,
      failed: 5,
      byOutcome: { ok: 35, quota_exceeded: 3, api_error: 2 },
    });
  });

  it('tracks availability, latency and consecutive failures in history', () => {
    recordAiHealth(true, 100, new Date('2026-12-24T00:00:00Z'));
    recordAiHealth(true, 300, new Date('2026-12-24T00:01:00Z'));
    recordAiHealth(false, null, new Date('2026-12-24T00:02:00Z'));
    recordAiHealth(false, null, new Date('2026-12-24T00:03:00Z'));
    const history = aiHealthHistorySummary();
    expect(history.samples).toBe(4);
    expect(history.availabilityPercent).toBe(50);
    expect(history.consecutiveFailures).toBe(2);
    expect(history.lastFailureAt).toBe('2026-12-24T00:03:00.000Z');
    expect(history.meanProbeLatencyMs).toBe(200);
    expect(history.p95ProbeLatencyMs).toBe(300);
    expect(history.recent).toHaveLength(4);
  });

  it('probes health, metrics and capabilities together', async () => {
    const ai = await getAiMonitoring({
      health: async () => true,
      metricsText: async () => METRICS_TEXT,
      capabilities: async () => ({ available: true, provider: 'gemini', model: 'test-model' }),
    });
    expect(ai.reachable).toBe(true);
    expect(ai.probeLatencyMs).not.toBeNull();
    expect(ai.llm.provider).toBe('gemini');
    expect(ai.totalRequests).toBe(100);
    expect(ai.failureRate).toBe(2);
    expect(ai.history.samples).toBe(1);
    expect(ai.history.availabilityPercent).toBe(100);
  });

  it('reports unreachable instead of throwing when the AI service is down', async () => {
    const ai = await getAiMonitoring({
      health: async () => {
        throw new Error('connect ECONNREFUSED');
      },
      metricsText: async () => null,
      capabilities: async () => ({ available: null, provider: null, model: null }),
    });
    expect(ai.reachable).toBe(false);
    expect(ai.probeLatencyMs).toBeNull();
    expect(ai.totalRequests).toBeNull();
    expect(ai.slowestEndpoints).toEqual([]);
    expect(ai.history.consecutiveFailures).toBe(1);
    expect(ai.alerts).toEqual([
      expect.objectContaining({ id: 'ai_down', severity: 'warning' }),
    ]);
  });

  it('evaluates alert states with plain messages', () => {
    const healthy = {
      reachable: true,
      consecutiveFailures: 0,
      totalRequests: 100,
      failureRate: 2,
      llmCalls: { total: 40, ok: 35, failed: 5, byOutcome: { ok: 35, quota_exceeded: 3 } },
      llmAvailable: true,
    };
    expect(evaluateAiAlerts(healthy)).toEqual([]);
    // Small samples do not trip the error-rate alert (1 of 2 = 50%).
    expect(
      evaluateAiAlerts({ ...healthy, totalRequests: 2, failureRate: 50 })
    ).toEqual([]);
    const alerts = evaluateAiAlerts({
      reachable: false,
      consecutiveFailures: 3,
      totalRequests: 100,
      failureRate: 25,
      llmCalls: { total: 40, ok: 20, failed: 20, byOutcome: { quota_exceeded: 9 } },
      llmAvailable: false,
    });
    expect(alerts.map((a) => [a.id, a.severity])).toEqual([
      ['ai_down', 'critical'],
      ['ai_error_rate_high', 'warning'],
      ['llm_quota_failures', 'warning'],
      ['llm_unavailable', 'warning'],
    ]);
    expect(alerts[0]?.message).toContain('last 3 health checks failed');
    // Unknown LLM availability (probe got no answer) is not an alert.
    expect(evaluateAiAlerts({ ...healthy, llmAvailable: null })).toEqual([]);
  });
});
