/**
 * 実データ（data/private/seed.json）に対する受け入れ検証。
 * seed.json は .gitignore 済みなので、無い環境（CI や新規クローン）では自動的にスキップされる。
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCategoryIndex, gradeOf, pathKey, summarizeCoverage } from '../src/core/categories';
import { applyProductImport, manualClassification } from '../src/core/classification';
import { buildCategoryRows } from '../src/core/research';
import { classifiedRecords, normalizeState } from '../src/core/state';

const seedPath = fileURLToPath(new URL('../data/private/seed.json', import.meta.url));
const available = existsSync(seedPath);

describe.skipIf(!available)('実データの検証', () => {
  const state = available ? normalizeState(JSON.parse(readFileSync(seedPath, 'utf8'))) : normalizeState({ kind: 'amazon-category-analyzer' });
  const index = buildCategoryIndex(state.categories, state.classifications);

  it('自社商品数が113商品（商品管理番号の重複なし）', () => {
    expect(state.products).toHaveLength(113);
    expect(new Set(state.products.map((p) => p.id)).size).toBe(113);
  });

  it('AmazonカテゴリーCSVの登録行数が2,775件', () => {
    expect(state.categories).toHaveLength(2775);
    expect(summarizeCoverage(index).registeredRows).toBe(2775);
  });

  it('全商品の分類結果が存在し、分類先がカテゴリー一覧にある', () => {
    expect(state.classifications).toHaveLength(113);
    for (const c of state.classifications) {
      expect(c.categoryPath, c.productId).not.toBeNull();
      expect(index.nodes.has(pathKey(c.categoryPath!)), c.productId).toBe(true);
      expect(c.reason.length, c.productId).toBeGreaterThan(0);
    }
  });

  it('重複集計がなく、各階層の商品数と全体の商品数が一致する', () => {
    expect(index.classifiedProducts).toBe(113);
    expect(index.roots.reduce((s, n) => s + n.count, 0)).toBe(113);
    expect([...index.nodes.values()].reduce((s, n) => s + n.own, 0)).toBe(113);
    for (const n of index.nodes.values()) {
      expect(n.count, n.path.join('/')).toBe(n.own + n.children.reduce((s, c) => s + c.count, 0));
    }
  });

  it('第四階層まで展開できる', () => {
    const depths = new Set([...index.nodes.values()].map((n) => n.depth));
    expect([...depths].sort()).toEqual([1, 2, 3, 4]);
    for (const n of index.nodes.values()) {
      if (n.depth > 1) expect(index.nodes.get(pathKey(n.path.slice(0, -1)))?.children).toContain(n);
    }
  });

  it('URL がすべて Amazon の https リンク', () => {
    for (const c of state.categories) expect(c.url, String(c.id)).toMatch(/^https:\/\/www\.amazon\.co\.jp\//);
    for (const r of classifiedRecords(state)) expect(r.amazonUrl, r.productId).toMatch(/^https:\/\/www\.amazon\.co\.jp\//);
  });

  it('クオリティの絞り込み件数が元データと一致する', () => {
    const byGrade: Record<string, number> = {};
    for (const c of state.categories) byGrade[gradeOf(c.quality)] = (byGrade[gradeOf(c.quality)] ?? 0) + 1;
    expect(Object.values(byGrade).reduce((a, b) => a + b, 0)).toBe(2775);
    expect(byGrade.A).toBeGreaterThan(0);
    expect(byGrade.B).toBeGreaterThan(0);
  });

  it('進出済み＋未進出＝ユニークカテゴリー数', () => {
    const cov = summarizeCoverage(index);
    const rows = buildCategoryRows(index, state.research);
    expect(cov.covered + cov.uncovered).toBe(cov.uniquePaths);
    expect(rows.filter((r) => !r.covered)).toHaveLength(cov.uncovered);
    expect(rows.filter((r) => !r.covered).every((r) => r.count === 0)).toBe(true);
  });

  it('同じ商品CSVを再取り込みしても手動修正が保持され、再分類は発生しない', () => {
    const target = state.products[0];
    const other = state.categories.find((c) => pathKey(c.path) !== pathKey(state.classifications[0].categoryPath!))!;
    const manual = manualClassification(target, { categoryPath: other.path, secondaryPaths: [], reason: '手動修正', confirmed: true }, state.classifications[0]);
    const edited = state.classifications.map((c) => (c.productId === target.id ? manual : c));
    const r = applyProductImport({ ...state, classifications: edited }, state.products);
    expect(r.pendingIds).toEqual([]);
    expect(r.diff.unchanged).toBe(113);
    expect(r.classifications.find((c) => c.productId === target.id)).toMatchObject({ categoryPath: other.path, confirmed: true });
    expect(buildCategoryIndex(state.categories, r.classifications).classifiedProducts).toBe(113);
  });
});
