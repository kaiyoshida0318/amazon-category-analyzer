/** 「商品URL巡回くん」に登録済みのカテゴリーに付けるマーク（商品出品分・カテゴリー分析で共通）。 */
import type { CategoryIndex, TreeNode } from '../core/categories';
import { matchJunkai, type JunkaiIndex } from '../core/junkai';
import { junkai } from '../junkai';
import { fmt, h, tipAttr } from './dom';

let memo: { index: unknown; entries: unknown; value: JunkaiIndex } | null = null;

/** いまのカテゴリー一覧と、巡回くんの登録を突き合わせた結果。 */
export function junkaiIndex(index: CategoryIndex): JunkaiIndex {
  const entries = junkai.state.entries;
  if (!memo || memo.index !== index || memo.entries !== entries) memo = { index, entries, value: matchJunkai(index.roots, entries) };
  return memo.value;
}

/** 「巡回くん」の列に出すマーク。登録済みは塗りつぶし（押すと巡回くんが開く）、下の階層にだけ登録があれば点線。 */
export function junkaiMark(index: CategoryIndex, n: TreeNode): string {
  const m = junkaiIndex(index).byNode.get(n.key);
  if (!m) return '';
  if (m.own.length) {
    const picks = m.own.reduce((a, e) => a + e.picks, 0);
    const tabs = [...new Set(m.own.map((e) => (e.tab === 'amazon' ? 'amazonランキング' : '楽天ランキング')))].join('・');
    const tip = tipAttr('商品URL巡回くんに登録済み', [`タブ：${tabs}`, `拾った商品：${picks}件`, ...(m.below ? [`下の階層にも ${m.below}件 登録あり`] : []), 'クリックで巡回くんを開く']);
    return `<a class="jk" href="${h(junkai.state.url)}" target="_blank" rel="noopener noreferrer" data-ext ${tip} aria-label="${h(n.name)}は商品URL巡回くんに登録済み。巡回くんを開く"><span aria-hidden="true">↻</span>登録済${picks ? `<b>${fmt(picks)}</b>` : ''}</a>`;
  }
  return `<span class="jk sub" ${tipAttr('下の階層が商品URL巡回くんに登録されています', [`${m.below}カテゴリー`, '行を開くと確認できます'])}><span aria-hidden="true">↻</span>下に${fmt(m.below)}</span>`;
}
