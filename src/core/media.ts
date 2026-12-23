/**
 * 商品画像の連携モジュール。
 * 別ツール「ADcheck」が公開している共有データ（productCache）から、
 * 商品管理番号をキーに商品画像と短い商品名を取り込む。
 */
import type { Product, ProductMedia, ProductSales } from './types';

export interface AdcheckSource {
  shop: string;
  /** 取り込むデータファイルの URL。 */
  dataUrl: string;
}

/**
 * ADcheck の画面 URL（例：https://example.github.io/adcheck/?shop=myshop）から
 * データファイルの URL を組み立てる。https 以外や shop の無い URL は受け付けない。
 */
export function parseAdcheckUrl(input: string): AdcheckSource | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const shop = url.searchParams.get('shop') ?? '';
  if (url.protocol !== 'https:' || !/^[A-Za-z0-9-]+$/.test(shop)) return null;
  const dir = url.pathname.replace(/[^/]*$/, '');
  return { shop, dataUrl: `${url.origin}${dir}data/${shop}/rpp_data.json` };
}

const isHttpUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\/[^\s"'<>]+$/i.test(v);

/**
 * ADcheck の rpp_data.json から { 商品管理番号: 画像・表示名 } を取り出す。
 * 画像は手動登録（manualImg）を優先し、無ければ API 取得分（img）を使う。
 */
export function extractAdcheckMedia(json: unknown): Record<string, ProductMedia> {
  const cache = (json as { productCache?: unknown } | null)?.productCache;
  if (!cache || typeof cache !== 'object') throw new Error('ADcheckのデータに商品情報（productCache）が見つかりません。');
  const out: Record<string, ProductMedia> = {};
  for (const [id, raw] of Object.entries(cache as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const v = raw as { img?: unknown; manualImg?: unknown; name?: unknown; manualName?: unknown };
    const image = isHttpUrl(v.manualImg) ? v.manualImg : isHttpUrl(v.img) ? v.img : '';
    const label = typeof v.manualName === 'string' && v.manualName.trim() ? v.manualName.trim() : typeof v.name === 'string' ? v.name.trim() : '';
    if (image || label) out[id] = { image, label };
  }
  return out;
}

export interface MediaMergeResult {
  media: Record<string, ProductMedia>;
  /** 画像が付いた商品数。 */
  withImage: number;
  /** 今回の取り込みで新しく付いた・変わった件数。 */
  changed: number;
  /** 画像が見つからなかった商品。 */
  missing: Product[];
}

/** 現在の商品に対応する分だけを取り込む（商品に無い ID は持ち込まない）。 */
export function mergeMedia(products: Product[], existing: Record<string, ProductMedia>, incoming: Record<string, ProductMedia>): MediaMergeResult {
  const media: Record<string, ProductMedia> = {};
  const missing: Product[] = [];
  let withImage = 0;
  let changed = 0;
  for (const p of products) {
    const next = incoming[p.id];
    const prev = existing[p.id];
    const m: ProductMedia | undefined = next ? { image: next.image || prev?.image || '', label: next.label || prev?.label || '' } : prev;
    if (m) {
      media[p.id] = m;
      if (!prev || prev.image !== m.image || prev.label !== m.label) changed++;
    }
    if (m?.image) withImage++;
    else missing.push(p);
  }
  return { media, withImage, changed, missing };
}

export interface SalesExtract {
  sales: Record<string, ProductSales>;
  /** 売上データの最終日（YYYY-MM-DD）。 */
  asOf: string;
}

const DAY = 86_400_000;

/**
 * ADcheck の rpp_data.json の商品別・日別売上（salesRows）を、商品ごとに
 * 直近30日・90日・365日で合計する。期間は「データの最終日」から数える。
 * 売上データが入っていなければ null。
 */
export function extractAdcheckSales(json: unknown): SalesExtract | null {
  const rows = (json as { salesRows?: unknown } | null)?.salesRows;
  if (!Array.isArray(rows)) return null;
  const valid: { date: string; id: string; sales: number }[] = [];
  let asOf = '';
  for (const raw of rows) {
    const r = (raw ?? {}) as { date?: unknown; itemCode?: unknown; sales?: unknown };
    const sales = Number(r.sales);
    if (typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || r.itemCode == null || !Number.isFinite(sales)) continue;
    valid.push({ date: r.date, id: String(r.itemCode), sales });
    if (r.date > asOf) asOf = r.date;
  }
  if (!asOf) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const from = (days: number) => new Date(end - (days - 1) * DAY).toISOString().slice(0, 10);
  const [f30, f90, f365] = [from(30), from(90), from(365)];
  const sales: Record<string, ProductSales> = {};
  for (const r of valid) {
    if (r.date < f365) continue;
    const t = (sales[r.id] ??= { d30: 0, d90: 0, d365: 0 });
    t.d365 += r.sales;
    if (r.date >= f90) t.d90 += r.sales;
    if (r.date >= f30) t.d30 += r.sales;
  }
  return { sales, asOf };
}

/** 現在の商品に対応する分だけを残す。 */
export function pickSales(products: Product[], sales: Record<string, ProductSales>): Record<string, ProductSales> {
  const out: Record<string, ProductSales> = {};
  for (const p of products) if (sales[p.id]) out[p.id] = sales[p.id]!;
  return out;
}

export type SalesPeriod = keyof ProductSales;
/** これ未満の売上の商品は、カテゴリーツリーで「その他」にまとめる。 */
export const SMALL_SALES = 10_000;
