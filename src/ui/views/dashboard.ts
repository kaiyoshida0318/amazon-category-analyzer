/** ダッシュボード：集計・カテゴリーツリー・ツリーマップ・グラフ。 */
import { bestQuality, formatPath, keyToPath, type TreeNode } from '../../core/categories';
import { statusOf } from '../../core/classification';
import { treemapLayout } from '../../core/treemap';
import { GRADES, type Grade } from '../../core/types';
import type { Ctx, View } from '../context';
import { fmt, gradeBadge, h, pct, tipAttr } from '../dom';

type Scope = 'active' | 'all' | 'empty';
type Metric = 'products' | 'rows';

const ui = {
  sel: '',
  expanded: new Set<string>(),
  scope: 'active' as Scope,
  metric: 'products' as Metric,
};

const SERIES = ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7'];

export function dashboardView(ctx: Ctx): View {
  let root: HTMLElement;
  /** 第一階層名 → 系列色。商品数の多い順に固定で割り当て、絞り込みでは変えない。 */
  let colorOf = new Map<string, string>();
  let uncoveredMemo = new Map<string, boolean>();

  const d = () => ctx.store.d;
  const total = () => d().index.classifiedProducts;

  function prepare(): void {
    const ranked = [...d().index.roots].filter((n) => n.count > 0).sort(byCount);
    colorOf = new Map(ranked.slice(0, SERIES.length).map((n, i) => [n.name, `var(${SERIES[i]})`]));
    uncoveredMemo = new Map();
    if (ui.sel && !d().index.nodes.has(ui.sel)) ui.sel = '';
  }

  const color = (node: { path: string[] }) => colorOf.get(node.path[0]) ?? 'var(--s-other)';
  const byCount = (a: TreeNode, b: TreeNode) => b.count - a.count || b.rows - a.rows || a.name.localeCompare(b.name, 'ja');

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

  // ---- KPI ----
  function kpis(): string {
    const s = ctx.store.state;
    const cov = d().coverage;
    const open = s.classifications.filter((c) => {
      const st = statusOf(c);
      return st === 'review' || st === 'unclassified';
    }).length;
    const cell = (label: string, value: number, sub: string, act = '', attn = false) =>
      `<${act ? 'button' : 'div'} class="kpi${attn ? ' attn' : ''}" ${act ? `data-act="${act}"` : ''}><small>${label}</small><strong>${fmt(value)}</strong><span>${sub}</span></${act ? 'button' : 'div'}>`;
    return [
      cell('自社商品数', s.products.length, '商品管理番号単位', 'go-products'),
      cell('Amazonカテゴリー登録件数', cov.registeredRows, 'CSVの登録行数'),
      cell('ユニークカテゴリー数', cov.uniquePaths, '重複を除いた階層パス'),
      cell('進出済みカテゴリー数', cov.covered, `全体の ${pct(cov.covered, cov.uniquePaths)}`, 'go-covered'),
      cell('未進出カテゴリー数', cov.uncovered, '配下にも自社商品なし', 'go-uncovered'),
      cell('分類確認が必要な商品数', open, '要確認・未分類', 'go-review', open > 0),
    ].join('');
  }

  // ---- ツリー ----
  function tree(): string {
    const max = Math.max(1, ...d().index.roots.map((n) => n.count));
    const rec = (n: TreeNode): string => {
      if (!inScope(n)) return '';
      const kids = n.children.filter(inScope).sort(byCount);
      const open = ui.expanded.has(n.key);
      const q = n.registered.length ? bestQuality(n) : null;
      return (
        `<div class="tree-row${ui.sel === n.key ? ' sel' : ''}" data-sel="${h(n.key)}" role="treeitem" aria-level="${n.depth}" ${kids.length ? `aria-expanded="${open}"` : ''}>
          <div class="tree-name" style="padding-left:${(n.depth - 1) * 18 + 4}px">
            ${kids.length ? `<button class="tw" data-toggle="${h(n.key)}" aria-label="${open ? '折りたたむ' : '展開する'}">${open ? '▼' : '▶'}</button>` : '<span class="tw"></span>'}
            <span class="lv">${n.depth}</span><span class="t" title="${h(formatPath(n.path))}">${h(n.name)}</span>
            ${q && q.grade !== '未' ? gradeBadge(q.grade) : ''}
          </div>
          <div class="meter"><i style="width:${(n.count / max) * 100}%"></i></div>
          <div class="r cnt${n.count ? '' : ' zero'}">${fmt(n.count)}</div>
          <div class="r${n.count ? '' : ' zero'}">${n.count ? pct(n.count, total()) : '—'}</div>
          <div class="r">${fmt(n.rows)}</div>
        </div>` + (open ? kids.map(rec).join('') : '')
      );
    };
    const body = [...d().index.roots].sort(byCount).map(rec).join('');
    return (
      `<div class="tree-row head"><div style="padding-left:28px">カテゴリー名</div><div></div><div class="r">自社商品</div><div class="r">構成比</div><div class="r">登録数</div></div>` +
      (body || '<div class="empty">該当するカテゴリーがありません</div>')
    );
  }

  // ---- ツリーマップ ----
  function treemap(el: HTMLElement): void {
    const node = ui.sel ? d().index.nodes.get(ui.sel) : undefined;
    const val = (n: TreeNode) => (ui.metric === 'products' ? n.count : n.rows);
    const whole = ui.metric === 'products' ? total() : d().coverage.registeredRows;
    type Item = { key: string; name: string; node: TreeNode; value: number; self: boolean };
    let items: Item[] = (node ? node.children : d().index.roots).map((n) => ({ key: n.key, name: n.name, node: n, value: val(n), self: false }));
    if (node) {
      const own = ui.metric === 'products' ? node.own : node.registered.length;
      if (own > 0) items.push({ key: node.key, name: node.children.length ? `${node.name}（直下）` : node.name, node, value: own, self: true });
    }
    items = items.filter((i) => i.value > 0);
    const W = el.clientWidth || 600;
    const H = el.clientHeight || 430;
    const rects = treemapLayout(items, W, H);
    const unit = ui.metric === 'products' ? '商品' : '件';
    el.innerHTML =
      rects
        .map((r) => {
          const size = r.w < 46 || r.h < 30 ? 'xs' : r.w < 92 || r.h < 56 ? 'sm' : '';
          const q = r.node.registered.length ? bestQuality(r.node).quality : '';
          const tip = tipAttr(formatPath(r.self ? r.node.path : r.node.path), [
            `自社商品 ${fmt(r.self ? r.node.own : r.node.count)}（構成比 ${pct(r.self ? r.node.own : r.node.count, total())}）`,
            `Amazon登録 ${fmt(r.self ? r.node.registered.length : r.node.rows)}件`,
            ...(q ? [`クオリティ ${q}`] : []),
            ...(r.self || r.node.children.length === 0 ? [] : ['クリックで下の階層へ']),
          ]);
          return `<button class="tile ${size}" data-sel="${h(r.key)}" ${tip} style="left:${(r.x / W) * 100}%;top:${(r.y / H) * 100}%;width:${(r.w / W) * 100}%;height:${(r.h / H) * 100}%;background:color-mix(in srgb, ${color(r.node)} 20%, #fff);border-left-color:${color(r.node)}">
            <b>${h(r.name)}</b><strong>${fmt(r.value)}<small>${unit}・${pct(r.value, whole)}</small></strong></button>`;
        })
        .join('') || `<div class="empty">${ui.metric === 'products' ? 'この階層に自社商品はありません' : '表示できるカテゴリーがありません'}</div>`;
  }

  function crumbs(): string {
    const path = keyToPath(ui.sel);
    const parts = path.map((name, i) => {
      const key = path.slice(0, i + 1).join('\u001f');
      return `<i>›</i><button data-sel="${h(key)}" ${i === path.length - 1 ? 'disabled' : ''}>${h(name)}</button>`;
    });
    const up = path.length ? `<button class="btn small" data-sel="${h(path.slice(0, -1).join('\u001f'))}">↑ 上の階層へ</button>` : '';
    return `<button data-sel="" ${path.length ? '' : 'disabled'}>全体</button>${parts.join('')}<span class="spacer"></span>${up}`;
  }

  function selInfo(): string {
    const node = ui.sel ? d().index.nodes.get(ui.sel) : undefined;
    if (!node) return `<div class="note" style="margin:0">ツリーの行やツリーマップの区画を選ぶと、その階層に移動します。</div>`;
    const q = node.registered.length ? bestQuality(node) : null;
    return `<div class="row"><b>${h(node.name)}</b>${q ? gradeBadge(q.grade) : ''}
      <span class="badge neutral">自社商品 ${fmt(node.count)}</span><span class="badge neutral">登録 ${fmt(node.rows)}件</span>
      <span class="spacer"></span>
      <button class="btn small" data-act="sel-products" ${node.count ? '' : 'disabled'}>この階層の商品を見る</button>
      <button class="btn small" data-act="sel-categories">カテゴリー一覧で見る</button></div>`;
  }

  // ---- グラフ ----
  function ranking(): string {
    const top = [...d().index.roots].filter((n) => n.count > 0).sort(byCount).slice(0, 12);
    if (!top.length) return '<div class="empty">分類済みの商品がありません</div>';
    const max = top[0].count;
    return `<div class="bars">${top
      .map(
        (n) => `<div class="lbl" title="${h(n.name)}">${h(n.name)}</div>
        <div class="track" data-sel="${h(n.key)}" ${tipAttr(n.name, [`自社商品 ${fmt(n.count)}（${pct(n.count, total())}）`, `Amazon登録 ${fmt(n.rows)}件`])}><i style="width:${(n.count / max) * 100}%"></i></div>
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
  function renderAll(): void {
    prepare();
    root.querySelector('#kpis')!.innerHTML = kpis();
    renderTreeAndMap();
    root.querySelector('#ch-rank')!.innerHTML = ranking();
    root.querySelector('#ch-comp')!.innerHTML = composition();
    root.querySelector('#ch-cov')!.innerHTML = coverageByGrade();
  }

  function renderTreeAndMap(): void {
    root.querySelector('#tree')!.innerHTML = tree();
    root.querySelector('#crumbs')!.innerHTML = crumbs();
    treemap(root.querySelector('#treemap') as HTMLElement);
    root.querySelector('#selinfo')!.innerHTML = selInfo();
    root.querySelectorAll<HTMLElement>('[data-scope]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === ui.scope)));
    root.querySelectorAll<HTMLElement>('[data-metric]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.metric === ui.metric)));
  }

  function select(key: string): void {
    ui.sel = key;
    const path = keyToPath(key);
    for (let i = 1; i <= path.length; i++) ui.expanded.add(path.slice(0, i).join('\u001f'));
    renderTreeAndMap();
    root.querySelector('.tree-row.sel')?.scrollIntoView({ block: 'nearest' });
  }

  function onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const toggle = t.closest<HTMLElement>('[data-toggle]');
    if (toggle) {
      const k = toggle.dataset.toggle!;
      if (ui.expanded.has(k)) ui.expanded.delete(k);
      else ui.expanded.add(k);
      root.querySelector('#tree')!.innerHTML = tree();
      return;
    }
    const sel = t.closest<HTMLElement>('[data-sel]');
    if (sel) {
      return select(sel.dataset.sel!);
    }
    const grade = t.closest<HTMLElement>('[data-grade]');
    if (grade) return ctx.go('categories', { grades: [grade.dataset.grade as Grade], coverage: 'uncovered' });
    const scope = t.closest<HTMLElement>('[data-scope]');
    if (scope) {
      ui.scope = scope.dataset.scope as Scope;
      return renderTreeAndMap();
    }
    const metric = t.closest<HTMLElement>('[data-metric]');
    if (metric) {
      ui.metric = metric.dataset.metric as Metric;
      return renderTreeAndMap();
    }
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'go-products') ctx.go('products', { status: 'all' });
    else if (act === 'go-review') ctx.go('products', { status: 'open' });
    else if (act === 'go-uncovered') ctx.go('categories', { coverage: 'uncovered', grades: [] });
    else if (act === 'go-covered') ctx.go('categories', { coverage: 'covered', grades: [] });
    else if (act === 'sel-products') ctx.go('products', { prefix: keyToPath(ui.sel), status: 'all' });
    else if (act === 'sel-categories') ctx.go('categories', { prefix: keyToPath(ui.sel), coverage: 'all', grades: [] });
    else if (act === 'expand-1') {
      ui.expanded = new Set(d().index.roots.filter(inScope).map((n) => n.key));
      root.querySelector('#tree')!.innerHTML = tree();
    } else if (act === 'expand-all') {
      ui.expanded = new Set([...d().index.nodes.values()].filter((n) => n.children.length && inScope(n)).map((n) => n.key));
      root.querySelector('#tree')!.innerHTML = tree();
    } else if (act === 'collapse') {
      ui.expanded.clear();
      root.querySelector('#tree')!.innerHTML = tree();
    }
  }

  return {
    mount(el) {
      root = el;
      root.innerHTML = `
        <div class="page-head"><div><h1>ダッシュボード</h1><p>自社商品のカテゴリー分布と、Amazonカテゴリーへの進出状況</p></div></div>
        <div class="kpis" id="kpis"></div>
        <div class="grid cols-2">
          <section class="panel">
            <div class="panel-head"><h2>カテゴリーツリー</h2>
              <div class="row">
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
          <section class="panel">
            <div class="panel-head"><h2>ツリーマップ</h2>
              <div class="seg" role="group" aria-label="面積の基準">
                <button data-metric="products">自社商品数</button><button data-metric="rows">Amazon登録数</button>
              </div>
            </div>
            <div class="crumbs" id="crumbs"></div>
            <div class="treemap" id="treemap"></div>
            <div class="selinfo" id="selinfo"></div>
          </section>
        </div>
        <div class="grid cols-3" style="margin-top:14px">
          <section class="panel"><h2>カテゴリー別 商品数ランキング</h2><p class="note">第一階層ごとの自社商品数（上位12）。バーを押すとツリーで開きます。</p><div id="ch-rank"></div></section>
          <section class="panel"><h2>商品構成比</h2><p class="note">第一階層別。上位5カテゴリーとその他。</p><div id="ch-comp"></div></section>
          <section class="panel"><h2>進出済み・未進出の比較</h2><p class="note">クオリティ評価ごとのユニークカテゴリー数。</p><div id="ch-cov"></div></section>
        </div>`;
      root.addEventListener('click', onClick);
      const ro = new ResizeObserver(() => treemap(root.querySelector('#treemap') as HTMLElement));
      ro.observe(root.querySelector('#treemap')!);
      renderAll();
    },
    update: () => renderAll(),
  };
}
