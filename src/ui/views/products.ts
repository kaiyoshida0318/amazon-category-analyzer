/** 自社商品一覧：検索、分類状態の確認、カテゴリーの手動編集。 */
import { formatPath, gradeOf, pathKey, primaryRow } from '../../core/categories';
import { STATUS_LABEL, statusOf } from '../../core/classification';
import { imageUrl, productPageUrl } from '../../core/products';
import { classifiedCsv } from '../../core/state';
import type { Classification, ClassificationStatus, GenreMapping, Product } from '../../core/types';
import type { Ctx, NavParams, View } from '../context';
import { download, fmt, gradeBadge, h, link, makeMatcher, pager, stamp, toast } from '../dom';
import { openClassificationEditor } from '../editor';

const f = {
  query: '',
  status: 'all' as NonNullable<NavParams['status']>,
  level1: '',
  prefix: null as string[] | null,
  genreId: '',
  page: 1,
  size: 50,
};

/** 左の列の「選択中」表示用：いまの分類状態の絞り込み。 */
export const productsStatus = (): NonNullable<NavParams['status']> => f.status;

const SOURCE_LABEL: Record<Classification['source'], string> = { ai: 'AI', rule: '商品名ルール', genre: '楽天ジャンル', manual: '手動', none: '—' };

export function productsView(ctx: Ctx): View {
  let root: HTMLElement;

  function applyParams(p?: NavParams): void {
    if (!p) return;
    if (p.status) f.status = p.status;
    f.prefix = p.prefix?.length ? p.prefix : null;
    f.genreId = p.genreId ?? '';
    f.level1 = '';
    f.query = '';
    f.page = 1;
  }

  const cls = (p: Product) => ctx.store.d.classById.get(p.id);

  function filtered(): Product[] {
    const match = makeMatcher(f.query);
    const prefixKey = f.prefix ? pathKey(f.prefix) : null;
    return ctx.store.state.products.filter((p) => {
      const c = cls(p);
      const st = statusOf(c);
      if (f.status === 'open' ? !(st === 'review' || st === 'unclassified') : f.status !== 'all' && st !== f.status) return false;
      const path = c?.categoryPath ?? [];
      if (f.genreId && p.genreId !== f.genreId) return false;
      if (f.level1 && path[0] !== f.level1) return false;
      if (prefixKey) {
        const k = pathKey(path);
        if (!(k === prefixKey || k.startsWith(prefixKey + '\u001f'))) return false;
      }
      return match(`${p.code} ${p.name} ${p.id} ${p.genreId} ${path.join(' ')}`);
    });
  }

  function genreLine(p: Product): string {
    if (!p.genreId) return '';
    const g = genreById.get(p.genreId);
    return `<div class="sec">楽天：${h(g?.genrePath[g.genrePath.length - 1] ?? '対応表に未登録')}（${h(p.genreId)}）</div>`;
  }

  function statusBadge(st: ClassificationStatus, c?: Classification): string {
    const label = st === 'estimated' ? (c?.source === 'rule' ? 'ルール推定' : c?.source === 'genre' ? 'ジャンル対応' : 'AI推定') : STATUS_LABEL[st];
    return `<span class="badge ${st}">${label}</span>`;
  }

  let genreById = new Map<string, GenreMapping>();

  function table(): string {
    genreById = new Map(ctx.store.state.genreMap.map((g) => [g.genreId, g]));
    const list = filtered();
    const max = Math.max(1, Math.ceil(list.length / f.size));
    f.page = Math.min(Math.max(1, f.page), max);
    const settings = ctx.store.state.settings;
    const index = ctx.store.d.index;
    const body = list
      .slice((f.page - 1) * f.size, f.page * f.size)
      .map((p) => {
        const c = cls(p);
        const st = statusOf(c);
        const path = c?.categoryPath ?? null;
        const node = path ? index.nodes.get(pathKey(path)) : undefined;
        const row = node ? primaryRow(node) : undefined;
        const img = imageUrl(p, settings, ctx.store.state.productMedia);
        const page = productPageUrl(p, settings);
        const levels = [0, 1, 2, 3].map((i) => (path?.[i] ? `<div title="第${'一二三四'[i]}階層">${h(path[i])}</div>` : '')).join('');
        const secondary = c?.secondaryPaths.length ? `<div class="sec">副候補：${c.secondaryPaths.map((s) => h(formatPath(s))).join(' ／ ')}</div>` : '';
        return `<tr data-id="${h(p.id)}">
          <td><div class="thumb">${img ? `<img src="${h(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createTextNode('画像なし'))">` : '画像なし'}</div></td>
          <td class="pname"><div class="code">${h(p.code || '（商品番号なし）')}</div><div class="nm" title="${h(p.name)}">${h(p.name)}</div>
            <div class="pid">商品管理番号 ${page ? `<a href="${h(page)}" target="_blank" rel="noopener noreferrer">${h(p.id)} ↗</a>` : h(p.id)}</div></td>
          <td class="catpath">${path ? levels : '<span class="dim">未分類</span>'}${secondary}${genreLine(p)}</td>
          <td>${row ? `<span class="quality">${gradeBadge(gradeOf(row.quality))}<small>${h(row.quality)}</small></span>` : '<span class="dim">—</span>'}</td>
          <td>${row ? link(row.url, 'ランキング') : '<span class="dim">—</span>'}</td>
          <td>${statusBadge(st, c)}<div class="pid" style="margin-top:3px">分類元：${SOURCE_LABEL[c?.source ?? 'none']}</div></td>
          <td class="reason">${h(c?.reason ?? '')}</td>
          <td style="white-space:nowrap"><button class="btn small" data-edit>編集</button>
            ${st === 'review' || st === 'estimated' ? ' <button class="btn small" data-confirm title="いまの分類先で確定します">確定</button>' : ''}</td>
        </tr>`;
      })
      .join('');
    return `<div class="table-wrap"><table>
      <thead><tr><th>画像</th><th>商品番号・商品名・商品管理番号</th><th>カテゴリー（第一〜第四階層）</th><th>クオリティ</th><th>Amazon売れ筋</th><th>分類状態</th><th>分類理由</th><th>操作</th></tr></thead>
      <tbody>${body}</tbody></table>${list.length ? '' : '<div class="empty">条件に合う商品がありません。</div>'}</div>${pager(list.length, f.page, f.size)}`;
  }

  function shell(): void {
    const s = ctx.store.state;
    const counts: Record<ClassificationStatus, number> = { confirmed: 0, estimated: 0, review: 0, unclassified: 0 };
    for (const c of s.classifications) counts[statusOf(c)]++;
    const level1 = [...new Set(s.classifications.map((c) => c.categoryPath?.[0]).filter((x): x is string => Boolean(x)))].sort((a, b) => a.localeCompare(b, 'ja'));
    const tab = (id: typeof f.status, label: string, n: number) => `<button data-status="${id}" aria-pressed="${f.status === id}">${label} <span class="num">${fmt(n)}</span></button>`;
    root.innerHTML = `
      <div class="page-head"><div><h1>自社商品</h1><p>1商品につき主カテゴリーは1つ。分類は楽天ジャンルの対応表から決まり、ここで個別に確定した分類はそれより優先されます</p></div>
        <div class="row"><button class="btn" data-act="csv">分類済みデータをCSV出力</button></div></div>
      <section class="panel" style="margin-bottom:12px">
        <div class="filters">
          <div class="field">分類状態<div class="seg" role="group">
            ${tab('all', 'すべて', s.products.length)}${tab('open', '要対応', counts.review + counts.unclassified)}${tab('review', '要確認', counts.review)}${tab('unclassified', '未分類', counts.unclassified)}${tab('estimated', '推定', counts.estimated)}${tab('confirmed', '確定', counts.confirmed)}</div></div>
          <label class="field">第一階層<select id="p-l1" style="max-width:200px"><option value="">すべて</option>${level1.map((n) => `<option value="${h(n)}"${n === f.level1 ? ' selected' : ''}>${h(n)}</option>`).join('')}</select></label>
          <label class="field" style="flex:1;min-width:240px">検索<input type="search" id="p-q" value="${h(f.query)}" placeholder="商品番号・商品名・カテゴリー名"></label>
        </div>
        ${f.prefix ? `<div style="margin-top:8px"><span class="chip">階層：${h(formatPath(f.prefix))}<button data-act="clear-prefix" aria-label="階層の絞り込みを解除">×</button></span></div>` : ''}
        ${f.genreId ? `<div style="margin-top:8px"><span class="chip">楽天ジャンル：${h(s.genreMap.find((g) => g.genreId === f.genreId)?.genrePath.join(' › ') || f.genreId)}（${h(f.genreId)}）<button data-act="clear-genre" aria-label="ジャンルの絞り込みを解除">×</button></span></div>` : ''}
        ${s.settings.rakutenShopId || Object.keys(s.productMedia).length ? '' : '<p class="note" style="margin:8px 0 0">商品画像を表示するには「データ更新」画面でADcheckから画像を取り込むか、楽天の店舗URL名を設定してください。</p>'}
      </section>
      <div id="p-table"></div>`;
  }

  const renderTable = (): void => {
    root.querySelector('#p-table')!.innerHTML = table();
  };

  function onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const id = t.closest<HTMLElement>('tr[data-id]')?.dataset.id;
    const product = id ? ctx.store.state.products.find((p) => p.id === id) : undefined;
    if (product && t.closest('[data-edit]')) return openClassificationEditor(ctx, product);
    if (product && t.closest('[data-confirm]')) {
      const s = ctx.store.state;
      ctx.store.set({
        ...s,
        classifications: s.classifications.map((c) =>
          c.productId === product.id ? { ...c, confirmed: true, needsReview: false, source: 'manual' as const, updatedAt: new Date().toISOString() } : c,
        ),
      });
      return toast(`${product.code || product.id} の分類を確定しました`);
    }
    const status = t.closest<HTMLElement>('[data-status]');
    if (status) {
      f.status = status.dataset.status as typeof f.status;
      f.page = 1;
      shell();
      renderTable();
      return ctx.filtersChanged();
    }
    const page = t.closest<HTMLElement>('[data-page]');
    if (page) {
      f.page += Number(page.dataset.page);
      renderTable();
      root.querySelector('.table-wrap')?.scrollTo({ top: 0 });
      return;
    }
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'clear-genre') {
      f.genreId = '';
      shell();
      renderTable();
    } else if (act === 'clear-prefix') {
      f.prefix = null;
      shell();
      renderTable();
    } else if (act === 'csv') {
      download(`分類済み商品_${stamp()}.csv`, classifiedCsv(ctx.store.state), 'text/csv;charset=utf-8');
      toast('分類済みデータをCSVに出力しました');
    }
  }

  function onInput(e: Event): void {
    const t = e.target as HTMLInputElement;
    if (t.id === 'p-q') f.query = t.value;
    else if (t.id === 'p-l1') f.level1 = t.value;
    else return;
    f.page = 1;
    renderTable();
  }

  return {
    mount(el, params) {
      root = el;
      applyParams(params);
      shell();
      renderTable();
      root.addEventListener('click', onClick);
      root.addEventListener('input', onInput);
    },
    update() {
      const active = document.activeElement?.id === 'p-q';
      shell();
      renderTable();
      if (active) (root.querySelector('#p-q') as HTMLInputElement).focus();
    },
  };
}
