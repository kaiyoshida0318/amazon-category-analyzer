import { describe, expect, it } from 'vitest';
import { treemapLayout } from '../src/core/treemap';

describe('ツリーマップ', () => {
  it('面積が値に比例し、全体をはみ出さずに埋める', () => {
    const items = [42, 21, 7, 7, 5, 5, 5, 4, 4, 3, 2, 2, 2, 1, 1, 1, 1, 0].map((value, i) => ({ id: i, value }));
    const rects = treemapLayout(items, 600, 400);
    expect(rects).toHaveLength(17); // 0 は描かない
    const total = 113;
    for (const r of rects) {
      expect(r.w * r.h).toBeCloseTo((r.value / total) * 600 * 400, 5);
      expect(r.x).toBeGreaterThanOrEqual(-1e-6);
      expect(r.y).toBeGreaterThanOrEqual(-1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(600 + 1e-6);
      expect(r.y + r.h).toBeLessThanOrEqual(400 + 1e-6);
    }
  });
  it('空や0だけなら何も返さない', () => {
    expect(treemapLayout([], 100, 100)).toEqual([]);
    expect(treemapLayout([{ value: 0 }], 100, 100)).toEqual([]);
  });
});
