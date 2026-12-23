/** ダッシュボード：集計・カテゴリーツリー（自社商品のサムネイル付き）・グラフ。 */
import { bestQuality, formatPath, keyToPath, pathKey, rankingLink, type TreeNode } from '../../core/categories';
import { matchJunkai, type JunkaiIndex } from '../../core/junkai';
import { junkai } from '../../junkai';
import { SMALL_SALES, type SalesPeriod } from '../../core/media';
import { imageUrl } from '../../core/products';
import { GRADES, type Grade, type Product } from '../../core/types';
import type { Ctx, View } from '../context';
import { fmt, gradeBadge, h, pct, tipAttr } from '../dom';
import { openClassificationEditor } from '../editor';

type Scope = 'active' | 'all' | 'empty' | 'junkai';

const ui = {
  /** 直前にグラフから開いた行（強調表示用）。 */
  focus: '',
  expanded: new Set<string>(),
  scope: 'active' as Scope,
  /** サムネイルを「全展開」している行（階層パスのキー）。 */
  wide: new Set<string>(),
  /** 商品の並び順と「その他」の判定に使う売上の期間。 */
  period: 'd30' as SalesPeriod,
};
const PERIOD_LABEL: Record<SalesPeriod, string> = { d30: '直近30日', d90: '直近90日', d365: '直近1年' };
const yen = (n: number): string => `¥${Math.round(n).toLocaleString('ja-JP')}`;

const SERIES = ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7'];
/** 1行に描くサムネイルの上限（画面幅に収まらない分は隠れる）。 */
const THUMB_LIMIT = 24;

export function dashboardView(ctx: Ctx): View {
  let root: HTMLElement;
  /** 第一階層名 → 系列色。商品数の多い順に固定で割り当てる。 */
  let colorOf = new Map<string, string>();
  let uncoveredMemo = new Map<string, boolean>();
  /** 階層パス（キー）→ その配下に分類された商品。 */
  let productsUnder = new Map<string, Product[]>();

  const d = () => ctx.store.d;
  const total = () => d().index.classifiedProducts;
  const byCount = (a: TreeNode, b: TreeNode) => b.count - a.count || b.rows - a.rows || a.name.localeCompare(b.name, 'ja');

  function prepare(): void {
    const ranked = [...d().index.roots].filter((n) => n.count > 0).sort(byCount);
    colorOf = new Map(ranked.slice(0, SERIES.length).map((n, i) => [n.name, `var(${SERIES[i]})`]));
    uncoveredMemo = new Map();
    productsUnder = new Map();
    for (const p of ctx.store.state.products) {
      const path = d().classById.get(p.id)?.categoryPath;
      if (!path) continue;
      for (let i = 1; i <= path.length; i++) {
        const key = pathKey(path.slice(0, i));
        const list = productsUnder.get(key);
        if (list) list.push(p);
        else productsUnder.set(key, [p]);
      }
    }
    // 売上の多い順（売上を取り込んでいなければ元の並びのまま）
    const sales = ctx.store.state.productSales;
    if (Object.keys(sales).length) {
      const of = (p: Product) => sales[p.id]?.[ui.period] ?? 0;
      for (const list of productsUnder.values()) list.sort((a, b) => of(b) - of(a));
    }
  }

  const color = (node: { path: string[] }) => colorOf.get(node.path[0]) ?? 'var(--s-other)';

  /** 自身または配下に未進出の登録カテゴリーがあるか。 */
  function hasUncovered(n: TreeNode): boolean {
    let v = uncoveredMemo.get(n.key);
    if (v === undefined) {
      v = (n.registered.length > 0 && n.count === 0) || n.children.some(hasUncovered);
      uncoveredMemo.set(n.key, v);
    }
    return v;
  }
  const inScope = (n: TreeNode) =>
    ui.scope === 'all' ? true : ui.scope === 'active' ? n.count > 0 : ui.scope === 'junkai' ? jk().byNode.has(n.key) : hasUncovered(n);

  // ---- 商品URL巡回くんとの連動 ----
  let jkMemo: { index: unknown; entries: unknown; value: JunkaiIndex } | null = null;
  function jk(): JunkaiIndex {
    const index = d().index;
    const entries = junkai.state.entries;
    if (!jkMemo || jkMemo.index !== index || jkMemo.entries !== entries) jkMemo = { index, entries, value: matchJunkai(index.roots, entries) };
    return jkMemo.value;
  }
  /** カテゴリー名の右に出す「巡回くん」マーク。押すと巡回くんが開く。 */
  function junkaiMark(n: TreeNode): string {
    const m = jk().byNode.get(n.key);
    if (!m) return '';
    if (m.own.length) {
      const picks = m.own.reduce((a, e) => a + e.picks, 0);
      const tabs = [...new Set(m.own.map((e) => (e.tab === 'amazon' ? 'amazonランキング' : '楽天ランキング')))].join('・');
      const tip = tipAttr('商品URL巡回くんに登録済み', [`タブ：${tabs}`, `拾った商品：${picks}件`, ...(m.below ? [`下の階層にも ${m.below}件 登録あり`] : []), 'クリックで巡回くんを開く']);
      return `<a class="jk" href="${h(junkai.state.url)}" target="_blank" rel="noopener noreferrer" data-ext ${tip} aria-label="${h(n.name)}は商品URL巡回くんに登録済み。巡回くんを開く"><span aria-hidden="true">↻</span>巡回くん${picks ? `<b>${fmt(picks)}</b>` : ''}</a>`;
    }
    return `<span class="jk sub" ${tipAttr('下の階層が商品URL巡回くんに登録されています', [`${m.below}カテゴリー`, '行を開くと確認できます'])}><span aria-hidden="true">↻</span>下に${fmt(m.below)}</span>`;
  }
  /** 売上の期間の切り替え。売上を取り込んでいないときは、取り込み方の案内を出す。 */
  function salesControl(): string {
    const s = ctx.store.state;
    if (!s.products.length) return '';
    if (!Object.keys(s.productSales).length) return `<span class="note" style="margin:0">売上順に並べるには<a href="#data">データ更新</a>でADcheckから取り込みます。</span>`;
    return `<label class="sales-ctl" title="商品は売上の多い順に左から並びます。${yen(SMALL_SALES)}未満は「その他」にまとめます${s.salesAsOf ? `（売上データ：${s.salesAsOf}まで）` : ''}">売上順
      <select id="sales-period">${(Object.keys(PERIOD_LABEL) as SalesPeriod[]).map((k) => `<option value="${k}" ${k === ui.period ? 'selected' : ''}>${PERIOD_LABEL[k]}</option>`).join('')}</select></label>`;
  }

  function junkaiHint(): string {
    const st = junkai.state;
    if (!st.url) return '';
    if (!st.entries.length) return st.error ? `<span class="jk-note err">巡回くん：${h(st.error)}</span>` : '';
    const m = jk();
    const miss = m.unmatched;
    const missTip = miss.length ? tipAttr('カテゴリー一覧に無いため表示できない登録', [...miss.slice(0, 12).map((e) => e.name || e.url), ...(miss.length > 12 ? [`ほか${miss.length - 12}件`] : []), 'Amazonカテゴリーの一覧（CSV）に無い階層です']) : '';
    return `<span class="jk-note"><span class="jk demo" aria-hidden="true"><span>↻</span>巡回くん</span>＝商品URL巡回くんに登録済み（${fmt(m.matched)}カテゴリー${miss.length ? `。<span class="jk-miss" tabindex="0" ${missTip}>一覧に無く表示できない登録 ${fmt(miss.length)}件</span>` : ''}）</span>`;
  }


  // ---- ツリー ----
  function thumbs(n: TreeNode): string {
    const list = productsUnder.get(n.key) ?? [];
    if (!list.length) return '';
    const s = ctx.store.state;
    const wide = ui.wide.has(n.key);
    // 売上を取り込んであれば、売上の多い順に並べ、1万円未満は「その他」にまとめる
    const hasSales = Object.keys(s.productSales).length > 0;
    const salesOf = (p: Product) => s.productSales[p.id]?.[ui.period] ?? 0;
    const main = hasSales ? list.filter((p) => salesOf(p) >= SMALL_SALES) : list;
    const minor = hasSales ? list.filter((p) => salesOf(p) < SMALL_SALES) : [];
    const shown = wide ? main : main.slice(0, THUMB_LIMIT);
    const cell = (mini: boolean) => (p: Product) => {
        const media = s.productMedia[p.id];
        const img = imageUrl(p, s.settings, s.productMedia);
        const title = media?.label || p.code || p.id;
        const path = d().classById.get(p.id)?.categoryPath ?? [];
        const tip = tipAttr(title, [p.code, p.name.length > 70 ? p.name.slice(0, 70) + '…' : p.name, ...(hasSales ? [`売上（${PERIOD_LABEL[ui.period]}）：${yen(salesOf(p))}`] : []), `分類先：${formatPath(path)}`, 'クリックで分類を編集']);
        const fallback = h((p.code || p.id).slice(0, 12));
        return `<button class="pthumb${mini ? ' mini' : ''}" data-product="${h(p.id)}" ${tip} aria-label="${h(title)}の分類を編集">${
          img ? `<img src="${h(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createTextNode(this.dataset.fb))" data-fb="${fallback}">` : fallback
        }</button>`;
      };
    const cells = shown.map(cell(false)).join('');
    // 「その他」：たたんでいるときは件数だけ、全展開のときは小さく囲んで並べる
    const others = !minor.length
      ? ''
      : wide
        ? `<div class="pothers"><span class="pothers-h">その他 ${fmt(minor.length)}件<small>${yen(SMALL_SALES)}未満</small></span>${minor.map(cell(true)).join('')}</div>`
        : `<button class="pothers-chip" data-wide="${h(n.key)}" title="${PERIOD_LABEL[ui.period]}の売上が${yen(SMALL_SALES)}未満の商品。押すとこの場に並べます">その他<b>${fmt(minor.length)}</b>件</button>`;
    // 件数は左端に固定幅で置く（サムネイルの並び始めを行ごとにそろえるため）
    const total = `<button class="pmore" data-more="${h(n.key)}" title="${n.children.length ? (ui.expanded.has(n.key) ? '下の階層を閉じる' : '下の階層を開く') : 'この階層の商品をすべて並べる'}">全${fmt(list.length)}件</button>`;
    // 件数の右に「全展開」。1行に収まらない行でだけ見せる（収まるかどうかは描画後に測る）。
    const spread = `<button class="pwide" data-wide="${h(n.key)}" aria-expanded="${wide}" ${wide || main.length > THUMB_LIMIT ? '' : 'hidden'} title="${wide ? '1行に戻す' : 'この階層の商品をすべてこの場に並べる'}">${wide ? 'たたむ' : '全展開'}</button>`;
    return `${total}${spread}<div class="strip${wide ? ' wrap' : ''}">${cells}${wide ? others : ''}</div>${wide ? '' : others}`;
  }

  /**
   * そのカテゴリーの Amazon 売れ筋ランキングを新しいタブで開くボタン。
   * CSV に行がない上位階層は、配下の URL から推定したリンクを使う（推定できなければ出さない）。
   */
  function amazonLink(n: TreeNode): string {
    const link = rankingLink(n);
    if (!link) return '';
    const note = link.derived ? '（配下のURLから推定したページ）' : '';
    return `<a class="ext" href="${h(link.url)}" target="_blank" rel="noopener noreferrer" data-ext title="「${h(n.name)}」のAmazon売れ筋ランキングを開く${note}" aria-label="${h(n.name)}のAmazon売れ筋ランキングを新しいタブで開く">Amazon ↗</a>`;
  }

  function tree(): string {
    const rec = (n: TreeNode): string => {
      if (!inScope(n)) return '';
      const kids = n.children.filter(inScope).sort(byCount);
      const open = ui.expanded.has(n.key);
      const q = n.registered.length ? bestQuality(n) : null;
      return (
        `<div class="tree-row${ui.focus === n.key ? ' sel' : ''}${kids.length ? ' has-kids' : ''}" data-row="${h(n.key)}" role="treeitem" aria-level="${n.depth}" ${kids.length ? `aria-expanded="${open}"` : ''}>
          <div class="tree-name" style="padding-left:${(n.depth - 1) * 20 + 6}px">
            ${kids.length ? `<button class="tw" data-toggle="${h(n.key)}" aria-label="${open ? '折りたたむ' : '展開する'}">${open ? '▼' : '▶'}</button>` : '<span class="tw"></span>'}
            <span class="lv">${n.depth}</span><span class="t" title="${h(formatPath(n.path))}">${h(n.name)}</span>
            ${q && q.grade !== '未' ? gradeBadge(q.grade) : ''}
            ${junkaiMark(n)}
          </div>
          <div class="amz">${amazonLink(n)}</div>
          <div class="r">${fmt(n.rows)}</div>
          <div class="r cnt${n.count ? '' : ' zero'}">${n.count ? `<a href="#products" data-products="${h(n.key)}" title="この階層の商品一覧へ">${fmt(n.count)}</a>` : '0'}</div>
          <div class="r${n.count ? '' : ' zero'}">${n.count ? pct(n.count, total()) : '—'}</div>
          <div class="thumbs">${thumbs(n)}</div>
        </div>` + (open ? kids.map(rec).join('') : '')
      );
    };
    const body = [...d().index.roots].sort(byCount).map(rec).join('');
    return (
      `<div class="tree-row head"><div style="padding-left:34px">カテゴリー名</div><div class="amz">ランキング</div><div class="r">登録数</div><div class="r">自社商品</div><div class="r">構成比</div><div>登録されている自社商品</div></div>` +
      (body || '<div class="empty">該当するカテゴリーがありません</div>')
    );
  }

  function imageHint(): string {
    const s = ctx.store.state;
    const withImage = s.products.filter((p) => imageUrl(p, s.settings, s.productMedia)).length;
    if (withImage === s.products.length || !s.products.length) return '';
    return withImage === 0
      ? `商品画像がまだありません。<a href="#data">データ更新</a>でADcheckから取り込めます。`
      : `画像のない商品が ${fmt(s.products.length - withImage)}件あります（商品番号で表示）。`;
  }

  // ---- グラフ ----
  function ranking(): string {
    const top = [...d().index.roots].filter((n) => n.count > 0).sort(byCount).slice(0, 12);
    if (!top.length) return '<div class="empty">分類済みの商品がありません</div>';
    const max = top[0].count;
    return `<div class="bars">${top
      .map(
        (n) => `<div class="lbl" title="${h(n.name)}">${h(n.name)}</div>
        <div class="track" data-focus="${h(n.key)}" ${tipAttr(n.name, [`自社商品 ${fmt(n.count)}（${pct(n.count, total())}）`, `Amazon登録 ${fmt(n.rows)}件`, 'クリックでツリーを開く'])}><i style="width:${(n.count / max) * 100}%"></i></div>
        <div class="val">${fmt(n.count)} <small>${pct(n.count, total())}</small></div>`,
      )
      .join('')}</div>`;
  }

  function composition(): string {
    const ranked = [...d().index.roots].filter((n) => n.count > 0).sort(byCount);
    if (!ranked.length) return '<div class="empty">分類済みの商品がありません</div>';
    const top = ranked.slice(0, 5).map((n) => ({ name: n.name, count: n.count, color: color(n) }));
    const rest = ranked.slice(5);
    const restCount = rest.reduce((s, n) => s + n.count, 0);
    const parts = restCount ? [...top, { name: `その他（${rest.length}カテゴリー）`, count: restCount, color: 'var(--s-other)' }] : top;
    return `<div class="segbar" role="img" aria-label="第一階層別の商品構成比">${parts
      .map((p) => `<i style="flex:${p.count} 0 0;background:${p.color}" ${tipAttr(p.name, [`${fmt(p.count)}商品（${pct(p.count, total())}）`])}></i>`)
      .join('')}</div>
      <div class="legend">${parts
        .map((p) => `<div><span class="sw" style="background:${p.color}"></span><span class="nm" title="${h(p.name)}">${h(p.name)}</span><span class="num">${fmt(p.count)}</span><span class="pc num">${pct(p.count, total())}</span></div>`)
        .join('')}</div>`;
  }

  function coverageByGrade(): string {
    const stat = new Map<Grade, { covered: number; uncovered: number }>(GRADES.map((g) => [g, { covered: 0, uncovered: 0 }]));
    for (const r of d().rows) stat.get(r.grade)![r.covered ? 'covered' : 'uncovered']++;
    const label = (g: Grade) => (g === '未' ? '選択前' : `${g}評価`);
    return `<div class="key"><span><i style="background:var(--bar)"></i>進出済み</span><span><i style="background:var(--bar-rest)"></i>未進出</span></div>
      <div class="bars" style="grid-template-columns:64px minmax(0,1fr) 120px">${GRADES.map((g) => {
        const s = stat.get(g)!;
        const sum = s.covered + s.uncovered;
        return `<div class="lbl">${label(g)}</div>
          <div class="track" data-grade="${g}" ${tipAttr(label(g), [`進出済み ${fmt(s.covered)}件`, `未進出 ${fmt(s.uncovered)}件`, 'クリックで未進出の一覧へ'])}>
            ${s.covered ? `<i class="first" style="flex:${s.covered} 0 0"></i>` : ''}${s.uncovered ? `<i class="rest" style="flex:${s.uncovered} 0 0"></i>` : ''}${sum ? '' : '<i class="rest" style="flex:1;opacity:.3"></i>'}
          </div>
          <div class="val">${fmt(s.covered)} <small>/ 未進出</small> ${fmt(s.uncovered)}</div>`;
      }).join('')}</div>`;
  }

  // ---- 描画 ----
  /** 1行に収まっていない行にだけ「全展開」を出す。 */
  function markOverflow(): void {
    root.querySelectorAll<HTMLElement>('#tree .thumbs').forEach((box) => {
      const strip = box.querySelector<HTMLElement>('.strip');
      const btn = box.querySelector<HTMLElement>('.pwide');
      if (!strip || !btn || btn.getAttribute('aria-expanded') === 'true') return;
      btn.hidden = strip.scrollWidth <= strip.clientWidth + 1;
    });
  }

  function renderTree(): void {
    root.querySelector('#tree')!.innerHTML = tree();
    markOverflow();
    root.querySelectorAll<HTMLElement>('[data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === ui.scope)));
  }

  function renderAll(): void {
    prepare();
    root.querySelector('#img-hint')!.innerHTML = imageHint();
    root.querySelector('#jk-hint')!.innerHTML = junkaiHint();
    root.querySelector('#sales-ctl')!.innerHTML = salesControl();
    renderTree();
    root.querySelector('#ch-rank')!.innerHTML = ranking();
    root.querySelector('#ch-comp')!.innerHTML = composition();
    root.querySelector('#ch-cov')!.innerHTML = coverageByGrade();
  }

  function toggle(key: string): void {
    if (ui.expanded.has(key)) ui.expanded.delete(key);
    else ui.expanded.add(key);
    renderTree();
  }

  function onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const product = t.closest<HTMLElement>('[data-product]');
    if (product) {
      const p = ctx.store.state.products.find((x) => x.id === product.dataset.product);
      if (p) openClassificationEditor(ctx, p);
      return;
    }
    const wide = t.closest<HTMLElement>('[data-wide]');
    if (wide) {
      const key = wide.dataset.wide!;
      if (ui.wide.has(key)) ui.wide.delete(key);
      else ui.wide.add(key);
      renderTree();
      root.querySelector<HTMLElement>(`[data-wide="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
      return;
    }
    const products = t.closest<HTMLElement>('[data-products]');
    if (products) {
      e.preventDefault();
      return ctx.go('products', { prefix: keyToPath(products.dataset.products!), status: 'all' });
    }
    const more = t.closest<HTMLElement>('[data-more]');
    if (more) {
      // 別ページへは移らず、左端の ▶ と同じくその場で開閉する。
      // 下の階層が無い行は、商品のサムネイルをその場に全部並べる。
      const key = more.dataset.more!;
      if (d().index.nodes.get(key)?.children.length) ui.expanded.has(key) ? ui.expanded.delete(key) : ui.expanded.add(key);
      else ui.wide.has(key) ? ui.wide.delete(key) : ui.wide.add(key);
      renderTree();
      root.querySelector<HTMLElement>(`[data-more="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
      return;
    }
    // 外部リンクはそのまま開く（行の開閉はしない）
    if (t.closest('[data-ext]')) return;
    const tw = t.closest<HTMLElement>('[data-toggle]');
    if (tw) return toggle(tw.dataset.toggle!);
    const row = t.closest<HTMLElement>('.tree-row.has-kids[data-row]');
    if (row) return toggle(row.dataset.row!);
    const focus = t.closest<HTMLElement>('[data-focus]');
    if (focus) {
      ui.focus = focus.dataset.focus!;
      ui.expanded.add(ui.focus);
      renderTree();
      root.querySelector('.tree-row.sel')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    const grade = t.closest<HTMLElement>('[data-grade]');
    if (grade) return ctx.go('categories', { grades: [grade.dataset.grade as Grade], coverage: 'uncovered', level: 4 });
    const scope = t.closest<HTMLElement>('[data-scope]');
    if (scope) {
      ui.scope = scope.dataset.scope as Scope;
      return renderTree();
    }
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'expand-1') {
      ui.expanded = new Set(d().index.roots.filter(inScope).map((n) => n.key));
      renderTree();
    } else if (act === 'expand-all') {
      ui.expanded = new Set([...d().index.nodes.values()].filter((n) => n.children.length && inScope(n)).map((n) => n.key));
      renderTree();
    } else if (act === 'collapse') {
      ui.expanded.clear();
      renderTree();
    }
  }

  return {
    mount(el) {
      root = el;
      root.innerHTML = `
        <section class="panel">
          <div class="panel-head"><h2>カテゴリーツリー</h2>
            <div class="row">
              <span class="note" id="jk-hint" style="margin:0"></span>
              <span id="sales-ctl"></span>
              <span class="note" id="img-hint" style="margin:0"></span>
              <div class="seg" role="group" aria-label="表示範囲">
                <button data-scope="active">自社商品あり</button><button data-scope="all">すべて</button><button data-scope="empty">未進出あり</button><button data-scope="junkai">巡回くん登録</button>
              </div>
              <button class="btn small" data-act="expand-1">第2階層まで</button>
              <button class="btn small" data-act="expand-all">すべて展開</button>
              <button class="btn small" data-act="collapse">折りたたむ</button>
            </div>
          </div>
          <div class="tree" id="tree" role="tree"></div>
        </section>
        <div class="grid cols-3" style="margin-top:14px">
          <section class="panel"><h2>カテゴリー別 商品数ランキング</h2><p class="note">第一階層ごとの自社商品数（上位12）。バーを押すとツリーで開きます。</p><div id="ch-rank"></div></section>
          <section class="panel"><h2>商品構成比</h2><p class="note">第一階層別。上位5カテゴリーとその他。</p><div id="ch-comp"></div></section>
          <section class="panel"><h2>進出済み・未進出の比較</h2><p class="note">クオリティ評価ごとのユニークカテゴリー数。</p><div id="ch-cov"></div></section>
        </div>`;
      root.addEventListener('click', onClick);
      root.addEventListener('change', (e) => {
        const sel = (e.target as HTMLElement).closest<HTMLSelectElement>('#sales-period');
        if (!sel) return;
        ui.period = sel.value as SalesPeriod;
        prepare();
        renderTree();
      });
      renderAll();
      // 画面幅が変わると収まる枚数も変わるので、測り直す
      new ResizeObserver(() => markOverflow()).observe(root.querySelector('#tree')!);
    },
    update: () => renderAll(),
  };
}
