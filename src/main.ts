/** アプリの起動、左ナビゲーション、画面の切り替え。 */
import './styles.css';
import { statusOf } from './core/classification';
import { hasData } from './core/state';
import { openStorage } from './storage/storage';
import type { Ctx, NavParams, View, ViewId } from './ui/context';
import { fmt, fmtDate, h, installTooltips } from './ui/dom';
import { Store } from './ui/store';
import { candidatesView } from './ui/views/candidates';
import { categoriesView } from './ui/views/categories';
import { dashboardView } from './ui/views/dashboard';
import { dataView } from './ui/views/data';
import { productsView } from './ui/views/products';

// data/private/seed.json があれば同梱する（.gitignore 済み。無ければ空で起動）。
const seeds = import.meta.glob('../data/private/seed.json', { eager: true, import: 'default' });
const seed: unknown = Object.values(seeds)[0] ?? null;
// 新規クローン直後でも動作を試せるサンプル。
const sampleFiles = import.meta.glob('../data/sample/*.csv', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const sampleOf = (name: string) => Object.entries(sampleFiles).find(([k]) => k.includes(name))?.[1];
const samples = sampleOf('amazon') && sampleOf('rakuten') ? { amazon: sampleOf('amazon')!, rakuten: sampleOf('rakuten')! } : null;

const VIEWS: { id: ViewId; label: string; group?: string }[] = [
  { id: 'dashboard', label: 'ダッシュボード', group: '分析' },
  { id: 'categories', label: 'カテゴリー分析' },
  { id: 'products', label: '自社商品' },
  { id: 'candidates', label: '商品候補', group: 'リサーチ' },
  { id: 'data', label: 'データ更新', group: '管理' },
];

async function start(): Promise<void> {
  const app = document.getElementById('app')!;
  const store = new Store(await openStorage());
  await store.load(seed);
  installTooltips();

  app.innerHTML = `<aside class="side"><div class="brand"><b>カテゴリー分析</b><span>Amazon売れ筋 × 自社商品</span></div>
    <nav class="nav" id="nav" aria-label="メニュー"></nav><div class="side-foot" id="foot"></div></aside>
    <main class="main"><div class="page" id="page"></div></main>`;
  const nav = app.querySelector('#nav') as HTMLElement;
  const foot = app.querySelector('#foot') as HTMLElement;
  const main = app.querySelector('.main') as HTMLElement;

  let current: { id: ViewId; view: View } | null = null;
  let nextParams: NavParams | undefined;

  const ctx: Ctx = {
    store,
    go(id, params) {
      nextParams = params;
      if (location.hash === '#' + id) show(id);
      else location.hash = id;
    },
  };

  const factories: Record<ViewId, () => View> = {
    dashboard: () => dashboardView(ctx),
    categories: () => categoriesView(ctx),
    products: () => productsView(ctx),
    candidates: () => candidatesView(ctx),
    data: () => dataView(ctx, samples),
  };

  function chrome(active: ViewId): void {
    const s = store.state;
    const open = s.classifications.filter((c) => ['review', 'unclassified'].includes(statusOf(c))).length;
    nav.innerHTML = VIEWS.map(
      (v) =>
        (v.group ? `<div class="group">${v.group}</div>` : '') +
        `<a href="#${v.id}" ${v.id === active ? 'aria-current="page"' : ''}>${v.label}${v.id === 'products' && open ? `<span class="pill" title="要確認・未分類の商品">${fmt(open)}</span>` : ''}</a>`,
    ).join('');
    const latest = [s.imports.amazon?.importedAt, s.imports.rakuten?.importedAt].filter(Boolean).sort().pop();
    foot.innerHTML = `商品 ${fmt(s.products.length)}・カテゴリー ${fmt(s.categories.length)}行<br>データ取り込み ${h(fmtDate(latest))}`;
  }

  function show(requested: ViewId): void {
    // データが無いうちは取り込み画面だけを開く
    const id = hasData(store.state) ? requested : 'data';
    const page = document.createElement('div');
    page.className = 'page';
    page.id = 'page';
    main.querySelector('#page')!.replaceWith(page);
    main.scrollTop = 0;
    const view = factories[id]();
    current = { id, view };
    chrome(id);
    view.mount(page, nextParams);
    nextParams = undefined;
  }

  const route = (): ViewId => {
    const id = location.hash.slice(1) as ViewId;
    return VIEWS.some((v) => v.id === id) ? id : 'dashboard';
  };

  window.addEventListener('hashchange', () => show(route()));
  store.subscribe(() => {
    if (!current) return;
    if (!hasData(store.state) && current.id !== 'data') return show('data');
    chrome(current.id);
    current.view.update();
  });
  show(route());
}

void start();
