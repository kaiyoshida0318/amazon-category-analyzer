/**
 * 商品候補管理モジュール。
 * リサーチで見つけた新商品候補を保存する。今は手入力のみだが、
 * 将来は AI エージェントが同じ関数・同じ JSON 形式で書き込む想定。
 */
import type { Candidate, CandidateStatus } from './types';

export type CandidateInput = Partial<Omit<Candidate, 'id' | 'createdAt' | 'updatedAt'>> & { title: string; categoryPath: string[] };

let seq = 0;
const newId = () => `cand-${Date.now().toString(36)}-${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function addCandidate(list: Candidate[], input: CandidateInput): Candidate[] {
  const t = new Date().toISOString();
  const c: Candidate = {
    id: newId(),
    categoryPath: input.categoryPath,
    title: input.title.trim(),
    url: input.url?.trim() ?? '',
    asin: input.asin?.trim() ?? '',
    price: input.price ?? null,
    cost: input.cost ?? null,
    score: input.score ?? null,
    status: input.status ?? '候補',
    memo: input.memo ?? '',
    createdBy: input.createdBy ?? 'manual',
    createdAt: t,
    updatedAt: t,
  };
  return [...list, c];
}

export function updateCandidate(list: Candidate[], id: string, patch: Partial<Omit<Candidate, 'id' | 'createdAt'>>): Candidate[] {
  return list.map((c) => (c.id === id ? { ...c, ...patch, updatedAt: new Date().toISOString() } : c));
}

export const removeCandidate = (list: Candidate[], id: string): Candidate[] => list.filter((c) => c.id !== id);

export const setCandidateStatus = (list: Candidate[], id: string, status: CandidateStatus): Candidate[] =>
  updateCandidate(list, id, { status });

/** 粗利率（%）。販売価格と仕入れ値がそろっているときだけ計算する。 */
export function marginRate(c: Pick<Candidate, 'price' | 'cost'>): number | null {
  if (c.price == null || c.cost == null || c.price <= 0) return null;
  return ((c.price - c.cost) / c.price) * 100;
}
