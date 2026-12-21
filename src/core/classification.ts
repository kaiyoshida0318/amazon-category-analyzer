/**
 * 商品分類モジュール。
 * - ルールベースの分類候補の提示（新規商品用。外部 AI なしで動く）
 * - CSV 更新時の分類の引き継ぎ
 * - 外部 AI との受け渡し（分類依頼 JSON の出力、分類結果 JSON の取り込み）
 */
import { pathKey, formatPath } from './categories';
import { diffProducts, fingerprint, type ProductDiff } from './products';
import type { Category, Classification, ClassificationStatus, Product } from './types';

export const now = (): string => new Date().toISOString();

export function statusOf(c: Classification | undefined): ClassificationStatus {
  if (!c || !c.categoryPath) return 'unclassified';
  if (c.confirmed) return 'confirmed';
  return c.needsReview ? 'review' : 'estimated';
}

export const STATUS_LABEL: Record<ClassificationStatus, string> = {
  confirmed: '確定',
  estimated: 'AI推定',
  review: '要確認',
  unclassified: '未分類',
};

export function unclassified(product: Product, reason = '未分類の新規商品です。'): Classification {
  return {
    productId: product.id,
    categoryPath: null,
    secondaryPaths: [],
    source: 'none',
    confirmed: false,
    needsReview: true,
    reason,
    fingerprint: fingerprint(product),
    updatedAt: now(),
  };
}

// ---------------------------------------------------------------------------
// ルールベース分類
// ---------------------------------------------------------------------------

/** 比較用に正規化する（全角半角・大文字小文字・ひらがな→カタカナ）。 */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}

/** どのカテゴリーにも現れやすく、単独では判断材料にならない語。 */
const GENERIC_TERMS = new Set(
  ['用品', 'その他', 'アクセサリ', 'アクセサリー', 'ケース', 'セット', 'パーツ', 'カバー', 'グッズ', '小物', '本体', '関連', '部品', '雑貨', 'メンズ', 'レディース', 'キッズ', 'ホーム', '収納'].map(
    normalizeText,
  ),
);

function termsOf(name: string): string[] {
  return normalizeText(name)
    .split(/[\s・&＆/／、,，()（）［］\[\]「」〈〉【】:：+＋-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export interface Suggestion {
  path: string[];
  score: number;
  /** 商品名と一致したカテゴリー側の語。 */
  matched: string[];
}

export interface Classifier {
  suggest(product: Pick<Product, 'name' | 'code'>, limit?: number): Suggestion[];
  classify(product: Product): Classification;
}

/**
 * カテゴリー名の語が商品名に含まれるかで候補を点数化する簡易分類器。
 * 末端の階層名の一致を重く、上位階層名の一致を軽く評価する。
 * 精度は限定的なので、結果は「AI推定」ではなく要確認として扱うのが基本。
 */
export function createClassifier(categories: Category[]): Classifier {
  const unique = new Map<string, string[]>();
  for (const c of categories) if (!unique.has(pathKey(c.path))) unique.set(pathKey(c.path), c.path);
  const entries = [...unique.values()].map((path) => ({
    path,
    levels: path.map((name) => termsOf(name)),
  }));

  function suggest(product: Pick<Product, 'name' | 'code'>, limit = 5): Suggestion[] {
    const text = normalizeText(product.name);
    const out: Suggestion[] = [];
    for (const e of entries) {
      let score = 0;
      let leafScore = 0;
      const matched: string[] = [];
      e.levels.forEach((terms, i) => {
        const isLeaf = i === e.levels.length - 1;
        for (const t of terms) {
          if (!text.includes(t)) continue;
          const generic = GENERIC_TERMS.has(t);
          const s = Math.pow(t.length, 1.3) * (generic ? 0.25 : 1) * (isLeaf ? 3 : 1);
          score += s;
          if (isLeaf) leafScore += s;
          if (!matched.includes(t)) matched.push(t);
        }
      });
      if (leafScore <= 0) continue;
      // 同点なら深い階層を優先
      out.push({ path: e.path, score: score + e.path.length * 0.01, matched });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit);
  }

  function classify(product: Product): Classification {
    const s = suggest(product, 4);
    if (s.length === 0) {
      return unclassified(product, '商品名と一致するカテゴリー名が見つかりませんでした。手動で分類してください。');
    }
    const [top, second] = s;
    const clear = top.score >= 12 && (!second || top.score / second.score >= 1.4);
    const words = top.matched.map((m) => `「${m}」`).join('');
    return {
      productId: product.id,
      categoryPath: top.path,
      secondaryPaths: s.slice(1, 3).map((x) => x.path),
      source: 'rule',
      confirmed: false,
      needsReview: !clear,
      reason:
        `商品名の${words}がカテゴリー名と一致（ルール判定）。` +
        (clear ? '' : second ? `ほかに ${formatPath(second.path)} も候補。` : '一致が弱いため要確認。'),
      fingerprint: fingerprint(product),
      updatedAt: now(),
    };
  }

  return { suggest, classify };
}

// ---------------------------------------------------------------------------
// CSV 更新時の引き継ぎ
// ---------------------------------------------------------------------------

export interface ProductImportResult {
  products: Product[];
  classifications: Classification[];
  archivedClassifications: Classification[];
  diff: ProductDiff;
  /** 今回新しく分類が必要になった商品 ID（新規＋内容変更）。 */
  pendingIds: string[];
  /** アーカイブから分類を復元した商品 ID。 */
  restoredIds: string[];
}

/**
 * 楽天商品 CSV の差し替え。全商品を再分類せず、次の方針で引き継ぐ。
 * - 変更なし：分類をそのまま維持
 * - 内容変更：確定済みは維持。推定は分類先を残したまま要確認にする
 * - 新規：過去に分類があれば復元。なければ autoClassify に応じてルール分類または未分類
 * - 削除：分類をアーカイブに退避（商品が戻れば復元）
 */
export function applyProductImport(
  current: { products: Product[]; classifications: Classification[]; archivedClassifications: Classification[] },
  incoming: Product[],
  opts: { classifier?: Classifier | null } = {},
): ProductImportResult {
  const diff = diffProducts(current.products, incoming);
  const active = new Map(current.classifications.map((c) => [c.productId, c]));
  const archive = new Map(current.archivedClassifications.map((c) => [c.productId, c]));
  const changedIds = new Set(diff.changed.map((c) => c.after.id));
  const pendingIds: string[] = [];
  const restoredIds: string[] = [];
  const out: Classification[] = [];

  // CSV に列が無くて空になった項目（ジャンルID・画像パス）は、前回の値を引き継ぐ
  const previous = new Map(current.products.map((p) => [p.id, p]));
  incoming = incoming.map((p) => {
    const old = previous.get(p.id);
    return old && ((!p.genreId && old.genreId) || (!p.imagePath && old.imagePath)) ? { ...p, genreId: p.genreId || old.genreId, imagePath: p.imagePath || old.imagePath } : p;
  });

  for (const p of incoming) {
    const fp = fingerprint(p);
    const existing = active.get(p.id);
    if (existing) {
      if (changedIds.has(p.id) && !existing.confirmed) {
        pendingIds.push(p.id);
        out.push({
          ...existing,
          needsReview: true,
          fingerprint: fp,
          reason: appendOnce(existing.reason, '商品名・商品番号が更新されたため再確認が必要。'),
          updatedAt: now(),
        });
      } else {
        out.push({ ...existing, fingerprint: fp });
      }
      continue;
    }
    const archived = archive.get(p.id);
    if (archived) {
      archive.delete(p.id);
      restoredIds.push(p.id);
      const same = archived.fingerprint === fp;
      out.push({
        ...archived,
        fingerprint: fp,
        needsReview: archived.confirmed ? archived.needsReview : archived.needsReview || !same,
        updatedAt: now(),
      });
      if (!same && !archived.confirmed) pendingIds.push(p.id);
      continue;
    }
    pendingIds.push(p.id);
    out.push(opts.classifier ? opts.classifier.classify(p) : unclassified(p));
  }

  for (const p of diff.removed) {
    const c = active.get(p.id);
    if (c) archive.set(p.id, c);
  }

  return {
    products: incoming,
    classifications: out,
    archivedClassifications: [...archive.values()],
    diff,
    pendingIds,
    restoredIds,
  };
}

function appendOnce(text: string, note: string): string {
  return text.includes(note) ? text : (text ? text + ' ' : '') + note;
}

export interface CategoryImportResult {
  classifications: Classification[];
  /** 分類先のパスが消えたため付け替え・解除した商品 ID。 */
  affectedIds: string[];
}

/**
 * Amazon カテゴリー CSV の差し替え。分類はパスで保持しているので、
 * No が振り直されても引き継がれる。パスが消えた場合は残っている最も近い上位階層へ移し、
 * それも無ければ未分類に戻す。どちらも要確認にする。
 */
export function applyCategoryImport(classifications: Classification[], incoming: Category[]): CategoryImportResult {
  const valid = new Set<string>();
  for (const c of incoming) for (let d = 1; d <= c.path.length; d++) valid.add(pathKey(c.path.slice(0, d)));
  const affectedIds: string[] = [];
  const out = classifications.map((cl) => {
    const secondaryPaths = cl.secondaryPaths.filter((p) => valid.has(pathKey(p)));
    if (!cl.categoryPath || valid.has(pathKey(cl.categoryPath))) {
      return secondaryPaths.length === cl.secondaryPaths.length ? cl : { ...cl, secondaryPaths };
    }
    affectedIds.push(cl.productId);
    let path: string[] | null = cl.categoryPath.slice(0, -1);
    while (path && path.length > 0 && !valid.has(pathKey(path))) path = path.slice(0, -1);
    if (path && path.length === 0) path = null;
    const before = formatPath(cl.categoryPath);
    return {
      ...cl,
      categoryPath: path,
      secondaryPaths,
      source: path ? cl.source : ('none' as const),
      confirmed: false,
      needsReview: true,
      reason: appendOnce(cl.reason, `カテゴリーCSVの更新で「${before}」が無くなったため${path ? '上位階層へ移動' : '未分類に変更'}。`),
      updatedAt: now(),
    };
  });
  return { classifications: out, affectedIds };
}

// ---------------------------------------------------------------------------
// 手動編集
// ---------------------------------------------------------------------------

export function manualClassification(
  product: Product,
  input: { categoryPath: string[] | null; secondaryPaths: string[][]; reason: string; confirmed: boolean },
  previous?: Classification,
): Classification {
  const changedCategory = pathKey(input.categoryPath ?? []) !== pathKey(previous?.categoryPath ?? []);
  return {
    productId: product.id,
    categoryPath: input.categoryPath,
    secondaryPaths: input.secondaryPaths.filter((p) => pathKey(p) !== pathKey(input.categoryPath ?? [])),
    source: !input.categoryPath ? 'none' : changedCategory || input.confirmed ? 'manual' : (previous?.source ?? 'manual'),
    confirmed: input.categoryPath ? input.confirmed : false,
    needsReview: input.categoryPath ? !input.confirmed : true,
    reason: input.reason,
    fingerprint: fingerprint(product),
    updatedAt: now(),
  };
}

// ---------------------------------------------------------------------------
// 外部 AI との受け渡し
// ---------------------------------------------------------------------------

export interface ClassificationRequest {
  kind: 'classification-request';
  schemaVersion: 1;
  createdAt: string;
  instructions: string;
  products: { productId: string; code: string; name: string; currentCategoryPath: string[] | null; ruleSuggestions: string[][] }[];
  categories: { id: number; path: string[]; quality: string }[];
}

/** 未分類・要確認など指定した商品だけを AI に渡すための JSON を作る。 */
export function buildClassificationRequest(
  products: Product[],
  classifications: Classification[],
  categories: Category[],
  targetIds: string[],
): ClassificationRequest {
  const byId = new Map(classifications.map((c) => [c.productId, c]));
  const target = new Set(targetIds);
  const classifier = createClassifier(categories);
  return {
    kind: 'classification-request',
    schemaVersion: 1,
    createdAt: now(),
    instructions:
      '各商品について categories の中から最も適切な path を1つ選び、classification-result 形式の JSON で返してください。' +
      '可能な限り深い階層を選び、迷う場合は needsReview を true にして secondaryPaths に候補を入れてください。',
    products: products
      .filter((p) => target.has(p.id))
      .map((p) => ({
        productId: p.id,
        code: p.code,
        name: p.name,
        currentCategoryPath: byId.get(p.id)?.categoryPath ?? null,
        ruleSuggestions: classifier.suggest(p, 5).map((s) => s.path),
      })),
    categories: categories.map((c) => ({ id: c.id, path: c.path, quality: c.quality })),
  };
}

export interface ClassificationResultItem {
  productId: string;
  categoryPath?: string[];
  categoryId?: number;
  secondaryPaths?: string[][];
  reason?: string;
  needsReview?: boolean;
}

export interface ApplyResultSummary {
  classifications: Classification[];
  applied: number;
  skippedConfirmed: number;
  errors: string[];
}

/**
 * AI が返した分類結果を取り込む。ユーザーが確定した分類は上書きしない。
 * 受け付ける形式：{ kind: 'classification-result', results: [...] } または結果の配列。
 */
export function applyClassificationResults(
  raw: unknown,
  products: Product[],
  classifications: Classification[],
  categories: Category[],
): ApplyResultSummary {
  const items: unknown = Array.isArray(raw) ? raw : (raw as { results?: unknown })?.results;
  if (!Array.isArray(items)) throw new Error('分類結果JSONの形式が違います（results 配列が必要です）。');
  const productById = new Map(products.map((p) => [p.id, p]));
  const validPaths = new Set<string>();
  for (const c of categories) for (let d = 1; d <= c.path.length; d++) validPaths.add(pathKey(c.path.slice(0, d)));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const next = new Map(classifications.map((c) => [c.productId, c]));
  const errors: string[] = [];
  let applied = 0;
  let skippedConfirmed = 0;
  for (const item of items as ClassificationResultItem[]) {
    const product = productById.get(String(item?.productId ?? ''));
    if (!product) {
      errors.push(`商品管理番号 ${String(item?.productId)} は現在の商品一覧にありません。`);
      continue;
    }
    const path = Array.isArray(item.categoryPath) ? item.categoryPath.map(String) : catById.get(Number(item.categoryId))?.path;
    if (!path || !validPaths.has(pathKey(path))) {
      errors.push(`${product.code || product.id}：指定されたカテゴリーがカテゴリー一覧にありません。`);
      continue;
    }
    if (next.get(product.id)?.confirmed) {
      skippedConfirmed++;
      continue;
    }
    next.set(product.id, {
      productId: product.id,
      categoryPath: path,
      secondaryPaths: (item.secondaryPaths ?? []).filter((p) => Array.isArray(p) && validPaths.has(pathKey(p))),
      source: 'ai',
      confirmed: false,
      needsReview: Boolean(item.needsReview),
      reason: String(item.reason ?? 'AIによる推定分類。'),
      fingerprint: fingerprint(product),
      updatedAt: now(),
    });
    applied++;
  }
  return { classifications: products.map((p) => next.get(p.id) ?? unclassified(p)), applied, skippedConfirmed, errors };
}
