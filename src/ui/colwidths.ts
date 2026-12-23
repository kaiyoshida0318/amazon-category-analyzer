/**
 * カテゴリーの一覧（商品出品分・カテゴリー分析）の列幅の調整。
 * 幅はこのブラウザにだけ覚える（共有データには入れない）。最後の列（自社商品）は残りの幅を使う。
 */
import { fmt, h } from './dom';

export interface ColDef {
  key: string;
  label: string;
  /** 幅を指定していないときの grid の指定。 */
  auto: string;
  min: number;
}

export type ColView = 'dash' | 'cat';

export const COLS: Record<ColView, ColDef[]> = {
  dash: [
    { key: 'name', label: 'カテゴリー名', auto: 'minmax(260px, 27%)', min: 160 },
    { key: 'jk', label: '巡回くん', auto: '92px', min: 50 },
    { key: 'amz', label: 'ランキング', auto: '78px', min: 50 },
    { key: 'rows', label: '登録数', auto: '64px', min: 40 },
    { key: 'own', label: '自社商品', auto: '72px', min: 40 },
    { key: 'pct', label: '構成比', auto: '64px', min: 40 },
  ],
  cat: [
    { key: 'name', label: 'カテゴリー名', auto: 'minmax(300px, 30%)', min: 160 },
    { key: 'lvc', label: '下の階層の進出数', auto: '190px', min: 60 },
    { key: 'jk', label: '巡回くん', auto: '92px', min: 50 },
    { key: 'amz', label: 'ランキング', auto: '78px', min: 50 },
  ],
};

const LS = 'aca-colw';
type Saved = Partial<Record<ColView, Record<string, number>>>;

function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(LS) ?? '{}') as Saved;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
let saved = load();
/** 列幅の調整欄を開いている画面。 */
const open = new Set<ColView>();

function persist(): void {
  try {
    localStorage.setItem(LS, JSON.stringify(saved));
  } catch {
    /* 覚えられなくても、その場の調整は効く */
  }
}

export const isColEditorOpen = (view: ColView): boolean => open.has(view);
export function toggleColEditor(view: ColView): void {
  if (open.has(view)) open.delete(view);
  else open.add(view);
}

/** grid-template-columns の値。 */
export function gridTemplate(view: ColView): string {
  const w = saved[view] ?? {};
  return [...COLS[view].map((c) => (w[c.key] ? `${w[c.key]}px` : c.auto)), 'minmax(0, 1fr)'].join(' ');
}

/** 見出しのすぐ下に出す調整欄（各列の幅を px で入力）。 */
export function colEditorRow(view: ColView): string {
  if (!open.has(view)) return '';
  const w = saved[view] ?? {};
  const cells = COLS[view]
    .map(
      (c) => `<div class="colw-cell"><span class="colw-btns"><button data-colw-step="${c.key}" data-d="-10" aria-label="${h(c.label)}を狭く">−</button><button data-colw-step="${c.key}" data-d="10" aria-label="${h(c.label)}を広く">＋</button></span>
        <input type="number" inputmode="numeric" min="${c.min}" max="900" step="1" data-colw="${c.key}" value="${w[c.key] ?? ''}" placeholder="自動" aria-label="${h(c.label)}の幅（px）"></div>`,
    )
    .join('');
  return `<div class="tree-row colw-row" data-colw-view="${view}">${cells}<div class="colw-cell last"><span class="colw-sum" data-colw-sum></span><button class="btn small" data-colw-reset>初期値に戻す</button><button class="btn small" data-colw-close>閉じる</button></div></div>`;
}

/** 列の合計・枠・商品の欄の幅を出す（実際に描かれた幅を測る）。 */
export function updateColSummary(container: HTMLElement): void {
  const row = container.querySelector<HTMLElement>('.colw-row');
  if (!row) return;
  const view = row.dataset.colwView as ColView;
  const cells = [...row.children] as HTMLElement[];
  const widths = cells.map((c) => Math.round(c.getBoundingClientRect().width));
  COLS[view].forEach((_c, i) => {
    const input = cells[i]?.querySelector<HTMLInputElement>('input');
    if (input && !input.value) input.placeholder = `自動 ${widths[i]}`;
  });
  const fixed = widths.slice(0, -1).reduce((a, b) => a + b, 0);
  const frame = Math.round(row.getBoundingClientRect().width);
  const sum = row.querySelector<HTMLElement>('[data-colw-sum]');
  if (sum) sum.innerHTML = `列の合計 <b>${fmt(fixed)}</b>px ／ 枠 <b>${fmt(frame)}</b>px ・ 自社商品の欄 <b>${fmt(widths[widths.length - 1] ?? 0)}</b>px`;
}

/** 幅を反映する（描き直さずに、枠の CSS 変数だけ差し替える）。 */
export function applyCols(container: HTMLElement, view: ColView): void {
  container.style.setProperty('--cols', gridTemplate(view));
  updateColSummary(container);
}

function setWidth(view: ColView, key: string, value: number | null): void {
  const def = COLS[view].find((c) => c.key === key);
  if (!def) return;
  const cur = { ...(saved[view] ?? {}) };
  if (value === null || !Number.isFinite(value)) delete cur[key];
  else cur[key] = Math.min(900, Math.max(def.min, Math.round(value)));
  saved = { ...saved, [view]: cur };
  persist();
}

/**
 * 調整欄の操作を処理する。処理したら true。
 * 'rerender' を返したときは、呼び出し側で一覧を描き直す（閉じる・初期値に戻す）。
 */
export function handleColEvent(e: Event, container: HTMLElement, view: ColView): boolean | 'rerender' {
  const t = e.target as HTMLElement;
  if (!t.closest('.colw-row')) return false;
  if (e.type === 'click') {
    const step = t.closest<HTMLElement>('[data-colw-step]');
    if (step) {
      const key = step.dataset.colwStep!;
      const input = container.querySelector<HTMLInputElement>(`input[data-colw="${key}"]`)!;
      const now = Number(input.value) || Math.round(input.closest('.colw-cell')!.getBoundingClientRect().width);
      setWidth(view, key, now + Number(step.dataset.d));
      input.value = String(saved[view]?.[key] ?? '');
      applyCols(container, view);
      return true;
    }
    if (t.closest('[data-colw-reset]')) {
      saved = { ...saved, [view]: {} };
      persist();
      return 'rerender';
    }
    if (t.closest('[data-colw-close]')) {
      open.delete(view);
      return 'rerender';
    }
    return true; // 調整欄の中のクリックで、行の開閉などが動かないようにする
  }
  const input = t.closest<HTMLInputElement>('input[data-colw]');
  if (input && (e.type === 'input' || e.type === 'change')) {
    const v = input.value.trim();
    // 入力途中の小さすぎる値では動かさない（確定時に下限へ丸める）
    if (v === '') setWidth(view, input.dataset.colw!, null);
    else if (e.type === 'change' || Number(v) >= (COLS[view].find((c) => c.key === input.dataset.colw)?.min ?? 0)) setWidth(view, input.dataset.colw!, Number(v));
    if (e.type === 'change') input.value = String(saved[view]?.[input.dataset.colw!] ?? '');
    applyCols(container, view);
    return true;
  }
  return true;
}
