/**
 * ブラウザ内の保存先。IndexedDB を使い、使えない環境では localStorage、
 * それも駄目ならメモリのみ（その場合は画面に注意を出す）で動く。
 */

export type StorageMode = 'indexeddb' | 'localstorage' | 'memory';

export interface KeyValueStore {
  mode: StorageMode;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const DB_NAME = 'amazon-category-analyzer';
const STORE = 'kv';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function openStorage(): Promise<KeyValueStore> {
  try {
    const db = await openDb();
    await tx(db, 'readonly', (s) => s.get('__probe__'));
    return {
      mode: 'indexeddb',
      get: async (k) => ((await tx(db, 'readonly', (s) => s.get(k))) as string | undefined) ?? null,
      set: async (k, v) => void (await tx(db, 'readwrite', (s) => s.put(v, k))),
      remove: async (k) => void (await tx(db, 'readwrite', (s) => s.delete(k))),
    };
  } catch {
    /* fall through */
  }
  try {
    const probe = '__aca_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    const prefix = DB_NAME + ':';
    return {
      mode: 'localstorage',
      get: async (k) => localStorage.getItem(prefix + k),
      set: async (k, v) => localStorage.setItem(prefix + k, v),
      remove: async (k) => localStorage.removeItem(prefix + k),
    };
  } catch {
    /* fall through */
  }
  const mem = new Map<string, string>();
  return {
    mode: 'memory',
    get: async (k) => mem.get(k) ?? null,
    set: async (k, v) => void mem.set(k, v),
    remove: async (k) => void mem.delete(k),
  };
}
