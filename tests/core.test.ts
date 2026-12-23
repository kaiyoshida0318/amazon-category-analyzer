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
      { id: 'sample-006', code: 'gt-01', name: 'ギター ピック 6枚', imagePath: '', skuCount: 0, genreId: '' },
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
      { id: 'sample-006', code: 'gt-01', name: 'ギター ピック 6枚', imagePath: '', skuCount: 0, genreId: '' },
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

describe('ランキングへのリンク', async () => {
  const { rankingLink } = await import('../src/core/categories');
  const B = 'https://www.amazon.co.jp/gp/bestsellers';
  const cat = (id: number, path: string[], url: string) => ({ id, path, url, quality: '' });

  it('CSVに行があればそのURL、無い親は子のrefから推定する', () => {
    const index = buildCategoryIndex(
      [
        cat(1, ['ギター', 'エレキギター'], `${B}/musical-instruments/111/ref=zg_bs_nav_musical-instruments_2_999`),
        cat(2, ['ギター', 'ベースギター'], `${B}/musical-instruments/112/ref=zg_bs_nav_musical-instruments_2_999`),
        cat(3, ['薬局', '衛生用品', 'マスク'], `${B}/hpc/333/ref=zg_bs_nav_hpc_2_222`),
        cat(4, ['薬局', '衛生用品'], `${B}/hpc/222/ref=zg_bs_nav_hpc_1`),
      ],
      [],
    );
    const node = (...p: string[]) => index.nodes.get(pathKey(p))!;
    expect(rankingLink(node('ギター', 'エレキギター'))).toEqual({ url: `${B}/musical-instruments/111/ref=zg_bs_nav_musical-instruments_2_999`, derived: false });
    // 中カテゴリー相当の第一階層：子の ref が指す親ページ
    expect(rankingLink(node('ギター'))).toEqual({ url: `${B}/musical-instruments/999`, derived: true });
    // 大カテゴリーの第一階層：子の ref が部門トップを指す
    expect(rankingLink(node('薬局'))).toEqual({ url: `${B}/hpc`, derived: true });
  });

  it('階層が食い違う子からは推定せず、別カテゴリーへ飛ばさない', () => {
    const index = buildCategoryIndex([cat(1, ['服', '時計バンド'], `${B}/fashion/333/ref=zg_bs_nav_fashion_3_777`)], []);
    expect(rankingLink(index.nodes.get(pathKey(['服']))!)).toBeNull();
  });

  it('配下が多く同じ部門に集まる第一階層は部門トップにする', () => {
    const rows = Array.from({ length: 40 }, (_, i) => cat(i + 1, ['服', `中${i % 4}`, `小${i}`], `${B}/fashion/${1000 + i}/ref=zg_bs_nav_fashion_3_${500 + (i % 4)}`));
    const index = buildCategoryIndex(rows, []);
    expect(rankingLink(index.nodes.get(pathKey(['服']))!)).toEqual({ url: `${B}/fashion`, derived: true });
    // 第二階層は子の ref から
    expect(rankingLink(index.nodes.get(pathKey(['服', '中1']))!)).toEqual({ url: `${B}/fashion/501`, derived: true });
  });
});

describe('楽天ジャンル対応表', async () => {
  const { applyGenreClassification, importGenreMap, productsByGenre, upsertGenreMapping, genreMapFile } = await import('../src/core/genres');
  const mapping = (genreId: string, categoryPath: string[] | null, extra: Record<string, unknown> = {}) => ({
    genreId,
    genrePath: ['楽天', `ジャンル${genreId}`],
    categoryPath,
    secondaryPaths: [] as string[][],
    needsReview: false,
    reason: '名称が一致。',
    source: 'ai' as const,
    updatedAt: '',
    ...extra,
  });
  const MAP = [
    mapping('900001', ['ファッション', '時計バンド']),
    mapping('900002', ['ファッション', 'メンズ', '服＆ファッション小物'], { needsReview: true, secondaryPaths: [['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']] }),
    mapping('900003', ['ゲーム', 'Nintendo Switch', 'アクセサリ']),
    mapping('900004', ['ドラッグストア', 'フットケア', 'インソール']),
  ];

  it('商品CSVからジャンルIDを読み、SKU行では数えない', () => {
    const list = products();
    expect(list.map((p) => p.genreId)).toEqual(['900001', '900002', '900003', '900004', '900099']);
    expect(productsByGenre(list).get('900001')).toHaveLength(1);
  });

  it('対応表どおりに分類し、同じジャンルは同じ分類先になる', () => {
    const s = sampleState();
    const r = applyGenreClassification(s.products, s.classifications, MAP, s.categories);
    const of = (id: string) => r.classifications.find((c) => c.productId === id)!;
    expect(r.applied).toBe(4);
    expect(of('sample-002')).toMatchObject({ categoryPath: ['ファッション', 'メンズ', '服＆ファッション小物'], source: 'genre', needsReview: true, confirmed: false });
    expect(of('sample-002').reason).toContain('ID 900002');
    expect(of('sample-002').secondaryPaths).toEqual([['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']]);
    expect(of('sample-003').categoryPath).toEqual(['ゲーム', 'Nintendo Switch', 'アクセサリ']);
    // 商品名ルールでは第四階層に入っていた2商品だけ、分類先が変わる
    expect(r.changed).toBe(2);
    // 対応表に無いジャンルは、商品名からの推定で埋めずに未分類・要確認
    expect(r.unmappedGenres).toEqual(['900099']);
    expect(of('sample-005').needsReview).toBe(true);
    expect(of('sample-005').reason).toContain('900099');
    // もう一度かけても結果は変わらない
    const again = applyGenreClassification(s.products, r.classifications, MAP, s.categories);
    expect(again.changed).toBe(0);
    expect(again.classifications).toEqual(r.classifications);
    // 集計の整合性は保たれる
    expect(buildCategoryIndex(s.categories, r.classifications).roots.reduce((n, x) => n + x.count, 0)).toBe(4);
  });

  it('個別に確定した商品は対応表で上書きしない', () => {
    const s = sampleState();
    const fixed = s.classifications.map((c) => (c.productId === 'sample-001' ? { ...c, categoryPath: ['ギター', '弦'], confirmed: true, needsReview: false, source: 'manual' as const } : c));
    const r = applyGenreClassification(s.products, fixed, MAP, s.categories);
    expect(r.skippedConfirmed).toBe(1);
    expect(r.classifications.find((c) => c.productId === 'sample-001')?.categoryPath).toEqual(['ギター', '弦']);
  });

  it('対応表に無いジャンルの商品は、商品名からの推定を使わず未分類にする', () => {
    const s = sampleState();
    // sample-002 は商品名ルールでネクタイに入っている。対応表から 900002 を外すと未分類に戻る
    const r = applyGenreClassification(s.products, s.classifications, MAP.filter((m) => m.genreId !== '900002'), s.categories);
    const c = r.classifications.find((x) => x.productId === 'sample-002')!;
    expect(c).toMatchObject({ categoryPath: null, source: 'none', needsReview: true });
    expect(c.reason).toContain('900002');
    // 推定していた先は副候補として残す
    expect(c.secondaryPaths[0]).toEqual(['ファッション', 'メンズ', '服＆ファッション小物', 'ネクタイ']);
    // AI や手動の分類は消さない
    const ai = s.classifications.map((x) => (x.productId === 'sample-002' ? { ...x, source: 'ai' as const } : x));
    expect(applyGenreClassification(s.products, ai, [], s.categories).classifications.find((x) => x.productId === 'sample-002')?.categoryPath).not.toBeNull();
  });

  it('カテゴリー一覧に無い分類先は使わない', () => {
    const s = sampleState();
    const r = applyGenreClassification(s.products, s.classifications, [mapping('900001', ['存在しない', 'カテゴリー'])], s.categories);
    expect(r.applied).toBe(0);
    expect(r.unmappedGenres).toContain('900001');
  });

  it('ジャンルID列の無いCSVを取り込んでも、前回のジャンルIDを引き継ぐ', () => {
    const s = sampleState();
    const withoutGenre = s.products.map((p) => ({ ...p, genreId: '' }));
    const r = applyProductImport(s, withoutGenre);
    expect(r.products.map((p) => p.genreId)).toEqual(s.products.map((p) => p.genreId));
  });

  it('対応表JSONの出力・取り込み。手動で直した行は上書きしない', () => {
    const s = sampleState();
    const first = importGenreMap(genreMapFile(MAP), [], s.categories);
    expect(first).toMatchObject({ added: 4, updated: 0, errors: [] });
    const edited = upsertGenreMapping(first.genreMap, { ...first.genreMap.find((m) => m.genreId === '900001')!, categoryPath: ['ギター', 'ピック'], source: 'manual' });
    const second = importGenreMap({ mappings: [...MAP, mapping('900005', ['無い', 'パス']), mapping('900006', ['ギター', '弦'])] }, edited, s.categories);
    expect(second).toMatchObject({ added: 1, updated: 3, keptManual: 1 });
    expect(second.errors).toHaveLength(1);
    expect(second.genreMap.find((m) => m.genreId === '900001')?.categoryPath).toEqual(['ギター', 'ピック']);
    expect(() => importGenreMap({ foo: 1 }, [], s.categories)).toThrow();
  });
});

import { extractJunkai, junkaiDataUrl, matchJunkai, rankingKey } from '../src/core/junkai';

describe('商品URL巡回くんとの連動', () => {
  it('ランキングURLからカテゴリー番号を取り出す', () => {
    expect(rankingKey('https://www.amazon.co.jp/gp/bestsellers/hpc/4159909051/ref=zg_bs_nav_hpc_2_169911011')).toBe('4159909051');
    expect(rankingKey('https://www.amazon.co.jp/gp/bestsellers/electronics/85405051')).toBe('85405051');
    expect(rankingKey('https://www.amazon.co.jp/-/en/gp/bestsellers/hpc/169822011?language=ja_JP')).toBe('169822011');
    expect(rankingKey('https://www.amazon.co.jp/gp/bestsellers/hpc')).toBe('top:hpc');
    expect(rankingKey('https://www.amazon.co.jp/dp/B000000000')).toBeNull();
    expect(rankingKey('https://ranking.rakuten.co.jp/daily/208203/')).toBeNull();
    expect(rankingKey('')).toBeNull();
  });

  it('画面のURLからデータの場所を作る', () => {
    expect(junkaiDataUrl('https://example.github.io/junkai/')).toBe('https://example.github.io/junkai/data/products.json');
    expect(junkaiDataUrl('https://example.github.io/junkai/index.html?x=1')).toBe('https://example.github.io/junkai/data/products.json');
    expect(junkaiDataUrl('javascript:alert(1)')).toBeNull();
    expect(junkaiDataUrl('なにか')).toBeNull();
  });

  const FILE = {
    sections: {
      amazon: { items: [
        { nameAmazon: 'サンプルAの売れ筋ランキング', urlAmazon: 'https://www.amazon.co.jp/gp/bestsellers/sample/111', picks: [{}, {}] },
        { name: '一覧に無い階層', urlAmazon: 'https://www.amazon.co.jp/gp/bestsellers/sample/999', picks: [] },
        { name: 'URLなし', urlAmazon: '' },
      ] },
      rakuten: { items: [{ name: '楽天側から', urlAmazon: 'https://www.amazon.co.jp/gp/bestsellers/sample/111/ref=zg_bs_nav_sample_2_1', picks: [{}] }] },
      rivals: { items: [{ name: '店', urlAmazon: 'https://www.amazon.co.jp/gp/bestsellers/sample/222' }] },
    },
  };

  it('ランキングの2つのタブだけを取り出す', () => {
    const e = extractJunkai(FILE);
    expect(e.map((x) => [x.tab, x.key, x.name, x.picks])).toEqual([
      ['amazon', '111', 'サンプルA', 2],
      ['amazon', '999', '一覧に無い階層', 0],
      ['rakuten', '111', '楽天側から', 1],
    ]);
    expect(() => extractJunkai({ foo: 1 })).toThrow();
  });

  it('カテゴリー番号で階層に結びつけ、上の階層には件数を伝える', () => {
    const cat = (path: string[], id: string) => ({ ...sampleState().categories[0]!, path, url: `https://www.amazon.co.jp/gp/bestsellers/sample/${id}/ref=zg_bs_nav_sample_${path.length}_1` });
    const idx = buildCategoryIndex([cat(['親', '子A'], '111'), cat(['親', '子B'], '222'), cat(['別', '子C'], '333')], []);
    const m = matchJunkai(idx.roots, extractJunkai(FILE));
    expect(m.matched).toBe(1);
    expect(m.byNode.get(pathKey(['親', '子A']))?.own.map((e) => e.tab)).toEqual(['amazon', 'rakuten']);
    expect(m.byNode.get(pathKey(['親']))).toMatchObject({ own: [], below: 1 });
    expect(m.byNode.has(pathKey(['親', '子B']))).toBe(false);
    expect(m.byNode.has(pathKey(['別']))).toBe(false);
    expect(m.unmatched.map((e) => e.key)).toEqual(['999']);
  });
});

import { extractAdcheckSales, pickSales } from '../src/core/media';

describe('ADcheckの売上', () => {
  const rows = [
    { date: '2026-06-30', itemCode: 'a', sales: 1000 },
    { date: '2026-06-01', itemCode: 'a', sales: 200 }, // ちょうど30日目
    { date: '2026-05-31', itemCode: 'a', sales: 30 }, // 31日前 → 90日には入る
    { date: '2026-04-02', itemCode: 'a', sales: 4 }, // ちょうど90日目
    { date: '2026-04-01', itemCode: 'a', sales: 5 }, // 91日前 → 1年だけ
    { date: '2025-06-30', itemCode: 'a', sales: 9999 }, // 366日前 → 入らない
    { date: '2026-06-29', itemCode: 123, sales: '50' },
    { date: 'x', itemCode: 'b', sales: 1 },
    { date: '2026-06-29', itemCode: 'c', sales: 'abc' },
  ];
  it('最終日から数えて30日・90日・1年で合計する', () => {
    const r = extractAdcheckSales({ salesRows: rows })!;
    expect(r.asOf).toBe('2026-06-30');
    expect(r.sales.a).toEqual({ d30: 1200, d90: 1234, d365: 1239 });
    expect(r.sales['123']).toEqual({ d30: 50, d90: 50, d365: 50 });
    expect(r.sales.b).toBeUndefined();
    expect(r.sales.c).toBeUndefined();
  });
  it('売上データが無いファイルは null', () => {
    expect(extractAdcheckSales({ productCache: {} })).toBeNull();
    expect(extractAdcheckSales({ salesRows: [] })).toBeNull();
  });
  it('いまの商品の分だけ残す', () => {
    const s = sampleState();
    const id = s.products[0]!.id;
    expect(Object.keys(pickSales(s.products, { [id]: { d30: 1, d90: 1, d365: 1 }, zzz: { d30: 9, d90: 9, d365: 9 } }))).toEqual([id]);
  });
});

import { salesTier, shortYen } from '../src/ui/thumbs';

describe('売上ラベル', () => {
  it('金額の帯', () => {
    expect([500_000, 499_999, 300_000, 299_999, 100_000, 99_999, 0].map((n) => salesTier(n).cls)).toEqual(['t1', 't2', 't2', 't3', 't3', 't4', 't4']);
  });
  it('短い金額表記', () => {
    expect([472_580, 1_204_000, 10_000, 99_999, 8_500, 0].map(shortYen)).toEqual(['47.2万', '120万', '1万', '9.9万', '8,500', '0']);
  });
});
