/**
 * 取り込み（インポート）の入口をまとめたダイアログ。画面上部の「インポート」から開く。
 * 実際の処理は各画面に任せ、ここではファイルやURLを受け取って渡すだけにする。
 */
import type { Ctx } from './context';
import { fmtDate, h, openModal, toast } from './dom';
import { queueCsvImport, queueMediaImport } from './views/data';
import { queueGenreMapImport } from './views/genres';

/**
 * 楽天RMSの商品CSVダウンロードで、どの項目にチェックを入れるかの案内。
 * RMSの画面と同じ「区分 → 項目」の並びで見せる。
 */
export function rakutenGuideHtml(): string {
  const item = (group: string, name: string, why: string, required: boolean) =>
    `<div class="rms-row${required ? ' req' : ''}"><span class="rms-group">${group}</span><span class="rms-check" aria-hidden="true">${required ? '☑' : '☐'}</span><b>${name}</b><span class="rms-tag">${required ? '必須' : '任意'}</span><span class="rms-why">${why}</span></div>`;
  return `<div class="rms">
    <div class="rms-title">RMSの商品CSVダウンロードで「ダウンロード項目」にチェックを入れるもの</div>
    ${item('管理', '商品番号', '一覧や検索で使う番号', true)}
    ${item('説明文', '商品名', '商品の表示名', true)}
    ${item('製品情報', 'ジャンルID', 'Amazonカテゴリーへの分類に使う', true)}
    ${item('画像・動画', '商品画像', 'ADcheckに画像がない商品の表示用', false)}
    <div class="rms-foot">「商品管理番号（商品URL）」は自動で入ります。ほかの項目はチェック不要です（入っていても無視します）。対象商品は「すべて」のままダウンロードしてください。</div>
  </div>`;
}

export function openImportDialog(ctx: Ctx): void {
  const s = ctx.store.state;
  const info = (i: { fileName: string; importedAt: string } | null) => (i ? `前回：${h(i.fileName)}（${fmtDate(i.importedAt)}）` : '未取り込み');
  const m = openModal(`
    <header><div><h2>インポート</h2><div class="note" style="margin:4px 0 0">ファイルを選ぶと、反映前に更新内容を確認する画面に移ります。</div></div>
      <button class="btn small" data-close aria-label="閉じる">閉じる</button></header>
    <div class="body">
      <section class="imp">
        <div class="imp-head"><b>楽天の商品CSV</b><span class="note" style="margin:0">${info(s.imports.rakuten)}</span></div>
        ${rakutenGuideHtml()}
        <div class="row" style="margin-top:8px"><input type="file" accept=".csv,text/csv" data-imp="rakuten" aria-label="楽天の商品CSVを選択"></div>
      </section>
      <section class="imp">
        <div class="imp-head"><b>ジャンル対応表（JSON）</b><span class="note" style="margin:0">現在 ${s.genreMap.length}ジャンル</span></div>
        <p class="note" style="margin:0">楽天ジャンルID → Amazonカテゴリーの対応表。新しいジャンルの商品が増えたときに取り込みます。</p>
        <div class="row" style="margin-top:8px"><input type="file" accept=".json,application/json" data-imp="genre" aria-label="ジャンル対応表JSONを選択"></div>
      </section>
      <section class="imp">
        <div class="imp-head"><b>商品画像（ADcheck）</b><span class="note" style="margin:0">画像あり ${Object.values(s.productMedia).filter((x) => x.image).length}/${s.products.length}件</span></div>
        <div class="row"><input type="url" id="imp-adcheck" value="${h(s.settings.adcheckUrl)}" placeholder="https://〜.github.io/adcheck/?shop=店舗ID" style="flex:1;min-width:260px" spellcheck="false" aria-label="ADcheckのURL">
          <button class="btn" data-imp-media>画像と売上を取り込む</button></div>
      </section>
      <section class="imp">
        <div class="imp-head"><b>AmazonカテゴリーCSV</b><span class="note" style="margin:0">${info(s.imports.amazon)}</span></div>
        <p class="note" style="margin:0">列：No1・第一階層〜第四階層・URL・クオリティ。カテゴリー一覧を差し替えるときに使います。</p>
        <div class="row" style="margin-top:8px"><input type="file" accept=".csv,text/csv" data-imp="amazon" aria-label="AmazonカテゴリーCSVを選択"></div>
      </section>
    </div>
    <footer><span class="note" style="margin:0">バックアップからの復元やエクスポートは「データ更新」画面にあります。</span><span class="spacer"></span><button class="btn" data-close>閉じる</button></footer>`);

  m.el.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    const kind = t.dataset.imp;
    const file = t.files?.[0];
    if (!kind || !file) return;
    m.close();
    if (kind === 'genre') {
      queueGenreMapImport(file);
      ctx.go('genres');
    } else {
      queueCsvImport(kind as 'amazon' | 'rakuten', file);
      ctx.go('data');
    }
  });
  m.el.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('[data-imp-media]')) return;
    const url = (m.el.querySelector('#imp-adcheck') as HTMLInputElement).value.trim();
    if (!url) return toast('ADcheckのURLを入力してください', 'err');
    m.close();
    queueMediaImport(url);
    ctx.go('data');
  });
}
