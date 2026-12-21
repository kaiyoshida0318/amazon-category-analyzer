/**
 * カテゴリー管理モジュール。
 * Amazon カテゴリー CSV の取り込み、階層ツリーの構築、進出状況の集計を担当する。
 */
import { headerIndex } from './csv';
import type { Category, Classification, Grade } from './types';

const SEP = '\u001f';

/** 階層パスを Map のキーにする。画面や JSON には出さない内部表現。 */
export const pathKey = (path: readonly string[]): string => path.join(SEP);
export const keyToPath = (key: string): string[] => (key === '' ? [] : key.split(SEP));
export const formatPath = (path: readonly string[]): string => path.join(' › ');

/** クオリティの詳細ラベルから A〜D の大分類を得る。 */
export function gradeOf(quality: string): Grade {
  const c = quality.normalize('NFKC').trim().charAt(0).toUpperCase();
  return c === 'A' || c === 'B' || c === 'C' || c === 'D' ? c : '未';
}

export interface ParseResult<T> {
  items: T[];
  /** データを含む行数（見出しを除く）。 */
  rowCount: number;
  warnings: string[];
}

/** Amazon カテゴリー CSV（見出し付きの行配列）を Category[] にする。 */
export function parseAmazonCsv(rows: string[][]): ParseResult<Category> {
  if (rows.length === 0) throw new Error('CSVが空です。');
  const col = headerIndex(rows[0]);
  const iNo = col(['No1', 'No', 'No.']);
  const iLevels = [col(['第一階層']), col(['第二階層']), col(['第三階層']), col(['第四階層'])];
  const iUrl = col(['URL']);
  const iQ = col(['クオリティ']);
  if (iLevels[0] < 0 || iUrl < 0) {
    throw new Error('AmazonカテゴリーCSVの見出し（第一階層・URL）が見つかりません。ファイルを確認してください。');
  }
  const items: Category[] = [];
  const warnings: string[] = [];
  const seenIds = new Set<number>();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const path = iLevels.map((i) => (i >= 0 ? (row[i] ?? '').trim() : '')).filter((s) => s !== '');
    if (path.length === 0) {
      warnings.push(`${r + 1}行目：階層が空のため読み飛ばしました。`);
      continue;
    }
    let id = iNo >= 0 ? Number((row[iNo] ?? '').trim()) : NaN;
    if (!Number.isFinite(id) || id <= 0 || seenIds.has(id)) id = nextFreeId(seenIds, r);
    seenIds.add(id);
    items.push({
      id,
      path,
      url: (row[iUrl] ?? '').trim(),
      quality: iQ >= 0 ? (row[iQ] ?? '').trim() : '',
    });
  }
  return { items, rowCount: items.length, warnings };
}

function nextFreeId(seen: Set<number>, start: number): number {
  let id = 1_000_000 + start;
  while (seen.has(id)) id++;
  return id;
}

/** ツリーの1ノード（＝階層パスの接頭辞）。 */
export interface TreeNode {
  key: string;
  path: string[];
  name: string;
  depth: number;
  /** このパスそのものを持つ CSV 行（重複登録があれば複数）。空なら中間ノード。 */
  registered: Category[];
  /** 配下（自身を含む）の CSV 登録行数。 */
  rows: number;
  /** このパスに直接分類された自社商品数。 */
  own: number;
  /** 配下（自身を含む）の自社商品数。 */
  count: number;
  children: TreeNode[];
}

export interface CategoryIndex {
  nodes: Map<string, TreeNode>;
  roots: TreeNode[];
  /** 登録されているユニークな階層パスのノード。 */
  registeredNodes: TreeNode[];
  totalProducts: number;
  classifiedProducts: number;
}

/**
 * カテゴリーと分類結果からツリーを作る。
 * 商品は主カテゴリー1つにだけ数え、親には配下の合計を積む（重複カウントなし）。
 */
export function buildCategoryIndex(categories: Category[], classifications: Classification[]): CategoryIndex {
  const nodes = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  const ensure = (path: string[]): TreeNode => {
    const key = pathKey(path);
    let node = nodes.get(key);
    if (node) return node;
    node = { key, path, name: path[path.length - 1], depth: path.length, registered: [], rows: 0, own: 0, count: 0, children: [] };
    nodes.set(key, node);
    if (path.length === 1) roots.push(node);
    else ensure(path.slice(0, -1)).children.push(node);
    return node;
  };
  for (const c of categories) {
    ensure(c.path).registered.push(c);
    for (let d = 1; d <= c.path.length; d++) nodes.get(pathKey(c.path.slice(0, d)))!.rows++;
  }
  let classified = 0;
  for (const cl of classifications) {
    if (!cl.categoryPath) continue;
    const leaf = nodes.get(pathKey(cl.categoryPath));
    if (!leaf) continue;
    classified++;
    leaf.own++;
    for (let d = 1; d <= cl.categoryPath.length; d++) nodes.get(pathKey(cl.categoryPath.slice(0, d)))!.count++;
  }
  const registeredNodes = [...nodes.values()].filter((n) => n.registered.length > 0);
  return { nodes, roots, registeredNodes, totalProducts: classifications.length, classifiedProducts: classified };
}

export interface CoverageSummary {
  registeredRows: number;
  uniquePaths: number;
  covered: number;
  uncovered: number;
}

/** 未進出＝そのパスと配下に自社商品が1件もない登録カテゴリー。 */
export function summarizeCoverage(index: CategoryIndex): CoverageSummary {
  let rows = 0;
  let covered = 0;
  for (const n of index.registeredNodes) {
    rows += n.registered.length;
    if (n.count > 0) covered++;
  }
  const uniquePaths = index.registeredNodes.length;
  return { registeredRows: rows, uniquePaths, covered, uncovered: uniquePaths - covered };
}

/** 同じパスが複数行ある場合の代表行（No が最小のもの）。 */
export const primaryRow = (node: TreeNode): Category | undefined =>
  node.registered.length ? node.registered.reduce((a, b) => (a.id <= b.id ? a : b)) : undefined;

/**
 * 代表クオリティ。重複行で評価が割れていれば最も良い評価を採る
 * （A/B の有望カテゴリーを取りこぼさないため）。
 */
export function bestQuality(node: TreeNode): { quality: string; grade: Grade } {
  const order: Grade[] = ['A', 'B', 'C', 'D', '未'];
  let best: { quality: string; grade: Grade } = { quality: '', grade: '未' };
  let bestRank = 99;
  for (const c of node.registered) {
    const g = gradeOf(c.quality);
    const rank = order.indexOf(g);
    if (rank < bestRank) {
      bestRank = rank;
      best = { quality: c.quality, grade: g };
    }
  }
  return best;
}

export interface CategoryDiff {
  added: string[][];
  removed: string[][];
  qualityChanged: { path: string[]; before: string; after: string }[];
}

export function diffCategories(before: Category[], after: Category[]): CategoryDiff {
  const toMap = (list: Category[]) => {
    const m = new Map<string, Category>();
    for (const c of list) if (!m.has(pathKey(c.path))) m.set(pathKey(c.path), c);
    return m;
  };
  const a = toMap(before);
  const b = toMap(after);
  const diff: CategoryDiff = { added: [], removed: [], qualityChanged: [] };
  for (const [k, c] of b) {
    const old = a.get(k);
    if (!old) diff.added.push(c.path);
    else if (old.quality !== c.quality) diff.qualityChanged.push({ path: c.path, before: old.quality, after: c.quality });
  }
  for (const [k, c] of a) if (!b.has(k)) diff.removed.push(c.path);
  return diff;
}

// ---------------------------------------------------------------------------
// ランキングページへのリンク
// ---------------------------------------------------------------------------

const BESTSELLERS = 'https://www.amazon.co.jp/gp/bestsellers';
/** 例：…/gp/bestsellers/fashion/333211011/ref=zg_bs_nav_fashion_3_333013011 */
const RANKING_URL = /^https:\/\/www\.amazon\.co\.jp\/gp\/bestsellers\/([a-z0-9-]+)(?:\/(\d+))?(?:\/ref=zg_bs_nav_[a-z0-9-]+?_(\d+)(?:_(\d+))?)?\/?(?:\?.*)?$/;

export interface RankingLink {
  url: string;
  /** CSV に行がなく、配下の行の URL から推定したリンク。 */
  derived: boolean;
}

const linkMemo = new WeakMap<TreeNode, RankingLink | null>();

/**
 * その階層の Amazon 売れ筋ランキングの URL。
 * CSV に行があればその URL。行がない上位階層は、配下の行の URL から推定する。
 * - 子の URL の ref（zg_bs_nav_<部門>_<階層>_<親ID>）が指す親ページ
 * - それで決まらない第一階層は、配下の大半が同じ部門ならその部門のトップ
 * 推定できなければ null。
 */
export function rankingLink(node: TreeNode): RankingLink | null {
  if (linkMemo.has(node)) return linkMemo.get(node)!;
  const result = computeRankingLink(node);
  linkMemo.set(node, result);
  return result;
}

function computeRankingLink(node: TreeNode): RankingLink | null {
  const own = primaryRow(node)?.url ?? '';
  if (/^https?:\/\//i.test(own)) return { url: own, derived: false };

  // 子の ref が指す親ページ。子の階層番号が、このツリーでの深さと合うものだけ採用する
  // （CSV の階層が Amazon の階層と食い違っている箇所で、別カテゴリーへ飛ばさないため）。
  const votes = new Map<string, number>();
  let children = 0;
  for (const child of node.children) {
    for (const row of child.registered) {
      children++;
      const m = RANKING_URL.exec(row.url);
      if (!m || !m[3]) continue;
      const offset = Number(m[3]) - child.depth;
      if ((offset !== 0 && offset !== -1) || (!m[4] && m[3] !== '1')) continue;
      const url = m[4] ? `${BESTSELLERS}/${m[1]}/${m[4]}` : `${BESTSELLERS}/${m[1]}`;
      votes.set(url, (votes.get(url) ?? 0) + 1);
    }
  }
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] * 2 > children) return { url: best[0], derived: true };

  // 第一階層で配下が十分に多く、大半が同じ部門なら部門トップ
  if (node.depth === 1 && node.rows >= 30) {
    const slugs = new Map<string, number>();
    const walk = (n: TreeNode) => {
      for (const row of n.registered) {
        const m = RANKING_URL.exec(row.url);
        if (m) slugs.set(m[1], (slugs.get(m[1]) ?? 0) + 1);
      }
      n.children.forEach(walk);
    };
    walk(node);
    const top = [...slugs.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= node.rows * 0.6) return { url: `${BESTSELLERS}/${top[0]}`, derived: true };
  }
  return null;
}
