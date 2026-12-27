import { describe, it, expect } from 'vitest';
import {
  classifySearchResults,
  isRelaxedResult,
  type RelaxationMeta,
} from '@/lib/searchClassification';

/**
 * Regression: relaxed meaning-search results were shown under
 * "Exact matches" because the page ignored the backend's per-item
 * relaxation metadata. Classification must follow that metadata.
 */
describe('search result classification (backend relaxation metadata)', () => {
  it('a result with relaxed entries is an alternative, never exact', () => {
    const slow = {
      id: 'slow',
      relaxed: [
        { key: 'time', label: 'Takes 35 minutes, over your 20-minute limit', degree: 1.75 },
      ],
      kept: ['has chicken'],
    };
    expect(isRelaxedResult(slow)).toBe(true);
    const { exact, alternatives } = classifySearchResults([slow]);
    expect(exact).toEqual([]);
    expect(alternatives).toEqual([slow]);
  });

  it('empty relaxed list is an exact match', () => {
    const exactItem = { id: 'exact', relaxed: [], kept: ['has chicken'] };
    expect(isRelaxedResult(exactItem)).toBe(false);
    expect(classifySearchResults([exactItem])).toEqual({
      exact: [exactItem],
      alternatives: [],
    });
  });

  it('missing metadata (plain search / older server) counts as exact', () => {
    const plain: { id: string } & RelaxationMeta = { id: 'plain' };
    expect(classifySearchResults([plain])).toEqual({
      exact: [plain],
      alternatives: [],
    });
  });

  it('splits a mixed list and keeps backend order within each group', () => {
    const items = [
      { id: 'a', relaxed: [] },
      { id: 'b', relaxed: [{ key: 'cuisine', label: 'Not Italian cuisine' }] },
      { id: 'c', relaxed: [] },
      {
        id: 'd',
        relaxed: [
          { key: 'time', label: 'Over your time limit' },
          { key: 'main-ingredient', label: 'No chicken' },
        ],
      },
    ];
    const { exact, alternatives } = classifySearchResults(items);
    expect(exact.map((i) => i.id)).toEqual(['a', 'c']);
    expect(alternatives.map((i) => i.id)).toEqual(['b', 'd']);
  });

  it('all-relaxed results produce no exact group', () => {
    const items = [
      { id: 'x', relaxed: [{ key: 'time', label: 'Over your time limit' }] },
    ];
    expect(classifySearchResults(items).exact).toEqual([]);
  });
});
