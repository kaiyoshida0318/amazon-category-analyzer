/** 商品候補：リサーチ待ちカテゴリーと、新商品候補の記録。将来の AI リサーチ自動化の受け皿。 */
import { addCandidate, marginRate, removeCandidate, updateCandidate } from '../../core/candidates';
import { formatPath } from '../../core/categories';
import { researchQueue } from '../../core/research';
import { CANDIDATE_STATUSES, type CandidateStatus } from '../../core/types';
import type { Ctx, View } from '../context';
import { fmt, fmtDate, gradeBadge, h, link, toast } from '../dom';

export function candidatesView(ctx: Ctx): View {
  let root: HTMLElement;

  function queue(): string {
    const q = researchQueue(ctx.store.d.rows);
    const top = q.slice(0, 12);
    if (!q.length) return '<div class="empty">A・B評価で未進出かつ未完了のカテゴリーはありません。</div>';
    return `<div class="table-wrap" style="max-height:300px;min-height:0"><table>
      <thead><tr><th>評価</th><th>カテゴリー</th><th>リサーチ</th><th>Amazon売れ筋</th><th></th></tr></thead>
      <tbody>${top
        .map(
          (r) => `<tr><td>${gradeBadge(r.grade)}</td><td>${h(formatPath(r.path))}</td><td><span class="badge neutral">${r.status}</span></td>
          <td>${link(r.url, 'ランキング')}</td><td><button class="btn small" data-use="${h(r.node.key)}">このカテゴリーで候補を登録</button></td></tr>`,
        )
        .join('')}</tbody></table></div>
      <p class="note" style="margin:8px 0 0">優先順：評価の高い順 → 階層の深い順。全 ${fmt(q.length)}件中 ${top.length}件を表示。<a href="#categories" data-act="all-ab">すべて見る</a></p>`;
  }

  function list(): string {
    const items = [...ctx.store.state.candidates].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (!items.length) return '<div class="empty">まだ商品候補はありません。下のフォームから登録できます。</div>';
    return `<div class="table-wrap" style="max-height:420px;min-height:0"><table>
      <thead><tr><th>候補名</th><th>カテゴリー</th><th class="r">想定売価</th><th class="r">仕入れ値</th><th class="r">粗利率</th><th>状態</th><th>メモ</th><th>登録</th><th></th></tr></thead>
      <tbody>${items
        .map((c) => {
          const m = marginRate(c);
          return `<tr data-id="${h(c.id)}"><td>${h(c.title)}${c.url ? `<div>${link(c.url, '商品ページ')}</div>` : ''}</td>
            <td>${h(formatPath(c.categoryPath))}</td>
            <td class="r">${c.price == null ? '—' : '¥' + fmt(c.price)}</td><td class="r">${c.cost == null ? '—' : '¥' + fmt(c.cost)}</td>
            <td class="r">${m == null ? '—' : m.toFixed(1) + '%'}</td>
            <td><select data-cstatus aria-label="状態">${CANDIDATE_STATUSES.map((s) => `<option${s === c.status ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
            <td class="reason">${h(c.memo)}</td><td class="num" style="white-space:nowrap">${fmtDate(c.createdAt)}<div class="pid">${h(c.createdBy === 'manual' ? '手入力' : c.createdBy)}</div></td>
            <td><button class="btn small danger" data-del>削除</button></td></tr>`;
        })
        .join('')}</tbody></table></div>`;
  }

  function render(): void {
    root.querySelector('#q')!.innerHTML = queue();
    root.querySelector('#l')!.innerHTML = list();
  }

  function shell(): void {
    const paths = ctx.store.d.index.registeredNodes.map((n) => formatPath(n.path));
    root.innerHTML = `
      <div class="page-head"><div><h1>商品候補</h1><p>未進出カテゴリーから見つけた新商品候補を記録します。現在は手入力、将来はAIエージェントが同じ形式で書き込みます</p></div></div>
      <div class="stack">
        <section class="panel"><h2>リサーチ待ちカテゴリー（A・B評価の未進出）</h2><p class="note">ステータスが「完了」「見送り」のものは除いています。</p><div id="q"></div></section>
        <section class="panel"><h2>商品候補一覧</h2><div id="l" style="margin-top:8px"></div></section>
        <section class="panel"><h2>候補を登録</h2>
          <form id="cand-form" class="filters" style="margin-top:8px" autocomplete="off">
            <label class="field" style="flex:2;min-width:240px">候補名<input type="text" id="cf-title" required placeholder="商品名や仮称"></label>
            <label class="field" style="flex:2;min-width:260px">カテゴリー<input type="text" id="cf-cat" list="cf-cats" required placeholder="階層名で検索して選択"></label>
            <datalist id="cf-cats">${paths.map((p) => `<option value="${h(p)}"></option>`).join('')}</datalist>
            <label class="field" style="flex:2;min-width:200px">URL<input type="url" id="cf-url" placeholder="https://"></label>
            <label class="field">想定売価（円）<input type="number" id="cf-price" min="0" style="width:110px"></label>
            <label class="field">仕入れ値（円）<input type="number" id="cf-cost" min="0" style="width:110px"></label>
            <label class="field" style="flex:3;min-width:240px">メモ<input type="text" id="cf-memo"></label>
            <button class="btn primary" type="submit">登録</button>
          </form>
        </section>
      </div>`;
    render();
  }

  function onSubmit(e: Event): void {
    e.preventDefault();
    const val = (id: string) => (root.querySelector('#' + id) as HTMLInputElement).value.trim();
    const node = ctx.store.d.index.registeredNodes.find((n) => formatPath(n.path) === val('cf-cat'));
    if (!node) return toast('カテゴリーは候補一覧から選んでください', 'err');
    const num = (id: string) => (val(id) === '' ? null : Number(val(id)));
    const s = ctx.store.state;
    ctx.store.set({
      ...s,
      candidates: addCandidate(s.candidates, { title: val('cf-title'), categoryPath: node.path, url: val('cf-url'), price: num('cf-price'), cost: num('cf-cost'), memo: val('cf-memo') }),
    });
    toast('商品候補を登録しました');
  }

  function onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    const use = t.closest<HTMLElement>('[data-use]');
    if (use) {
      const input = root.querySelector('#cf-cat') as HTMLInputElement;
      input.value = formatPath(use.dataset.use!.split('\u001f'));
      (root.querySelector('#cf-title') as HTMLInputElement).focus();
      return;
    }
    if (t.closest('[data-act="all-ab"]')) {
      e.preventDefault();
      return ctx.go('categories', { coverage: 'uncovered', grades: ['A', 'B'], level: 4 });
    }
    const id = t.closest<HTMLElement>('tr[data-id]')?.dataset.id;
    if (id && t.closest('[data-del]')) {
      const s = ctx.store.state;
      ctx.store.set({ ...s, candidates: removeCandidate(s.candidates, id) });
      toast('商品候補を削除しました');
    }
  }

  function onChange(e: Event): void {
    const t = e.target as HTMLSelectElement;
    const id = t.closest<HTMLElement>('tr[data-id]')?.dataset.id;
    if (!id || !t.matches('[data-cstatus]')) return;
    const s = ctx.store.state;
    ctx.store.set({ ...s, candidates: updateCandidate(s.candidates, id, { status: t.value as CandidateStatus }) }, { silent: true });
    toast('状態を保存しました');
  }

  return {
    mount(el) {
      root = el;
      shell();
      root.addEventListener('click', onClick);
      root.addEventListener('change', onChange);
      root.addEventListener('submit', onSubmit);
    },
    update: () => shell(),
  };
}
