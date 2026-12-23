/**
 * 楽天ジャンル対応モジュール。
 * 楽天のジャンルID（商品CSVの「ジャンルID」）ごとに、Amazonカテゴリーのどこに当たるかを
 * 対応表（GenreMapping）として持ち、商品の分類を対応表から決める。
 * 商品名からの推定より安定していて、同じジャンルの商品は必ず同じ分類先になる。
 */
import { formatPath, pathKey } from './categories';
import { fingerprint } from './products';
import type { Category, Classification, GenreMapping, Product } from './types';

const now = (): string => new Date().toISOString();

export const genreLabel = (m: Pick<GenreMapping, 'genrePath' | 'genreId'> | undefined, genreId: string): string =>
  m && m.genrePath.length ? m.genrePath[m.genrePath.length - 1] : `ジャンルID ${genreId}`;

/** いまの商品で使われているジャンルID → 商品。 */
export function productsByGenre(products: Product[]): Map<string, Product[]> {
  const map = new Map<string, Product[]>();
  for (const p of products) {
    if (!p.genreId) continue;
    const list = map.get(p.genreId);
    if (list) list.push(p);
    else map.set(p.genreId, [p]);
  }
  return map;
}

export function validPathSet(categories: Category[]): Set<string> {
  const valid = new Set<string>();
  for (const c of categories) for (let d = 1; d <= c.path.length; d++) valid.add(pathKey(c.path.slice(0, d)));
  return valid;
}

export interface GenreApplyResult {
  classifications: Classification[];
  /** 対応表から分類を決めた商品数。 */
  applied: number;
  /** そのうち分類先が変わった商品数。 */
  changed: number;
  /** ユーザーが確定済みのため触らなかった商品数。 */
  skippedConfirmed: number;
  /** 商品にはあるが対応表に無い（または分類先が未設定・無効な）ジャンルID。 */
  unmappedGenres: string[];
  /** ジャンルIDが空の商品数。 */
  withoutGenre: number;
}

/**
 * 対応表に従って商品の分類を決め直す。
 * - ユーザーが確定した分類（confirmed）は変えない
 * - 対応表に無いジャンルの商品は、商品名からの推定（rule）なら未分類に戻し、それ以外はいまの分類を残して要確認にする
 */
export function applyGenreClassification(products: Product[], classifications: Classification[], genreMap: GenreMapping[], categories: Category[]): GenreApplyResult {
  const valid = validPathSet(categories);
  const byGenre = new Map(genreMap.map((m) => [m.genreId, m]));
  const current = new Map(classifications.map((c) => [c.productId, c]));
  const unmapped = new Set<string>();
  let applied = 0;
  let changed = 0;
  let skippedConfirmed = 0;
  let withoutGenre = 0;
  const out: Classification[] = [];

  for (const p of products) {
    const cl = current.get(p.id);
    if (!p.genreId) {
      withoutGenre++;
      if (cl) out.push(cl);
      continue;
    }
    const m = byGenre.get(p.genreId);
    const usable = m?.categoryPath && valid.has(pathKey(m.categoryPath));
    if (!m || !usable) {
      unmapped.add(p.genreId);
      if (cl && !cl.confirmed && cl.source === 'rule') {
        // 商品名からの推定は見当違いのカテゴリーに入りやすいので、対応表に無いジャンルの商品は
        // 推定で埋めずに未分類のままにする（対応表に追加すれば分類される）。
        out.push({
          ...cl,
          categoryPath: null,
          secondaryPaths: cl.categoryPath ? [cl.categoryPath, ...cl.secondaryPaths].slice(0, 3) : cl.secondaryPaths,
          source: 'none',
          needsReview: true,
          reason: `楽天ジャンルID ${p.genreId} が対応表に未登録のため未分類。「ジャンル対応表」で対応先を登録してください。`,
        });
      } else if (cl && !cl.confirmed) {
        const note = `楽天ジャンルID ${p.genreId} が対応表に未登録。`;
        out.push(cl.reason.includes(note) ? cl : { ...cl, needsReview: true, reason: (cl.reason ? cl.reason + ' ' : '') + note });
      } else if (cl) out.push(cl);
      continue;
    }
    if (cl?.confirmed) {
      skippedConfirmed++;
      out.push(cl);
      continue;
    }
    const path = m.categoryPath!;
    const reason = `楽天ジャンル「${m.genrePath.join(' › ') || p.genreId}」（ID ${p.genreId}）→ Amazon「${formatPath(path)}」。${m.reason}`;
    const secondaryPaths = m.secondaryPaths.filter((s) => valid.has(pathKey(s)) && pathKey(s) !== pathKey(path));
    applied++;
    if (!cl || pathKey(cl.categoryPath ?? []) !== pathKey(path)) changed++;
    const same =
      cl && cl.source === 'genre' && pathKey(cl.categoryPath ?? []) === pathKey(path) && cl.needsReview === m.needsReview && cl.reason === reason && cl.secondaryPaths.length === secondaryPaths.length;
    out.push(
      same
        ? cl
        : { productId: p.id, categoryPath: path, secondaryPaths, source: 'genre', confirmed: false, needsReview: m.needsReview, reason, fingerprint: fingerprint(p), updatedAt: now() },
    );
  }
  return { classifications: out, applied, changed, skippedConfirmed, unmappedGenres: [...unmapped].sort(), withoutGenre };
}

export function upsertGenreMapping(list: GenreMapping[], m: GenreMapping): GenreMapping[] {
  return [...list.filter((x) => x.genreId !== m.genreId), { ...m, updatedAt: now() }];
}

// ---------------------------------------------------------------------------
// 対応表ファイル（AI や外部ツールとの受け渡し）
// ---------------------------------------------------------------------------

export interface GenreMapFile {
  kind: 'genre-map';
  schemaVersion: 1;
  exportedAt: string;
  mappings: GenreMapping[];
}

export const genreMapFile = (list: GenreMapping[]): GenreMapFile => ({
  kind: 'genre-map',
  schemaVersion: 1,
  exportedAt: now(),
  mappings: [...list].sort((a, b) => a.genreId.localeCompare(b.genreId)),
});

export interface GenreMapImport {
  genreMap: GenreMapping[];
  added: number;
  updated: number;
  /** ユーザーが手で直した行は上書きしない。 */
  keptManual: number;
  errors: string[];
}

/**
 * 対応表 JSON を取り込む。{ kind: 'genre-map', mappings: [...] } または配列を受け付ける。
 * カテゴリー一覧に無い分類先は取り込まずにエラーとして返す。
 */
export function importGenreMap(raw: unknown, existing: GenreMapping[], categories: Category[]): GenreMapImport {
  const items: unknown = Array.isArray(raw) ? raw : (raw as { mappings?: unknown })?.mappings;
  if (!Array.isArray(items)) throw new Error('対応表JSONの形式が違います（mappings 配列が必要です）。');
  const valid = validPathSet(categories);
  const map = new Map(existing.map((m) => [m.genreId, m]));
  const errors: string[] = [];
  let added = 0;
  let updated = 0;
  let keptManual = 0;
  for (const item of items as Partial<GenreMapping>[]) {
    const genreId = String(item?.genreId ?? '').trim();
    if (!genreId) {
      errors.push('genreId の無い行があります。');
      continue;
    }
    const categoryPath = Array.isArray(item.categoryPath) ? item.categoryPath.map(String) : null;
    if (categoryPath && categories.length && !valid.has(pathKey(categoryPath))) {
      errors.push(`ジャンルID ${genreId}：分類先「${formatPath(categoryPath)}」がカテゴリー一覧にありません。`);
      continue;
    }
    const prev = map.get(genreId);
    if (prev?.source === 'manual') {
      keptManual++;
      continue;
    }
    map.set(genreId, {
      genreId,
      genrePath: Array.isArray(item.genrePath) ? item.genrePath.map(String) : (prev?.genrePath ?? []),
      categoryPath,
      secondaryPaths: (Array.isArray(item.secondaryPaths) ? item.secondaryPaths : []).filter((p) => Array.isArray(p) && (!categories.length || valid.has(pathKey(p)))),
      needsReview: categoryPath ? Boolean(item.needsReview) : true,
      reason: String(item.reason ?? ''),
      source: item.source === 'manual' ? 'manual' : 'ai',
      updatedAt: now(),
    });
    if (prev) updated++;
    else added++;
  }
  return { genreMap: [...map.values()], added, updated, keptManual, errors };
}
