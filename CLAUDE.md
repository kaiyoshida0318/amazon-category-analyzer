# CLAUDE.md

「カテゴリ分析くん」。Amazon売れ筋カテゴリーと自社（楽天）商品を紐づけて、カテゴリー分布と未進出領域を可視化するブラウザ完結型のWebアプリ。
将来はAIによる新商品リサーチ自動化の基盤にする。

## コマンド

```bash
npm run dev         # 開発サーバー
npm test            # vitest（コア全般 + 実データがあれば受け入れ検証）
npm run typecheck   # tsc --noEmit
npm run build       # 型チェック → dist/index.html（1ファイル）
npm run seed:from-html -- <参考HTML>   # 参考HTMLから data/private/seed.json を生成
```

変更後は `npm run typecheck && npm test` を必ず通すこと。

## バージョンの更新（毎回必ず）

画面上部（ロゴの右）に `v x.y.z` を表示している（`package.json` の `version` をビルド時に埋め込む）。
ユーザーに渡す変更を入れるたびに、次の3つを同じコミットで行う。

1. `package.json` と `package-lock.json` の `version` を上げる（機能追加・見た目の変更は y、不具合修正だけなら z）
2. `CHANGELOG.md` の先頭に、その版で変わったことを利用者向けの言葉で追記する
3. ビルドして、ロゴの右の表示が新しい番号になっていることを確認する

## 技術構成

- Vite + TypeScript（strict）。UIフレームワークなし。テンプレート文字列 + イベント委譲。
- 実行時の依存パッケージはゼロ。追加する前に本当に必要か検討する。
- `vite-plugin-singlefile` で1つのHTMLにまとめる（サーバー不要で配布するため）。
- 保存は IndexedDB（使えなければ localStorage → メモリ）。状態全体を1つのJSONとして保存する。

## 設計の決まりごと

- `src/core/` は DOM に触れない純粋なロジック。Node.js・将来のAPI・AIエージェントから再利用する前提。
  UI から core は呼ぶが、core から ui / storage を import しない。
- モジュールの境界を保つ：カテゴリー管理（categories）／商品分類（classification）／リサーチ（research）／商品候補（candidates）。
- 状態は `AppState`（`src/core/types.ts`）の1オブジェクト。これがバックアップJSONそのもの。
  項目を足すときは `emptyState()` と `normalizeState()` に初期値を入れ、`docs/data-spec.md` を更新する。
  互換性のない変更をするときは `SCHEMA_VERSION` を上げて `normalizeState()` に移行処理を書く。
- 状態は不変として扱う。`store.set({...state, ...})` で置き換える。
- カテゴリーは **階層パス（string[]）** で参照する。CSV の No（id）は差し替えで変わり得るので参照キーにしない。
  内部の Map キーは `pathKey()`（区切り U+001F）。JSON には配列のまま出す。

## 業務ルール（壊してはいけないもの）

- 商品は商品管理番号単位。SKU・バリエーション行で重複カウントしない。
- 1商品＝主カテゴリー1つ。集計は主カテゴリーのみ。副カテゴリー候補は数えない。
- 親カテゴリーの商品数＝直下＋配下の合計。第一階層の合計＝分類済み商品数。
- 未進出＝そのパスと配下に自社商品が0件の登録カテゴリー。進出済み＋未進出＝ユニークカテゴリー数。
- クオリティは元CSVのラベルをそのまま保持。A〜Dの大分類は先頭1文字から導出（`gradeOf`）。
- 商品の分類は楽天ジャンルIDの対応表（`genreMap`、`src/core/genres.ts`）から決める。優先順位は「商品ごとの確定 ＞ ジャンル対応表 ＞ 商品名ルール」。
  1ジャンル＝対応先1つ。対応表の `source: "manual"` の行は取り込みで上書きしない。
- AI/ルールの推定と、ユーザーの確定（`confirmed: true`）を区別する。
  確定済みの分類は、CSV更新・AI結果の取り込み・再分類で上書きしない。
- CSV更新では全商品を再分類しない。新規と内容変更だけを対象にする（`applyProductImport`）。
- 階層名・クオリティは元CSVの表記のまま（第一階層に中カテゴリー相当が混在していても正規化しない）。

## チーム共有（src/sync）

- データ専用の Private リポジトリに `state.json`（AppState そのもの）を GitHub Contents API で読み書きする。
- 接続設定（リポジトリ・トークン）は localStorage のみ。AppState・バックアップ・共有ファイル・ログに入れない。
- Public リポジトリへの保存は拒否する（`assertPrivate`）。この確認を外さない。
- 保存は手動。SHA が合わなければ上書きせず確認を出す（自動マージはしない）。未保存の変更があるときは勝手に読み込まない。

## データの取り扱い

- 自社商品データ・カテゴリーCSV・バックアップJSON・APIキーをコミットしない。置き場は `data/private/`（.gitignore 済み）。
- テスト用のデータは `data/sample/` の架空データを使う。実データをテストやドキュメントに貼らない。
- `tests/private-data.test.ts` は `data/private/seed.json` があるときだけ実行される受け入れ検証
  （113商品・2,775行などの件数チェック）。件数は取り込み時点のもので、データ更新後は期待値の見直しが必要。

## UI

- 日本語UI、PC優先。白・ネイビー・グレー基調。
- レイアウト（依頼により確定）：最上部はネイビーの帯（左＝ロゴとバージョン、右＝データの状態・「インポート」・チーム共有）。その下は、左の列に集計5項目（全画面共通・縦並び。押すと一覧へ移動できるものだけを、ユニーク → 進出済み → 未進出 → 自社商品数 → 分類確認の順に）、右にメニューのタブと各画面。メニューは左の列に置かない。
- 各ビューは `mount()`（骨組み）と `update()`（データ変更時）を持つ。
  入力中のフォーカスを失わないよう、検索や絞り込みでは結果部分だけ描き直す。
  表の行内編集（リサーチのステータス・メモ）は `store.set(..., { silent: true })` で保存する。
- ユーザー入力や CSV 由来の文字列は必ず `h()` でエスケープしてから HTML に入れる。
- `alert` / `confirm` は使わず、`confirmDialog()` と `toast()` を使う。
- カテゴリーツリーは全幅。列は「カテゴリー名・登録数・自社商品・構成比・登録されている自社商品（サムネイル）」。ツリーマップと行内のバーは依頼により廃止した。
- 商品画像は `productMedia`（ADcheck の productCache から取り込み。`src/core/media.ts`）を優先し、無ければ楽天CSVの画像パス。
- グラフの系列色は第一階層（entity）に固定で割り当てる。順位や絞り込みで色を変えない。
- 一覧はページ送り（50件）で描画量を抑えている。件数が増えても全件を一度に DOM に出さない。

## 未実装（今後）

Amazonランキングの商品情報の自動取得、AIエージェントの定期巡回、仕入れ基準・利益率による自動評価。
入口は `researchQueue()`、出口は `addCandidate()`。AIとの分類の受け渡しは `buildClassificationRequest()` / `applyClassificationResults()`。
