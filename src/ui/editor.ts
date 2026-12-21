/** 商品の分類を手動で編集するモーダル。主カテゴリー1つと副カテゴリー候補を設定する。 */
import { bestQuality, formatPath, pathKey, type TreeNode } from '../core/categories';
import { createClassifier, manualClassification, STATUS_LABEL, statusOf } from '../core/classification';
import type { Product } from '../core/types';
import type { Ctx } from './context';
import { fmt, gradeBadge, h, makeMatcher, openModal, toast } from './dom';

export function openClassificationEditor(ctx: Ctx, product: Product): void {
  const { store } = ctx;
  const previous = store.d.classById.get(product.id);
  const index = store.d.index;
  const all: TreeNode[] = index.registeredNodes;
  const suggestions = createClassifier(store.state.categories).suggest(product, 5);

  let primary: string[] | null = previous?.categoryPath ?? null;
  let secondary: string[][] = [...(previous?.secondaryPaths ?? [])];
  let query = '';

  const m = openModal(`
    <header><div><h2>カテゴリーを編集</h2>
      <div class="note" style="margin:4px 0 0"><b>${h(product.code)}</b>　${h(product.name)}</div></div>
      <button class="btn small" data-close aria-label="閉じる">閉じる</button></header>
    <div class="body">
      <div id="e-current"></div>
      <div id="e-suggest"></div>
      <div>
        <label class="field">カテゴリーを検索（階層名の一部。空白区切りで絞り込み）
          <input type="search" id="e-q" placeholder="例：時計 バンド" autofocus></label>
        <div class="picklist" id="e-list" style="margin-top:6px"></div>
      </div>
      <label class="field">分類理由<textarea id="e-reason" rows="2">${h(previous?.reason ?? '')}</textarea></label>
    </div>
    <footer>
      <button class="btn danger" data-save="clear">未分類に戻す</button><span class="spacer"></span>
      <button class="btn" data-close>キャンセル</button>
      <button class="btn" data-save="review">要確認のまま保存</button>
      <button class="btn primary" data-save="confirm">確定として保存</button>
    </footer>`);

  const el = m.el;
  const nodeOf = (path: string[]) => index.nodes.get(pathKey(path));

  function pick(path: string[], extra = ''): string {
    const node = nodeOf(path);
    const q = node?.registered.length ? bestQuality(node) : null;
    const key = h(pathKey(path));
    const isPrimary = primary && pathKey(primary) === pathKey(path);
    const isSecondary = secondary.some((s) => pathKey(s) === pathKey(path));
    return `<div class="pick">${q ? gradeBadge(q.grade) : '<span></span>'}
      <div class="p" title="${h(formatPath(path))}">${h(formatPath(path))}<small>自社 ${fmt(node?.count ?? 0)}${extra}</small></div>
      <button class="btn small" data-secondary="${key}" ${isPrimary ? 'disabled' : ''} aria-pressed="${isSecondary}">${isSecondary ? '副候補から外す' : '副候補に追加'}</button>
      <button class="btn small ${isPrimary ? '' : 'primary'}" data-primary="${key}" ${isPrimary ? 'disabled' : ''}>${isPrimary ? '主カテゴリー' : '主カテゴリーにする'}</button></div>`;
  }

  function render(): void {
    const st = statusOf(previous);
    el.querySelector('#e-current')!.innerHTML = `<div class="current">
      <div class="row"><span class="note" style="margin:0">主カテゴリー</span><span class="badge ${st}">現在：${STATUS_LABEL[st]}</span></div>
      <b>${primary ? h(formatPath(primary)) : '未選択'}</b>
      ${secondary.length ? `<div class="note" style="margin:6px 0 0">副カテゴリー候補（集計には含めません）</div>${secondary.map((s) => `<span class="chip" style="margin:2px 4px 0 0">${h(formatPath(s))}<button data-secondary="${h(pathKey(s))}" aria-label="副候補から外す">×</button></span>`).join('')}` : ''}
    </div>`;
    el.querySelector('#e-suggest')!.innerHTML = suggestions.length
      ? `<div class="note" style="margin:0 0 4px">商品名から見つけた候補</div><div class="picklist">${suggestions.map((s) => pick(s.path, `・一致語 ${s.matched.join('、')}`)).join('')}</div>`
      : '';
    const match = makeMatcher(query);
    const hits = query.trim() ? all.filter((n) => match(n.path.join(' '))) : [];
    hits.sort((a, b) => a.depth - b.depth || formatPath(a.path).localeCompare(formatPath(b.path), 'ja'));
    el.querySelector('#e-list')!.innerHTML = query.trim()
      ? hits.slice(0, 80).map((n) => pick(n.path)).join('') + (hits.length > 80 ? `<div class="note" style="padding:6px 8px;margin:0">ほか ${fmt(hits.length - 80)}件。語を追加して絞り込んでください。</div>` : '') ||
        '<div class="empty" style="padding:16px">一致するカテゴリーがありません</div>'
      : '<div class="empty" style="padding:16px">検索語を入力すると候補が出ます</div>';
  }

  el.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id !== 'e-q') return;
    query = t.value;
    render();
  });

  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const p = t.closest<HTMLElement>('[data-primary]');
    const s = t.closest<HTMLElement>('[data-secondary]');
    const save = t.closest<HTMLElement>('[data-save]')?.dataset.save;
    if (p) {
      primary = p.dataset.primary!.split('\u001f');
      secondary = secondary.filter((x) => pathKey(x) !== pathKey(primary!));
      return render();
    }
    if (s) {
      const path = s.dataset.secondary!.split('\u001f');
      secondary = secondary.some((x) => pathKey(x) === pathKey(path)) ? secondary.filter((x) => pathKey(x) !== pathKey(path)) : [...secondary, path];
      return render();
    }
    if (!save) return;
    const reasonInput = (el.querySelector('#e-reason') as HTMLTextAreaElement).value.trim();
    if (save !== 'clear' && !primary) return toast('主カテゴリーを選んでください', 'err');
    const next =
      save === 'clear'
        ? manualClassification(product, { categoryPath: null, secondaryPaths: [], reason: reasonInput || '手動で未分類に戻しました。', confirmed: false }, previous)
        : manualClassification(
            product,
            { categoryPath: primary, secondaryPaths: secondary, reason: reasonInput || 'ユーザーが手動で分類。', confirmed: save === 'confirm' },
            previous,
          );
    const state = store.state;
    store.set({ ...state, classifications: state.classifications.map((c) => (c.productId === product.id ? next : c)) });
    m.close();
    toast(save === 'confirm' ? '分類を確定しました' : save === 'clear' ? '未分類に戻しました' : '要確認のまま保存しました');
  });

  render();
}
