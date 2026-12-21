/**
 * 商品画像の連携モジュール。
 * 別ツール「ADcheck」が公開している共有データ（productCache）から、
 * 商品管理番号をキーに商品画像と短い商品名を取り込む。
 */
import type { Product, ProductMedia } from './types';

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
