import { describe, expect, it } from 'vitest';
import { emptyState } from '../src/core/state';
import type { AppState } from '../src/core/types';
import { buildShareCode, createGitHubClient, parseShareCode, SyncError, toBase64Utf8, type GitHubClient } from '../src/sync/github';
import { SyncManager, type KeyValue } from '../src/sync/manager';

const TOKEN = 'github_pat_' + 'x'.repeat(30);

function memoryKv(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

/** GitHub の代わりになる、1ファイルだけ持つ偽のリポジトリ。 */
function fakeRepo(opts: { isPrivate?: boolean; canPush?: boolean } = {}) {
  const repo = { text: null as string | null, sha: null as string | null, version: 0, isPrivate: opts.isPrivate ?? true, canPush: opts.canPush ?? true };
  const client: GitHubClient = {
    repoInfo: async () => ({ isPrivate: repo.isPrivate, canPush: repo.canPush }),
    head: async () => repo.sha,
    read: async () => repo.text!,
    write: async (text, sha) => {
      if (sha !== repo.sha) throw new SyncError('conflict', 'conflict');
      repo.text = text;
      repo.sha = 'sha' + ++repo.version;
      return repo.sha;
    },
  };
  return { repo, client };
}

function member(client: GitHubClient, initial: AppState = emptyState()) {
  const box = { state: initial };
  const kv = memoryKv();
  const sync = new SyncManager({ getState: () => box.state, replaceState: (s) => void (box.state = s), notify: () => undefined }, kv, () => client);
  const edit = (shop: string) => {
    box.state = { ...box.state, settings: { rakutenShopId: shop, adcheckUrl: '' } };
    sync.markDirty();
  };
  return { box, kv, sync, edit };
}

describe('共有コード', () => {
  it('組み立てと分解', () => {
    const code = buildShareCode({ repo: 'someone/data-repo', token: TOKEN });
    expect(parseShareCode(code)).toEqual({ repo: 'someone/data-repo', token: TOKEN });
    expect(parseShareCode(`https://github.com/someone/data-repo:${TOKEN}`)?.repo).toBe('someone/data-repo');
    expect(parseShareCode('someone/data-repo')).toBeNull();
    expect(parseShareCode('not a repo:' + TOKEN)).toBeNull();
  });

  it('日本語を含む JSON を Base64 にできる', () => {
    const text = JSON.stringify({ name: '時計バンド①', memo: 'x'.repeat(100_000) });
    const bytes = Uint8Array.from(atob(toBase64Utf8(text)), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe(text);
  });
});

describe('GitHub クライアント', () => {
  const cfg = { repo: 'someone/data-repo', branch: 'main', path: 'state.json', token: TOKEN };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it('トークンを付けて呼び、ファイルが無ければ null を返す', async () => {
    const calls: { url: string; auth: string }[] = [];
    const client = createGitHubClient(cfg, async (url, init) => {
      calls.push({ url, auth: (init?.headers as Record<string, string>).Authorization });
      return url.includes('/contents/') ? json(404, {}) : json(200, { private: true, permissions: { push: true } });
    });
    expect(await client.head()).toBeNull();
    expect(calls[0].url).toBe('https://api.github.com/repos/someone/data-repo/contents/state.json?ref=main');
    expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('エラーを分かる言葉に直す', async () => {
    const withStatus = (status: number) => createGitHubClient(cfg, async () => json(status, {}));
    await expect(withStatus(401).repoInfo()).rejects.toMatchObject({ code: 'auth' });
    await expect(withStatus(404).repoInfo()).rejects.toMatchObject({ code: 'notfound' });
    await expect(withStatus(409).write('{}', 'old', 'm')).rejects.toMatchObject({ code: 'conflict' });
    const offline = createGitHubClient(cfg, async () => {
      throw new TypeError('failed to fetch');
    });
    await expect(offline.head()).rejects.toMatchObject({ code: 'network' });
  });

  it('保存時は SHA を付けて PUT する', async () => {
    let body: Record<string, string> = {};
    const client = createGitHubClient(cfg, async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return json(200, { content: { sha: 'new' } });
    });
    expect(await client.write('{"a":1}', 'old', 'msg')).toBe('new');
    expect(body).toMatchObject({ sha: 'old', branch: 'main', message: 'msg', content: btoa('{"a":1}') });
  });
});

describe('同期の流れ', () => {
  it('1人目が保存し、2人目が読み込む', async () => {
    const { repo, client } = fakeRepo();
    const a = member(client, { ...emptyState(), settings: { rakutenShopId: 'shop-a', adcheckUrl: '' } });
    await a.sync.connect({ repo: 'someone/data-repo', token: TOKEN });
    expect(await a.sync.pull()).toBe('empty');
    expect(await a.sync.push()).toBe('saved');
    expect(a.sync.meta.dirty).toBe(false);

    const b = member(client);
    await b.sync.connect({ repo: 'someone/data-repo', token: TOKEN });
    expect(await b.sync.pull({ force: true })).toBe('updated');
    expect(b.box.state.settings.rakutenShopId).toBe('shop-a');
    expect(await b.sync.pull()).toBe('same');
    // 共有ファイルにも、ブラウザ外に出る状態にもトークンは入らない
    expect(repo.text).not.toContain(TOKEN);
  });

  it('未保存の変更があるときは勝手に上書きしない', async () => {
    const { client } = fakeRepo();
    const a = member(client);
    const b = member(client);
    await a.sync.connect({ repo: 'someone/data-repo', token: TOKEN });
    await a.sync.push();
    await b.sync.connect({ repo: 'someone/data-repo', token: TOKEN });
    await b.sync.pull({ force: true });

    a.edit('from-a');
    await a.sync.push();
    b.edit('from-b');
    // 読み込み：b の変更を守る
    expect(await b.sync.pull()).toBe('conflict');
    expect(b.box.state.settings.rakutenShopId).toBe('from-b');
    expect(b.sync.remoteAhead).toBe(true);
    // 保存：a の変更を守る
    expect(await b.sync.push()).toBe('conflict');
    // 確認のうえで上書き
    expect(await b.sync.push({ force: true })).toBe('saved');
    expect(await a.sync.pull()).toBe('updated');
    expect(a.box.state.settings.rakutenShopId).toBe('from-b');
  });

  it('公開リポジトリには接続も保存もできない', async () => {
    const pub = fakeRepo({ isPrivate: false });
    const a = member(pub.client);
    await expect(a.sync.connect({ repo: 'someone/public-repo', token: TOKEN })).rejects.toMatchObject({ code: 'public' });
    expect(a.sync.ready).toBe(false);

    // 接続後に公開へ変えられた場合も保存を止める
    const priv = fakeRepo();
    const b = member(priv.client);
    await b.sync.connect({ repo: 'someone/data-repo', token: TOKEN });
    priv.repo.isPrivate = false;
    await expect(b.sync.push()).rejects.toMatchObject({ code: 'public' });
    expect(priv.repo.text).toBeNull();
  });

  it('設定はブラウザに残り、解除すると消える', async () => {
    const { client } = fakeRepo();
    const a = member(client);
    await a.sync.connect({ repo: 'someone/data-repo', token: TOKEN });
    const again = new SyncManager({ getState: () => a.box.state, replaceState: () => undefined, notify: () => undefined }, a.kv, () => client);
    expect(again.config?.repo).toBe('someone/data-repo');
    again.disconnect();
    expect(a.kv.data.size).toBe(0);
  });

  it('書き込み権限のないトークンは接続時に断る', async () => {
    const { client } = fakeRepo({ canPush: false });
    await expect(member(client).sync.connect({ repo: 'someone/data-repo', token: TOKEN })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('手元への保存に失敗したら「読み込み済み」と記録しない', async () => {
    const { client } = fakeRepo();
    const a = member(client, { ...emptyState(), settings: { rakutenShopId: 'shop-a', adcheckUrl: '' } });
    await a.sync.connect({ repo: 'team/data', token: TOKEN });
    await a.sync.push();
    const kv = memoryKv();
    let fail = true;
    let got: AppState | null = null;
    const b = new SyncManager(
      { getState: () => emptyState(), replaceState: async (s) => { if (fail) throw new Error('保存できません'); got = s; }, notify: () => undefined },
      kv,
      () => client,
    );
    await b.connect({ repo: 'team/data', token: TOKEN });
    await expect(b.pull({ force: true })).rejects.toThrow('保存できません');
    expect(b.meta.lastSha).toBeNull();
    // もう一度読み込めば入る（「もう最新」とは判定されない）
    fail = false;
    expect(await b.pull({ force: true })).toBe('updated');
    expect(got!.settings.rakutenShopId).toBe('shop-a');
    expect(b.meta.lastSha).not.toBeNull();
  });
});
