/**
 * 画面側の状態管理。AppState を1つ持ち、変更のたびに保存して画面へ通知する。
 * 集計（ツリー・カテゴリー行）は状態が変わったときだけ作り直す。
 */
import { buildCategoryIndex, summarizeCoverage, type CategoryIndex, type CoverageSummary } from '../core/categories';
import { buildCategoryRows, type CategoryRow } from '../core/research';
import { emptyState, normalizeState } from '../core/state';
import type { AppState, Classification } from '../core/types';
import type { KeyValueStore } from '../storage/storage';

const KEY_STATE = 'state';
const KEY_PREV = 'state-before-last-import';

export interface Derived {
  index: CategoryIndex;
  coverage: CoverageSummary;
  rows: CategoryRow[];
  classById: Map<string, Classification>;
}

export class Store {
  state: AppState = emptyState();
  hasUndo = false;
  saveError: string | null = null;
  private derived: Derived | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** このブラウザでデータが変わったときに呼ばれる（共有からの読み込みでは呼ばれない）。 */
  onLocalChange: (() => void) | null = null;

  /** 手元への保存が終わるたびに呼ばれる（ほかのタブへ知らせるため）。 */
  onSaved: (() => void) | null = null;

  constructor(readonly storage: KeyValueStore) {}

  /**
   * 共有データで置き換える。保存が終わるまで待つ（失敗したら例外）。
   * 置き換え前の状態は「元に戻す」用に退避する。
   */
  async replace(next: AppState): Promise<void> {
    const prev = JSON.stringify(this.state);
    const state = { ...next, updatedAt: new Date().toISOString() };
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.storage.set(KEY_STATE, JSON.stringify(state));
    void this.storage.set(KEY_PREV, prev).catch(() => undefined);
    this.hasUndo = true;
    this.state = state;
    this.derived = null;
    this.saveError = null;
    this.onSaved?.();
    this.emit();
  }

  /** ほかのタブが保存した内容を読み直す。このタブに保存待ちの変更があるときは何もしない。 */
  async reloadFromStorage(): Promise<boolean> {
    if (this.timer) return false;
    const raw = await this.storage.get(KEY_STATE);
    if (!raw || this.timer) return false;
    try {
      const next = normalizeState(JSON.parse(raw));
      if (next.updatedAt === this.state.updatedAt) return false;
      this.state = next;
    } catch {
      return false;
    }
    this.derived = null;
    this.hasUndo = (await this.storage.get(KEY_PREV)) !== null;
    this.emit();
    return true;
  }

  async load(seed: unknown): Promise<void> {
    const raw = await this.storage.get(KEY_STATE);
    if (raw) {
      try {
        this.state = normalizeState(JSON.parse(raw));
      } catch (e) {
        console.error('保存データを読めませんでした', e);
      }
    }
    if (this.state.categories.length === 0 && this.state.products.length === 0 && seed) {
      this.state = normalizeState(seed);
      this.persist();
    }
    this.hasUndo = (await this.storage.get(KEY_PREV)) !== null;
  }

  get d(): Derived {
    if (!this.derived) {
      const index = buildCategoryIndex(this.state.categories, this.state.classifications);
      this.derived = {
        index,
        coverage: summarizeCoverage(index),
        rows: buildCategoryRows(index, this.state.research),
        classById: new Map(this.state.classifications.map((c) => [c.productId, c])),
      };
    }
    return this.derived;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * 状態を更新する。
   * silent: 画面を描き直さない（表の中の入力欄を編集中にフォーカスを失わないため）。
   * checkpoint: 更新前の状態を「元に戻す」用に保存する（CSV 取り込み・復元の前）。
   * fromSync: 共有データの読み込みによる更新（未保存の変更として数えない）。
   */
  set(next: AppState, opts: { silent?: boolean; checkpoint?: boolean; fromSync?: boolean } = {}): void {
    if (opts.checkpoint) {
      void this.storage.set(KEY_PREV, JSON.stringify(this.state)).catch(() => undefined);
      this.hasUndo = true;
    }
    this.state = { ...next, updatedAt: new Date().toISOString() };
    this.derived = null;
    this.persist();
    if (!opts.fromSync) this.onLocalChange?.();
    if (!opts.silent) this.emit();
  }

  async undoLastImport(): Promise<boolean> {
    const raw = await this.storage.get(KEY_PREV);
    if (!raw) return false;
    this.state = normalizeState(JSON.parse(raw));
    this.derived = null;
    await this.storage.remove(KEY_PREV);
    this.hasUndo = false;
    this.persist();
    this.onLocalChange?.();
    this.emit();
    return true;
  }

  emit(): void {
    for (const fn of this.listeners) fn();
  }

  private persist(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.storage.set(KEY_STATE, JSON.stringify(this.state)).then(
        () => {
          this.onSaved?.();
          if (this.saveError) {
            this.saveError = null;
            this.emit();
          }
        },
        (e) => {
          this.saveError = String(e?.message ?? e);
          this.emit();
        },
      );
    }, 250);
  }
}
