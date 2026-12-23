/** ダッシュボード：集計・カテゴリーツリー（自社商品のサムネイル付き）・グラフ。 */
import { bestQuality, formatPath, pathKey, rankingLink, type TreeNode } from '../../core/categories';
import { imageUrl } from '../../core/products';
import { GRADES, type Grade, type Product } from '../../core/types';
import type { Ctx, View } from '../context';
import { fmt, gradeBadge, h, pct, tipAttr } from '../dom';
import { openClassificationEditor } from '../editor';

type Scope = 'active' | 'all' | 'empty';

const ui = {
  /** 直前にグラフから開いた行（強調表示用）。 */
  focus: '',
  expanded: new Set<string>(),
  scope: 'active' as Scope,
  /** サムネイルを「全展開」している行（階層パスのキー）。 */
  wide: new Set<string>(),
};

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
  const inScope = (n: TreeNode) => (ui.scope === 'all' ? true : ui.scope === 'active' ? n.count > 0 : hasUncovered(n));

  // ---- ツリー ----
  function thumbs(n: TreeNode): string {
    const list = productsUnder.get(n.key) ?? [];
    if (!list.length) return '';
    const s = ctx.store.state;
    const wide = ui.wide.has(n.key);
    const shown = wide ? list : list.slice(0, THUMB_LIMIT);
    const cells = shown
      .map((p) => {
        const media = s.productMedia[p.id];
        const img = imageUrl(p, s.settings, s.productMedia);
        const title = media?.label || p.code || p.id;
        const path = d().classById.get(p.id)?.categoryPath ?? [];
        const tip = tipAttr(title, [p.code, p.name.length > 70 ? p.name.slice(0, 70) + '…' : p.name, `分類先：${formatPath(path)}`, 'クリックで分類を編集']);
        const fallback = h((p.code || p.id).slice(0, 12));
        return `<button class="pthumb" data-product="${h(p.id)}" ${tip} aria-label="${h(title)}の分類を編集">${
          img ? `<img src="${h(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createTextNode(this.dataset.fb))" data-fb="${fallback}">` : fallback
        }</button>`;
      })
      .join('');
    // 件数は左端に固定幅で置く（サムネイルの並び始めを行ごとにそろえるため）
    const total = `<button class="pmore" data-products="${h(n.key)}" title="${n.children.length ? (ui.expanded.has(n.key) ? '下の階層を閉じる' : '下の階層を開く') : 'この階層の商品をすべて並べる'}">全${fmt(list.length)}件</button>`;
    // 件数の右に「全展開」。1行に収まらない行でだけ見せる（収まるかどうかは描画後に測る）。
    const spread = `<button class="pwide" data-wide="${h(n.key)}" aria-expanded="${wide}" ${wide || list.length > THUMB_LIMIT ? '' : 'hidden'} title="${wide ? '1行に戻す' : 'この階層の商品をすべてこの場に並べる'}">${wide ? 'たたむ' : '全展開'}</button>`;
    return `${total}${spread}<div class="strip${wide ? ' wrap' : ''}">${cells}</div>`;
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
            ${amazonLink(n)}
          </div>
          <div class="r">${fmt(n.rows)}</div>
          <div class="r cnt${n.count ? '' : ' zero'}">${n.count ? `<a href="#products" data-products="${h(n.key)}" title="この階層の商品一覧へ">${fmt(n.count)}</a>` : '0'}</div>
          <div class="r${n.count ? '' : ' zero'}">${n.count ? pct(n.count, total()) : '—'}</div>
          <div class="thumbs">${thumbs(n)}</div>
        </div>` + (open ? kids.map(rec).join('') : '')
      );
    };
    const body = [...d().index.roots].sort(byCount).map(rec).join('');
    return (
      `<div class="tree-row head"><div style="padding-left:34px">カテゴリー名</div><div class="r">登録数</div><div class="r">自社商品</div><div class="r">構成比</div><div>登録されている自社商品</div></div>` +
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
      // 別ページへは移らず、左端の ▶ と同じくその場で開閉する。
      // 下の階層が無い行は、商品のサムネイルをその場に全部並べる。
      const key = products.dataset.products!;
      if (d().index.nodes.get(key)?.children.length) ui.expanded.has(key) ? ui.expanded.delete(key) : ui.expanded.add(key);
      else ui.wide.has(key) ? ui.wide.delete(key) : ui.wide.add(key);
      renderTree();
      root.querySelector<HTMLElement>(`[data-products="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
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
              <span class="note" id="img-hint" style="margin:0"></span>
              <div class="seg" role="group" aria-label="表示範囲">
                <button data-scope="active">自社商品あり</button><button data-scope="all">すべて</button><button data-scope="empty">未進出あり</button>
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
      renderAll();
      // 画面幅が変わると収まる枚数も変わるので、測り直す
      new ResizeObserver(() => markOverflow()).observe(root.querySelector('#tree')!);
    },
    update: () => renderAll(),
  };
}
