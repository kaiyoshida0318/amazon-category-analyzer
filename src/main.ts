/** アプリの起動、左ナビゲーション、画面の切り替え。 */
import './styles.css';
import iconUrl from './assets/icon.png';
import logoUrl from './assets/logo.png';
import { statusOf } from './core/classification';
import { hasData } from './core/state';
import { openStorage } from './storage/storage';
import { SyncManager } from './sync/manager';
import type { Ctx, NavParams, View, ViewId } from './ui/context';
import { confirmDialog, fmt, fmtDate, h, installTooltips, toast } from './ui/dom';
import { Store } from './ui/store';
import { candidatesView } from './ui/views/candidates';
import { categoriesView } from './ui/views/categories';
import { dashboardView } from './ui/views/dashboard';
import { dataView } from './ui/views/data';
import { genresView } from './ui/views/genres';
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
  { id: 'genres', label: 'ジャンル対応表' },
  { id: 'candidates', label: '商品候補', group: 'リサーチ' },
  { id: 'data', label: 'データ更新', group: '管理' },
];

async function start(): Promise<void> {
  const app = document.getElementById('app')!;
  const store = new Store(await openStorage());
  await store.load(seed);
  installTooltips();
  const favicon = document.createElement('link');
  favicon.rel = 'icon';
  favicon.type = 'image/png';
  favicon.href = iconUrl;
  document.head.appendChild(favicon);

  let kv: Storage | null = null;
  try {
    kv = window.localStorage;
  } catch {
    kv = null;
  }
  const sync = new SyncManager(
    {
      getState: () => store.state,
      replaceState: (next) => store.set(next, { checkpoint: true, fromSync: true }),
      notify: () => store.emit(),
    },
    kv,
  );

  app.innerHTML = `<aside class="side"><div class="brand"><a href="#dashboard" class="logo" aria-label="カテゴリ分析くん ダッシュボードへ"><img src="${logoUrl}" alt="カテゴリ分析くん" width="556" height="191"></a><span>Amazon売れ筋 × 自社商品</span><span class="ver" title="ビルド日 ${h(__BUILD_DATE__)}">ver ${h(__APP_VERSION__)}</span></div>
    <nav class="nav" id="nav" aria-label="メニュー"></nav><div class="sync" id="sync"></div><div class="side-foot" id="foot"></div></aside>
    <main class="main"><div class="page" id="page"></div></main>`;
  const nav = app.querySelector('#nav') as HTMLElement;
  const foot = app.querySelector('#foot') as HTMLElement;
  const syncBox = app.querySelector('#sync') as HTMLElement;
  const main = app.querySelector('.main') as HTMLElement;

  let current: { id: ViewId; view: View } | null = null;
  let nextParams: NavParams | undefined;

  const ctx: Ctx = {
    store,
    sync,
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
    genres: () => genresView(ctx),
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
    syncBox.innerHTML = syncPanel();
  }

  // ---- チーム共有（GitHub） ----
  function syncPanel(): string {
    if (!sync.ready) return `<a href="#data" class="sync-off">チーム共有：未接続<br><small>ほかのPCと共有するには設定</small></a>`;
    const state = sync.busy
      ? ['busy', '同期中…']
      : sync.error
        ? ['err', '同期エラー']
        : sync.remoteAhead
          ? ['warn', '共有側に新しい更新あり']
          : sync.meta.dirty
            ? ['warn', '未保存の変更あり']
            : ['ok', '共有と同じ内容'];
    return `<div class="sync-state ${state[0]}"><i></i><b>${state[1]}</b></div>
      <small>${sync.error ? h(sync.error) : `最終同期 ${h(fmtDate(sync.meta.lastSyncedAt))}`}</small>
      <div class="sync-btns"><button class="${sync.meta.dirty && !sync.remoteAhead ? 'hot' : ''}" data-sync="push" ${sync.busy ? 'disabled' : ''}>共有に保存</button>
      <button class="${sync.remoteAhead ? 'hot' : ''}" data-sync="pull" ${sync.busy ? 'disabled' : ''}>最新を読み込む</button></div>`;
  }

  async function doPull(silent = false): Promise<void> {
    try {
      let r = await sync.pull();
      if (r === 'conflict') {
        if (silent) return toast('共有データが更新されています。このPCに未保存の変更があるため、まだ読み込んでいません', 'err');
        const ok = await confirmDialog('共有データが更新されています', 'このPCには共有に保存していない変更があります。最新を読み込むと、その変更は共有データで置き換わります（「直前の取り込みを取り消す」で1回だけ戻せます）。', '最新を読み込む', true);
        if (!ok) return;
        r = await sync.pull({ force: true });
      }
      if (r === 'updated') toast('共有の最新データを読み込みました');
      else if (r === 'same' && !silent) toast('すでに最新です');
      else if (r === 'empty' && !silent) toast('共有にはまだデータがありません。「共有に保存」で最初の保存をしてください');
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  }

  async function doPush(): Promise<void> {
    try {
      let r = await sync.push();
      if (r === 'conflict') {
        const ok = await confirmDialog('ほかの人が先に保存しています', '共有データが、このPCで最後に読み込んだあとに更新されています。このまま保存すると相手の変更が消えます。相手の変更を残すには、キャンセルして「最新を読み込む」を押してください。', 'このPCの内容で上書きする', true);
        if (!ok) return;
        r = await sync.push({ force: true });
      }
      if (r === 'saved') toast('共有に保存しました');
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  }

  // 行内編集（画面を描き直さない保存）でも、サイドバーの「未保存」表示はすぐ更新する
  store.onLocalChange = () => {
    sync.markDirty();
    syncBox.innerHTML = syncPanel();
  };

  syncBox.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-sync]')?.dataset.sync;
    if (act === 'push') void doPush();
    else if (act === 'pull') void doPull();
  });
  // 起動時と、しばらく離れて戻ってきたときに共有の更新を確認する
  let lastCheck = 0;
  const autoCheck = () => {
    if (!sync.ready || sync.busy || Date.now() - lastCheck < 120_000) return;
    lastCheck = Date.now();
    void doPull(true);
  };
  window.addEventListener('focus', autoCheck);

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
  autoCheck();
}

void start();
