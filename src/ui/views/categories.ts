/** カテゴリー分析：未進出カテゴリーの抽出、リサーチステータスとメモの管理。 */
import { formatPath, pathKey } from '../../core/categories';
import { toCsv } from '../../core/csv';
import { upsertResearch, type CategoryRow } from '../../core/research';
import { GRADES, RESEARCH_STATUSES, type Grade, type ResearchStatus } from '../../core/types';
import type { Ctx, NavParams, View } from '../context';
import { download, fmt, h, link, makeMatcher, pager, qualityCell, stamp, toast } from '../dom';

type SortKey = 'path' | 'count' | 'grade' | 'status' | 'depth' | 'covered';

const f = {
  coverage: 'all' as 'uncovered' | 'covered' | 'all',
  grades: new Set<Grade>(),
  quality: '',
  level1: '',
  depth: 0,
  status: '' as '' | ResearchStatus,
  minCount: '',
  query: '',
  prefix: null as string[] | null,
  sort: 'grade' as SortKey,
  dir: 1,
  page: 1,
  size: 50,
};

const GRADE_RANK: Record<Grade, number> = { A: 0, B: 1, C: 2, D: 3, 未: 4 };

export function categoriesView(ctx: Ctx): View {
  let root: HTMLElement;
  let current: CategoryRow[] = [];

  function applyParams(p?: NavParams): void {
    if (!p) return;
    if (p.coverage) f.coverage = p.coverage;
    if (p.grades) f.grades = new Set(p.grades);
    f.prefix = p.prefix?.length ? p.prefix : null;
    f.quality = '';
    f.level1 = '';
    f.query = '';
    f.status = '';
    f.depth = 0;
    f.minCount = '';
    f.page = 1;
  }

  function filtered(): CategoryRow[] {
    const match = makeMatcher(f.query);
    const min = f.minCount === '' ? null : Number(f.minCount);
    const prefixKey = f.prefix ? pathKey(f.prefix) : null;
    const rows = ctx.store.d.rows.filter((r) => {
      if (f.coverage === 'uncovered' && r.covered) return false;
      if (f.coverage === 'covered' && !r.covered) return false;
      if (f.grades.size && !f.grades.has(r.grade)) return false;
      if (f.quality && !r.node.registered.some((c) => c.quality === f.quality)) return false;
      if (f.level1 && r.path[0] !== f.level1) return false;
      if (f.depth && r.path.length !== f.depth) return false;
      if (f.status && r.status !== f.status) return false;
      if (min !== null && Number.isFinite(min) && r.count < min) return false;
      if (prefixKey && !(r.node.key === prefixKey || r.node.key.startsWith(prefixKey + '\u001f'))) return false;
      return match(r.path.join(' ') + ' ' + r.quality + ' ' + r.memo);
    });
    const cmp: Record<SortKey, (a: CategoryRow, b: CategoryRow) => number> = {
      path: (a, b) => formatPath(a.path).localeCompare(formatPath(b.path), 'ja'),
      count: (a, b) => a.count - b.count,
      grade: (a, b) => GRADE_RANK[a.grade] - GRADE_RANK[b.grade] || a.quality.localeCompare(b.quality, 'ja'),
      status: (a, b) => RESEARCH_STATUSES.indexOf(a.status) - RESEARCH_STATUSES.indexOf(b.status),
      depth: (a, b) => a.path.length - b.path.length,
      covered: (a, b) => Number(b.covered) - Number(a.covered) || b.count - a.count,
    };
    return rows.sort((a, b) => cmp[f.sort](a, b) * f.dir || formatPath(a.path).localeCompare(formatPath(b.path), 'ja'));
  }

  function table(): string {
    current = filtered();
    const max = Math.max(1, Math.ceil(current.length / f.size));
    f.page = Math.min(Math.max(1, f.page), max);
    const rows = current.slice((f.page - 1) * f.size, f.page * f.size);
    const th = (key: SortKey, label: string, cls = '') =>
      `<th class="${cls}" aria-sort="${f.sort === key ? (f.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-sort="${key}">${label}${f.sort === key ? (f.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
    const lv = (r: CategoryRow, i: number) => (r.path[i] ? `<td class="lv" title="${h(r.path[i])}">${h(r.path[i])}</td>` : '<td class="lv dim">—</td>');
    const body = rows
      .map(
        (r) => `<tr data-key="${h(r.node.key)}" class="${r.covered ? 'covered' : ''}">
          <td class="cov">${r.covered ? '<span class="covmark on" title="このカテゴリーか配下に自社商品があります">✓ 進出済み</span>' : '<span class="covmark" title="このカテゴリーと配下に自社商品がありません">未進出</span>'}</td>
          ${lv(r, 0)}${lv(r, 1)}${lv(r, 2)}${lv(r, 3)}
          <td class="r">${r.count ? `<a href="#products" data-products="${h(r.node.key)}">${fmt(r.count)}</a>` : '<span class="dim">0</span>'}</td>
          <td>${qualityCell(r.quality)}${r.node.registered.length > 1 ? ` <span class="badge neutral" title="同じ階層パスがCSVに${r.node.registered.length}行あります">×${r.node.registered.length}</span>` : ''}</td>
          <td>${link(r.url, 'ランキング')}</td>
          <td><select data-status aria-label="リサーチステータス">${RESEARCH_STATUSES.map((s) => `<option${s === r.status ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
          <td><input type="text" data-memo value="${h(r.memo)}" placeholder="メモ" aria-label="メモ"></td>
        </tr>`,
      )
      .join('');
    return `<div class="table-wrap"><table>
      <thead><tr>${th('covered', '進出')}${th('path', '第一階層')}<th>第二階層</th><th>第三階層</th><th>第四階層</th>${th('count', '自社商品数', 'r')}${th('grade', 'クオリティ')}<th>Amazon売れ筋</th>${th('status', 'リサーチ')}<th>メモ</th></tr></thead>
      <tbody>${body}</tbody></table>${current.length ? '' : '<div class="empty">条件に合うカテゴリーがありません。絞り込みを緩めてください。</div>'}</div>${pager(current.length, f.page, f.size)}`;
  }

  function shell(): void {
    const level1 = [...new Set(ctx.store.state.categories.map((c) => c.path[0]))].sort((a, b) => a.localeCompare(b, 'ja'));
    const qualities = [...new Set(ctx.store.state.categories.map((c) => c.quality))].sort((a, b) => a.localeCompare(b, 'ja'));
    root.innerHTML = `
      <div class="page-head"><div><h1>カテゴリー分析</h1><p>未進出＝そのカテゴリーと配下に、現在の自社商品が1件も分類されていない状態</p></div>
        <div class="row"><button class="btn primary" data-act="ab">A・B評価の未進出を表示</button><button class="btn" data-act="reset">条件をリセット</button><button class="btn" data-act="csv">表示中をCSV出力</button></div></div>
      <section class="panel" style="margin-bottom:12px">
        <div class="filters">
          <div class="field">進出状況<div class="seg" role="group">
            <button data-cov="all">すべて</button><button data-cov="covered">進出済み</button><button data-cov="uncovered">未進出</button></div></div>
          <div class="field">評価（A〜D）<div class="row" style="gap:4px">${GRADES.map((g) => `<button class="btn" data-g="${g}">${g === '未' ? '選択前' : g}</button>`).join('')}</div></div>
          <label class="field">クオリティ詳細<select id="c-quality"><option value="">すべて</option>${qualities.map((q) => `<option value="${h(q)}">${h(q || '（空欄）')}</option>`).join('')}</select></label>
          <label class="field">第一階層<select id="c-l1" style="max-width:190px"><option value="">すべて</option>${level1.map((n) => `<option value="${h(n)}">${h(n)}</option>`).join('')}</select></label>
          <label class="field">階層の深さ<select id="c-depth"><option value="0">すべて</option><option value="1">第一階層</option><option value="2">第二階層</option><option value="3">第三階層</option><option value="4">第四階層</option></select></label>
          <label class="field">リサーチ<select id="c-status"><option value="">すべて</option>${RESEARCH_STATUSES.map((s) => `<option>${s}</option>`).join('')}</select></label>
          <label class="field">商品数（以上）<input type="number" id="c-min" min="0" style="width:84px" placeholder="0"></label>
          <label class="field" style="flex:1;min-width:200px">キーワード<input type="search" id="c-q" placeholder="カテゴリー名・クオリティ・メモ"></label>
        </div>
        <div id="c-prefix" style="margin-top:8px"></div>
      </section>
      <div id="c-table"></div>`;
    syncControls();
  }

  function syncControls(): void {
    root.querySelectorAll<HTMLElement>('[data-cov]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cov === f.coverage)));
    root.querySelectorAll<HTMLElement>('[data-g]').forEach((b) => b.setAttribute('aria-pressed', String(f.grades.has(b.dataset.g as Grade))));
    (root.querySelector('#c-quality') as HTMLSelectElement).value = f.quality;
    (root.querySelector('#c-l1') as HTMLSelectElement).value = f.level1;
    (root.querySelector('#c-depth') as HTMLSelectElement).value = String(f.depth);
    (root.querySelector('#c-status') as HTMLSelectElement).value = f.status;
    (root.querySelector('#c-min') as HTMLInputElement).value = f.minCount;
    (root.querySelector('#c-q') as HTMLInputElement).value = f.query;
    root.querySelector('#c-prefix')!.innerHTML = f.prefix
      ? `<span class="chip">階層：${h(formatPath(f.prefix))}<button data-act="clear-prefix" aria-label="階層の絞り込みを解除">×</button></span>`
      : '';
  }

  const renderTable = (): void => {
    root.querySelector('#c-table')!.innerHTML = table();
  };

  function exportCsv(): void {
    const head = ['第一階層', '第二階層', '第三階層', '第四階層', '自社商品数', '進出状況', '評価', 'クオリティ', 'Amazon売れ筋ランキングURL', 'リサーチステータス', 'メモ', 'CSV No'];
    const rows = current.map((r) => [r.path[0] ?? '', r.path[1] ?? '', r.path[2] ?? '', r.path[3] ?? '', r.count, r.covered ? '進出済み' : '未進出', r.grade === '未' ? '' : r.grade, r.quality, r.url, r.status, r.memo, r.id]);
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
    if (cov) f.coverage = cov.dataset.cov as typeof f.coverage;
    else if (g) {
      const grade = g.dataset.g as Grade;
      if (f.grades.has(grade)) f.grades.delete(grade);
      else f.grades.add(grade);
    } else if (sort) {
      const key = sort.dataset.sort as SortKey;
      if (f.sort === key) f.dir = -f.dir;
      else {
        f.sort = key;
        f.dir = key === 'count' ? -1 : 1;
      }
    } else if (page) {
      f.page += Number(page.dataset.page);
      renderTable();
      root.querySelector('.table-wrap')?.scrollTo({ top: 0 });
      return;
    } else if (act === 'ab') {
      applyParams({ coverage: 'uncovered', grades: ['A', 'B'] });
      f.sort = 'grade';
      f.dir = 1;
    } else if (act === 'reset') {
      applyParams({ coverage: 'all', grades: [] });
    } else if (act === 'clear-prefix') {
      f.prefix = null;
    } else if (act === 'csv') {
      return exportCsv();
    } else return;
    f.page = 1;
    syncControls();
    renderTable();
  }

  function onInput(e: Event): void {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.id === 'c-q') f.query = t.value;
    else if (t.id === 'c-min') f.minCount = t.value;
    else if (t.id === 'c-quality') f.quality = t.value;
    else if (t.id === 'c-l1') f.level1 = t.value;
    else if (t.id === 'c-depth') f.depth = Number(t.value);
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
    },
    update() {
      shell();
      renderTable();
    },
  };
}
