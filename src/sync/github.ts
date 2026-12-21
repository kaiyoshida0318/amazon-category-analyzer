/**
 * GitHub のリポジトリを共有データの置き場として使うためのクライアント。
 * データ用のリポジトリ（Private）に state.json を1つ置き、Contents API で読み書きする。
 * DOM には依存しない（fetch を差し替えてテストできる）。
 */

export interface SyncConfig {
  /** "ユーザー名/リポジトリ名" */
  repo: string;
  branch: string;
  path: string;
  token: string;
}

export const DEFAULT_BRANCH = 'main';
export const DEFAULT_PATH = 'state.json';

export type SyncErrorCode = 'auth' | 'notfound' | 'conflict' | 'public' | 'forbidden' | 'network' | 'other';

export class SyncError extends Error {
  constructor(
    readonly code: SyncErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;
export const isValidRepo = (repo: string): boolean => REPO_RE.test(repo.trim());

/**
 * 共有コード「ユーザー名/リポジトリ名:トークン」を分解する。
 * メンバーにはこの1行を渡せば接続できる。
 */
export function parseShareCode(input: string): { repo: string; token: string } | null {
  const s = input.trim().replace(/^https?:\/\/github\.com\//i, '');
  const i = s.indexOf(':');
  if (i <= 0) return null;
  const repo = s.slice(0, i).trim();
  const token = s.slice(i + 1).trim();
  return isValidRepo(repo) && token.length >= 20 && !/\s/.test(token) ? { repo, token } : null;
}

export const buildShareCode = (cfg: Pick<SyncConfig, 'repo' | 'token'>): string => `${cfg.repo}:${cfg.token}`;

export function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface RepoInfo {
  isPrivate: boolean;
  canPush: boolean;
}

export interface GitHubClient {
  repoInfo(): Promise<RepoInfo>;
  /** 共有ファイルの現在の SHA。まだ無ければ null。 */
  head(): Promise<string | null>;
  /** SHA を指定して中身を取得する（1MB を超えても読める）。 */
  read(sha: string): Promise<string>;
  /** 保存して新しい SHA を返す。sha は直前に読んだ版（新規作成なら null）。他の人が先に保存していれば conflict。 */
  write(text: string, sha: string | null, message: string): Promise<string>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createGitHubClient(cfg: SyncConfig, fetchImpl: FetchLike = (u, i) => fetch(u, i)): GitHubClient {
  const api = `https://api.github.com/repos/${cfg.repo}`;
  const file = `${api}/contents/${cfg.path.split('/').map(encodeURIComponent).join('/')}`;

  async function call(url: string, init: RequestInit = {}, accept = 'application/vnd.github+json'): Promise<Response> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        ...init,
        cache: 'no-store',
        headers: { Accept: accept, Authorization: `Bearer ${cfg.token}`, 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers ?? {}) },
      });
    } catch {
      throw new SyncError('network', 'GitHubに接続できませんでした。ネットワークを確認してください。');
    }
    if (res.status === 401) throw new SyncError('auth', 'トークンが無効です。期限切れか、取り消されています。新しいトークンを登録してください。');
    if (res.status === 403) throw new SyncError('forbidden', 'このトークンには権限がありません。Contents を「Read and write」にしたトークンか確認してください。');
    return res;
  }

  async function repoInfo(): Promise<RepoInfo> {
    const res = await call(api);
    if (res.status === 404) throw new SyncError('notfound', 'リポジトリが見つかりません。名前が正しいか、トークンがこのリポジトリを対象にしているか確認してください。');
    if (!res.ok) throw new SyncError('other', `GitHubからエラーが返りました（${res.status}）。`);
    const j = (await res.json()) as { private?: boolean; permissions?: { push?: boolean } };
    return { isPrivate: j.private === true, canPush: j.permissions?.push === true };
  }

  async function head(): Promise<string | null> {
    const res = await call(`${file}?ref=${encodeURIComponent(cfg.branch)}`);
    if (res.status === 404) {
      await repoInfo(); // リポジトリ自体が無い場合はここでエラーになる
      return null;
    }
    if (!res.ok) throw new SyncError('other', `GitHubからエラーが返りました（${res.status}）。`);
    const j = (await res.json()) as { sha?: string };
    if (!j.sha) throw new SyncError('other', '共有ファイルの場所にフォルダがあります。保存先のパスを確認してください。');
    return j.sha;
  }

  async function read(sha: string): Promise<string> {
    const res = await call(`${api}/git/blobs/${sha}`, {}, 'application/vnd.github.raw+json');
    if (!res.ok) throw new SyncError('other', `共有データを読み込めませんでした（${res.status}）。`);
    return res.text();
  }

  async function write(text: string, sha: string | null, message: string): Promise<string> {
    const res = await call(file, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content: toBase64Utf8(text), branch: cfg.branch, ...(sha ? { sha } : {}) }),
    });
    if (res.status === 409 || res.status === 422) throw new SyncError('conflict', 'ほかの人が先に共有データを更新しています。');
    if (res.status === 404) throw new SyncError('notfound', 'リポジトリまたはブランチが見つかりません。');
    if (!res.ok) throw new SyncError('other', `保存できませんでした（${res.status}）。`);
    const j = (await res.json()) as { content?: { sha?: string } };
    if (!j.content?.sha) throw new SyncError('other', '保存結果を確認できませんでした。');
    return j.content.sha;
  }

  return { repoInfo, head, read, write };
}
