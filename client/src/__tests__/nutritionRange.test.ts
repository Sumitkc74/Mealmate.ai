import { describe, it, expect } from 'vitest';
import { nutritionRangeStartIso } from '@/lib/nutritionRange';

// 2026-12-21 is a Monday, so 2026-12-23 is a Wednesday and
// 2026-12-27 is a Sunday.
describe('nutritionRangeStartIso', () => {
  it('next7 starts today (rolling, like the planner)', () => {
    expect(nutritionRangeStartIso('next7', '2026-12-23')).toBe('2026-12-23');
  });

  it('thisWeek starts on Monday of the current week', () => {
    expect(nutritionRangeStartIso('thisWeek', '2026-12-23')).toBe('2026-12-21');
    expect(nutritionRangeStartIso('thisWeek', '2026-12-21')).toBe('2026-12-21');
    // Sunday belongs to the week that started the previous Monday.
    expect(nutritionRangeStartIso('thisWeek', '2026-12-27')).toBe('2026-12-21');
  });

  it('last7 starts six days before today, ending today', () => {
    expect(nutritionRangeStartIso('last7', '2026-12-23')).toBe('2026-12-17');
    expect(nutritionRangeStartIso('last7', '2027-01-01')).toBe('2026-12-26');
  });
});
