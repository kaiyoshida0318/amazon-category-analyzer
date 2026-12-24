/** カテゴリー分析：未進出カテゴリーの抽出、リサーチステータスとメモの管理。 */
import { formatPath, pathKey, rankingLink, type TreeNode } from '../../core/categories';
import { toCsv } from '../../core/csv';
import { buildNodeRows, upsertResearch, type CategoryRow } from '../../core/research';
import { RESEARCH_STATUSES, type Grade, type ResearchStatus } from '../../core/types';
import type { Ctx, NavParams, View } from '../context';
import { download, fmt, h, makeMatcher, pager, stamp, toast } from '../dom';
import type { SalesPeriod } from '../../core/media';
import { applyCols, colEditorRow, handleColEvent, isColEditorOpen, toggleColEditor } from '../colwidths';
import { openClassificationEditor } from '../editor';
import { junkaiMark } from '../junkaiMark';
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
  /** リサーチ状況での絞り込み（列を外したため、画面からは使わない）。 */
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
    // 下の階層の行が実際に出ている行（＝開いている行）。絞り込みで子が出ていない行は含めない
    const shownKeys = new Set(rows.filter((r) => r.path.length > 1).map((r) => pathKey(r.path.slice(0, -1))));
    const st = ctx.store.state;
    const under = productsByNode(st, ctx.store.d.classById);
    const thumbs = (r: CategoryRow) =>
      thumbsHtml(st, ctx.store.d.classById, r.node.key, under.get(r.node.key) ?? [], r.node.children.length ? (f.open.has(r.node.key) ? '下の階層を閉じる' : '下の階層を開く') : 'この階層の商品をすべて並べる', shownKeys.has(r.node.key), f.open.has(r.node.key) && r.path.length >= f.level);
    // 行の左端：下の階層を開閉するボタン。表示階層の設定で最初から開いている行は、開いている印だけ出す
    const toggle = (r: CategoryRow) => {
      if (!r.node.children.length) return '<span class="tw"></span>';
      if (r.path.length < f.level) return '<span class="tw on" title="「表示する階層」の設定で開いています">▼</span>';
      const isOpen = f.open.has(r.node.key);
      return `<button class="tw" data-open="${h(r.node.key)}" aria-expanded="${isOpen}" aria-label="「${h(r.node.name)}」の下の階層を${isOpen ? '閉じる' : '開く'}（${fmt(r.node.children.length)}）" title="下の階層を${isOpen ? '閉じる' : `この場で開く（${fmt(r.node.children.length)}）`}">${isOpen ? '▼' : '▶'}</button>`;
    };
    // 下の階層ごとの「進出済み／全体」。その行より下にある階層の分だけ出す
    const below = (r: CategoryRow) => {
      const c = levelCounts(r.node);
      const chips = [2, 3, 4]
        .filter((lv) => lv > r.path.length && c[lv]!.total)
        .map((lv) => `<span class="lvcount${c[lv]!.covered ? '' : ' none'}" data-lv="${lv}" title="第${lv}階層：${fmt(c[lv]!.total)}カテゴリーのうち ${fmt(c[lv]!.covered)}に自社商品あり"><i>${lv}</i>${fmt(c[lv]!.covered)}<small>/${fmt(c[lv]!.total)}</small></span>`)
        .join('');
      return chips || '<span class="dim">—</span>';
    };
    const amazon = (r: CategoryRow) => {
      const l = rankingLink(r.node);
      return l ? `<a class="ext" href="${h(l.url)}" target="_blank" rel="noopener noreferrer" title="「${h(r.node.name)}」のAmazon売れ筋ランキングを開く${l.derived ? '（配下のURLから推定したページ）' : ''}">Amazon ↗</a>` : '';
    };
    // カテゴリー名のすぐ右に出す小さなリンク（そのカテゴリーのAmazon売れ筋ランキングへ）
    const jump = (r: CategoryRow) => {
      const l = rankingLink(r.node);
      return l ? `<a class="jump" data-ext href="${h(l.url)}" target="_blank" rel="noopener noreferrer" title="「${h(r.node.name)}」のAmazon売れ筋ランキングを開く${l.derived ? '（配下のURLから推定したページ）' : ''}" aria-label="${h(r.node.name)}のAmazon売れ筋ランキングを新しいタブで開く"><svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M4.5 2.5H2.5v7h7v-2M7 2h3v3M10 2 5.5 6.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></a>` : '';
    };
    const body = rows
      .map(
        (r) => `<div class="tree-row crow d${r.path.length}${r.covered ? ' covered' : ' uncovered'}${r.node.children.length && r.path.length >= f.level ? ' can-open' : ''}" data-key="${h(r.node.key)}" role="row" aria-level="${r.path.length}">
          <div class="tree-name" style="padding-left:${(r.path.length - 1) * 20 + 6}px">
            ${toggle(r)}<span class="lv">${r.path.length}</span><span class="t" title="${h(formatPath(r.path))}${r.covered ? '' : '（未進出：このカテゴリーと配下に自社商品がありません）'}">${h(r.node.name)}</span>
            ${jump(r)}
          </div>
          <div class="lvcounts">${below(r)}</div>
          <div class="jkc">${junkaiMark(ctx.store.d.index, r.node)}</div>
          <div class="amz">${amazon(r)}</div>
          <div class="thumbs">${thumbs(r)}</div>
        </div>`,
      )
      .join('');
    return `<p class="note" id="c-summary" style="margin:0 0 8px">第${f.level}階層まで${f.open.size ? '＋個別に開いた階層' : ''}：<b class="num">${fmt(summary.total)}</b>件（CSVに行があるカテゴリー <b class="num" data-reg>${fmt(summary.registered)}</b>件${summary.total - summary.registered ? `・配下にだけ行がある上位階層 ${fmt(summary.total - summary.registered)}件` : ''}）</p>
      <section class="panel flush"><div class="table-wrap ctree" role="table">
      <div class="tree-row crow head" role="row"><div style="padding-left:34px">カテゴリー名<span class="lv-legend" aria-label="階層の色分け"><span class="lv">1</span>第1<span class="lv">2</span>第2<span class="lv">3</span>第3<span class="lv">4</span>第4階層</span></div><div title="その行より下の階層で、自社商品があるカテゴリーの数／全カテゴリーの数">下の階層の進出数</div><div class="jkc">巡回くん</div><div class="amz">ランキング</div><div>登録されている自社商品</div></div>
      ${colEditorRow('cat')}${body}${current.length ? '' : '<div class="empty">条件に合うカテゴリーがありません。絞り込みを緩めてください。</div>'}</div></section>${pager(current.length, f.page, f.size)}`;
  }

  /** 階層ごとの「進出済み／全体」のカテゴリー数（その階層より下の分）。 */
  const countMemo = new WeakMap<TreeNode, { covered: number; total: number }[]>();
  function levelCounts(n: TreeNode): { covered: number; total: number }[] {
    const hit = countMemo.get(n);
    if (hit) return hit;
    const out = [0, 1, 2, 3, 4].map(() => ({ covered: 0, total: 0 }));
    for (const c of n.children) {
      const slot = out[Math.min(4, c.depth)]!;
      slot.total++;
      if (c.count > 0) slot.covered++;
      levelCounts(c).forEach((v, lv) => {
        out[lv]!.covered += v.covered;
        out[lv]!.total += v.total;
      });
    }
    countMemo.set(n, out);
    return out;
  }

  function shell(): void {
    const level1 = [...new Set(ctx.store.state.categories.map((c) => c.path[0]))].sort((a, b) => a.localeCompare(b, 'ja'));
    root.innerHTML = `
      <div class="page-head"><div><h1>カテゴリー分析</h1><p>商品のないカテゴリーも含めた全体の一覧。未進出＝そのカテゴリーと配下に、現在の自社商品が1件も分類されていない状態</p></div>
        <div class="row"><button class="btn" data-act="reset">条件をリセット</button><button class="btn" data-act="colw" title="列の幅を調整する">列幅</button><button class="btn" data-act="csv">表示中をCSV出力</button></div></div>
      <section class="panel" style="margin-bottom:12px">
        <div class="filters">
          <div class="field">表示する階層<div class="seg" role="group" aria-label="表示する階層">
            <button data-level="1">第1まで</button><button data-level="2">第2まで</button><button data-level="3">第3まで</button><button data-level="4">第4まで</button></div></div>
          <label class="field">第一階層<select id="c-l1" style="max-width:190px"><option value="">すべて</option>${level1.map((n) => `<option value="${h(n)}">${h(n)}</option>`).join('')}</select></label>
          <label class="field" style="flex:1;min-width:200px">キーワード<input type="search" id="c-q" placeholder="カテゴリー名で絞り込む"></label>
          <div class="field" id="c-sales">${salesControl(ctx.store.state)}</div>
        </div>
        <div id="c-prefix" style="margin-top:8px"></div>
      </section>
      <div id="c-table"></div>`;
    syncControls();
  }

  function syncControls(): void {
    root.querySelectorAll<HTMLElement>('[data-level]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.level) === f.level)));
    (root.querySelector('#c-l1') as HTMLSelectElement).value = f.level1;
    (root.querySelector('#c-q') as HTMLInputElement).value = f.query;
    root.querySelector('#c-prefix')!.innerHTML =
      (f.prefix ? `<span class="chip">階層：${h(formatPath(f.prefix))}<button data-act="clear-prefix" aria-label="階層の絞り込みを解除">×</button></span>` : '') +
      (f.grades.size ? `<span class="chip">評価：${h([...f.grades].map((g) => (g === '未' ? '選択前' : g)).join('・'))}<button data-act="clear-grades" aria-label="評価の絞り込みを解除">×</button></span>` : '');
  }

  const renderTable = (): void => {
    root.querySelector('#c-table')!.innerHTML = table();
    applyCols(root.querySelector<HTMLElement>('#c-table')!, 'cat');
    markOverflow(root);
    root.querySelector('[data-act="colw"]')?.setAttribute('aria-pressed', String(isColEditorOpen('cat')));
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
    const col = handleColEvent(e, root.querySelector<HTMLElement>('#c-table')!, 'cat');
    if (col) {
      if (col === 'rerender') renderKeepingScroll();
      else markOverflow(root);
      return;
    }
    if (t.closest('[data-act="colw"]')) {
      toggleColEditor('cat');
      return renderKeepingScroll();
    }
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
    // ▶ を狙わなくても、カテゴリー名のあたりを押せば下の階層が開閉する
    const nameCell = t.closest<HTMLElement>('.crow.can-open .tree-name');
    if (nameCell && !t.closest('[data-ext]')) {
      const key = nameCell.closest<HTMLElement>('.crow')!.dataset.key!;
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
      root.closest('.main')?.scrollTo({ top: 0 });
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
    } else if (act === 'clear-grades') {
      f.grades.clear();
    } else if (act === 'csv') {
      return exportCsv();
    } else return;
    f.page = 1;
    syncControls();
    renderTable();
    ctx.filtersChanged();
  }

  function onInput(e: Event): void {
    if (handleColEvent(e, root.querySelector<HTMLElement>('#c-table')!, 'cat')) return markOverflow(root);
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
    if (handleColEvent(e, root.querySelector<HTMLElement>('#c-table')!, 'cat')) return markOverflow(root);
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
