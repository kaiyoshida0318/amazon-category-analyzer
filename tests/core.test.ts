import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addCandidate, marginRate, removeCandidate } from '../src/core/candidates';
import { buildCategoryIndex, diffCategories, gradeOf, parseAmazonCsv, pathKey, summarizeCoverage } from '../src/core/categories';
import {
  applyCategoryImport,
  applyClassificationResults,
  applyProductImport,
  buildClassificationRequest,
  createClassifier,
  manualClassification,
  statusOf,
} from '../src/core/classification';
import { decodeBytes, parseCsv, toCsv } from '../src/core/csv';
import { diffProducts, imageUrl, parseRakutenCsv } from '../src/core/products';
import { buildCategoryRows, researchQueue, upsertResearch } from '../src/core/research';
import { classifiedCsv, classifiedRecords, emptyState, normalizeState, serializeState } from '../src/core/state';
import type { AppState, Product } from '../src/core/types';

const sample = (name: string) => readFileSync(new URL(`../data/sample/${name}`, import.meta.url));
const categories = () => parseAmazonCsv(parseCsv(decodeBytes(sample('amazon_categories.sample.csv')).text)).items;
const products = () => parseRakutenCsv(parseCsv(decodeBytes(sample('rakuten_items.sample.csv')).text)).items;

function sampleState(): AppState {
  const cats = categories();
  const r = applyProductImport({ products: [], classifications: [], archivedClassifications: [] }, products(), {
    classifier: createClassifier(cats),
  });
  return { ...emptyState(), categories: cats, products: r.products, classifications: r.classifications };
}

describe('CSV', () => {
  it('引用符・カンマ・改行・"" を扱える', () => {
    const rows = parseCsv('a,b\r\n"x,1","he said ""hi""\nnext"\r\n\r\nlast,');
    expect(rows).toEqual([
      ['a', 'b'],
      ['x,1', 'he said "hi"\nnext'],
      ['last', ''],
    ]);
  });

  it('toCsv → parseCsv で往復できる', () => {
    const rows = [
      ['商品名', 'メモ'],
      ['時計バンド, 20mm', '改行\nあり "引用"'],
    ];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });

  it('UTF-8（BOM付き）を判定する', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('商品名,価格')]);
    expect(decodeBytes(bytes)).toEqual({ text: '商品名,価格', encoding: 'utf-8' });
  });

  it('Shift-JIS / CP932 を判定する', () => {
    // 「商品名」+ CP932 拡張文字「①」
    const bytes = new Uint8Array([0x8f, 0xa4, 0x95, 0x69, 0x96, 0xbc, 0x87, 0x40]);
    expect(decodeBytes(bytes)).toEqual({ text: '商品名①', encoding: 'shift_jis' });
  });
});

describe('カテゴリー', () => {
  it('階層を保持して読み込む', () => {
    const cats = categories();
    expect(cats).toHaveLength(12);
    expect(cats[2].path).toEqual(['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']);
    expect(cats[0].quality).toBe('A-自己発系の商品');
    expect(cats.every((c) => c.url.startsWith('https://www.amazon.co.jp/'))).toBe(true);
  });

  it('クオリティの大分類', () => {
    expect(gradeOf('A-自己発系の商品')).toBe('A');
    expect(gradeOf('Ｂ-可能性あり')).toBe('B');
    expect(gradeOf('D-ダメ')).toBe('D');
    expect(gradeOf('選択前■')).toBe('未');
    expect(gradeOf('')).toBe('未');
  });

  it('必要な見出しが無ければエラーにする', () => {
    expect(() => parseAmazonCsv([['a', 'b'], ['1', '2']])).toThrow(/見出し/);
  });

  it('親の商品数は配下の合計で、全体と一致する', () => {
    const s = sampleState();
    const index = buildCategoryIndex(s.categories, s.classifications);
    const rootSum = index.roots.reduce((sum, n) => sum + n.count, 0);
    expect(rootSum).toBe(index.classifiedProducts);
    for (const node of index.nodes.values()) {
      const childSum = node.children.reduce((sum, c) => sum + c.count, 0);
      expect(node.count).toBe(node.own + childSum);
    }
    // 第四階層まで到達できる
    expect(index.nodes.get(pathKey(['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']))?.depth).toBe(4);
  });

  it('進出済み＋未進出＝ユニークカテゴリー数', () => {
    const s = sampleState();
    const cov = summarizeCoverage(buildCategoryIndex(s.categories, s.classifications));
    expect(cov.registeredRows).toBe(12);
    expect(cov.covered + cov.uncovered).toBe(cov.uniquePaths);
    expect(cov.uncovered).toBeGreaterThan(0);
  });

  it('重複パスの行は1カテゴリーとして数える', () => {
    const cats = [...categories(), { id: 99, path: ['ギター', '弦'], url: 'https://example.com/x', quality: 'A-外部の商品' }];
    const index = buildCategoryIndex(cats, []);
    expect(summarizeCoverage(index)).toMatchObject({ registeredRows: 13, uniquePaths: 12 });
  });
});

describe('楽天商品', () => {
  it('SKU 行を重複して数えない', () => {
    const r = parseRakutenCsv(parseCsv(decodeBytes(sample('rakuten_items.sample.csv')).text));
    expect(r.items).toHaveLength(5);
    expect(r.rowCount).toBe(10);
    expect(r.items[0]).toMatchObject({ id: 'sample-001', code: 'wat-01', skuCount: 2, imagePath: '/sample/wat-01.jpg' });
    expect(r.items[0].name).toContain('時計バンド');
  });

  it('画像 URL は店舗URL名があるときだけ作る', () => {
    const p = products()[0];
    expect(imageUrl(p, { rakutenShopId: '' })).toBeNull();
    expect(imageUrl(p, { rakutenShopId: 'my-shop' })).toBe('https://image.rakuten.co.jp/my-shop/cabinet/sample/wat-01.jpg');
    expect(imageUrl({ ...p, imagePath: 'https://example.com/a.jpg' }, { rakutenShopId: '' })).toBe('https://example.com/a.jpg');
  });

  it('新規・削除・変更を検出する', () => {
    const before = products();
    const after: Product[] = [
      ...before.slice(1).map((p) => (p.id === 'sample-002' ? { ...p, name: p.name + ' 新色' } : p)),
      { id: 'sample-006', code: 'gt-01', name: 'ギター ピック 6枚', imagePath: '', skuCount: 0 },
    ];
    const d = diffProducts(before, after);
    expect(d.added.map((p) => p.id)).toEqual(['sample-006']);
    expect(d.removed.map((p) => p.id)).toEqual(['sample-001']);
    expect(d.changed.map((c) => c.after.id)).toEqual(['sample-002']);
    expect(d.unchanged).toBe(3);
  });
});

describe('分類', () => {
  it('ルール分類は深い階層を選び、理由を残す', () => {
    const s = sampleState();
    const byId = new Map(s.classifications.map((c) => [c.productId, c]));
    expect(byId.get('sample-002')?.categoryPath).toEqual(['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']);
    expect(byId.get('sample-003')?.categoryPath).toEqual(['ゲーム', 'Nintendo Switch', 'アクセサリ', 'スティックカバー']);
    expect(byId.get('sample-001')?.categoryPath).toEqual(['ファッション', '時計バンド']);
    expect(byId.get('sample-002')?.reason).toContain('ネクタイ');
    expect(byId.get('sample-002')?.source).toBe('rule');
  });

  it('判断できない商品は未分類・要確認になる', () => {
    const s = sampleState();
    const c = s.classifications.find((x) => x.productId === 'sample-005')!;
    expect(c.categoryPath).toBeNull();
    expect(statusOf(c)).toBe('unclassified');
    expect(s.classifications).toHaveLength(s.products.length);
  });

  it('CSV 更新後も手動で確定した分類を引き継ぐ', () => {
    const s = sampleState();
    const target = s.products.find((p) => p.id === 'sample-005')!;
    const manual = manualClassification(
      target,
      { categoryPath: ['ホーム＆キッチン', '収納用品'], secondaryPaths: [], reason: '手動で確定', confirmed: true },
      s.classifications.find((c) => c.productId === target.id),
    );
    const edited = s.classifications.map((c) => (c.productId === target.id ? manual : c));

    // 商品名が変わり、新規商品が1件増え、1件消える
    const incoming: Product[] = [
      ...s.products.filter((p) => p.id !== 'sample-001').map((p) => (p.id === 'sample-005' ? { ...p, name: p.name + ' 改' } : p)),
      { id: 'sample-006', code: 'gt-01', name: 'ギター ピック 6枚', imagePath: '', skuCount: 0 },
    ];
    const r = applyProductImport({ products: s.products, classifications: edited, archivedClassifications: [] }, incoming, {
      classifier: createClassifier(s.categories),
    });
    const kept = r.classifications.find((c) => c.productId === 'sample-005')!;
    expect(kept.categoryPath).toEqual(['ホーム＆キッチン', '収納用品']);
    expect(kept.confirmed).toBe(true);
    expect(statusOf(kept)).toBe('confirmed');
    // 新規商品だけが分類対象になる
    expect(r.pendingIds).toEqual(['sample-006']);
    expect(r.classifications.find((c) => c.productId === 'sample-006')?.categoryPath).toEqual(['ギター', 'ピック']);
    expect(r.classifications).toHaveLength(incoming.length);
    // 消えた商品の分類は退避され、戻ってきたら復元される
    expect(r.archivedClassifications.map((c) => c.productId)).toEqual(['sample-001']);
    const back = applyProductImport(r, [...incoming, s.products[0]]);
    expect(back.restoredIds).toEqual(['sample-001']);
    expect(back.classifications.find((c) => c.productId === 'sample-001')?.categoryPath).toEqual(['ファッション', '時計バンド']);
    expect(back.pendingIds).toEqual([]);
  });

  it('内容が変わった推定分類は分類先を残して要確認にする', () => {
    const s = sampleState();
    const incoming = s.products.map((p) => (p.id === 'sample-002' ? { ...p, name: 'ネクタイ ブルー リニューアル' } : p));
    const r = applyProductImport(s, incoming);
    const c = r.classifications.find((x) => x.productId === 'sample-002')!;
    expect(c.categoryPath?.[3]).toBe('ネクタイ');
    expect(c.needsReview).toBe(true);
    expect(r.pendingIds).toEqual(['sample-002']);
  });

  it('カテゴリー CSV 更新：No が変わっても引き継ぎ、消えたパスは上位へ移す', () => {
    const s = sampleState();
    const renumbered = s.categories
      .filter((c) => pathKey(c.path) !== pathKey(['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']))
      .map((c, i) => ({ ...c, id: 500 + i }));
    const r = applyCategoryImport(s.classifications, renumbered);
    expect(r.affectedIds).toEqual(['sample-002']);
    const moved = r.classifications.find((c) => c.productId === 'sample-002')!;
    expect(moved.categoryPath).toEqual(['ファッション', 'メンズ', '服＆ファッション小物']);
    expect(moved.needsReview).toBe(true);
    expect(r.classifications.find((c) => c.productId === 'sample-001')?.categoryPath).toEqual(['ファッション', '時計バンド']);
    expect(diffCategories(s.categories, renumbered).removed).toHaveLength(1);
  });

  it('AI 分類依頼 JSON と結果の取り込み（確定済みは上書きしない）', () => {
    const s = sampleState();
    const req = buildClassificationRequest(s.products, s.classifications, s.categories, ['sample-005']);
    expect(req.products.map((p) => p.productId)).toEqual(['sample-005']);
    expect(req.categories).toHaveLength(12);

    const confirmed = s.classifications.map((c) => (c.productId === 'sample-001' ? { ...c, confirmed: true } : c));
    const r = applyClassificationResults(
      {
        kind: 'classification-result',
        results: [
          { productId: 'sample-005', categoryPath: ['ホーム＆キッチン', '掃除用品', 'ブラシ'], reason: 'AI判定', needsReview: true },
          { productId: 'sample-001', categoryId: 12 },
          { productId: 'sample-004', categoryPath: ['存在しない'] },
          { productId: 'nope', categoryId: 1 },
        ],
      },
      s.products,
      confirmed,
      s.categories,
    );
    expect(r.applied).toBe(1);
    expect(r.skippedConfirmed).toBe(1);
    expect(r.errors).toHaveLength(2);
    const c = r.classifications.find((x) => x.productId === 'sample-005')!;
    expect(c).toMatchObject({ source: 'ai', needsReview: true, confirmed: false });
    expect(statusOf(c)).toBe('review');
  });
});

describe('リサーチ・商品候補', () => {
  it('ステータスとメモを保存し、初期値に戻すと記録を消す', () => {
    const path = ['ギター', '弦'];
    let list = upsertResearch([], path, { status: '調査中' });
    list = upsertResearch(list, path, { memo: '競合少なめ' });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: '調査中', memo: '競合少なめ' });
    list = upsertResearch(list, path, { status: '未着手', memo: '' });
    expect(list).toHaveLength(0);
  });

  it('未進出の A・B カテゴリーを優先順に並べる', () => {
    const s = sampleState();
    const rows = buildCategoryRows(buildCategoryIndex(s.categories, s.classifications), upsertResearch([], ['ギター', 'ピック'], { status: '見送り' }));
    const q = researchQueue(rows);
    expect(q.length).toBeGreaterThan(0);
    expect(q.every((r) => !r.covered && (r.grade === 'A' || r.grade === 'B'))).toBe(true);
    expect(q.some((r) => r.path.join('/') === 'ギター/ピック')).toBe(false);
    expect(q[0].grade).toBe('A');
  });

  it('商品候補の追加・削除と粗利率', () => {
    let list = addCandidate([], { title: ' 候補A ', categoryPath: ['ギター', '弦'], price: 2000, cost: 500 });
    expect(list[0]).toMatchObject({ title: '候補A', status: '候補', createdBy: 'manual' });
    expect(marginRate(list[0])).toBe(75);
    expect(marginRate({ price: null, cost: 100 })).toBeNull();
    list = removeCandidate(list, list[0].id);
    expect(list).toHaveLength(0);
  });
});

describe('バックアップ・エクスポート', () => {
  it('バックアップ JSON から復元できる', () => {
    const s = sampleState();
    const restored = normalizeState(JSON.parse(serializeState(s)));
    expect(restored.products).toEqual(s.products);
    expect(restored.classifications).toEqual(s.classifications);
    expect(restored.categories).toEqual(s.categories);
  });

  it('別形式の JSON は拒否し、欠けた分類は未分類で補う', () => {
    expect(() => normalizeState({ foo: 1 })).toThrow();
    const s = sampleState();
    const restored = normalizeState({ ...s, classifications: s.classifications.slice(1) });
    expect(restored.classifications).toHaveLength(s.products.length);
    expect(restored.classifications[0].categoryPath).toBeNull();
  });

  it('分類済みデータは1商品1行で、URL とクオリティが付く', () => {
    const s = sampleState();
    const recs = classifiedRecords(s);
    expect(recs).toHaveLength(s.products.length);
    const tie = recs.find((r) => r.productId === 'sample-002')!;
    expect(tie).toMatchObject({ level4: 'ネクタイ', grade: 'B', quality: 'B-可能性あり' });
    expect(tie.amazonUrl).toMatch(/^https:\/\/www\.amazon\.co\.jp\//);
    expect(parseCsv(classifiedCsv(s))).toHaveLength(s.products.length + 1);
  });
});

describe('商品画像（ADcheck連携）', async () => {
  const { extractAdcheckMedia, mergeMedia, parseAdcheckUrl } = await import('../src/core/media');

  it('画面のURLからデータファイルのURLを作る', () => {
    expect(parseAdcheckUrl('https://example.github.io/adcheck/?shop=my-shop')).toEqual({
      shop: 'my-shop',
      dataUrl: 'https://example.github.io/adcheck/data/my-shop/rpp_data.json',
    });
    expect(parseAdcheckUrl('https://example.github.io/adcheck/index.html?shop=a1')?.dataUrl).toBe('https://example.github.io/adcheck/data/a1/rpp_data.json');
    expect(parseAdcheckUrl('https://example.github.io/adcheck/')).toBeNull();
    expect(parseAdcheckUrl('http://example.github.io/adcheck/?shop=a')).toBeNull();
    expect(parseAdcheckUrl('https://example.github.io/adcheck/?shop=../x')).toBeNull();
    expect(parseAdcheckUrl('not a url')).toBeNull();
  });

  it('手動登録の画像と名前を優先し、URLでない値は捨てる', () => {
    const media = extractAdcheckMedia({
      productCache: {
        'sample-001': { name: 'API名', img: 'https://thumbnail.example/a.jpg', manualImg: 'https://shop.example/manual.jpg', manualName: '時計バンド' },
        'sample-002': { name: 'ネクタイ', img: 'https://thumbnail.example/b.jpg' },
        'sample-003': { name: '名前だけ', img: null },
        'sample-004': { img: 'javascript:alert(1)' },
      },
    });
    expect(media['sample-001']).toEqual({ image: 'https://shop.example/manual.jpg', label: '時計バンド' });
    expect(media['sample-002']).toEqual({ image: 'https://thumbnail.example/b.jpg', label: 'ネクタイ' });
    expect(media['sample-003']).toEqual({ image: '', label: '名前だけ' });
    expect(media['sample-004']).toBeUndefined();
    expect(() => extractAdcheckMedia({})).toThrow(/productCache/);
  });

  it('現在の商品にだけ取り込み、画像は楽天CSVのパスより優先する', () => {
    const list = products();
    const r = mergeMedia(list, {}, { 'sample-001': { image: 'https://shop.example/1.jpg', label: '時計バンド' }, 'other-shop-item': { image: 'https://x.example/z.jpg', label: 'z' } });
    expect(Object.keys(r.media)).toEqual(['sample-001']);
    expect(r.withImage).toBe(1);
    expect(r.changed).toBe(1);
    expect(r.missing).toHaveLength(4);
    expect(imageUrl(list[0], { rakutenShopId: 'my-shop' }, r.media)).toBe('https://shop.example/1.jpg');
    expect(imageUrl(list[1], { rakutenShopId: 'my-shop' }, r.media)).toBe('https://image.rakuten.co.jp/my-shop/cabinet/sample/fas-01.jpg');
    // 再取り込みで ADcheck 側から消えていても、取り込み済みの画像は残す
    const again = mergeMedia(list, r.media, {});
    expect(again.media['sample-001'].image).toBe('https://shop.example/1.jpg');
    expect(again.changed).toBe(0);
  });
});
