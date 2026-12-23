/**
 * アプリの状態（AppState）の生成・検証・バックアップ・エクスポート。
 * 状態は1つの JSON オブジェクトで、これがそのままバックアップファイルになる。
 */
import { buildCategoryIndex, gradeOf, pathKey, primaryRow } from './categories';
import { STATUS_LABEL, statusOf, unclassified } from './classification';
import { toCsv } from './csv';
import { SCHEMA_VERSION, type AppState, type Classification, type ImportLogEntry } from './types';

export function emptyState(): AppState {
  return {
    kind: 'amazon-category-analyzer',
    schemaVersion: SCHEMA_VERSION,
    categories: [],
    products: [],
    classifications: [],
    archivedClassifications: [],
    research: [],
    candidates: [],
    genreMap: [],
    productMedia: {},
    productSales: {},
    salesAsOf: null,
    settings: { rakutenShopId: '', adcheckUrl: '' },
    imports: { amazon: null, rakuten: null },
    importLog: [],
    updatedAt: new Date().toISOString(),
  };
}

export const hasData = (s: AppState): boolean => s.categories.length > 0 || s.products.length > 0;

/**
 * 外から来た JSON（バックアップ・シード）を検証して AppState にする。
 * 欠けている項目は初期値で補い、商品と分類が1対1になるよう整える。
 */
export function normalizeState(raw: unknown): AppState {
  if (!raw || typeof raw !== 'object') throw new Error('バックアップファイルの形式が違います。');
  const r = raw as Partial<AppState>;
  if (r.kind !== 'amazon-category-analyzer') throw new Error('このアプリのバックアップファイルではありません。');
  if (typeof r.schemaVersion === 'number' && r.schemaVersion > SCHEMA_VERSION) {
    throw new Error('新しいバージョンのアプリで作られたバックアップです。アプリを更新してください。');
  }
  const base = emptyState();
  const s: AppState = {
    ...base,
    ...r,
    schemaVersion: SCHEMA_VERSION,
    categories: Array.isArray(r.categories) ? r.categories : [],
    products: (Array.isArray(r.products) ? r.products : []).map((p) => ({ ...p, genreId: typeof p.genreId === 'string' ? p.genreId : '' })),
    genreMap: Array.isArray(r.genreMap) ? r.genreMap : [],
    classifications: Array.isArray(r.classifications) ? r.classifications : [],
    archivedClassifications: Array.isArray(r.archivedClassifications) ? r.archivedClassifications : [],
    research: Array.isArray(r.research) ? r.research : [],
    candidates: Array.isArray(r.candidates) ? r.candidates : [],
    productMedia: r.productMedia && typeof r.productMedia === 'object' && !Array.isArray(r.productMedia) ? r.productMedia : {},
    productSales: r.productSales && typeof r.productSales === 'object' && !Array.isArray(r.productSales) ? r.productSales : {},
    salesAsOf: typeof r.salesAsOf === 'string' ? r.salesAsOf : null,
    settings: { ...base.settings, ...(r.settings ?? {}) },
    imports: { ...base.imports, ...(r.imports ?? {}) },
    importLog: Array.isArray(r.importLog) ? r.importLog : [],
  };
  s.classifications = alignClassifications(s);
  return s;
}

/** 全商品に分類レコードが1件ずつある状態にする（無ければ未分類を補う）。 */
export function alignClassifications(s: Pick<AppState, 'products' | 'classifications'>): Classification[] {
  const byId = new Map(s.classifications.map((c) => [c.productId, c]));
  return s.products.map((p) => byId.get(p.id) ?? unclassified(p));
}

export function withLog(s: AppState, entry: Omit<ImportLogEntry, 'at'>): AppState {
  const at = new Date().toISOString();
  return { ...s, importLog: [{ at, ...entry }, ...s.importLog].slice(0, 50), updatedAt: at };
}

export const serializeState = (s: AppState): string => JSON.stringify(s, null, 1);

// ---------------------------------------------------------------------------
// エクスポート
// ---------------------------------------------------------------------------

/** 分類済みデータ（1商品1行）。CSV と JSON の両方で同じ内容を出す。 */
export interface ClassifiedRecord {
  productId: string;
  code: string;
  name: string;
  level1: string;
  level2: string;
  level3: string;
  level4: string;
  quality: string;
  grade: string;
  amazonUrl: string;
  status: string;
  source: string;
  confirmed: boolean;
  needsReview: boolean;
  reason: string;
  secondaryPaths: string[][];
  updatedAt: string;
}

export function classifiedRecords(s: AppState): ClassifiedRecord[] {
  const index = buildCategoryIndex(s.categories, s.classifications);
  const byId = new Map(s.classifications.map((c) => [c.productId, c]));
  return s.products.map((p) => {
    const c = byId.get(p.id);
    const path = c?.categoryPath ?? [];
    const node = path.length ? index.nodes.get(pathKey(path)) : undefined;
    const row = node ? primaryRow(node) : undefined;
    return {
      productId: p.id,
      code: p.code,
      name: p.name,
      level1: path[0] ?? '',
      level2: path[1] ?? '',
      level3: path[2] ?? '',
      level4: path[3] ?? '',
      quality: row?.quality ?? '',
      grade: row ? gradeOf(row.quality) : '',
      amazonUrl: row?.url ?? '',
      status: STATUS_LABEL[statusOf(c)],
      source: c?.source ?? 'none',
      confirmed: c?.confirmed ?? false,
      needsReview: c?.needsReview ?? true,
      reason: c?.reason ?? '',
      secondaryPaths: c?.secondaryPaths ?? [],
      updatedAt: c?.updatedAt ?? '',
    };
  });
}

export function classifiedCsv(s: AppState): string {
  const head = ['商品管理番号', '商品番号', '商品名', '第一階層', '第二階層', '第三階層', '第四階層', 'クオリティ', '評価', 'Amazon URL', '分類状態', '分類元', '分類理由', '副カテゴリー候補', '更新日時'];
  const rows = classifiedRecords(s).map((r) => [
    r.productId,
    r.code,
    r.name,
    r.level1,
    r.level2,
    r.level3,
    r.level4,
    r.quality,
    r.grade,
    r.amazonUrl,
    r.status,
    r.source,
    r.reason,
    r.secondaryPaths.map((p) => p.join(' > ')).join(' | '),
    r.updatedAt,
  ]);
  return toCsv([head, ...rows]);
}

export function classifiedJson(s: AppState): string {
  return JSON.stringify({ kind: 'classified-products', schemaVersion: 1, exportedAt: new Date().toISOString(), records: classifiedRecords(s) }, null, 1);
}
