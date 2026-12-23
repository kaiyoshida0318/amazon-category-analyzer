/**
 * アプリ全体で共有するデータ型。
 * ここで定義した AppState がそのまま JSON バックアップ／外部連携の形式になる。
 * 詳細は docs/data-spec.md を参照。
 */

export const SCHEMA_VERSION = 1;

/** クオリティの大分類。「未」は「選択前」など A〜D 以外。 */
export type Grade = 'A' | 'B' | 'C' | 'D' | '未';
export const GRADES: Grade[] = ['A', 'B', 'C', 'D', '未'];

/** Amazon カテゴリー CSV の1行。 */
export interface Category {
  /** CSV の No1 列。無い場合は行番号。 */
  id: number;
  /** 第一〜第四階層（空欄を除いた配列。長さ1〜4）。元 CSV の表記のまま。 */
  path: string[];
  /** Amazon 売れ筋ランキング URL。 */
  url: string;
  /** クオリティ（元 CSV の詳細ラベルのまま）。 */
  quality: string;
}

/** 楽天の自社商品（商品管理番号単位。SKU 行は集約済み）。 */
export interface Product {
  /** 商品管理番号（商品URL）。 */
  id: string;
  /** 商品番号。 */
  code: string;
  name: string;
  /** 商品画像パス1。 */
  imagePath: string;
  /** この商品にぶら下がる SKU 行数（参考値。集計には使わない）。 */
  skuCount: number;
  /** 楽天のジャンルID。CSV に列が無ければ空。 */
  genreId: string;
}

/** 分類を誰が決めたか。 */
export type ClassificationSource = 'ai' | 'rule' | 'genre' | 'manual' | 'none';

/** 表示用の分類状態。 */
export type ClassificationStatus = 'confirmed' | 'estimated' | 'review' | 'unclassified';

export interface Classification {
  productId: string;
  /** 主カテゴリー（1商品につき1つ）。未分類は null。 */
  categoryPath: string[] | null;
  /** 副カテゴリー候補。集計には使わない。 */
  secondaryPaths: string[][];
  /** ai = AI推定 / rule = 商品名からのルール推定 / genre = 楽天ジャンル対応表 / manual = ユーザー / none = 未分類 */
  source: ClassificationSource;
  /** ユーザーが確定した分類。CSV 更新や再分類で上書きされない。 */
  confirmed: boolean;
  /** 判断が難しく人の確認が必要。 */
  needsReview: boolean;
  /** 分類した理由。 */
  reason: string;
  /** 分類時点の商品内容（商品番号+商品名）の指紋。変更検出に使う。 */
  fingerprint: string;
  updatedAt: string;
}

/** 楽天ジャンル → Amazonカテゴリーの対応（1ジャンル1行）。 */
export interface GenreMapping {
  /** 楽天のジャンルID。 */
  genreId: string;
  /** 楽天のジャンル階層（上位 → このジャンル）。 */
  genrePath: string[];
  /** 対応するAmazonカテゴリー。未設定は null。 */
  categoryPath: string[] | null;
  secondaryPaths: string[][];
  /** ぴったりの階層が無いなど、人の確認が必要。 */
  needsReview: boolean;
  reason: string;
  /** ai = AIが作成 / manual = ユーザーが修正（取り込みで上書きしない） */
  source: 'ai' | 'manual';
  updatedAt: string;
}

export type ResearchStatus = '未着手' | '調査中' | '候補あり' | '見送り' | '完了';
export const RESEARCH_STATUSES: ResearchStatus[] = ['未着手', '調査中', '候補あり', '見送り', '完了'];

/** カテゴリー（階層パス）単位のリサーチ記録。 */
export interface ResearchEntry {
  path: string[];
  status: ResearchStatus;
  memo: string;
  updatedAt: string;
}

export type CandidateStatus = '候補' | '評価中' | '採用' | '見送り';
export const CANDIDATE_STATUSES: CandidateStatus[] = ['候補', '評価中', '採用', '見送り'];

/** 新商品候補。将来 AI エージェントが書き込む想定。 */
export interface Candidate {
  id: string;
  categoryPath: string[];
  title: string;
  url: string;
  /** Amazon ASIN など（任意）。 */
  asin: string;
  /** 想定販売価格（円）。 */
  price: number | null;
  /** 想定仕入れ値（円）。 */
  cost: number | null;
  /** 0〜100 の評価点（任意）。 */
  score: number | null;
  status: CandidateStatus;
  memo: string;
  /** 'manual' または エージェント名。 */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 商品の見た目の情報（ADcheck から取り込む）。 */
export interface ProductMedia {
  /** 商品画像の URL。無ければ空。 */
  image: string;
  /** 短い表示名。無ければ空。 */
  label: string;
}

/** 商品ごとの売上（税込・円）。ADcheck の売上データの最終日から数えた期間の合計。 */
export interface ProductSales {
  d30: number;
  d90: number;
  d365: number;
}

export interface Settings {
  /** 楽天の店舗URL名（例: my-shop）。画像と商品ページのリンクに使う。 */
  rakutenShopId: string;
  /** ADcheck の画面 URL（?shop= 付き）。商品画像と売上の取り込み元。 */
  adcheckUrl: string;
}

export interface ImportInfo {
  fileName: string;
  importedAt: string;
  rows: number;
  encoding: string;
}

export interface ImportLogEntry {
  at: string;
  kind: 'amazon' | 'rakuten' | 'restore' | 'ai-result' | 'media' | 'genre';
  fileName: string;
  summary: string;
}

export interface AppState {
  kind: 'amazon-category-analyzer';
  schemaVersion: number;
  categories: Category[];
  products: Product[];
  classifications: Classification[];
  /** CSV から消えた商品の分類。商品が戻ったときに復元する。 */
  archivedClassifications: Classification[];
  research: ResearchEntry[];
  candidates: Candidate[];
  /** 楽天ジャンル → Amazonカテゴリーの対応表。 */
  genreMap: GenreMapping[];
  /** 商品管理番号 → 画像・表示名。 */
  productMedia: Record<string, ProductMedia>;
  /** 商品管理番号 → 売上。ADcheck から取り込む。 */
  productSales: Record<string, ProductSales>;
  /** 売上データの最終日（YYYY-MM-DD）。未取り込みなら null。 */
  salesAsOf: string | null;
  settings: Settings;
  imports: { amazon: ImportInfo | null; rakuten: ImportInfo | null };
  importLog: ImportLogEntry[];
  updatedAt: string;
}
