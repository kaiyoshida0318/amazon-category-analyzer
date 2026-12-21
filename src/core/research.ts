/**
 * リサーチモジュール。
 * カテゴリー（階層パス）ごとのリサーチステータスとメモ、
 * および「次にどのカテゴリーを調べるか」の優先順位付けを担当する。
 */
import { bestQuality, pathKey, primaryRow, rankingLink, type CategoryIndex, type TreeNode } from './categories';
import type { Grade, ResearchEntry, ResearchStatus } from './types';

export function researchMap(entries: ResearchEntry[]): Map<string, ResearchEntry> {
  return new Map(entries.map((e) => [pathKey(e.path), e]));
}

/** ステータスまたはメモを更新する。初期値（未着手・メモなし）に戻ったら記録を消す。 */
export function upsertResearch(
  entries: ResearchEntry[],
  path: string[],
  patch: Partial<Pick<ResearchEntry, 'status' | 'memo'>>,
): ResearchEntry[] {
  const key = pathKey(path);
  const current = entries.find((e) => pathKey(e.path) === key);
  const next: ResearchEntry = {
    path,
    status: patch.status ?? current?.status ?? '未着手',
    memo: patch.memo ?? current?.memo ?? '',
    updatedAt: new Date().toISOString(),
  };
  const rest = entries.filter((e) => pathKey(e.path) !== key);
  return next.status === '未着手' && next.memo === '' ? rest : [...rest, next];
}

/** 未進出分析の1行。 */
export interface CategoryRow {
  node: TreeNode;
  path: string[];
  /** 配下を含む自社商品数。 */
  count: number;
  covered: boolean;
  quality: string;
  grade: Grade;
  url: string;
  id: number;
  status: ResearchStatus;
  memo: string;
  /** CSV に行がある階層か（false は、配下にだけ行がある上位階層）。 */
  registered: boolean;
}

export function buildCategoryRows(index: CategoryIndex, research: ResearchEntry[]): CategoryRow[] {
  const r = researchMap(research);
  return index.registeredNodes.map((node) => {
    const q = bestQuality(node);
    const row = primaryRow(node)!;
    const entry = r.get(node.key);
    return {
      node,
      path: node.path,
      count: node.count,
      covered: node.count > 0,
      quality: q.quality,
      grade: q.grade,
      url: row.url,
      id: row.id,
      status: entry?.status ?? '未着手',
      memo: entry?.memo ?? '',
      registered: true,
    };
  });
}

/**
 * ツリーの全階層を行にする（CSV に行がない上位階層も含む）。
 * カテゴリー分析で「第1階層まで」のように上から順に見るための一覧。
 */
export function buildNodeRows(index: CategoryIndex, research: ResearchEntry[]): CategoryRow[] {
  const r = researchMap(research);
  return [...index.nodes.values()].map((node) => {
    const registered = node.registered.length > 0;
    const q = registered ? bestQuality(node) : { quality: '', grade: '未' as Grade };
    const entry = r.get(node.key);
    return {
      node,
      path: node.path,
      count: node.count,
      covered: node.count > 0,
      quality: q.quality,
      grade: q.grade,
      url: rankingLink(node)?.url ?? '',
      id: primaryRow(node)?.id ?? 0,
      status: entry?.status ?? '未着手',
      memo: entry?.memo ?? '',
      registered,
    };
  });
}

const GRADE_RANK: Record<Grade, number> = { A: 0, B: 1, C: 2, D: 3, 未: 4 };

/**
 * リサーチの優先順（将来の AI 巡回の入口）。
 * 未進出かつ未完了のカテゴリーを、クオリティの良い順 → 深い階層順に並べる。
 */
export function researchQueue(rows: CategoryRow[], grades: Grade[] = ['A', 'B']): CategoryRow[] {
  return rows
    .filter((r) => !r.covered && grades.includes(r.grade) && r.status !== '完了' && r.status !== '見送り')
    .sort((a, b) => GRADE_RANK[a.grade] - GRADE_RANK[b.grade] || b.path.length - a.path.length || a.id - b.id);
}
