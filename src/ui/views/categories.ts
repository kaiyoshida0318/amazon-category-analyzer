/** カテゴリー分析：未進出カテゴリーの抽出、リサーチステータスとメモの管理。 */
import { formatPath, pathKey } from '../../core/categories';
import { toCsv } from '../../core/csv';
import { buildNodeRows, upsertResearch, type CategoryRow } from '../../core/research';
import { GRADES, RESEARCH_STATUSES, type Grade, type ResearchStatus } from '../../core/types';
import type { Ctx, NavParams, View } from '../context';
import { download, fmt, h, link, makeMatcher, pager, qualityCell, stamp, toast } from '../dom';
import type { SalesPeriod } from '../../core/media';
import { openClassificationEditor } from '../editor';
import { markOverflow, productsByNode, salesControl, thumbsHtml, thumbUi, toggleWide } from '../thumbs';

type SortKey = 'path' | 'count' | 'rows' | 'grade' | 'status' | 'covered';

const f = {
  coverage: 'all' as 'uncovered' | 'covered' | 'all',
  grades: new Set<Grade>(),
  quality: '',
  level1: '',
  /** 第何階層まで表示するか。最初は第1階層だけ。 */
  level: 1,
  /** 行の「開く」で個別に開いているカテゴリー（階層パスのキー）。 */
  open: new Set<string>(),
  status: '' as '' | ResearchStatus,
  minCount: '',
  query: '',
  prefix: null as string[] | null,
  sort: 'count' as SortKey,
  dir: -1,
  page: 1,
  size: 50,
};

/** 左の列の「選択中」表示用：いまの進出状況の絞り込み。 */
export const categoriesCoverage = (): 'uncovered' | 'covered' | 'all' => f.coverage;

const GRADE_RANK: Record<Grade, number> = { A: 0, B: 1, C: 2, D: 3, 未: 4 };

export function categoriesView(ctx: Ctx): View {
  let root: HTMLElement;
  let current: CategoryRow[] = [];

  function applyParams(p?: NavParams): void {
    if (!p) return;
    if (p.coverage) f.coverage = p.coverage;
    if (p.grades) f.grades = new Set(p.grades);
    if (p.level) f.level = Math.min(4, Math.max(1, p.level));
    f.open.clear();
    f.prefix = p.prefix?.length ? p.prefix : null;
    f.quality = '';
    f.level1 = '';
    f.query = '';
    f.status = '';
    f.minCount = '';
    f.page = 1;
  }

  let allRows: CategoryRow[] = [];
  let summary = { total: 0, registered: 0 };

  /** 表示する階層までの行と、「開く」で開いた親の直下の行を出す。 */
  function visible(r: CategoryRow): boolean {
    if (r.path.length <= f.level) return true;
    const parent = r.path.slice(0, -1);
    if (!f.open.has(pathKey(parent))) return false;
    for (let d = parent.length - 1; d > f.level - 1 && d >= 1; d--) {
      if (!f.open.has(pathKey(r.path.slice(0, d)))) return false;
    }
    return true;
  }

  function filtered(): CategoryRow[] {
    const match = makeMatcher(f.query);
    const min = f.minCount === '' ? null : Number(f.minCount);
    const prefixKey = f.prefix ? pathKey(f.prefix) : null;
    const rows = allRows.filter((r) => {
      if (!visible(r)) return false;
      if (f.coverage === 'uncovered' && r.covered) return false;
      if (f.coverage === 'covered' && !r.covered) return false;
      if (f.grades.size && !(r.registered && f.grades.has(r.grade))) return false;
      if (f.quality && !r.node.registered.some((c) => c.quality === f.quality)) return false;
      if (f.level1 && r.path[0] !== f.level1) return false;
      if (f.status && r.status !== f.status) return false;
      if (min !== null && Number.isFinite(min) && r.count < min) return false;
      if (prefixKey && !(r.node.key === prefixKey || r.node.key.startsWith(prefixKey + '\u001f'))) return false;
      return match(r.path.join(' ') + ' ' + r.quality + ' ' + r.memo);
    });
    summary = { total: rows.length, registered: rows.filter((r) => r.registered).length };
    const cmp: Record<SortKey, (a: CategoryRow, b: CategoryRow) => number> = {
      path: (a, b) => a.node.name.localeCompare(b.node.name, 'ja'),
      count: (a, b) => a.count - b.count,
      rows: (a, b) => a.node.rows - b.node.rows,
      grade: (a, b) => GRADE_RANK[a.grade] - GRADE_RANK[b.grade] || a.quality.localeCompare(b.quality, 'ja'),
      status: (a, b) => RESEARCH_STATUSES.indexOf(a.status) - RESEARCH_STATUSES.indexOf(b.status),
      covered: (a, b) => Number(b.covered) - Number(a.covered) || b.count - a.count,
    };
    // 階層のまとまりを崩さない並べ替え：同じ親の中で並べ、親のすぐ下に子を置く。
    // 途中の階層が絞り込みで外れていても、その階層の値で位置を決める。
    const byKey = new Map(allRows.map((r) => [r.node.key, r]));
    const chain = (r: CategoryRow) => r.path.map((_, i) => byKey.get(pathKey(r.path.slice(0, i + 1)))!);
    const chains = new Map(rows.map((r) => [r, chain(r)]));
    const one = (a: CategoryRow, b: CategoryRow) => cmp[f.sort](a, b) * f.dir || a.node.name.localeCompare(b.node.name, 'ja');
    return rows.sort((a, b) => {
      const ca = chains.get(a)!;
      const cb = chains.get(b)!;
      for (let i = 0; i < Math.min(ca.length, cb.length); i++) {
        if (ca[i] !== cb[i]) return one(ca[i], cb[i]);
      }
      return ca.length - cb.length;
    });
  }

  function table(): string {
    allRows = buildNodeRows(ctx.store.d.index, ctx.store.state.research);
    current = filtered();
    const max = Math.max(1, Math.ceil(current.length / f.size));
    f.page = Math.min(Math.max(1, f.page), max);
    const rows = current.slice((f.page - 1) * f.size, f.page * f.size);
    const th = (key: SortKey, label: string, cls = '') =>
      `<th class="${cls}" aria-sort="${f.sort === key ? (f.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-sort="${key}">${label}${f.sort === key ? (f.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
    // 自分の階層名は濃く、上位の階層名は薄く出す（どの階層の行かが分かるように）
    const lv = (r: CategoryRow, i: number) =>
      r.path[i]
        ? `<td class="lv${i === r.path.length - 1 ? ' self' : ' anc'}" title="${h(r.path[i])}">${h(r.path[i])}</td>`
        : i === r.path.length && r.node.children.length && r.path.length >= f.level
          ? opener(r)
          : '<td class="lv dim"></td>';
    // 自分の名前のすぐ右（＝1つ下の階層の列）に、下の階層を開くボタンを置く
    const opener = (r: CategoryRow) => {
      const isOpen = f.open.has(r.node.key);
      return `<td class="lv"><button class="opener" data-open="${h(r.node.key)}" aria-expanded="${isOpen}" title="「${h(r.node.name)}」の下の階層を${isOpen ? '閉じる' : 'この場で開く'}">${isOpen ? '▼ 閉じる' : `▶ 開く（${fmt(r.node.children.length)}）`}</button></td>`;
    };
    const st = ctx.store.state;
    const under = productsByNode(st, ctx.store.d.classById);
    const thumbs = (r: CategoryRow) =>
      thumbsHtml(st, ctx.store.d.classById, r.node.key, under.get(r.node.key) ?? [], r.node.children.length ? (f.open.has(r.node.key) ? '下の階層を閉じる' : '下の階層を開く') : 'この階層の商品をすべて並べる');
    const body = rows
      .map(
        (r) => `<tr data-key="${h(r.node.key)}" class="d${r.path.length}${r.covered ? ' covered' : ''}">
          <td class="cov">${r.covered ? '<span class="covmark on" title="このカテゴリーか配下に自社商品があります">✓ 進出済み</span>' : '<span class="covmark" title="このカテゴリーと配下に自社商品がありません">未進出</span>'}</td>
          ${lv(r, 0)}${lv(r, 1)}${lv(r, 2)}${lv(r, 3)}
          <td class="r">${r.count ? `<a href="#products" data-products="${h(r.node.key)}">${fmt(r.count)}</a>` : '<span class="dim">0</span>'}</td>
          <td class="r">${r.node.children.length ? `<a href="#categories" data-drill="${h(r.node.key)}" title="このカテゴリーの配下だけを表示">${fmt(r.node.rows)}</a>` : fmt(r.node.rows)}</td>
          <td>${r.registered ? qualityCell(r.quality) : '<span class="dim" title="CSVにこの階層の行はありません（配下にだけ行があります）">—</span>'}${r.node.registered.length > 1 ? ` <span class="badge neutral" title="同じ階層パスがCSVに${r.node.registered.length}行あります">×${r.node.registered.length}</span>` : ''}</td>
          <td>${link(r.url, 'ランキング')}</td>
          <td class="thumbs-cell"><div class="thumbs">${thumbs(r)}</div></td>
          <td><select data-status aria-label="リサーチステータス">${RESEARCH_STATUSES.map((s) => `<option${s === r.status ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
          <td><input type="text" data-memo value="${h(r.memo)}" placeholder="メモ" aria-label="メモ"></td>
        </tr>`,
      )
      .join('');
    return `<p class="note" id="c-summary" style="margin:0 0 8px">第${f.level}階層まで${f.open.size ? '＋個別に開いた階層' : ''}：<b class="num">${fmt(summary.total)}</b>件（CSVに行があるカテゴリー <b class="num" data-reg>${fmt(summary.registered)}</b>件${summary.total - summary.registered ? `・配下にだけ行がある上位階層 ${fmt(summary.total - summary.registered)}件` : ''}）</p>
      <div class="table-wrap"><table>
      <thead><tr>${th('covered', '進出')}${th('path', '第一階層')}<th>第二階層</th><th>第三階層</th><th>第四階層</th>${th('count', '自社商品数', 'r')}${th('rows', '配下の登録数', 'r')}${th('grade', 'クオリティ')}<th>Amazon売れ筋</th><th>登録されている自社商品</th>${th('status', 'リサーチ')}<th>メモ</th></tr></thead>
      <tbody>${body}</tbody></table>${current.length ? '' : '<div class="empty">条件に合うカテゴリーがありません。絞り込みを緩めてください。</div>'}</div>${pager(current.length, f.page, f.size)}`;
  }

  function shell(): void {
    const level1 = [...new Set(ctx.store.state.categories.map((c) => c.path[0]))].sort((a, b) => a.localeCompare(b, 'ja'));
    const qualities = [...new Set(ctx.store.state.categories.map((c) => c.quality))].sort((a, b) => a.localeCompare(b, 'ja'));
    root.innerHTML = `
      <div class="page-head"><div><h1>カテゴリー分析</h1><p>商品のないカテゴリーも含めた全体の一覧。未進出＝そのカテゴリーと配下に、現在の自社商品が1件も分類されていない状態</p></div>
        <div class="row"><button class="btn primary" data-act="ab">A・B評価の未進出を表示</button><button class="btn" data-act="reset">条件をリセット</button><button class="btn" data-act="csv">表示中をCSV出力</button></div></div>
      <section class="panel" style="margin-bottom:12px">
        <div class="filters">
          <div class="field">表示する階層<div class="seg" role="group" aria-label="表示する階層">
            <button data-level="1">第1まで</button><button data-level="2">第2まで</button><button data-level="3">第3まで</button><button data-level="4">第4まで</button></div></div>
          <div class="field">進出状況<div class="seg" role="group">
            <button data-cov="all">すべて</button><button data-cov="covered">進出済み</button><button data-cov="uncovered">未進出</button></div></div>
          <div class="field">評価（A〜D）<div class="row" style="gap:4px">${GRADES.map((g) => `<button class="btn" data-g="${g}">${g === '未' ? '選択前' : g}</button>`).join('')}</div></div>
          <label class="field">クオリティ詳細<select id="c-quality"><option value="">すべて</option>${qualities.map((q) => `<option value="${h(q)}">${h(q || '（空欄）')}</option>`).join('')}</select></label>
          <label class="field">第一階層<select id="c-l1" style="max-width:190px"><option value="">すべて</option>${level1.map((n) => `<option value="${h(n)}">${h(n)}</option>`).join('')}</select></label>
          <label class="field">リサーチ<select id="c-status"><option value="">すべて</option>${RESEARCH_STATUSES.map((s) => `<option>${s}</option>`).join('')}</select></label>
          <label class="field">商品数（以上）<input type="number" id="c-min" min="0" style="width:84px" placeholder="0"></label>
          <label class="field" style="flex:1;min-width:200px">キーワード<input type="search" id="c-q" placeholder="カテゴリー名・クオリティ・メモ"></label>
          <div class="field" id="c-sales">${salesControl(ctx.store.state)}</div>
        </div>
        <div id="c-prefix" style="margin-top:8px"></div>
      </section>
      <div id="c-table"></div>`;
    syncControls();
  }

  function syncControls(): void {
    root.querySelectorAll<HTMLElement>('[data-level]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.level) === f.level)));
    root.querySelectorAll<HTMLElement>('[data-cov]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cov === f.coverage)));
    root.querySelectorAll<HTMLElement>('[data-g]').forEach((b) => b.setAttribute('aria-pressed', String(f.grades.has(b.dataset.g as Grade))));
    (root.querySelector('#c-quality') as HTMLSelectElement).value = f.quality;
    (root.querySelector('#c-l1') as HTMLSelectElement).value = f.level1;
    (root.querySelector('#c-status') as HTMLSelectElement).value = f.status;
    (root.querySelector('#c-min') as HTMLInputElement).value = f.minCount;
    (root.querySelector('#c-q') as HTMLInputElement).value = f.query;
    root.querySelector('#c-prefix')!.innerHTML = f.prefix
      ? `<span class="chip">階層：${h(formatPath(f.prefix))}<button data-act="clear-prefix" aria-label="階層の絞り込みを解除">×</button></span>`
      : '';
  }

  const renderTable = (): void => {
    root.querySelector('#c-table')!.innerHTML = table();
    markOverflow(root);
  };

  /** 表を描き直しても、見ていた位置（表の中と画面全体のスクロール）を変えない。 */
  function renderKeepingScroll(focus?: string): void {
    const wrap = root.querySelector('.table-wrap');
    const main = root.closest('.main');
    const pos = { top: wrap?.scrollTop ?? 0, left: wrap?.scrollLeft ?? 0, main: main?.scrollTop ?? 0 };
    renderTable();
    const next = root.querySelector('.table-wrap');
    if (next) {
      next.scrollTop = pos.top;
      next.scrollLeft = pos.left;
    }
    if (main) main.scrollTop = pos.main;
    if (focus) root.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }

  function toggleOpen(key: string): void {
    if (f.open.has(key)) {
      for (const k of [...f.open]) if (k === key || k.startsWith(key + '\u001f')) f.open.delete(k);
    } else f.open.add(key);
  }

  function exportCsv(): void {
    const head = ['第一階層', '第二階層', '第三階層', '第四階層', '自社商品数', '進出状況', '評価', 'クオリティ', 'Amazon売れ筋ランキングURL', 'リサーチステータス', 'メモ', 'CSV No'];
    const rows = current.map((r) => [r.path[0] ?? '', r.path[1] ?? '', r.path[2] ?? '', r.path[3] ?? '', r.count, r.covered ? '進出済み' : '未進出', r.grade === '未' ? '' : r.grade, r.quality, r.url, r.status, r.memo, r.id || '']);
    download(`カテゴリー分析_${stamp()}.csv`, toCsv([head, ...rows]), 'text/csv;charset=utf-8');
    toast(`${fmt(rows.length)}件をCSVに出力しました`);
  }

  function onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const cov = t.closest<HTMLElement>('[data-cov]');
    const g = t.closest<HTMLElement>('[data-g]');
    const sort = t.closest<HTMLElement>('[data-sort]');
    const page = t.closest<HTMLElement>('[data-page]');
    const prod = t.closest<HTMLElement>('[data-products]');
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (prod) {
      e.preventDefault();
      return ctx.go('products', { prefix: prod.dataset.products!.split('\u001f'), status: 'all' });
    }
    // 右側の自社商品：サムネイルで分類の編集、「全n件」「全展開」はその場で開閉
    const thumb = t.closest<HTMLElement>('[data-product]');
    if (thumb) {
      const p = ctx.store.state.products.find((x) => x.id === thumb.dataset.product);
      if (p) openClassificationEditor(ctx, p);
      return;
    }
    const wide = t.closest<HTMLElement>('[data-wide]');
    if (wide) {
      toggleWide(wide.dataset.wide!);
      return renderKeepingScroll(`.pwide[data-wide="${CSS.escape(wide.dataset.wide!)}"]`);
    }
    const more = t.closest<HTMLElement>('[data-more]');
    if (more) {
      const key = more.dataset.more!;
      if (ctx.store.d.index.nodes.get(key)?.children.length) toggleOpen(key);
      else toggleWide(key);
      return renderKeepingScroll(`[data-more="${CSS.escape(key)}"]`);
    }
    const opener = t.closest<HTMLElement>('[data-open]');
    if (opener) {
      // その行の下の階層だけを、その場で開閉する（ページ位置はそのまま）
      const key = opener.dataset.open!;
      toggleOpen(key);
      return renderKeepingScroll(`[data-open="${CSS.escape(key)}"]`);
    }
    const level = t.closest<HTMLElement>('[data-level]');
    const drill = t.closest<HTMLElement>('[data-drill]');
    if (drill) {
      // 配下だけに絞り、1つ下の階層まで開く
      e.preventDefault();
      f.prefix = drill.dataset.drill!.split('\u001f');
      f.level = Math.min(4, Math.max(f.level, f.prefix.length + 1));
    } else if (level) {
      f.level = Number(level.dataset.level);
      f.open.clear();
    }
    else if (cov) f.coverage = cov.dataset.cov as typeof f.coverage;
    else if (g) {
      const grade = g.dataset.g as Grade;
      if (f.grades.has(grade)) f.grades.delete(grade);
      else f.grades.add(grade);
    } else if (sort) {
      const key = sort.dataset.sort as SortKey;
      if (f.sort === key) f.dir = -f.dir;
      else {
        f.sort = key;
        f.dir = key === 'count' || key === 'rows' ? -1 : 1;
      }
    } else if (page) {
      f.page += Number(page.dataset.page);
      renderTable();
      root.querySelector('.table-wrap')?.scrollTo({ top: 0 });
      return;
    } else if (act === 'ab') {
      applyParams({ coverage: 'uncovered', grades: ['A', 'B'], level: 4 });
      f.sort = 'grade';
      f.dir = 1;
    } else if (act === 'reset') {
      applyParams({ coverage: 'all', grades: [], level: 1 });
      f.sort = 'count';
      f.dir = -1;
    } else if (act === 'clear-prefix') {
      f.prefix = null;
    } else if (act === 'csv') {
      return exportCsv();
    } else return;
    f.page = 1;
    syncControls();
    renderTable();
    ctx.filtersChanged();
  }

  function onInput(e: Event): void {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.id === 'sales-period') {
      thumbUi.period = t.value as SalesPeriod;
      return renderKeepingScroll();
    }
    if (t.id === 'c-q') f.query = t.value;
    else if (t.id === 'c-min') f.minCount = t.value;
    else if (t.id === 'c-quality') f.quality = t.value;
    else if (t.id === 'c-l1') f.level1 = t.value;
    else if (t.id === 'c-status') f.status = t.value as typeof f.status;
    else return;
    f.page = 1;
    renderTable();
  }

  /** 行内のステータス・メモは即保存する。表は描き直さない（入力中のフォーカスを保つ）。 */
  function onChange(e: Event): void {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const key = t.closest<HTMLElement>('tr[data-key]')?.dataset.key;
    if (!key || !(t.matches('[data-status]') || t.matches('[data-memo]'))) return;
    const patch = t.matches('[data-status]') ? { status: t.value as ResearchStatus } : { memo: t.value.trim() };
    const s = ctx.store.state;
    ctx.store.set({ ...s, research: upsertResearch(s.research, key.split('\u001f'), patch) }, { silent: true });
    toast('リサーチ記録を保存しました');
  }

  return {
    mount(el, params) {
      root = el;
      applyParams(params);
      shell();
      renderTable();
      root.addEventListener('click', onClick);
      root.addEventListener('input', onInput);
      root.addEventListener('change', onChange);
      // 画面幅が変わると収まる枚数も変わるので、測り直す
      new ResizeObserver(() => markOverflow(root)).observe(root);
    },
    update() {
      shell();
      renderTable();
    },
  };
}
