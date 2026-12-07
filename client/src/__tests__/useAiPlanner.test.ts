import { describe, expect, it } from 'vitest';
import { clientChatContext } from '@/hooks/useAiPlanner';

describe('clientChatContext', () => {
  it('sends the Intl timezone and the local Monday as weekStartDate', () => {
    // Sunday 2026-12-06 (local): its week started Monday 2026-11-30,
    // even though UTC may already be on the next Monday.
    const ctx = clientChatContext(new Date(2026, 11, 6, 15, 0, 0));
    expect(ctx.weekStartDate).toBe('2026-11-30');
    expect(ctx.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('Monday maps to itself', () => {
    const ctx = clientChatContext(new Date(2026, 10, 30, 9, 0, 0));
    expect(ctx.weekStartDate).toBe('2026-11-30');
  });
});
