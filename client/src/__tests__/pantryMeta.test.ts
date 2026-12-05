import { describe, it, expect, beforeEach } from 'vitest';
import { getFreshnessStatus } from '@/components/pantry/pantryMeta';
import { getGuestFavorites, setGuestFavorites } from '@/lib/favorites';

describe('getFreshnessStatus', () => {
  it('past expiry is Expired, never 0d left', () => {
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    expect(getFreshnessStatus(past)).toEqual(
      expect.objectContaining({ status: 'expired', label: 'Expired' })
    );
  });

  it('under a day left reads Expires today', () => {
    const soon = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
    expect(getFreshnessStatus(soon).label).toBe('Expires today');
  });
});

describe('guest favorites', () => {
  beforeEach(() => localStorage.clear());

  it('dedupes stored ids', () => {
    setGuestFavorites(['a', 'a', 'b', '']);
    expect(getGuestFavorites()).toEqual(['a', 'b']);
    localStorage.setItem('mealmate.guestFavorites', JSON.stringify(['x', 'x', 3]));
    expect(getGuestFavorites()).toEqual(['x']);
  });
});
