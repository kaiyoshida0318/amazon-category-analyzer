import type { Grade } from '../core/types';
import type { SyncManager } from '../sync/manager';
import type { Store } from './store';

export type ViewId = 'dashboard' | 'categories' | 'products' | 'genres' | 'candidates' | 'data';

/** 画面を切り替えるときに渡す絞り込み条件。 */
export interface NavParams {
  /** この楽天ジャンルIDの商品に絞る。 */
  genreId?: string;
  /** この階層パス配下に絞る。 */
  prefix?: string[];
  grades?: Grade[];
  /** カテゴリー分析で表示する階層の深さ（1〜4）。 */
  level?: number;
  coverage?: 'uncovered' | 'covered' | 'all';
  status?: 'all' | 'review' | 'estimated' | 'confirmed' | 'unclassified' | 'open';
}

export interface Ctx {
  store: Store;
  sync: SyncManager;
  go(view: ViewId, params?: NavParams): void;
  /** 画面内の絞り込みが変わったことを知らせる（左の列の「選択中」表示を更新する）。 */
  filtersChanged(): void;
}

export interface View {
  /** 画面の骨組みを描く。画面を開くたびに1回呼ばれる。 */
  mount(root: HTMLElement, params?: NavParams): void;
  /** データが変わったときに呼ばれる。入力欄のフォーカスを壊さないよう結果部分だけ描き直す。 */
  update(): void;
}
