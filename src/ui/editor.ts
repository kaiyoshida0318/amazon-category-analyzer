/**
 * Amazonカテゴリーを選ぶモーダル。主カテゴリー1つと副カテゴリー候補を設定する。
 * 商品の分類の編集と、楽天ジャンル対応表の編集の両方で使う。
 */
import { bestQuality, formatPath, pathKey, type TreeNode } from '../core/categories';
import { createClassifier, manualClassification, STATUS_LABEL, statusOf } from '../core/classification';
import { applyGenreClassification, upsertGenreMapping } from '../core/genres';
import type { GenreMapping, Product } from '../core/types';
import type { Ctx } from './context';
import { fmt, gradeBadge, h, makeMatcher, openModal, toast } from './dom';

export interface PickerResult {
  action: 'confirm' | 'review' | 'clear';
  primary: string[] | null;
  secondary: string[][];
  reason: string;
}

interface PickerOptions {
  title: string;
  /** 見出しの下に出す対象の説明（HTML 可。呼び出し側でエスケープ済みのもの）。 */
  subjectHtml: string;
  statusHtml: string;
  primary: string[] | null;
  secondary: string[][];
  reason: string;
  suggestions: { path: string[]; note: string }[];
  suggestionsLabel: string;
  labels: { confirm: string; review: string; clear: string };
  onSave(result: PickerResult): void;
}

function openCategoryPicker(ctx: Ctx, o: PickerOptions): void {
  const index = ctx.store.d.index;
  const all: TreeNode[] = [...index.nodes.values()];
  let primary = o.primary;
  let secondary = [...o.secondary];
  let query = '';

  const m = openModal(`
    <header><div><h2>${h(o.title)}</h2><div class="note" style="margin:4px 0 0">${o.subjectHtml}</div></div>
      <button class="btn small" data-close aria-label="閉じる">閉じる</button></header>
    <div class="body">
      <div id="e-current"></div>
      <div id="e-suggest"></div>
      <div>
        <label class="field">カテゴリーを検索（階層名の一部。空白区切りで絞り込み）
          <input type="search" id="e-q" placeholder="例：時計 バンド" autofocus></label>
        <div class="picklist" id="e-list" style="margin-top:6px"></div>
      </div>
      <label class="field">理由・メモ<textarea id="e-reason" rows="2">${h(o.reason)}</textarea></label>
    </div>
    <footer>
      <button class="btn danger" data-save="clear">${h(o.labels.clear)}</button><span class="spacer"></span>
      <button class="btn" data-close>キャンセル</button>
      <button class="btn" data-save="review">${h(o.labels.review)}</button>
      <button class="btn primary" data-save="confirm">${h(o.labels.confirm)}</button>
    </footer>`);

  const el = m.el;

  function pick(path: string[], extra = ''): string {
    const node = index.nodes.get(pathKey(path));
    const q = node?.registered.length ? bestQuality(node) : null;
    const key = h(pathKey(path));
    const isPrimary = primary && pathKey(primary) === pathKey(path);
    const isSecondary = secondary.some((s) => pathKey(s) === pathKey(path));
    return `<div class="pick">${q ? gradeBadge(q.grade) : '<span></span>'}
      <div class="p" title="${h(formatPath(path))}">${h(formatPath(path))}<small>自社 ${fmt(node?.count ?? 0)}${h(extra)}</small></div>
      <button class="btn small" data-secondary="${key}" ${isPrimary ? 'disabled' : ''} aria-pressed="${isSecondary}">${isSecondary ? '副候補から外す' : '副候補に追加'}</button>
      <button class="btn small ${isPrimary ? '' : 'primary'}" data-primary="${key}" ${isPrimary ? 'disabled' : ''}>${isPrimary ? '主カテゴリー' : '主カテゴリーにする'}</button></div>`;
  }

  function render(): void {
    el.querySelector('#e-current')!.innerHTML = `<div class="current">
      <div class="row"><span class="note" style="margin:0">主カテゴリー</span>${o.statusHtml}</div>
      <b>${primary ? h(formatPath(primary)) : '未選択'}</b>
      ${secondary.length ? `<div class="note" style="margin:6px 0 0">副カテゴリー候補（集計には含めません）</div>${secondary.map((s) => `<span class="chip" style="margin:2px 4px 0 0">${h(formatPath(s))}<button data-secondary="${h(pathKey(s))}" aria-label="副候補から外す">×</button></span>`).join('')}` : ''}
    </div>`;
    el.querySelector('#e-suggest')!.innerHTML = o.suggestions.length
      ? `<div class="note" style="margin:0 0 4px">${h(o.suggestionsLabel)}</div><div class="picklist">${o.suggestions.map((s) => pick(s.path, s.note)).join('')}</div>`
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
    const save = t.closest<HTMLElement>('[data-save]')?.dataset.save as PickerResult['action'] | undefined;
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
    if (save !== 'clear' && !primary) return toast('主カテゴリーを選んでください', 'err');
    const reason = (el.querySelector('#e-reason') as HTMLTextAreaElement).value.trim();
    m.close();
    o.onSave({ action: save, primary: save === 'clear' ? null : primary, secondary: save === 'clear' ? [] : secondary, reason });
  });

  render();
}

/** 商品1件の分類を編集する。ここで確定した分類は、ジャンル対応表やCSV更新で上書きされない。 */
export function openClassificationEditor(ctx: Ctx, product: Product): void {
  const { store } = ctx;
  const previous = store.d.classById.get(product.id);
  const st = statusOf(previous);
  const genre = store.state.genreMap.find((g) => g.genreId === product.genreId);
  const suggestions = [
    ...(genre?.categoryPath ? [{ path: genre.categoryPath, note: `・楽天ジャンル「${genre.genrePath[genre.genrePath.length - 1] ?? product.genreId}」の対応先` }] : []),
    ...createClassifier(store.state.categories)
      .suggest(product, 5)
      .filter((s) => pathKey(s.path) !== pathKey(genre?.categoryPath ?? []))
      .map((s) => ({ path: s.path, note: `・商品名の一致語 ${s.matched.join('、')}` })),
  ];
  openCategoryPicker(ctx, {
    title: 'カテゴリーを編集',
    subjectHtml: `<b>${h(product.code)}</b>　${h(product.name)}${product.genreId ? `<br>楽天ジャンル：${h(genre?.genrePath.join(' › ') || '（対応表に未登録）')}（ID ${h(product.genreId)}）` : ''}`,
    statusHtml: `<span class="badge ${st}">現在：${STATUS_LABEL[st]}</span>`,
    primary: previous?.categoryPath ?? null,
    secondary: previous?.secondaryPaths ?? [],
    reason: previous?.reason ?? '',
    suggestions,
    suggestionsLabel: '候補',
    labels: { confirm: '確定として保存', review: '要確認のまま保存', clear: '未分類に戻す' },
    onSave(r) {
      const next =
        r.action === 'clear'
          ? manualClassification(product, { categoryPath: null, secondaryPaths: [], reason: r.reason || '手動で未分類に戻しました。', confirmed: false }, previous)
          : manualClassification(product, { categoryPath: r.primary, secondaryPaths: r.secondary, reason: r.reason || 'ユーザーが手動で分類。', confirmed: r.action === 'confirm' }, previous);
      const state = store.state;
      store.set({ ...state, classifications: state.classifications.map((c) => (c.productId === product.id ? next : c)) });
      toast(r.action === 'confirm' ? '分類を確定しました' : r.action === 'clear' ? '未分類に戻しました' : '要確認のまま保存しました');
    },
  });
}

/** 楽天ジャンル1つの対応先を編集し、そのジャンルの商品（確定済みを除く）に反映する。 */
export function openGenreEditor(ctx: Ctx, genreId: string): void {
  const { store } = ctx;
  const previous = store.state.genreMap.find((g) => g.genreId === genreId);
  const count = store.state.products.filter((p) => p.genreId === genreId).length;
  const status = !previous?.categoryPath ? ['unclassified', '未登録'] : previous.needsReview ? ['review', '要確認'] : ['confirmed', '確認済み'];
  // このジャンルの商品が、いま実際に置かれている分類先を候補に出す
  const seen = new Set<string>();
  const suggestions: { path: string[]; note: string }[] = [];
  for (const p of store.state.products) {
    if (p.genreId !== genreId) continue;
    const path = store.d.classById.get(p.id)?.categoryPath;
    if (!path || seen.has(pathKey(path)) || pathKey(path) === pathKey(previous?.categoryPath ?? [])) continue;
    seen.add(pathKey(path));
    suggestions.push({ path, note: `・${p.code} の現在の分類先` });
  }
  openCategoryPicker(ctx, {
    title: '楽天ジャンルの対応先を編集',
    subjectHtml: `<b>${h(previous?.genrePath.join(' › ') || '（ジャンル名は未取得）')}</b>　ID ${h(genreId)}・このジャンルの自社商品 ${fmt(count)}件`,
    statusHtml: `<span class="badge ${status[0]}">現在：${status[1]}</span>`,
    primary: previous?.categoryPath ?? null,
    secondary: previous?.secondaryPaths ?? [],
    reason: previous?.reason ?? '',
    suggestions: suggestions.slice(0, 5),
    suggestionsLabel: 'このジャンルの商品がいま分類されている先',
    labels: { confirm: '確認済みとして保存', review: '要確認のまま保存', clear: '対応先を外す' },
    onSave(r) {
      const next: GenreMapping = {
        genreId,
        genrePath: previous?.genrePath ?? [],
        categoryPath: r.primary,
        secondaryPaths: r.secondary,
        needsReview: r.action !== 'confirm',
        reason: r.reason,
        source: 'manual',
        updatedAt: new Date().toISOString(),
      };
      const state = store.state;
      const genreMap = upsertGenreMapping(state.genreMap, next);
      const applied = applyGenreClassification(state.products, state.classifications, genreMap, state.categories);
      store.set({ ...state, genreMap, classifications: applied.classifications });
      toast(r.action === 'clear' ? '対応先を外しました' : `対応先を保存し、${fmt(count)}商品に反映しました`);
    },
  });
}
