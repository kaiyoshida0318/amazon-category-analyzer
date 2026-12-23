/**
 * 「商品URL巡回くん」の巡回リストを読み込んで持っておく。
 * 巡回くんが公開しているデータを読むだけで、こちらから書き込むことはない。
 * 共有データ（state.json）には入れず、開くたびに巡回くんから取り直す。
 */
import { extractJunkai, junkaiDataUrl, type JunkaiEntry } from './core/junkai';

export const DEFAULT_JUNKAI_URL = 'https://kaiyoshida0318.github.io/shohin-junkai/';
const LS_URL = 'aca-junkai-url';
const LS_CACHE = 'aca-junkai-cache';
/** 画面に戻ってきたときの取り直しは、この間隔より短くは行わない。 */
const MIN_INTERVAL = 60_000;

export interface JunkaiState {
  url: string;
  entries: JunkaiEntry[];
  /** 最後に読み込めた時刻（ISO）。 */
  fetchedAt: string | null;
  error: string | null;
  busy: boolean;
}

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 保存できなくても動作は続ける */
  }
};

function initial(): JunkaiState {
  const base: JunkaiState = { url: read(LS_URL) ?? DEFAULT_JUNKAI_URL, entries: [], fetchedAt: null, error: null, busy: false };
  try {
    const c = JSON.parse(read(LS_CACHE) ?? 'null') as { url?: string; entries?: JunkaiEntry[]; fetchedAt?: string } | null;
    if (c && c.url === base.url && Array.isArray(c.entries)) return { ...base, entries: c.entries, fetchedAt: c.fetchedAt ?? null };
  } catch {
    /* 壊れたキャッシュは無視 */
  }
  return base;
}

let state = initial();
let lastTry = 0;
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((fn) => fn());

export const junkai = {
  get state(): JunkaiState {
    return state;
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** 連動先の URL を変える（空にすると連動を止める）。 */
  setUrl(url: string): void {
    const next = url.trim();
    write(LS_URL, next === DEFAULT_JUNKAI_URL ? null : next);
    write(LS_CACHE, null);
    state = { url: next, entries: [], fetchedAt: null, error: null, busy: false };
    lastTry = 0;
    emit();
  },
  /** 巡回くんから取り直す。force でなければ、直前に取ったばかりのときは何もしない。 */
  async refresh(force = false): Promise<boolean> {
    if (state.busy || !state.url) return false;
    if (!force && Date.now() - lastTry < MIN_INTERVAL) return false;
    const dataUrl = junkaiDataUrl(state.url);
    if (!dataUrl) {
      state = { ...state, error: 'URLの形式が正しくありません' };
      emit();
      return false;
    }
    lastTry = Date.now();
    const url = state.url;
    state = { ...state, busy: true };
    emit();
    try {
      const res = await fetch(`${dataUrl}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`読み込めませんでした（HTTP ${res.status}）`);
      const entries = extractJunkai(await res.json());
      if (state.url !== url) return false;
      const fetchedAt = new Date().toISOString();
      const changed = JSON.stringify(entries) !== JSON.stringify(state.entries);
      state = { url, entries, fetchedAt, error: null, busy: false };
      write(LS_CACHE, JSON.stringify({ url, entries, fetchedAt }));
      emit();
      return changed;
    } catch (e) {
      if (state.url !== url) return false;
      state = { ...state, busy: false, error: e instanceof TypeError ? '商品URL巡回くんにつながりませんでした' : (e as Error).message };
      emit();
      return false;
    }
  },
};
