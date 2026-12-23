/**
 * チーム共有（GitHub 同期）の進行役。
 * - 接続設定（リポジトリ・トークン）はこのブラウザの localStorage にだけ置く。
 *   AppState には入れないので、バックアップや共有ファイルにトークンが混ざることはない。
 * - 保存は手動（「共有に保存」）。他の人が先に保存していたら上書きせずに知らせる。
 * - 自社データを誤って公開しないよう、Public リポジトリへの保存は拒否する。
 */
import { normalizeState } from '../core/state';
import type { AppState } from '../core/types';
import { createGitHubClient, DEFAULT_BRANCH, DEFAULT_PATH, isValidRepo, SyncError, type GitHubClient, type SyncConfig } from './github';

export interface SyncMeta {
  /** 最後に読み書きした共有ファイルの SHA。 */
  lastSha: string | null;
  lastSyncedAt: string | null;
  /** 最後の同期のあと、このブラウザで変更があるか。 */
  dirty: boolean;
}

export interface SyncHost {
  getState(): AppState;
  /** 共有から読み込んだ状態を反映する（変更前を「元に戻す」用に退避する）。 */
  /** 手元への保存が終わってから解決する（保存に失敗したら reject）。 */
  replaceState(next: AppState): void | Promise<void>;
  notify(): void;
}

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY_CONFIG = 'aca-sync-config';
const KEY_META = 'aca-sync-meta';
const EMPTY_META: SyncMeta = { lastSha: null, lastSyncedAt: null, dirty: false };

export type PullResult = 'updated' | 'same' | 'empty' | 'conflict';
export type PushResult = 'saved' | 'conflict';

export class SyncManager {
  config: SyncConfig | null = null;
  meta: SyncMeta = { ...EMPTY_META };
  busy = false;
  /** 直近の失敗（画面に出す）。成功すると消える。 */
  error: string | null = null;
  /** 共有側が更新されているが、このブラウザに未保存の変更があるため読み込んでいない。 */
  remoteAhead = false;

  constructor(
    private host: SyncHost,
    private kv: KeyValue | null,
    private makeClient: (cfg: SyncConfig) => GitHubClient = (cfg) => createGitHubClient(cfg),
  ) {
    try {
      const c = JSON.parse(kv?.getItem(KEY_CONFIG) ?? 'null') as Partial<SyncConfig> | null;
      if (c?.repo && c.token && isValidRepo(c.repo)) {
        this.config = { repo: c.repo, token: c.token, branch: c.branch || DEFAULT_BRANCH, path: c.path || DEFAULT_PATH };
      }
      const m = JSON.parse(kv?.getItem(KEY_META) ?? 'null') as Partial<SyncMeta> | null;
      if (m) this.meta = { ...EMPTY_META, ...m };
    } catch {
      /* 壊れた設定は無視して未接続として扱う */
    }
  }

  get ready(): boolean {
    return this.config !== null;
  }

  /** 接続先を確認してから設定を保存する。Public リポジトリは受け付けない。 */
  async connect(input: { repo: string; token: string }): Promise<void> {
    const cfg: SyncConfig = { repo: input.repo.trim(), token: input.token.trim(), branch: DEFAULT_BRANCH, path: DEFAULT_PATH };
    if (!isValidRepo(cfg.repo)) throw new SyncError('other', 'リポジトリは「ユーザー名/リポジトリ名」の形式で入力してください。');
    if (!cfg.token) throw new SyncError('other', 'トークンを入力してください。');
    await this.run(async () => {
      const info = await this.makeClient(cfg).repoInfo();
      this.assertPrivate(info.isPrivate);
      if (!info.canPush) throw new SyncError('forbidden', 'このトークンでは書き込めません。Contents を「Read and write」にしてください。');
      const changed = this.config?.repo !== cfg.repo;
      this.config = cfg;
      if (changed) this.meta = { ...EMPTY_META, dirty: true };
      this.remoteAhead = false;
      this.persist();
    });
  }

  disconnect(): void {
    this.config = null;
    this.meta = { ...EMPTY_META };
    this.error = null;
    this.remoteAhead = false;
    try {
      this.kv?.removeItem(KEY_CONFIG);
      this.kv?.removeItem(KEY_META);
    } catch {
      /* noop */
    }
    this.host.notify();
  }

  /** このブラウザでデータが変わったときに呼ぶ。 */
  markDirty(): void {
    if (!this.ready || this.meta.dirty) return;
    this.meta.dirty = true;
    this.persist();
  }

  /**
   * 共有の最新を読み込む。
   * 未保存の変更があるときは上書きせず 'conflict' を返す（force で破棄して読み込む）。
   */
  async pull(opts: { force?: boolean } = {}): Promise<PullResult> {
    return this.run(async () => {
      const client = this.client();
      const sha = await client.head();
      if (sha === null) return 'empty';
      if (sha === this.meta.lastSha && !opts.force) {
        this.remoteAhead = false;
        return 'same';
      }
      if (this.meta.dirty && !opts.force) {
        this.remoteAhead = true;
        return 'conflict';
      }
      const next = normalizeState(JSON.parse(await client.read(sha)));
      // 手元への保存が終わってから「読み込み済み」と記録する。
      // 先に記録すると、保存に失敗したときに「最新なのに中身が古い」状態になり、読み直せなくなる。
      await this.host.replaceState(next);
      this.meta = { lastSha: sha, lastSyncedAt: new Date().toISOString(), dirty: false };
      this.remoteAhead = false;
      this.persist();
      return 'updated';
    });
  }

  /**
   * 共有に保存する。他の人が先に保存していたら 'conflict'（force で上書き）。
   */
  async push(opts: { force?: boolean; author?: string } = {}): Promise<PushResult> {
    return this.run(async () => {
      const client = this.client();
      this.assertPrivate((await client.repoInfo()).isPrivate);
      const state = this.host.getState();
      const message = `データ更新：商品${state.products.length}件・カテゴリー${state.categories.length}行${opts.author ? `（${opts.author}）` : ''}`;
      const base = opts.force ? await client.head() : this.meta.lastSha;
      try {
        const sha = await client.write(JSON.stringify(state), base, message);
        this.meta = { lastSha: sha, lastSyncedAt: new Date().toISOString(), dirty: false };
        this.remoteAhead = false;
        this.persist();
        return 'saved';
      } catch (e) {
        if (e instanceof SyncError && e.code === 'conflict' && !opts.force) {
          this.remoteAhead = true;
          return 'conflict';
        }
        throw e;
      }
    });
  }

  private assertPrivate(isPrivate: boolean): void {
    if (!isPrivate) {
      throw new SyncError('public', 'このリポジトリは公開（Public）です。自社データを守るため、非公開（Private）のリポジトリにだけ保存できます。');
    }
  }

  private client(): GitHubClient {
    if (!this.config) throw new SyncError('other', 'GitHubに接続していません。');
    return this.makeClient(this.config);
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new SyncError('other', '同期の処理中です。少し待ってからもう一度お試しください。');
    this.busy = true;
    this.host.notify();
    try {
      const result = await fn();
      this.error = null;
      return result;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      this.busy = false;
      this.host.notify();
    }
  }

  /** 別のタブが同期の記録を書き換えたときに、このタブの記録も合わせる。 */
  reloadMeta(): void {
    try {
      const m = JSON.parse(this.kv?.getItem(KEY_META) ?? 'null') as Partial<SyncMeta> | null;
      this.meta = m ? { ...EMPTY_META, ...m } : { ...EMPTY_META };
      this.remoteAhead = false;
    } catch {
      /* 読めなければそのまま */
    }
  }

  private persist(): void {
    try {
      if (this.config) this.kv?.setItem(KEY_CONFIG, JSON.stringify(this.config));
      this.kv?.setItem(KEY_META, JSON.stringify(this.meta));
    } catch {
      /* 保存できなくても同期自体は続けられる */
    }
  }
}
