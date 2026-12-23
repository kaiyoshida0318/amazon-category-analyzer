/**
 * 「商品URL巡回くん」との連動。
 * 巡回くんが公開している data/products.json から、巡回リストに登録された
 * Amazon 売れ筋ランキングのページを取り出し、カテゴリーツリーの階層と突き合わせる。
 * 突き合わせは名前ではなく、ランキング URL に入っているカテゴリー番号で行う。
 */
import { rankingLink, type TreeNode } from './categories';

export interface JunkaiEntry {
  /** 突き合わせ用のキー（カテゴリー番号。部門トップは「部門名」）。 */
  key: string;
  /** 巡回くんのどのタブにあるか。 */
  tab: 'amazon' | 'rakuten';
  /** 巡回くん側の表示名（amazonジャンル名 → 楽天ジャンル名の順で使う）。 */
  name: string;
  url: string;
  /** その行から拾った商品の数。 */
  picks: number;
}

const BESTSELLERS = /^https?:\/\/(?:www\.)?amazon\.co\.jp\/(?:[^/?#]+\/){0,2}?(?:gp\/bestsellers|gp\/top-sellers|zgbs|bestsellers)\/([a-z0-9-]+)(?:\/(\d+))?(?=[/?#]|$)/i;

/** Amazon の売れ筋ランキング URL から突き合わせ用のキーを作る。ランキング以外の URL は null。 */
export function rankingKey(url: string | undefined | null): string | null {
  const m = BESTSELLERS.exec((url ?? '').trim());
  if (!m) return null;
  return m[2] ? m[2] : `top:${m[1]!.toLowerCase()}`;
}

/** 巡回くんの画面 URL から、データファイルの URL を作る。 */
export function junkaiDataUrl(pageUrl: string): string | null {
  try {
    const u = new URL(pageUrl.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const dir = u.pathname.replace(/[^/]*$/, '');
    return `${u.origin}${dir.endsWith('/') ? dir : dir + '/'}data/products.json`;
  } catch {
    return null;
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 巡回くんの products.json から、ランキングの巡回リスト（2つのタブ）を取り出す。 */
export function extractJunkai(json: unknown): JunkaiEntry[] {
  const sections = (json as { sections?: Record<string, { items?: unknown }> } | null)?.sections;
  if (!sections || typeof sections !== 'object') throw new Error('商品URL巡回くんのデータ形式ではありません');
  const out: JunkaiEntry[] = [];
  const seen = new Set<string>();
  for (const tab of ['amazon', 'rakuten'] as const) {
    const items = sections[tab]?.items;
    if (!Array.isArray(items)) continue;
    for (const raw of items) {
      const it = (raw ?? {}) as Record<string, unknown>;
      for (const url of [str(it.urlAmazon), str(it.url)]) {
        const key = rankingKey(url);
        if (!key || seen.has(`${tab}|${key}`)) continue;
        seen.add(`${tab}|${key}`);
        const name = (str(it.nameAmazon) || str(it.name)).replace(/の売れ筋ランキング$/, '');
        out.push({ key, tab, name, url, picks: Array.isArray(it.picks) ? it.picks.length : 0 });
      }
    }
  }
  return out;
}

export interface JunkaiMatch {
  /** この階層そのものが巡回くんに登録されている場合の登録内容。 */
  own: JunkaiEntry[];
  /** 配下（自身を除く）で登録されている階層の数。 */
  below: number;
}

export interface JunkaiIndex {
  byNode: Map<string, JunkaiMatch>;
  /** ツリーのどの階層とも一致しなかった登録。 */
  unmatched: JunkaiEntry[];
  /** 一致した階層の数。 */
  matched: number;
}

/** ツリーの各階層に、巡回くんの登録を結びつける。 */
export function matchJunkai(roots: TreeNode[], entries: JunkaiEntry[]): JunkaiIndex {
  const byKey = new Map<string, JunkaiEntry[]>();
  for (const e of entries) byKey.set(e.key, [...(byKey.get(e.key) ?? []), e]);
  const byNode = new Map<string, JunkaiMatch>();
  const used = new Set<string>();
  let matched = 0;
  const walk = (n: TreeNode): number => {
    let below = 0;
    for (const c of n.children) below += walk(c);
    // CSV に行がある階層はその URL、無い上位階層は配下から推定したページで突き合わせる
    const keys = new Set<string>();
    for (const row of n.registered) {
      const k = rankingKey(row.url);
      if (k) keys.add(k);
    }
    if (!keys.size) {
      const k = rankingKey(rankingLink(n)?.url);
      if (k) keys.add(k);
    }
    const own: JunkaiEntry[] = [];
    for (const k of keys) {
      const hit = byKey.get(k);
      if (hit) {
        own.push(...hit);
        used.add(k);
      }
    }
    if (own.length) matched++;
    if (own.length || below) byNode.set(n.key, { own, below });
    return below + (own.length ? 1 : 0);
  };
  for (const r of roots) walk(r);
  return { byNode, unmatched: entries.filter((e) => !used.has(e.key)), matched };
}
