/**
 * カテゴリーの行に並べる自社商品のサムネイル（「商品出品分」と「カテゴリー分析」で共通）。
 * 売上を取り込んであれば売上の多い順に並べ、1万円未満は「その他」にまとめる。
 */
import { formatPath, pathKey } from '../core/categories';
import { SMALL_SALES, type SalesPeriod } from '../core/media';
import { imageUrl } from '../core/products';
import type { AppState, Classification, Product } from '../core/types';
import { fmt, h, tipAttr } from './dom';

/** 1行に並べる上限（「右の商品を全部見る」でそれ以上も出す）。 */
const THUMB_LIMIT = 24;

export const PERIOD_LABEL: Record<SalesPeriod, string> = { d30: '直近30日', d90: '直近90日', d365: '直近1年' };
export const yen = (n: number): string => `¥${Math.round(n).toLocaleString('ja-JP')}`;

/** 画面をまたいで覚えておく表示の状態。 */
export const thumbUi = {
  /** サムネイルを「全展開」している行（階層パスのキー）。 */
  wide: new Set<string>(),
  /** 商品の並び順と「その他」の判定に使う売上の期間。 */
  period: 'd30' as SalesPeriod,
};

/** 売上の帯（サムネイルの下の金額ラベルの色分け）。上から順に当てはめる。 */
export const SALES_TIERS = [
  { min: 500_000, cls: 't1', label: '50万円以上' },
  { min: 300_000, cls: 't2', label: '30〜50万円' },
  { min: 100_000, cls: 't3', label: '10〜30万円' },
  { min: 0, cls: 't4', label: '10万円未満' },
] as const;
export const salesTier = (n: number) => SALES_TIERS.find((t) => n >= t.min)!;
/** サムネイルの幅に収まる短い金額表記（例：47.3万、120万、8,500）。 */
export function shortYen(n: number): string {
  if (n < 10_000) return Math.round(n).toLocaleString('ja-JP');
  const man = n / 10_000;
  return `${man >= 100 ? Math.round(man).toLocaleString('ja-JP') : (Math.floor(man * 10) / 10).toString()}万`;
}

export const hasSales = (s: AppState): boolean => Object.keys(s.productSales).length > 0;

/** 階層パス（キー）→ その配下に分類された商品。売上があれば多い順。 */
export function productsByNode(s: AppState, classById: Map<string, Classification>): Map<string, Product[]> {
  const out = new Map<string, Product[]>();
  for (const p of s.products) {
    const path = classById.get(p.id)?.categoryPath;
    if (!path) continue;
    for (let i = 1; i <= path.length; i++) {
      const key = pathKey(path.slice(0, i));
      const list = out.get(key);
      if (list) list.push(p);
      else out.set(key, [p]);
    }
  }
  if (hasSales(s)) {
    const of = (p: Product) => s.productSales[p.id]?.[thumbUi.period] ?? 0;
    for (const list of out.values()) list.sort((a, b) => of(b) - of(a));
  }
  return out;
}

/**
 * 1行ぶんのサムネイル。
 * moreTitle: 左端の「全n件」ボタンの説明（押したときの動きは画面側で決める）。
 */
export function thumbsHtml(s: AppState, classById: Map<string, Classification>, key: string, all: Product[], moreTitle: string, expanded = false, closable = expanded): string {
  // 下の階層を開いている行では、下の行に出る商品を重ねて出さない。
  // その階層に直接分類された商品（下のどの行にも出ないもの）だけを残す。
  const list = expanded ? all.filter((p) => pathKey(classById.get(p.id)?.categoryPath ?? []) === key) : all;
  // 「全n件」で下の階層を開いた行には、同じ場所に「閉じる」を出す（直下の商品が無い行でも出す）
  const close = expanded && closable ? `<button class="pmore pclose" data-more="${h(key)}" title="開いた下の階層を閉じる">閉じる</button>` : '';
  if (!list.length) return close;
  const wide = thumbUi.wide.has(key);
  const sales = hasSales(s);
  const salesOf = (p: Product) => s.productSales[p.id]?.[thumbUi.period] ?? 0;
  const main = sales ? list.filter((p) => salesOf(p) >= SMALL_SALES) : list;
  const minor = sales ? list.filter((p) => salesOf(p) < SMALL_SALES) : [];
  const shown = wide ? main : main.slice(0, THUMB_LIMIT);
  const cell = (mini: boolean) => (p: Product) => {
    const media = s.productMedia[p.id];
    const img = imageUrl(p, s.settings, s.productMedia);
    const title = media?.label || p.code || p.id;
    const path = classById.get(p.id)?.categoryPath ?? [];
    const tip = tipAttr(title, [
      p.code,
      p.name.length > 70 ? p.name.slice(0, 70) + '…' : p.name,
      ...(sales ? [`売上（${PERIOD_LABEL[thumbUi.period]}）：${yen(salesOf(p))}`] : []),
      `分類先：${formatPath(path)}`,
      'クリックで分類を編集',
    ]);
    const fallback = h((p.code || p.id).slice(0, 12));
    const btn = `<button class="pthumb${mini ? ' mini' : ''}" data-product="${h(p.id)}" ${tip} aria-label="${h(title)}の分類を編集">${
      img ? `<img src="${h(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createTextNode(this.dataset.fb))" data-fb="${fallback}">` : fallback
    }</button>`;
    // 売上を取り込んであれば、サムネイルの下に金額を帯の色つきで出す（「その他」の小さい方には出さない）
    if (!sales || mini) return btn;
    const v = salesOf(p);
    return `<span class="pcell">${btn}<span class="psale ${salesTier(v).cls}" title="売上（${PERIOD_LABEL[thumbUi.period]}）：${yen(v)}">${shortYen(v)}</span></span>`;
  };
  const cells = shown.map(cell(false)).join('');
  // 「その他」：たたんでいるときは件数だけ、全展開のときは小さく囲んで並べる
  const others = !minor.length
    ? ''
    : wide
      ? `<div class="pothers"><span class="pothers-h">その他 ${fmt(minor.length)}件<small>${yen(SMALL_SALES)}未満</small></span>${minor.map(cell(true)).join('')}</div>`
      : `<button class="pothers-chip" data-wide="${h(key)}" title="${PERIOD_LABEL[thumbUi.period]}の売上が${yen(SMALL_SALES)}未満の商品。押すとこの場に並べます">その他<b>${fmt(minor.length)}</b>件</button>`;
  // 件数は左端に固定幅で置く（サムネイルの並び始めを行ごとにそろえるため）
  const direct = `<span class="pdirect" title="この階層に直接分類された商品（下の階層の商品は下の行に出ています）">直下${fmt(list.length)}件</span>`;
  const total = close ? close + direct : `<button class="pmore" data-more="${h(key)}" title="${h(expanded ? `この階層に直接分類された商品（下の階層の商品は下の行に出ています）。${moreTitle}` : moreTitle)}">${expanded ? '直下' : '全'}${fmt(list.length)}件</button>`;
  // 件数の右に「右の商品を全部見る」。1行に収まらない行でだけ見せる（収まるかどうかは描画後に測る）。
  const spread = `<button class="pwide" data-wide="${h(key)}" aria-expanded="${wide}" ${wide || main.length > THUMB_LIMIT ? '' : 'hidden'} title="${wide ? '1行に戻す' : 'この階層の商品をすべてこの場に並べる'}">${wide ? 'たたむ' : '右の商品を<br>全部見る'}</button>`;
  return `${total}${spread}<div class="strip${wide ? ' wrap' : ''}">${cells}${wide ? others : ''}</div>${wide ? '' : others}`;
}

/** 描画後に、1行に収まっている行の「右の商品を全部見る」を隠す。 */
export function markOverflow(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('.thumbs').forEach((box) => {
    const strip = box.querySelector<HTMLElement>('.strip');
    const btn = box.querySelector<HTMLElement>('.pwide');
    if (!strip || !btn || btn.getAttribute('aria-expanded') === 'true') return;
    btn.hidden = strip.scrollWidth <= strip.clientWidth + 1;
  });
}

export function toggleWide(key: string): void {
  if (thumbUi.wide.has(key)) thumbUi.wide.delete(key);
  else thumbUi.wide.add(key);
}

/** 売上の期間の切り替え。売上を取り込んでいないときは、取り込み方の案内を出す。 */
export function salesControl(s: AppState): string {
  if (!s.products.length) return '';
  if (!hasSales(s)) return `<span class="note" style="margin:0">売上順に並べるには<a href="#data">データ更新</a>でADcheckから取り込みます。</span>`;
  return `<label class="sales-ctl" title="商品は売上の多い順に左から並びます。${yen(SMALL_SALES)}未満は「その他」にまとめます${s.salesAsOf ? `（売上データ：${s.salesAsOf}まで）` : ''}">売上順
    <select id="sales-period">${(Object.keys(PERIOD_LABEL) as SalesPeriod[]).map((k) => `<option value="${k}" ${k === thumbUi.period ? 'selected' : ''}>${PERIOD_LABEL[k]}</option>`).join('')}</select></label>
    <span class="sales-legend" aria-label="商品の下の金額の色分け">${SALES_TIERS.map((t) => `<span class="psale ${t.cls}">${t.label}</span>`).join('')}</span>`;
}
