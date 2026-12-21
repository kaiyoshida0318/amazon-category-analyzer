#!/usr/bin/env node
/**
 * 参考HTML（Amazonカテゴリー分析ダッシュボード.html）に埋め込まれたデータを取り出し、
 * このアプリのバックアップ形式（data/private/seed.json）に変換する。
 *
 *   npm run seed:from-html -- "path/to/Amazonカテゴリー分析ダッシュボード.html"
 *
 * 出力先の data/private/ は .gitignore 済み。自社データをコミットしないこと。
 * seed.json があると、ビルド時にアプリへ同梱され、初回起動時に読み込まれる。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) {
  console.error('使い方: npm run seed:from-html -- <参考HTMLのパス> [出力先]');
  process.exit(1);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[3] ?? resolve(root, 'data/private/seed.json'));

const html = readFileSync(src, 'utf8');
const m = html.match(/<script id="dataset" type="application\/json">([\s\S]*?)<\/script>/);
if (!m) {
  console.error('HTML内に dataset が見つかりません。');
  process.exit(1);
}
const D = JSON.parse(m[1]);

// src/core/products.ts の fingerprint と同じ計算
const fingerprint = (p) => {
  const s = p.code + '\n' + p.name;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '-' + s.length.toString(36);
};

const now = new Date().toISOString();
const categories = D.categories.map((c) => ({ id: c.id, path: c.p, url: c.url, quality: c.q }));
const catById = new Map(categories.map((c) => [c.id, c]));
const products = D.products.map((p) => ({ id: String(p.id), code: p.code, name: p.name, imagePath: '', skuCount: 0, genreId: '' }));

const classifications = D.products.map((p) => {
  const cat = catById.get(p.cat);
  // 理由に書かれた「No.1740」のような参照を副カテゴリー候補として拾う
  const secondary = [];
  for (const mm of String(p.reason).matchAll(/No\.\s*(\d+)/g)) {
    const c = catById.get(Number(mm[1]));
    if (c && c.path.join('\u001f') !== cat.path.join('\u001f') && !secondary.some((s) => s.join('\u001f') === c.path.join('\u001f'))) {
      secondary.push(c.path);
    }
  }
  return {
    productId: String(p.id),
    categoryPath: cat ? cat.path : null,
    secondaryPaths: secondary,
    source: cat ? 'ai' : 'none',
    confirmed: false,
    needsReview: Boolean(p.amb) || !cat,
    reason: p.reason ?? '',
    fingerprint: fingerprint({ code: p.code, name: p.name }),
    updatedAt: now,
  };
});

const state = {
  kind: 'amazon-category-analyzer',
  schemaVersion: 1,
  categories,
  products,
  classifications,
  archivedClassifications: [],
  research: [],
  candidates: [],
  genreMap: [],
  productMedia: {},
  settings: { rakutenShopId: '', adcheckUrl: '' },
  imports: {
    amazon: { fileName: '参考HTMLから変換', importedAt: now, rows: categories.length, encoding: 'utf-8' },
    rakuten: { fileName: '参考HTMLから変換', importedAt: now, rows: products.length, encoding: 'utf-8' },
  },
  importLog: [{ at: now, kind: 'restore', fileName: '参考HTML', summary: `カテゴリー${categories.length}行・商品${products.length}件を参考HTMLから変換` }],
  updatedAt: now,
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(state));
console.log(`書き出し: ${out}`);
console.log(`カテゴリー ${categories.length} 行 / 商品 ${products.length} 件 / 要確認 ${classifications.filter((c) => c.needsReview).length} 件`);
