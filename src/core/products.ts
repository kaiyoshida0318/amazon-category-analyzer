/**
 * 自社商品モジュール。
 * 楽天の商品 CSV（dl-normal-item）の取り込みと、更新前後の差分検出を担当する。
 */
import { headerIndex } from './csv';
import type { ParseResult } from './categories';
import type { Product, ProductMedia, Settings } from './types';

/**
 * 楽天商品 CSV を商品管理番号単位にまとめる。
 * SKU・バリエーション行は同じ商品管理番号を持つので1商品に集約し、重複して数えない。
 */
export function parseRakutenCsv(rows: string[][]): ParseResult<Product> {
  if (rows.length === 0) throw new Error('CSVが空です。');
  const col = headerIndex(rows[0]);
  const iId = col(['商品管理番号（商品URL）', '商品管理番号'], { prefix: true });
  const iCode = col(['商品番号']);
  const iName = col(['商品名']);
  const iImg = col(['商品画像パス1']);
  const iSku = col(['SKU管理番号']);
  const iSysSku = col(['システム連携用SKU番号']);
  const iGenre = col(['ジャンルID', 'ジャンルＩＤ', '全商品ディレクトリID']);
  if (iId < 0 || iName < 0) {
    throw new Error('楽天商品CSVの見出し（商品管理番号・商品名）が見つかりません。ファイルを確認してください。');
  }
  const byId = new Map<string, Product>();
  const warnings: string[] = [];
  let rowCount = 0;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const id = (row[iId] ?? '').trim();
    if (!id) continue;
    rowCount++;
    let p = byId.get(id);
    if (!p) {
      p = { id, code: '', name: '', imagePath: '', skuCount: 0, genreId: '' };
      byId.set(id, p);
    }
    const name = (row[iName] ?? '').trim();
    if (name && !p.name) p.name = name;
    const code = iCode >= 0 ? (row[iCode] ?? '').trim() : '';
    if (code && !p.code) p.code = code;
    const img = iImg >= 0 ? (row[iImg] ?? '').trim() : '';
    if (img && !p.imagePath) p.imagePath = img;
    const genre = iGenre >= 0 ? (row[iGenre] ?? '').trim() : '';
    if (genre && !p.genreId) p.genreId = genre;
    const hasSku = (iSku >= 0 && (row[iSku] ?? '').trim() !== '') || (iSysSku >= 0 && (row[iSysSku] ?? '').trim() !== '');
    if (hasSku) p.skuCount++;
  }
  const items = [...byId.values()];
  for (const p of items) {
    if (!p.name) warnings.push(`商品管理番号 ${p.id}：商品名のある行がありません。`);
  }
  return { items, rowCount, warnings };
}

/** 分類のやり直しが必要かを判定するための指紋（商品番号と商品名）。 */
export function fingerprint(p: Pick<Product, 'code' | 'name'>): string {
  const s = p.code + '\n' + p.name;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '-' + s.length.toString(36);
}

export interface ProductDiff {
  added: Product[];
  removed: Product[];
  /** 商品番号または商品名が変わった商品。 */
  changed: { before: Product; after: Product }[];
  unchanged: number;
}

export function diffProducts(before: Product[], after: Product[]): ProductDiff {
  const old = new Map(before.map((p) => [p.id, p]));
  const next = new Set(after.map((p) => p.id));
  const diff: ProductDiff = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const p of after) {
    const o = old.get(p.id);
    if (!o) diff.added.push(p);
    else if (fingerprint(o) !== fingerprint(p)) diff.changed.push({ before: o, after: p });
    else diff.unchanged++;
  }
  for (const p of before) if (!next.has(p.id)) diff.removed.push(p);
  return diff;
}

/**
 * 商品画像の URL。ADcheck から取り込んだ画像を優先し、
 * 無ければ楽天 CSV の画像パスから組み立てる。作れなければ null。
 */
export function imageUrl(p: Product, settings: Pick<Settings, 'rakutenShopId'>, media?: Record<string, ProductMedia>): string | null {
  const linked = media?.[p.id]?.image;
  if (linked && /^https?:\/\//i.test(linked)) return linked;
  const path = p.imagePath.trim();
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const shop = settings.rakutenShopId.trim();
  if (!shop) return null;
  return `https://image.rakuten.co.jp/${encodeURIComponent(shop)}/cabinet${path.startsWith('/') ? '' : '/'}${path}`;
}

/** 楽天の商品ページ URL。店舗URL名が未設定なら null。 */
export function productPageUrl(p: Product, settings: Pick<Settings, 'rakutenShopId'>): string | null {
  const shop = settings.rakutenShopId.trim();
  return shop ? `https://item.rakuten.co.jp/${encodeURIComponent(shop)}/${encodeURIComponent(p.id)}/` : null;
}
