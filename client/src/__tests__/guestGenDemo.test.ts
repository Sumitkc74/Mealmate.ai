import { describe, it, expect, vi } from 'vitest';
import {
  fetchGuestGenDemoStatus,
  runGuestGenDemo,
} from '@/lib/guestGenDemo';

function fetchReturning(body: unknown, ok = true) {
  return vi.fn(async () => ({
    ok,
    json: async () => body,
  })) as unknown as typeof fetch;
}

describe('guest generative demo (client, server-gated)', () => {
  it('reads as disabled while the server flag is off', async () => {
    const status = await fetchGuestGenDemoStatus(
      fetchReturning({
        demo: { enabled: false, prompts: [], remainingToday: 0, message: 'off' },
      })
    );
    expect(status).toEqual({ enabled: false, prompts: [], remainingToday: 0 });
  });

  it('reads as disabled on any failure (local demo stays the experience)', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    expect((await fetchGuestGenDemoStatus(fetchFn)).enabled).toBe(false);
    expect(
      (await fetchGuestGenDemoStatus(fetchReturning({}, false))).enabled
    ).toBe(false);
  });

  it('exposes fixed prompts only when the server enables them', async () => {
    const status = await fetchGuestGenDemoStatus(
      fetchReturning({
        demo: {
          enabled: true,
          prompts: [{ id: 'pantry-dinner', label: 'Turn my pantry items into a dinner idea' }],
          remainingToday: 3,
        },
      })
    );
    expect(status.enabled).toBe(true);
    expect(status.prompts).toHaveLength(1);
    expect(status.remainingToday).toBe(3);
  });

  it('returns the labelled answer and remaining count', async () => {
    const result = await runGuestGenDemo(
      { promptId: 'pantry-dinner', pantry: ['rice'], allergies: [], dietaryPreferences: [] },
      fetchReturning({
        demo: {
          ok: true,
          answer: 'Rice bowl.',
          label: 'Demo · live Gemini answer, limited daily',
          remainingToday: 2,
        },
      })
    );
    expect(result).toMatchObject({ ok: true, answer: 'Rice bowl.', remainingToday: 2 });
  });

  it('shows the server plain-English message when capped', async () => {
    const result = await runGuestGenDemo(
      { promptId: 'pantry-dinner', pantry: [], allergies: [], dietaryPreferences: [] },
      fetchReturning({
        demo: { ok: false, message: 'You have used today’s AI demo answers.' },
      })
    );
    expect(result).toEqual({
      ok: false,
      message: 'You have used today’s AI demo answers.',
    });
  });

  it('falls back plainly on network failure', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    const result = await runGuestGenDemo(
      { promptId: 'pantry-dinner', pantry: [], allergies: [], dietaryPreferences: [] },
      fetchFn
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/free demo questions/);
  });
});
