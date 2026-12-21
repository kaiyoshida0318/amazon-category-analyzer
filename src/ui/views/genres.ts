/** ジャンル対応表：楽天ジャンルID → Amazonカテゴリー。商品の分類はこの表から決まる。 */
import { formatPath, pathKey } from '../../core/categories';
import { applyGenreClassification, genreMapFile, importGenreMap, productsByGenre, upsertGenreMapping, validPathSet } from '../../core/genres';
import { decodeBytes } from '../../core/csv';
import { withLog } from '../../core/state';
import type { GenreMapping } from '../../core/types';
import type { Ctx, View } from '../context';
import { download, fmt, h, makeMatcher, readFileBytes, stamp, toast } from '../dom';
import { openGenreEditor } from '../editor';

// 上部の「インポート」ダイアログから渡された対応表。この画面を開いたときに取り込む。
let queuedFile: File | null = null;
export function queueGenreMapImport(file: File): void {
  queuedFile = file;
}

type Filter = 'all' | 'open' | 'ok';
const f = { filter: 'all' as Filter, query: '' };

interface Row {
  genreId: string;
  mapping: GenreMapping | undefined;
  count: number;
  codes: string[];
  state: 'ok' | 'review' | 'missing';
}

export function genresView(ctx: Ctx): View {
  let root: HTMLElement;

  function rows(): Row[] {
    const s = ctx.store.state;
    const used = productsByGenre(s.products);
    const valid = validPathSet(s.categories);
    const byId = new Map(s.genreMap.map((m) => [m.genreId, m]));
    const ids = new Set([...used.keys(), ...byId.keys()]);
    return [...ids]
      .map((genreId) => {
        const mapping = byId.get(genreId);
        const list = used.get(genreId) ?? [];
        const usable = mapping?.categoryPath && valid.has(pathKey(mapping.categoryPath));
        return { genreId, mapping, count: list.length, codes: list.map((p) => p.code || p.id), state: !usable ? 'missing' : mapping!.needsReview ? 'review' : 'ok' } as Row;
      })
      .sort((a, b) => b.count - a.count || a.genreId.localeCompare(b.genreId));
  }

  function table(all: Row[]): string {
    const match = makeMatcher(f.query);
    const list = all.filter((r) => {
      if (f.filter === 'open' && r.state === 'ok') return false;
      if (f.filter === 'ok' && r.state !== 'ok') return false;
      return match(`${r.genreId} ${r.mapping?.genrePath.join(' ') ?? ''} ${r.mapping?.categoryPath?.join(' ') ?? ''} ${r.codes.join(' ')}`);
    });
    const badge = (r: Row) =>
      r.state === 'ok' ? '<span class="badge confirmed">確認済み</span>' : r.state === 'review' ? '<span class="badge review">要確認</span>' : '<span class="badge unclassified">未登録</span>';
    const body = list
      .map((r) => {
        const m = r.mapping;
        const genre = m?.genrePath.length
          ? `<div class="catpath">${m.genrePath.map((n) => `<div>${h(n)}</div>`).join('')}</div>`
          : '<span class="dim">（ジャンル名は未取得）</span>';
        const cat = m?.categoryPath
          ? `<div class="catpath">${m.categoryPath.map((n) => `<div>${h(n)}</div>`).join('')}${m.secondaryPaths.length ? `<div class="sec">副候補：${m.secondaryPaths.map((p) => h(formatPath(p))).join(' ／ ')}</div>` : ''}</div>`
          : '<span class="dim">未設定</span>';
        return `<tr data-genre="${h(r.genreId)}">
          <td class="num"><a href="https://www.rakuten.co.jp/category/${encodeURIComponent(r.genreId)}/" target="_blank" rel="noopener noreferrer" title="楽天のジャンルページを開く">${h(r.genreId)} ↗</a></td>
          <td>${genre}</td>
          <td class="r">${r.count ? `<a href="#products" data-products title="${h(r.codes.slice(0, 12).join('、'))}">${fmt(r.count)}</a>` : '<span class="dim">0</span>'}</td>
          <td>${cat}</td>
          <td>${badge(r)}${m?.source === 'manual' ? '<div class="pid" style="margin-top:3px">手動で修正</div>' : ''}</td>
          <td class="reason">${h(m?.reason ?? '')}</td>
          <td style="white-space:nowrap"><button class="btn small" data-edit>編集</button>${r.state === 'review' ? ' <button class="btn small" data-ok title="いまの対応先で確認済みにします">確認済みにする</button>' : ''}</td>
        </tr>`;
      })
      .join('');
    return `<div class="table-wrap"><table>
      <thead><tr><th>楽天ジャンルID</th><th>楽天ジャンル</th><th class="r">自社商品</th><th>Amazonカテゴリー（対応先）</th><th>状態</th><th>理由・メモ</th><th>操作</th></tr></thead>
      <tbody>${body}</tbody></table>${list.length ? '' : '<div class="empty">条件に合うジャンルがありません。</div>'}</div>`;
  }

  function render(keepFocus = false): void {
    const s = ctx.store.state;
    const all = rows();
    const open = all.filter((r) => r.state !== 'ok').length;
    const noGenre = s.products.filter((p) => !p.genreId).length;
    const tab = (id: Filter, label: string, n: number) => `<button data-filter="${id}" aria-pressed="${f.filter === id}">${label} <span class="num">${fmt(n)}</span></button>`;
    root.innerHTML = `
      <div class="page-head"><div><h1>ジャンル対応表</h1><p>楽天のジャンルIDごとに、Amazonのどのカテゴリーに当たるかを決める表です。商品の分類はこの表から決まります</p></div>
        <div class="row"><button class="btn" data-act="reapply">対応表を商品に適用し直す</button>
          <button class="btn" data-act="export">対応表JSONを出力</button>
          <label class="btn primary">対応表JSONを取り込む<input type="file" accept=".json,application/json" data-file hidden></label></div></div>
      ${noGenre ? `<section class="panel" style="border-left:4px solid #f2a600;margin-bottom:12px"><b>ジャンルIDのない商品が ${fmt(noGenre)}件あります。</b> 「データ更新」で、ジャンルID列を含む楽天商品CSVを取り込んでください。</section>` : ''}
      <section class="panel" style="margin-bottom:12px"><div class="filters">
        <div class="field">状態<div class="seg" role="group">${tab('all', 'すべて', all.length)}${tab('open', '要確認・未登録', open)}${tab('ok', '確認済み', all.length - open)}</div></div>
        <label class="field" style="flex:1;min-width:240px">検索<input type="search" id="g-q" value="${h(f.query)}" placeholder="ジャンルID・ジャンル名・カテゴリー名・商品番号"></label>
      </div>
      <p class="note" style="margin:8px 0 0">1ジャンルにつき対応先は1つです。同じジャンルの商品はすべて同じカテゴリーに入ります。商品ごとに変えたい場合は「自社商品」で個別に確定してください（個別に確定した分類は、この表より優先されます）。</p></section>
      <div id="g-table">${table(all)}</div>`;
    if (keepFocus) {
      const q = root.querySelector('#g-q') as HTMLInputElement;
      q.focus();
      q.setSelectionRange(q.value.length, q.value.length);
    }
  }

  function reapply(message: string): void {
    const s = ctx.store.state;
    const r = applyGenreClassification(s.products, s.classifications, s.genreMap, s.categories);
    ctx.store.set(
      withLog({ ...s, classifications: r.classifications }, { kind: 'genre', fileName: 'ジャンル対応表', summary: `対応表から ${r.applied}商品を分類（分類先の変更 ${r.changed}・確定済みのため据え置き ${r.skippedConfirmed}・対応表にないジャンル ${r.unmappedGenres.length}種）` }),
      { checkpoint: true },
    );
    toast(`${message}${fmt(r.applied)}商品を対応表から分類しました（分類先が変わったのは ${fmt(r.changed)}件）`);
  }

  async function onFile(file: File | undefined): Promise<void> {
    if (!file) return;
    try {
      const s = ctx.store.state;
      const r = importGenreMap(JSON.parse(decodeBytes(await readFileBytes(file)).text), s.genreMap, s.categories);
      const applied = applyGenreClassification(s.products, s.classifications, r.genreMap, s.categories);
      ctx.store.set(
        withLog(
          { ...s, genreMap: r.genreMap, classifications: applied.classifications },
          { kind: 'genre', fileName: file.name, summary: `対応表 追加 ${r.added}・更新 ${r.updated}・手動修正のため据え置き ${r.keptManual}・エラー ${r.errors.length}／${applied.applied}商品を分類（変更 ${applied.changed}）` },
        ),
        { checkpoint: true },
      );
      toast(
        r.errors.length
          ? `対応表を取り込みましたが、${r.errors.length}件は取り込めませんでした：${r.errors[0]}`
          : `対応表を取り込みました（追加 ${r.added}・更新 ${r.updated}）。${fmt(applied.applied)}商品を分類し直しました`,
        r.errors.length ? 'err' : 'ok',
      );
    } catch (e) {
      toast(`読み込めませんでした：${(e as Error).message}`, 'err');
      render();
    }
  }

  function onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const genreId = t.closest<HTMLElement>('tr[data-genre]')?.dataset.genre;
    if (genreId && t.closest('[data-edit]')) return openGenreEditor(ctx, genreId);
    if (genreId && t.closest('[data-ok]')) {
      const s = ctx.store.state;
      const m = s.genreMap.find((g) => g.genreId === genreId);
      if (!m) return;
      const genreMap = upsertGenreMapping(s.genreMap, { ...m, needsReview: false, source: 'manual' });
      const r = applyGenreClassification(s.products, s.classifications, genreMap, s.categories);
      ctx.store.set({ ...s, genreMap, classifications: r.classifications });
      return toast('確認済みにしました');
    }
    if (genreId && t.closest('[data-products]')) {
      e.preventDefault();
      return ctx.go('products', { status: 'all', genreId });
    }
    const filter = t.closest<HTMLElement>('[data-filter]');
    if (filter) {
      f.filter = filter.dataset.filter as Filter;
      return render();
    }
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'reapply') return reapply('');
    if (act === 'export') {
      download(`ジャンル対応表_${stamp()}.json`, JSON.stringify(genreMapFile(ctx.store.state.genreMap), null, 1), 'application/json');
      toast('対応表JSONを出力しました');
    }
  }

  return {
    mount(el) {
      root = el;
      render();
      if (queuedFile) {
        const file = queuedFile;
        queuedFile = null;
        void onFile(file);
      }
      root.addEventListener('click', onClick);
      root.addEventListener('input', (e) => {
        const t = e.target as HTMLInputElement;
        if (t.id !== 'g-q') return;
        f.query = t.value;
        root.querySelector('#g-table')!.innerHTML = table(rows());
      });
      root.addEventListener('change', (e) => {
        const t = e.target as HTMLInputElement;
        if (t.matches('[data-file]')) void onFile(t.files?.[0]);
      });
    },
    update: () => render(document.activeElement?.id === 'g-q'),
  };
}
