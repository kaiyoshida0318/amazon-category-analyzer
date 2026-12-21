# データ構造の仕様書

スキーマバージョン：**1**（`src/core/types.ts` の `SCHEMA_VERSION`）

このアプリのデータは、すべて1つのJSONオブジェクト `AppState` に入っています。
ブラウザ内の保存、バックアップファイル、シード（`data/private/seed.json`）はどれも同じ形式です。
外部のプログラムやAIエージェントは、このJSONを読み書きすることでアプリと連携できます。

型の正本は `src/core/types.ts` です。本書と食い違う場合は型定義が正しいものとします。

## 1. AppState（バックアップJSON）

```jsonc
{
  "kind": "amazon-category-analyzer",   // 固定値。別形式のJSONを誤って復元しないための目印
  "schemaVersion": 1,
  "categories": [Category],
  "products": [Product],
  "classifications": [Classification],          // products と1対1
  "archivedClassifications": [Classification],  // CSVから消えた商品の分類（商品が戻れば復元）
  "research": [ResearchEntry],
  "candidates": [Candidate],
  "genreMap": [GenreMapping],                   // 楽天ジャンル → Amazonカテゴリーの対応表
  "productMedia": { "<商品管理番号>": { "image": "https://…", "label": "短い商品名" } },  // ADcheckから取り込んだ画像・表示名
  "settings": { "rakutenShopId": "", "adcheckUrl": "" },
  "imports": { "amazon": ImportInfo | null, "rakuten": ImportInfo | null },
  "importLog": [ImportLogEntry],                // 新しい順。最大50件
  "updatedAt": "2026-12-21T02:52:00.000Z"       // ISO 8601（UTC）
}
```

復元時（`normalizeState`）の動作：

- `kind` が違う、または `schemaVersion` がアプリより新しい場合はエラー。
- 欠けている項目は初期値で補う。
- `classifications` に無い商品には「未分類」のレコードを補い、商品と分類を必ず1対1にする。

### チーム共有ファイル

チーム共有を使う場合、データ専用の Private リポジトリの `state.json` に、この `AppState` をそのまま（整形なしのJSONで）保存します。
接続設定（リポジトリ名・トークン）は `AppState` に含まれず、各ブラウザの localStorage（`aca-sync-config`）にだけあります。

## 2. Category（AmazonカテゴリーCSVの1行）

| 項目 | 型 | 内容 |
|---|---|---|
| `id` | number | CSVの `No1`。無い・重複する場合は自動採番。**参照キーには使わない** |
| `path` | string[] | 第一〜第四階層。空欄を除いた配列（長さ1〜4）。元CSVの表記のまま |
| `url` | string | Amazon売れ筋ランキングURL |
| `quality` | string | クオリティ。元CSVの詳細ラベルのまま（例：`A-自己発系の商品`） |

- カテゴリーの同一性は **`path`** で判断します。同じ `path` の行が複数あっても、集計上は1カテゴリー（ユニークカテゴリー）です。
- 大分類（A/B/C/D/未）は保存せず、`quality` の先頭1文字から導出します（`gradeOf`）。A〜D以外（`選択前■` など）は「未」。
- 同じ `path` の行でクオリティが割れている場合、一覧では最も良い評価を代表として表示します。

## 3. Product（自社商品）

| 項目 | 型 | 内容 |
|---|---|---|
| `id` | string | 商品管理番号（商品URL）。主キー |
| `code` | string | 商品番号 |
| `name` | string | 商品名 |
| `imagePath` | string | 商品画像パス1（URLまたは `/xxx/yyy.jpg` 形式） |
| `skuCount` | number | 同じ商品管理番号を持つSKU行の数（参考値。集計には使わない） |
| `genreId` | string | 楽天のジャンルID（CSVの `ジャンルID` 列）。無ければ空 |

## 4. Classification（商品の分類）

| 項目 | 型 | 内容 |
|---|---|---|
| `productId` | string | `Product.id` |
| `categoryPath` | string[] \| null | 主カテゴリーの階層パス。未分類は `null` |
| `secondaryPaths` | string[][] | 副カテゴリー候補。集計には含めない |
| `source` | `"ai"` \| `"rule"` \| `"genre"` \| `"manual"` \| `"none"` | AI推定／商品名ルール推定／楽天ジャンル対応表／ユーザー／未分類 |
| `confirmed` | boolean | ユーザーが確定した分類。自動処理で上書きしない |
| `needsReview` | boolean | 判断が難しく人の確認が必要 |
| `reason` | string | 分類した理由 |
| `fingerprint` | string | 分類時点の商品番号＋商品名の指紋。内容変更の検出に使う |
| `updatedAt` | string | ISO 8601 |

表示上の分類状態は次の順で決まります（`statusOf`）。

1. `categoryPath` が `null` → **未分類**
2. `confirmed` が `true` → **確定**
3. `needsReview` が `true` → **要確認**
4. それ以外 → **推定**（`source` が `rule` なら「ルール推定」、それ以外は「AI推定」）

## 4.5 GenreMapping（楽天ジャンル → Amazonカテゴリー）

| 項目 | 型 | 内容 |
|---|---|---|
| `genreId` | string | 楽天のジャンルID。主キー |
| `genrePath` | string[] | 楽天のジャンル階層（上位 → このジャンル） |
| `categoryPath` | string[] \| null | 対応するAmazonカテゴリーの階層パス。未設定は `null` |
| `secondaryPaths` | string[][] | 副候補 |
| `needsReview` | boolean | 人の確認が必要 |
| `reason` | string | 対応させた理由 |
| `source` | `"ai"` \| `"manual"` | AIが作成／ユーザーが修正（取り込みで上書きしない） |
| `updatedAt` | string | ISO 8601 |

商品への適用（`applyGenreClassification`）：商品の `genreId` に対応する行があり、`categoryPath` がカテゴリー一覧にあれば、
その商品の分類を `source: "genre"` として設定します。`confirmed` の商品は変えません。
対応する行が無い商品は、いまの分類を残して要確認にします。

対応表ファイル（「ジャンル対応表」画面で出力・取り込み）：

```jsonc
{
  "kind": "genre-map",
  "schemaVersion": 1,
  "mappings": [
    {
      "genreId": "900001",
      "genrePath": ["腕時計", "腕時計用アクセサリー", "腕時計用ベルト・バンド"],
      "categoryPath": ["ファッション", "時計バンド"],
      "secondaryPaths": [],
      "needsReview": false,
      "reason": "名称・用途が一致。"
    }
  ]
}
```

## 5. ResearchEntry（カテゴリー単位のリサーチ記録）

| 項目 | 型 | 内容 |
|---|---|---|
| `path` | string[] | 対象カテゴリーの階層パス |
| `status` | `"未着手"` \| `"調査中"` \| `"候補あり"` \| `"見送り"` \| `"完了"` | リサーチステータス |
| `memo` | string | メモ |
| `updatedAt` | string | ISO 8601 |

記録が無いカテゴリーは「未着手・メモなし」とみなします（初期値に戻すと記録を削除します）。

## 6. Candidate（新商品候補）

| 項目 | 型 | 内容 |
|---|---|---|
| `id` | string | 自動採番 |
| `categoryPath` | string[] | 対象カテゴリー |
| `title` | string | 候補名 |
| `url` | string | 参考URL |
| `asin` | string | Amazon ASIN（任意） |
| `price` / `cost` | number \| null | 想定販売価格／想定仕入れ値（円） |
| `score` | number \| null | 評価点 0〜100（任意。将来の自動評価用） |
| `status` | `"候補"` \| `"評価中"` \| `"採用"` \| `"見送り"` | 状態 |
| `memo` | string | メモ |
| `createdBy` | string | `"manual"` またはエージェント名 |
| `createdAt` / `updatedAt` | string | ISO 8601 |

## 7. 集計の定義

| 指標 | 定義 |
|---|---|
| 自社商品数 | `products` の件数（商品管理番号単位） |
| Amazonカテゴリー登録件数 | `categories` の件数（CSVの行数） |
| ユニークカテゴリー数 | `categories` の `path` の種類数 |
| 進出済みカテゴリー数 | ユニークカテゴリーのうち、そのパスまたは配下に主カテゴリーとして分類された商品が1件以上あるもの |
| 未進出カテゴリー数 | ユニークカテゴリー数 − 進出済みカテゴリー数 |
| 分類確認が必要な商品数 | 分類状態が「要確認」または「未分類」の商品数 |
| カテゴリーの自社商品数 | そのパスに直接分類された商品数＋配下の合計。1商品は主カテゴリー1つにだけ数える |
| 構成比 | カテゴリーの自社商品数 ÷ 分類済み商品数 |

## 8. AIとの受け渡し形式

### 8.1 分類依頼（アプリ → AI）

「データ更新」→「AI分類依頼JSONを出力」。要確認・未分類の商品だけが入ります。

```jsonc
{
  "kind": "classification-request",
  "schemaVersion": 1,
  "createdAt": "...",
  "instructions": "各商品について categories の中から最も適切な path を1つ選び…",
  "products": [
    {
      "productId": "sample-002",
      "code": "fas-01",
      "name": "…",
      "currentCategoryPath": ["ファッション", "メンズ", "服＆ファッション小物"],  // 現在の分類（無ければ null）
      "ruleSuggestions": [["…"], ["…"]]   // アプリ内ルールが出した候補（参考）
    }
  ],
  "categories": [{ "id": 1, "path": ["ファッション", "時計バンド"], "quality": "A-自己発系の商品" }]
}
```

### 8.2 分類結果（AI → アプリ）

「データ更新」→「AI分類結果JSONを取り込む」。`results` を持つオブジェクト、または結果の配列そのものを受け付けます。

```jsonc
{
  "kind": "classification-result",
  "results": [
    {
      "productId": "sample-002",                     // 必須
      "categoryPath": ["ファッション", "時計バンド"],     // categoryPath か categoryId のどちらか必須
      "categoryId": 1,
      "secondaryPaths": [["ウェアラブルデバイス", "…"]], // 任意
      "reason": "商品名と用途が一致。",                  // 任意
      "needsReview": false                           // 任意（省略時 false）
    }
  ]
}
```

取り込み時の動作：

- `source: "ai"`・`confirmed: false` として登録します。
- ユーザーが確定済みの商品は上書きしません（件数を見送りとして報告）。
- 商品が存在しない、カテゴリーが一覧に無い行はエラーとして報告し、ほかの行は取り込みます。

## 9. エクスポート形式

### 分類済みデータ（CSV / JSON）

1商品1行。CSVはBOM付きUTF-8・CRLF（Excelでそのまま開けます）。

`商品管理番号, 商品番号, 商品名, 第一階層, 第二階層, 第三階層, 第四階層, クオリティ, 評価, Amazon URL, 分類状態, 分類元, 分類理由, 副カテゴリー候補, 更新日時`

JSON版は `{ "kind": "classified-products", "schemaVersion": 1, "exportedAt": "...", "records": [...] }` で、
各レコードは `productId, code, name, level1〜level4, quality, grade, amazonUrl, status, source, confirmed, needsReview, reason, secondaryPaths, updatedAt` を持ちます。

### カテゴリー分析（CSV）

`第一階層, 第二階層, 第三階層, 第四階層, 自社商品数, 進出状況, 評価, クオリティ, Amazon売れ筋ランキングURL, リサーチステータス, メモ, CSV No`

## 10. 入力CSVの仕様

| | AmazonカテゴリーCSV | 楽天商品CSV（dl-normal-item） |
|---|---|---|
| 必須列 | `第一階層`、`URL` | `商品管理番号（商品URL）`、`商品名` |
| 使う列 | `No1`、`第二階層`〜`第四階層`、`クオリティ` | `商品番号`、`商品画像パス1`、`SKU管理番号`、`システム連携用SKU番号` |
| 文字コード | UTF-8（BOMあり/なし）、Shift-JIS、CP932 を自動判定 | 同左 |
| 行の扱い | 階層がすべて空の行は読み飛ばす | 同じ商品管理番号の行は1商品に集約。商品名・商品番号・画像パスは最初に値がある行から取る |

見出し名は前後の空白と全角/半角の違いを無視して照合します。

## 11. 将来のAIリサーチ自動化との対応

| 自動化のステップ | 使うデータ・関数 |
|---|---|
| 1. 未進出カテゴリーを抽出 | `buildCategoryRows()` の `covered === false` |
| 2. クオリティから優先順位を決定 | `researchQueue(rows, grades)` |
| 3. Amazonランキングの商品情報を取得 | 未実装。`Category.url` が取得先 |
| 4. 自社の既存商品と比較 | `AppState.products` / `classifications` |
| 5. 新商品候補を抽出 | 未実装 |
| 6. 仕入れ基準・販売価格・利益率などから評価 | `Candidate.price` / `cost` / `score`、`marginRate()` |
| 7. 商品候補をデータベースに保存 | `addCandidate()` → `AppState.candidates` |
| 8. 定期的にAIエージェントが巡回 | 未実装。`ResearchEntry.status` で進捗を管理 |
