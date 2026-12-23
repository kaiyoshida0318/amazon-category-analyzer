/** データ更新：CSV の差し替え、差分確認、AI との受け渡し、エクスポート、バックアップ・復元、設定。 */
import { DEFAULT_JUNKAI_URL, junkai } from '../../junkai';
import { diffCategories, formatPath, parseAmazonCsv, type CategoryDiff } from '../../core/categories';
import {
  applyCategoryImport,
  applyClassificationResults,
  applyProductImport,
  buildClassificationRequest,
  createClassifier,
  statusOf,
  type ProductImportResult,
} from '../../core/classification';
import { decodeBytes, parseCsv, toCsv } from '../../core/csv';
import { applyGenreClassification, type GenreApplyResult } from '../../core/genres';
import { extractAdcheckMedia, mergeMedia, parseAdcheckUrl, extractAdcheckSales, pickSales } from '../../core/media';
import { imageUrl, parseRakutenCsv } from '../../core/products';
import { classifiedCsv, classifiedJson, emptyState, hasData, normalizeState, serializeState, withLog } from '../../core/state';
import { buildShareCode, parseShareCode } from '../../sync/github';
import type { AppState, Category, ImportInfo } from '../../core/types';
import type { Ctx, View } from '../context';
import { rakutenGuideHtml } from '../importer';
import { confirmDialog, download, fmt, fmtDate, h, readFileBytes, stamp, toast } from '../dom';

type Pending =
  | { kind: 'amazon'; info: ImportInfo; categories: Category[]; diff: CategoryDiff; affected: number; warnings: string[] }
  | { kind: 'rakuten'; info: ImportInfo; result: ProductImportResult; genre: GenreApplyResult; warnings: string[] };

let pending: Pending | null = null;
let autoClassify = true;
let mediaBusy = false;

// 上部の「インポート」ダイアログから渡された取り込み。この画面を開いたときに処理する。
let queuedCsv: { kind: 'amazon' | 'rakuten'; file: File } | null = null;
let queuedMediaUrl: string | null = null;
export function queueCsvImport(kind: 'amazon' | 'rakuten', file: File): void {
  queuedCsv = { kind, file };
}
export function queueMediaImport(url: string): void {
  queuedMediaUrl = url;
}

export function dataView(ctx: Ctx, samples: { amazon: string; rakuten: string } | null): View {
  let root: HTMLElement;
  const st = () => ctx.store.state;

  // ---- CSV 読み込み → 差分の下見 ----
  async function loadCsv(kind: 'amazon' | 'rakuten', file: File): Promise<void> {
    try {
      const { text, encoding } = decodeBytes(await readFileBytes(file));
      previewCsv(kind, text, file.name, encoding);
    } catch (e) {
      toast(`読み込めませんでした：${(e as Error).message}`, 'err');
    }
  }

  function previewCsv(kind: 'amazon' | 'rakuten', text: string, fileName: string, encoding: string): void {
    try {
      const rows = parseCsv(text);
      if (kind === 'amazon') {
        const r = parseAmazonCsv(rows);
        if (!r.items.length) throw new Error('カテゴリーが1件もありません。');
        pending = {
          kind,
          info: { fileName, importedAt: new Date().toISOString(), rows: r.rowCount, encoding },
          categories: r.items,
          diff: diffCategories(st().categories, r.items),
          affected: applyCategoryImport(st().classifications, r.items).affectedIds.length,
          warnings: r.warnings,
        };
      } else {
        const r = parseRakutenCsv(rows);
        if (!r.items.length) throw new Error('商品が1件もありません。');
        pending = {
          kind,
          info: { fileName, importedAt: new Date().toISOString(), rows: r.items.length, encoding },
          ...computeProductImport(r.items),
          warnings: r.warnings,
        };
      }
      render();
      root.querySelector('#pending')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) {
      toast(`読み込めませんでした：${(e as Error).message}`, 'err');
    }
  }

  /** 商品CSVを取り込み、続けて楽天ジャンルの対応表から分類を決める。 */
  function computeProductImport(items: ProductImportResult['products']): { result: ProductImportResult; genre: GenreApplyResult } {
    const result = applyProductImport(st(), items, { classifier: autoClassify && st().categories.length ? createClassifier(st().categories) : null });
    const genre = applyGenreClassification(result.products, result.classifications, st().genreMap, st().categories);
    return { result: { ...result, classifications: genre.classifications }, genre };
  }

  function applyPending(): void {
    if (!pending) return;
    const s = st();
    let next: AppState;
    if (pending.kind === 'amazon') {
      const r = applyCategoryImport(s.classifications, pending.categories);
      const d = pending.diff;
      next = withLog(
        { ...s, categories: pending.categories, classifications: r.classifications, imports: { ...s.imports, amazon: pending.info } },
        { kind: 'amazon', fileName: pending.info.fileName, summary: `${fmt(pending.info.rows)}行（追加 ${d.added.length}・削除 ${d.removed.length}・クオリティ変更 ${d.qualityChanged.length}・分類への影響 ${r.affectedIds.length}商品）` },
      );
    } else {
      const r = pending.result;
      next = withLog(
        { ...s, products: r.products, classifications: r.classifications, archivedClassifications: r.archivedClassifications, imports: { ...s.imports, rakuten: pending.info } },
        { kind: 'rakuten', fileName: pending.info.fileName, summary: `${fmt(r.products.length)}商品（新規 ${r.diff.added.length}・削除 ${r.diff.removed.length}・内容変更 ${r.diff.changed.length}・ジャンル対応表から分類 ${pending.genre.applied}・分類先の変更 ${pending.genre.changed}）` },
      );
    }
    pending = null;
    ctx.store.set(next, { checkpoint: true });
    toast('CSVを反映しました。「直前の取り込みを取り消す」で元に戻せます');
  }

  // ---- 表示 ----
  function pendingPanel(): string {
    if (!pending) return '';
    const list = (items: string[], limit = 30) =>
      items.length ? `<ul>${items.slice(0, limit).map((i) => `<li>${h(i)}</li>`).join('')}${items.length > limit ? `<li>ほか ${fmt(items.length - limit)}件</li>` : ''}</ul>` : '';
    const warn = pending.warnings.length ? `<p class="note">注意：${h(pending.warnings.slice(0, 3).join(' '))}${pending.warnings.length > 3 ? ` ほか${pending.warnings.length - 3}件` : ''}</p>` : '';
    let body: string;
    if (pending.kind === 'amazon') {
      const d = pending.diff;
      body = `<div class="stats"><span class="stat">登録行数<b>${fmt(pending.info.rows)}</b></span><span class="stat add">追加<b>${fmt(d.added.length)}</b></span><span class="stat del">削除<b>${fmt(d.removed.length)}</b></span><span class="stat chg">クオリティ変更<b>${fmt(d.qualityChanged.length)}</b></span><span class="stat chg">分類先が無くなる商品<b>${fmt(pending.affected)}</b></span></div>
        ${d.added.length ? `<h3>追加されるカテゴリー</h3>${list(d.added.map(formatPath))}` : ''}
        ${d.removed.length ? `<h3>削除されるカテゴリー</h3>${list(d.removed.map(formatPath))}` : ''}
        ${d.qualityChanged.length ? `<h3>クオリティが変わるカテゴリー</h3>${list(d.qualityChanged.map((q) => `${formatPath(q.path)}：${q.before || '（空欄）'} → ${q.after || '（空欄）'}`))}` : ''}
        <p class="note">分類は階層パスで引き継ぎます。分類先が無くなった商品は残っている上位階層へ移し、要確認にします。リサーチ記録とメモは残ります。</p>`;
    } else {
      const r = pending.result;
      const name = (p: { code: string; name: string }) => `${p.code}　${p.name.slice(0, 60)}`;
      body = `<div class="stats"><span class="stat">商品数<b>${fmt(r.products.length)}</b></span><span class="stat add">新規<b>${fmt(r.diff.added.length)}</b></span><span class="stat del">削除<b>${fmt(r.diff.removed.length)}</b></span><span class="stat chg">内容変更<b>${fmt(r.diff.changed.length)}</b></span><span class="stat">変更なし<b>${fmt(r.diff.unchanged)}</b></span><span class="stat chg">今回分類が必要<b>${fmt(r.pendingIds.length)}</b></span></div>
        ${r.diff.added.length ? `<h3>新規商品</h3>${list(r.diff.added.map(name))}` : ''}
        ${r.diff.removed.length ? `<h3>削除された商品（分類は保管し、商品が戻れば復元します）</h3>${list(r.diff.removed.map(name))}` : ''}
        ${r.diff.changed.length ? `<h3>商品名・商品番号が変わった商品</h3>${list(r.diff.changed.map((c) => name(c.after)))}` : ''}
        <h3>楽天ジャンルによる分類</h3>
        <div class="stats"><span class="stat">ジャンルIDあり<b>${fmt(r.products.length - pending.genre.withoutGenre)}</b></span><span class="stat add">対応表から分類<b>${fmt(pending.genre.applied)}</b></span><span class="stat chg">分類先が変わる<b>${fmt(pending.genre.changed)}</b></span><span class="stat">確定済みで据え置き<b>${fmt(pending.genre.skippedConfirmed)}</b></span><span class="stat${pending.genre.unmappedGenres.length ? ' del' : ''}">対応表にないジャンル<b>${fmt(pending.genre.unmappedGenres.length)}</b></span></div>
        ${pending.genre.withoutGenre === r.products.length ? '<p class="note">このCSVにはジャンルID列がありません。ジャンルによる分類は行いません。</p>' : ''}
        ${st().genreMap.length === 0 && pending.genre.withoutGenre < r.products.length ? '<p class="note">ジャンル対応表がまだありません。「ジャンル対応表」画面で対応表JSONを取り込むと、ジャンルIDから分類できます（CSVの反映後でも構いません）。</p>' : ''}
        ${pending.genre.unmappedGenres.length && st().genreMap.length ? `<p class="note">対応表にないジャンルID：${h(pending.genre.unmappedGenres.slice(0, 20).join('、'))}。これらの商品はいまの分類を残して要確認にします。</p>` : ''}
                <label class="row" style="margin:6px 0"><input type="checkbox" id="auto-classify" ${autoClassify ? 'checked' : ''}> ジャンル対応表で決まらない新規商品を、商品名とカテゴリー名の一致で仮分類する</label>
        <p class="note">変更のない商品は再分類しません。確定済みの分類は内容が変わってもそのまま引き継ぎます。</p>`;
    }
    return `<div class="diff" id="pending"><div class="panel-head"><h2>${pending.kind === 'amazon' ? 'AmazonカテゴリーCSV' : '楽天商品CSV'} の更新内容（まだ反映していません）</h2>
        <span class="note" style="margin:0">${h(pending.info.fileName)}・${pending.info.encoding === 'shift_jis' ? 'Shift-JIS/CP932' : 'UTF-8'}</span></div>
      ${body}${warn}
      <div class="row"><button class="btn primary" data-act="apply">この内容で反映する</button><button class="btn" data-act="cancel">取り消す</button></div></div>`;
  }

  function syncSection(): string {
    const sync = ctx.sync;
    if (!sync.ready) {
      return `<section class="panel" id="sync-panel"><h2>チームで共有する（GitHub）</h2>
        <p class="note">データを非公開（Private）のGitHubリポジトリに保存し、ほかのPCやメンバーと同じ内容を見られるようにします。管理者から共有コードをもらった人は、それを貼り付けるだけで接続できます。</p>
        <div class="filters">
          <label class="field" style="flex:2;min-width:260px">データ用リポジトリ、または共有コード
            <input type="text" id="sync-repo" placeholder="ユーザー名/リポジトリ名　または　共有コード" autocomplete="off" spellcheck="false"></label>
          <label class="field" style="flex:2;min-width:260px">GitHubトークン（共有コードを貼った場合は空欄）
            <input type="password" id="sync-token" placeholder="github_pat_…" autocomplete="off"></label>
          <button class="btn primary" data-act="sync-connect" ${sync.busy ? 'disabled' : ''}>接続する</button>
        </div>
        <details style="margin-top:10px"><summary class="note" style="cursor:pointer;margin:0">はじめて設定する管理者向けの手順</summary>
          <ol class="steps">
            <li>GitHubで<b>データ専用のリポジトリ</b>を新しく作る。必ず <b>Private</b> にし、「Add a README file」にチェックを入れる（例：<code>category-bunseki-data</code>）。アプリ本体のリポジトリとは別にします。</li>
            <li>GitHub右上のアイコン → Settings → Developer settings → Personal access tokens → Fine-grained tokens →「Generate new token」。</li>
            <li>Repository access は「Only select repositories」で手順1のリポジトリだけを選ぶ。Permissions の <b>Contents</b> を <b>Read and write</b> にする。</li>
            <li>表示されたトークン（<code>github_pat_…</code>）をコピーし、上の欄にリポジトリ名と一緒に入れて「接続する」。</li>
            <li>接続後に表示される<b>共有コード</b>をメンバーに渡す。</li>
          </ol></details>
        ${sync.error ? `<p class="note" style="color:var(--crit);margin-top:8px">${h(sync.error)}</p>` : ''}</section>`;
    }
    const c = sync.config!;
    const masked = c.token.slice(0, 11) + '…' + c.token.slice(-4);
    return `<section class="panel" id="sync-panel"><div class="panel-head"><h2>チームで共有する（GitHub）</h2><span class="badge confirmed">接続中</span></div>
      <dl class="info">
        <dt>保存先</dt><dd>${h(c.repo)}（${h(c.path)}）</dd>
        <dt>トークン</dt><dd>${h(masked)}</dd>
        <dt>最終同期</dt><dd>${fmtDate(sync.meta.lastSyncedAt)}${sync.meta.dirty ? '　<span class="badge review">未保存の変更あり</span>' : ''}${sync.remoteAhead ? '　<span class="badge review">共有側に新しい更新あり</span>' : ''}</dd>
      </dl>
      <div class="row" style="margin-top:10px">
        <button class="btn primary" data-act="sync-push" ${sync.busy ? 'disabled' : ''}>共有に保存</button>
        <button class="btn" data-act="sync-pull" ${sync.busy ? 'disabled' : ''}>最新を読み込む</button>
        <button class="btn" data-act="sync-copy">共有コードをコピー</button>
        <span class="spacer"></span>
        <button class="btn danger" data-act="sync-disconnect">このPCの接続を解除</button>
      </div>
      <p class="note" style="margin-top:8px">保存は手動です。編集したら右上の「共有に保存」を押してください。起動時と画面に戻ったときに、共有側の更新を自動で確認します。同時に編集した場合は後から保存する人に確認が出ます（自動では混ぜ合わせません）。</p>
      <p class="note">共有コードにはトークンが含まれます。渡す相手はメンバーだけにし、個別のメッセージで送ってください。メンバーが抜けたときはトークンを作り直します。</p>
      ${sync.error ? `<p class="note" style="color:var(--crit)">${h(sync.error)}</p>` : ''}</section>`;
  }

  async function connectSync(): Promise<void> {
    let repo = (root.querySelector('#sync-repo') as HTMLInputElement).value.trim();
    let token = (root.querySelector('#sync-token') as HTMLInputElement).value.trim();
    const code = parseShareCode(repo) ?? parseShareCode(token);
    if (code) ({ repo, token } = code);
    repo = repo.replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '');
    try {
      await ctx.sync.connect({ repo, token });
      if (!hasData(st())) {
        const r = await ctx.sync.pull({ force: true });
        toast(r === 'updated' ? '接続しました。共有データを読み込みました' : '接続しました。共有にはまだデータがありません');
        if (r === 'updated') ctx.go('dashboard');
        return;
      }
      const r = await ctx.sync.pull();
      if (r === 'empty') {
        await ctx.sync.push();
        toast('接続しました。このPCのデータを共有に保存しました');
      } else if (r === 'conflict') {
        const ok = await confirmDialog('共有にはすでにデータがあります', '共有データを読み込むと、このPCのデータは置き換わります（「直前の取り込みを取り消す」で1回だけ戻せます）。このPCのデータを残す場合はキャンセルし、内容を確認してから「共有に保存」で上書きしてください。', '共有データを読み込む');
        if (ok) {
          await ctx.sync.pull({ force: true });
          toast('接続しました。共有データを読み込みました');
        } else toast('接続しました。共有データはまだ読み込んでいません');
      } else toast('接続しました');
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  }

  async function importMedia(): Promise<void> {
    const input = (root.querySelector('#adcheck-url') as HTMLInputElement).value.trim();
    const src = parseAdcheckUrl(input);
    if (!src) return toast('ADcheckのURLを確認してください。「https://…/adcheck/?shop=店舗ID」の形式で入力します', 'err');
    mediaBusy = true;
    render();
    try {
      const res = await fetch(`${src.dataUrl}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status === 404 ? `店舗「${src.shop}」のデータが見つかりません。URLの shop を確認してください。` : `ADcheckのデータを取得できませんでした（${res.status}）。`);
      const s = st();
      const json: unknown = await res.json();
      const r = mergeMedia(s.products, s.productMedia, extractAdcheckMedia(json));
      const sx = extractAdcheckSales(json);
      const sales = sx ? pickSales(s.products, sx.sales) : s.productSales;
      ctx.store.set(
        withLog(
          { ...s, productMedia: r.media, productSales: sales, salesAsOf: sx ? sx.asOf : s.salesAsOf, settings: { ...s.settings, adcheckUrl: input } },
          { kind: 'media', fileName: `ADcheck（${src.shop}）`, summary: `商品画像 ${fmt(r.withImage)}/${fmt(s.products.length)}件（更新 ${fmt(r.changed)}件・画像なし ${fmt(r.missing.length)}件）${sx ? `、売上 ${fmt(Object.keys(sales).length)}商品（${sx.asOf}まで）` : '、売上データなし'}` },
        ),
      );
      toast(`商品画像 ${fmt(r.withImage)}/${fmt(s.products.length)}件${sx ? `・売上 ${fmt(Object.keys(sales).length)}商品分（${sx.asOf}まで）` : ''}を取り込みました`);
    } catch (e) {
      const msg = e instanceof TypeError ? 'ADcheckに接続できませんでした。URLとネットワークを確認してください。' : (e as Error).message;
      toast(msg, 'err');
    } finally {
      mediaBusy = false;
      render();
    }
  }

  function render(): void {
    const s = st();
    const open = s.classifications.filter((c) => ['review', 'unclassified'].includes(statusOf(c)));
    const unclassifiedCount = s.classifications.filter((c) => statusOf(c) === 'unclassified').length;
    const noImage = s.products.filter((p) => !imageUrl(p, s.settings, s.productMedia));
    const withImage = s.products.length - noImage.length;
    const info = (i: ImportInfo | null, unit: string) =>
      i ? `${h(i.fileName)}<br><span class="note">${fmtDate(i.importedAt)}・${fmt(i.rows)}${unit}・${i.encoding === 'shift_jis' ? 'Shift-JIS/CP932' : 'UTF-8'}</span>` : '<span class="note">未取り込み</span>';
    const drop = (kind: 'amazon' | 'rakuten', title: string, hint: string) => `
      <div class="drop" data-drop="${kind}"><b>${title}</b><span class="note" style="margin:0">${hint}</span>
        <div class="row"><input type="file" accept=".csv,text/csv" data-file="${kind}" id="file-${kind}" aria-label="${title}を選択"></div>
        <dl class="info"><dt>現在</dt><dd>${info(s.imports[kind], kind === 'amazon' ? '行' : '商品')}</dd></dl></div>`;
    root.innerHTML = `
      <div class="page-head"><div><h1>データ更新</h1><p>チーム共有、CSVの差し替え、分類データの入出力、バックアップ。データはこのブラウザ内に保存されます。チーム共有を設定した場合だけ、指定したGitHubリポジトリに保存されます</p></div></div>
      ${ctx.store.storage.mode === 'memory' ? '<section class="panel" style="border-left:4px solid #f2a600;margin-bottom:12px"><b>このブラウザでは保存領域が使えません。</b> 画面を閉じると変更が失われるため、作業後に必ずバックアップを保存してください。</section>' : ''}
      ${ctx.store.saveError ? `<section class="panel" style="border-left:4px solid var(--crit);margin-bottom:12px"><b>保存に失敗しました。</b> ${h(ctx.store.saveError)}　バックアップを保存してください。</section>` : ''}
      <div class="stack">
        ${syncSection()}
        <section class="panel"><div class="panel-head"><h2>CSVを更新する</h2>
            ${ctx.store.hasUndo ? '<button class="btn small" data-act="undo">直前の取り込みを取り消す</button>' : ''}</div>
          <p class="note">ファイルを選ぶと更新前後の差分を表示します。内容を確認してから反映できます。Shift-JIS / CP932 / UTF-8 は自動判定します。</p>
          <div class="grid" style="grid-template-columns:1fr 1fr">
            ${drop('amazon', 'AmazonカテゴリーCSV', '列：No1・第一階層〜第四階層・URL・クオリティ')}
            ${drop('rakuten', '楽天商品CSV（dl-normal-item）', '列：商品管理番号（商品URL）・商品番号・商品名・ジャンルID・SKU管理番号 など')}
          </div>
          <details class="rms-details"><summary>楽天の商品CSVは、RMSでどの項目を選んでダウンロードすればいい？</summary>${rakutenGuideHtml()}</details>
          ${samples && !s.categories.length && !s.products.length ? '<p class="note" style="margin-top:10px">手元にCSVが無い場合は <button class="btn small" data-act="sample">サンプルデータで試す</button></p>' : ''}
          <div style="margin-top:12px">${pendingPanel()}</div>
        </section>

        <section class="panel"><h2>分類が必要な商品</h2>
          <div class="stats"><span class="stat chg">要確認・未分類<b>${fmt(open.length)}</b></span><span class="stat del">うち未分類<b>${fmt(unclassifiedCount)}</b></span></div>
          <div class="row">
            <button class="btn" data-act="go-open" ${open.length ? '' : 'disabled'}>一覧で確認・修正する</button>
            <button class="btn" data-act="go-unclassified" ${unclassifiedCount ? '' : 'disabled'}>未分類リストを開く</button>
            <button class="btn" data-act="ai-request" ${open.length ? '' : 'disabled'}>AI分類依頼JSONを出力</button>
            <label class="btn">AI分類結果JSONを取り込む<input type="file" accept=".json,application/json" data-file="ai-result" hidden></label>
          </div>
          <p class="note" style="margin-top:8px">依頼JSONには要確認・未分類の商品とカテゴリー一覧が入ります。AIの結果は「AI推定」として取り込み、確定済みの分類は上書きしません。形式は docs/data-spec.md を参照。</p>
        </section>

        <section class="panel"><h2>エクスポート</h2>
          <div class="row" style="margin-top:6px">
            <button class="btn" data-act="exp-csv">分類済みデータ（CSV）</button>
            <button class="btn" data-act="exp-json">分類済みデータ（JSON）</button>
            <button class="btn" data-act="exp-uncovered">未進出カテゴリー（CSV）</button>
          </div>
        </section>

        <section class="panel"><h2>バックアップ・復元</h2>
          <p class="note">カテゴリー・商品・分類・リサーチ記録・商品候補・設定をまとめて1つのJSONに保存します。別のPCやブラウザへの移行にも使えます。</p>
          <div class="row">
            <button class="btn primary" data-act="backup">バックアップを保存</button>
            <label class="btn">バックアップから復元<input type="file" accept=".json,application/json" data-file="restore" hidden></label>
            <span class="spacer"></span>
            <button class="btn danger" data-act="wipe">すべてのデータを消去</button>
          </div>
        </section>

        <section class="panel" id="media-panel"><h2>商品画像・売上（ADcheck連携）</h2>
          <p class="note">ADcheckに登録されている商品画像と短い商品名を、商品管理番号で突き合わせて取り込みます。あわせて商品ごとの売上（直近30日・90日・1年）も取り込み、カテゴリーツリーの商品を売上順に並べます。取り込んだ内容はチーム共有にも保存されます。売上を最新にするには、このボタンをもう一度押してください。</p>
          <div class="filters">
            <label class="field" style="flex:1;min-width:320px">ADcheckのURL（?shop= 付き）
              <input type="url" id="adcheck-url" value="${h(s.settings.adcheckUrl)}" placeholder="https://〜.github.io/adcheck/?shop=店舗ID" spellcheck="false"></label>
            <button class="btn primary" data-act="media-import" ${mediaBusy ? 'disabled' : ''}>${mediaBusy ? '取り込み中…' : '画像と売上を取り込む'}</button>
          </div>
          <div class="stats" style="margin-top:8px"><span class="stat">画像あり<b>${fmt(withImage)}</b></span><span class="stat">売上あり<b>${fmt(Object.keys(s.productSales).length)}</b></span>${s.salesAsOf ? `<span class="stat">売上の最終日<b>${h(s.salesAsOf)}</b></span>` : ''}<span class="stat${s.products.length - withImage ? ' chg' : ''}">画像なし<b>${fmt(s.products.length - withImage)}</b></span></div>
          ${noImage.length ? `<p class="note" style="margin:0">画像なし：${h(noImage.slice(0, 12).map((p) => p.code || p.id).join('、'))}${noImage.length > 12 ? ` ほか${noImage.length - 12}件` : ''}。ADcheck側で画像を登録してから、もう一度取り込んでください。</p>` : ''}
        </section>

        <section class="panel" id="junkai-panel"><h2>商品URL巡回くん連携</h2>
          <p class="note">商品URL巡回くんのランキングタブに登録したAmazonカテゴリーに、「商品出品分」のカテゴリーツリーで「巡回くん」マークを付けます。巡回くんのデータを読むだけで、こちらから書き換えることはありません。この画面を開いたとき・戻ってきたときに自動で読み直します（巡回くんで保存してから反映まで数分かかることがあります）。</p>
          <div class="filters">
            <label class="field" style="flex:1;min-width:320px">商品URL巡回くんのURL
              <input type="url" id="junkai-url" value="${h(junkai.state.url)}" placeholder="${h(DEFAULT_JUNKAI_URL)}" spellcheck="false"></label>
            <button class="btn primary" data-act="junkai-load" ${junkai.state.busy ? 'disabled' : ''}>${junkai.state.busy ? '読み込み中…' : 'いま読み込む'}</button>
          </div>
          <p class="note" style="margin:8px 0 0">${
            junkai.state.error
              ? `読み込めていません：${h(junkai.state.error)}`
              : junkai.state.fetchedAt
                ? `登録されているランキング ${fmt(junkai.state.entries.length)}件（${fmtDate(junkai.state.fetchedAt)} に読み込み）`
                : 'まだ読み込んでいません'
          }</p>
        </section>

        <section class="panel"><h2>設定</h2>
          <div class="filters" style="margin-top:6px">
            <label class="field">楽天の店舗URL名（https://www.rakuten.co.jp/<b>ここ</b>/）
              <input type="text" id="shop-id" value="${h(s.settings.rakutenShopId)}" placeholder="例：my-shop" style="width:260px"></label>
            <button class="btn" data-act="save-settings">保存</button>
          </div>
          <p class="note" style="margin-top:6px">楽天の商品ページへのリンクと、ADcheckに画像がない商品の画像（商品CSVの商品画像パス1）に使います。</p>
        </section>

        <section class="panel"><h2>更新履歴</h2>
          ${s.importLog.length ? `<ul class="log">${s.importLog.map((l) => `<li><time>${fmtDate(l.at)}</time><span><b>${h(l.fileName)}</b>　${h(l.summary)}</span></li>`).join('')}</ul>` : '<p class="note">まだ履歴はありません。</p>'}
        </section>
      </div>`;
  }

  // ---- 操作 ----
  async function onFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    const kind = input.dataset.file;
    if (!file || !kind) return;
    if (kind === 'amazon' || kind === 'rakuten') return loadCsv(kind, file);
    try {
      const json: unknown = JSON.parse(decodeBytes(await readFileBytes(file)).text);
      if (kind === 'restore') {
        const next = normalizeState(json);
        const ok = await confirmDialog('バックアップから復元', `現在のデータを「${file.name}」の内容（カテゴリー${fmt(next.categories.length)}行・商品${fmt(next.products.length)}件）で置き換えます。`, '復元する');
        if (!ok) return render();
        pending = null;
        ctx.store.set(withLog(next, { kind: 'restore', fileName: file.name, summary: 'バックアップから復元' }), { checkpoint: true });
        toast('バックアップから復元しました');
      } else if (kind === 'ai-result') {
        const s = st();
        const r = applyClassificationResults(json, s.products, s.classifications, s.categories);
        ctx.store.set(
          withLog({ ...s, classifications: r.classifications }, { kind: 'ai-result', fileName: file.name, summary: `AI分類 ${r.applied}件を反映（確定済みのため見送り ${r.skippedConfirmed}件・エラー ${r.errors.length}件）` }),
          { checkpoint: true },
        );
        toast(r.errors.length ? `${r.applied}件を反映。${r.errors.length}件は取り込めませんでした：${r.errors[0]}` : `AI分類 ${r.applied}件を反映しました`, r.errors.length ? 'err' : 'ok');
      }
    } catch (e) {
      toast(`読み込めませんでした：${(e as Error).message}`, 'err');
      render();
    }
  }

  async function onClick(e: MouseEvent): Promise<void> {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!act) return;
    const s = st();
    switch (act) {
      case 'junkai-load': {
        const url = (root.querySelector('#junkai-url') as HTMLInputElement).value.trim();
        if (url !== junkai.state.url) junkai.setUrl(url);
        if (!url) return toast('商品URL巡回くんとの連動を止めました');
        void junkai.refresh(true).then(() => {
          const st = junkai.state;
          toast(st.error ? `読み込めませんでした：${st.error}` : `商品URL巡回くんから ${st.entries.length}件 読み込みました`, st.error ? 'err' : 'ok');
        });
        return;
      }
      case 'media-import':
        return importMedia();
      case 'sync-connect':
        return connectSync();
      case 'sync-push':
        return void document.querySelector<HTMLElement>('#sync [data-sync="push"]')?.click();
      case 'sync-pull':
        return void document.querySelector<HTMLElement>('#sync [data-sync="pull"]')?.click();
      case 'sync-copy':
        try {
          await navigator.clipboard.writeText(buildShareCode(ctx.sync.config!));
          toast('共有コードをコピーしました。メンバーだけに個別で渡してください');
        } catch {
          toast('コピーできませんでした。ブラウザの設定を確認してください', 'err');
        }
        return;
      case 'sync-disconnect':
        if (await confirmDialog('このPCの接続を解除', 'このPCからトークンを消します。データはこのPCにも共有にも残ります。', '解除する')) {
          ctx.sync.disconnect();
          toast('接続を解除しました');
        }
        return;
      case 'apply':
        return applyPending();
      case 'cancel':
        pending = null;
        return render();
      case 'undo':
        if (await ctx.store.undoLastImport()) toast('直前の取り込みを取り消しました');
        return;
      case 'sample':
        if (!samples) return;
        {
          const cats = parseAmazonCsv(parseCsv(samples.amazon));
          const base = { ...emptyState(), categories: cats.items };
          const r = applyProductImport(base, parseRakutenCsv(parseCsv(samples.rakuten)).items, { classifier: createClassifier(cats.items) });
          const t = new Date().toISOString();
          ctx.store.set(
            withLog(
              { ...base, products: r.products, classifications: r.classifications, imports: { amazon: { fileName: 'サンプル', importedAt: t, rows: cats.rowCount, encoding: 'utf-8' }, rakuten: { fileName: 'サンプル', importedAt: t, rows: r.products.length, encoding: 'utf-8' } } },
              { kind: 'restore', fileName: 'サンプルデータ', summary: '動作確認用のサンプルを読み込み' },
            ),
          );
          ctx.go('dashboard');
        }
        return;
      case 'go-open':
        return ctx.go('products', { status: 'open' });
      case 'go-unclassified':
        return ctx.go('products', { status: 'unclassified' });
      case 'ai-request': {
        const ids = s.classifications.filter((c) => ['review', 'unclassified'].includes(statusOf(c))).map((c) => c.productId);
        download(`分類依頼_${stamp()}.json`, JSON.stringify(buildClassificationRequest(s.products, s.classifications, s.categories, ids), null, 1), 'application/json');
        return toast(`${fmt(ids.length)}商品の分類依頼JSONを出力しました`);
      }
      case 'exp-csv':
        download(`分類済み商品_${stamp()}.csv`, classifiedCsv(s), 'text/csv;charset=utf-8');
        return toast('分類済みデータ（CSV）を出力しました');
      case 'exp-json':
        download(`分類済み商品_${stamp()}.json`, classifiedJson(s), 'application/json');
        return toast('分類済みデータ（JSON）を出力しました');
      case 'exp-uncovered': {
        const rows = ctx.store.d.rows.filter((r) => !r.covered);
        const head = ['第一階層', '第二階層', '第三階層', '第四階層', '評価', 'クオリティ', 'Amazon売れ筋ランキングURL', 'リサーチステータス', 'メモ'];
        download(`未進出カテゴリー_${stamp()}.csv`, toCsv([head, ...rows.map((r) => [r.path[0] ?? '', r.path[1] ?? '', r.path[2] ?? '', r.path[3] ?? '', r.grade === '未' ? '' : r.grade, r.quality, r.url, r.status, r.memo])]), 'text/csv;charset=utf-8');
        return toast(`未進出カテゴリー ${fmt(rows.length)}件を出力しました`);
      }
      case 'backup':
        download(`amazon-category-analyzer_${stamp()}.backup.json`, serializeState(s), 'application/json');
        return toast('バックアップを保存しました');
      case 'wipe':
        if (await confirmDialog('すべてのデータを消去', 'カテゴリー・商品・分類・リサーチ記録・商品候補をこのブラウザから消去します。必要ならその前にバックアップを保存してください。', '消去する', true)) {
          pending = null;
          ctx.store.set(emptyState(), { checkpoint: true });
          toast('データを消去しました。「直前の取り込みを取り消す」で元に戻せます');
        }
        return;
      case 'save-settings': {
        const id = (root.querySelector('#shop-id') as HTMLInputElement).value.trim().replace(/^https?:\/\/[^/]+\//, '').replace(/\/.*$/, '');
        ctx.store.set({ ...s, settings: { ...s.settings, rakutenShopId: id } });
        return toast('設定を保存しました');
      }
    }
  }

  return {
    mount(el) {
      root = el;
      render();
      if (queuedCsv) {
        const q = queuedCsv;
        queuedCsv = null;
        void loadCsv(q.kind, q.file);
      }
      if (queuedMediaUrl !== null) {
        (root.querySelector('#adcheck-url') as HTMLInputElement).value = queuedMediaUrl;
        queuedMediaUrl = null;
        void importMedia();
      }
      root.addEventListener('click', (e) => void onClick(e));
      root.addEventListener('change', (e) => {
        const t = e.target as HTMLInputElement;
        if (t.matches('[data-file]')) void onFile(t);
        else if (t.id === 'auto-classify' && pending?.kind === 'rakuten') {
          autoClassify = t.checked;
          pending = { ...pending, ...computeProductImport(pending.result.products) };
          render();
        }
      });
      root.addEventListener('dragover', (e) => {
        const d = (e.target as HTMLElement).closest('[data-drop]');
        if (d) {
          e.preventDefault();
          d.classList.add('over');
        }
      });
      root.addEventListener('dragleave', (e) => (e.target as HTMLElement).closest('[data-drop]')?.classList.remove('over'));
      root.addEventListener('drop', (e) => {
        const d = (e.target as HTMLElement).closest<HTMLElement>('[data-drop]');
        const file = e.dataTransfer?.files?.[0];
        if (!d || !file) return;
        e.preventDefault();
        d.classList.remove('over');
        void loadCsv(d.dataset.drop as 'amazon' | 'rakuten', file);
      });
    },
    update: () => render(),
  };
}
