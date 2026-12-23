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
import { openImportDialog } from './ui/importer';
import { Store } from './ui/store';
import { candidatesView } from './ui/views/candidates';
import { junkai } from './junkai';
import { categoriesCoverage, categoriesView } from './ui/views/categories';
import { dashboardView } from './ui/views/dashboard';
import { dataView } from './ui/views/data';
import { genresView } from './ui/views/genres';
import { productsStatus, productsView } from './ui/views/products';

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
      replaceState: (next) => store.replace(next),
      notify: () => store.emit(),
    },
    kv,
  );

  // 上部の帯：左＝ロゴとバージョン、右＝データの状態・インポート・チーム共有。
  // その下：左の列＝集計（全画面共通）、右＝メニューのタブと各画面
  app.innerHTML = `<header class="top">
      <a href="#dashboard" class="logo" aria-label="カテゴリ分析くん ダッシュボードへ"><img src="${logoUrl}" alt="カテゴリ分析くん" width="819" height="105"></a>
      <span class="ver" title="ビルド日 ${h(__BUILD_DATE__)}">v${h(__APP_VERSION__)}</span>
      <span class="spacer"></span>
      <div class="top-info" id="foot"></div>
      <button class="top-btn" id="import-btn" title="楽天の商品CSV・ジャンル対応表・商品画像・AmazonカテゴリーCSVを取り込む">インポート</button>
      <span class="top-sep" aria-hidden="true"></span>
      <div class="sync" id="sync"></div>
    </header>
    <div class="shell">
      <nav class="kpis" id="gkpis" aria-label="メニューと集計"></nav>
      <div class="content">
        <main class="main"><div class="page" id="page"></div></main>
      </div>
    </div>`;
  const foot = app.querySelector('#foot') as HTMLElement;
  const syncBox = app.querySelector('#sync') as HTMLElement;
  const kpiBox = app.querySelector('#gkpis') as HTMLElement;
  const main = app.querySelector('.main') as HTMLElement;

  let current: { id: ViewId; view: View } | null = null;
  let nextParams: NavParams | undefined;

  const ctx: Ctx = {
    store,
    sync,
    filtersChanged() {
      if (current) chrome(current.id);
    },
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
    const latest = [s.imports.amazon?.importedAt, s.imports.rakuten?.importedAt].filter(Boolean).sort().pop();
    foot.innerHTML = `<span class="dot"></span>データ取り込み <b>${h(fmtDate(latest))}</b>`;
    // 左の列にすべてまとめる：ダッシュボード → 集計（押すと一覧へ）→ 下にその他の画面
    // 商品にあるのに対応表に無い楽天ジャンルの数（あると分類できない商品が出るので目立たせる）
    const mapped = new Set(s.genreMap.filter((g) => g.categoryPath).map((g) => g.genreId));
    const missingGenres = new Set(s.products.filter((p) => p.genreId && !mapped.has(p.genreId)).map((p) => p.genreId)).size;
    const item = (id: ViewId, label: string) =>
      `<a class="navitem${id === active ? ' on' : ''}" href="#${id}" ${id === active ? 'aria-current="page"' : ''}>${label}${id === 'genres' && missingGenres ? `<span class="pill" title="対応表に未登録のジャンルが${missingGenres}種あります">未登録 ${missingGenres}</span>` : ''}</a>`;
    kpiBox.innerHTML = hasData(s)
      ? `${item('dashboard', 'ダッシュボード')}<div class="kpi-group">${kpis(open, active)}</div><div class="nav-bottom">${item('genres', 'ジャンル対応表')}${item('candidates', '商品候補')}${item('data', 'データ更新')}</div>`
      : `<div class="nav-bottom" style="margin-top:0">${item('data', 'データ更新')}</div>`;
    syncBox.innerHTML = syncPanel();
  }

  // ---- 集計（全画面共通） ----
  /** いま表示している一覧に対応する集計項目（無ければ空）。 */
  function activeKpi(view: ViewId): string {
    if (view === 'categories') return categoriesCoverage();
    if (view === 'products') return productsStatus() === 'all' ? 'products' : productsStatus() === 'open' ? 'review' : '';
    return '';
  }

  function kpis(open: number, view: ViewId): string {
    const s = store.state;
    const cov = store.d.coverage;
    const active = activeKpi(view);
    const cell = (label: string, value: number, sub: string, act: string, attn = false) =>
      `<button class="kpi${attn ? ' attn' : ''}${act === active ? ' on' : ''}" data-kpi="${act}" ${act === active ? 'aria-current="true"' : ''}><small>${label}${act === active ? '<i>表示中</i>' : ''}</small><strong>${fmt(value)}</strong><span>${sub}</span></button>`;
    // 押すと一覧に移動できる項目だけを、カテゴリー → 商品の順に並べる
    return [
      cell('ユニークカテゴリー数', cov.uniquePaths, '重複を除いた階層パス', 'all'),
      cell('進出済みカテゴリー数', cov.covered, `全体の ${cov.uniquePaths ? ((cov.covered / cov.uniquePaths) * 100).toFixed(1) : '0.0'}%`, 'covered'),
      cell('未進出カテゴリー数', cov.uncovered, '配下にも自社商品なし', 'uncovered'),
      cell('自社商品数', s.products.length, '商品管理番号単位', 'products'),
      cell('分類確認が必要な商品数', open, '要確認・未分類', 'review', open > 0),
    ].join('');
  }

  // ---- チーム共有（GitHub） ----
  function syncPanel(): string {
    if (!sync.ready) return `<a href="#data" class="sync-off" title="ほかのPCと共有するには、データ更新で設定します">チーム共有：未接続</a>`;
    const state = sync.busy
      ? ['busy', '同期中…']
      : sync.error
        ? ['err', '同期エラー']
        : sync.remoteAhead
          ? ['warn', '共有側に新しい更新あり']
          : sync.meta.dirty
            ? ['warn', '未保存の変更あり']
            : ['ok', '共有と同じ内容'];
    return `<div class="sync-state ${state[0]}" title="${h(sync.error ?? `最終同期 ${fmtDate(sync.meta.lastSyncedAt)}`)}"><i></i><b>${state[1]}</b><small>${h(fmtDate(sync.meta.lastSyncedAt))}</small></div>
      <div class="sync-btns"><button data-sync="pull" class="${sync.remoteAhead ? 'hot' : ''}" ${sync.busy ? 'disabled' : ''}>最新を読み込む</button>
      <button data-sync="push" class="primary${sync.meta.dirty && !sync.remoteAhead ? ' hot' : ''}" ${sync.busy ? 'disabled' : ''}>共有に保存</button></div>`;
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

  app.querySelector('#import-btn')!.addEventListener('click', () => openImportDialog(ctx));

  kpiBox.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-kpi]')?.dataset.kpi;
    if (act === 'products') ctx.go('products', { status: 'all' });
    else if (act === 'review') ctx.go('products', { status: 'open' });
    else if (act === 'all' || act === 'covered' || act === 'uncovered') ctx.go('categories', { coverage: act, grades: [], level: 1 });
  });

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
    view.mount(page, nextParams);
    nextParams = undefined;
    // 絞り込みが決まってから描く（左の列の「表示中」に反映するため）
    chrome(id);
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

  // 同じブラウザの別タブと内容をそろえる。
  // そろえないと、古いままのタブがあとから保存して、新しい内容を上書きしてしまう。
  try {
    const channel = new BroadcastChannel('aca-state');
    store.onSaved = () => channel.postMessage('saved');
    channel.onmessage = () => {
      sync.reloadMeta();
      void store.reloadFromStorage().then((changed) => {
        if (!changed && current) chrome(current.id);
      });
    };
  } catch {
    /* BroadcastChannel が使えない環境では、タブ間の追従なしで動く */
  }

  // 商品URL巡回くんの登録状況。開いたとき・この画面に戻ってきたときに取り直す
  junkai.subscribe(() => current?.view.update());
  void junkai.refresh(true);
  const back = () => {
    if (document.visibilityState === 'visible') void junkai.refresh();
  };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
}

void start();
