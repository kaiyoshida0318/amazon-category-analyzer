/** 画面まわりの小さな共通部品（エスケープ、ダウンロード、通知、モーダル、ツールチップ）。 */
import { gradeOf } from '../core/categories';
import type { Grade } from '../core/types';

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const h = (v: unknown): string => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
export const fmt = (n: number): string => n.toLocaleString('ja-JP');
export const pct = (part: number, whole: number): string => (whole > 0 ? ((part / whole) * 100).toFixed(1) + '%' : '—');

export function fmtDate(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const stamp = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

/** http(s) の URL だけをリンクにする。 */
export function link(url: string, label: string): string {
  return /^https?:\/\//i.test(url) ? `<a href="${h(url)}" target="_blank" rel="noopener noreferrer">${h(label)} ↗</a>` : '<span class="dim">—</span>';
}

export function gradeBadge(grade: Grade): string {
  const cls = grade === '未' ? 'gN' : 'g' + grade;
  return `<span class="grade ${cls}" title="${grade === '未' ? '選択前（未評価）' : grade + '評価'}">${grade === '未' ? '–' : grade}</span>`;
}

export function qualityCell(quality: string): string {
  if (!quality) return '<span class="dim">—</span>';
  return `<span class="quality">${gradeBadge(gradeOf(quality))}<small>${h(quality)}</small></span>`;
}

export function download(fileName: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function readFileBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
export function toast(message: string, kind: 'ok' | 'err' = 'ok'): void {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'err' ? ' err' : '');
  el.setAttribute('role', 'status');
  el.textContent = message;
  document.body.appendChild(el);
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), kind === 'err' ? 7000 : 3200);
}

export interface ModalHandle {
  el: HTMLElement;
  close(): void;
}

/** モーダルを開く。Esc と背景クリックで閉じる。 */
export function openModal(html: string, opts: { narrow?: boolean } = {}): ModalHandle {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `<div class="modal${opts.narrow ? ' narrow' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  const previous = document.activeElement as HTMLElement | null;
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    previous?.focus?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  (overlay.querySelector('[autofocus]') as HTMLElement | null)?.focus();
  return { el: overlay.firstElementChild as HTMLElement, close };
}

/** 確認ダイアログ（ブラウザ標準の confirm は使わない）。 */
export function confirmDialog(title: string, message: string, okLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const m = openModal(
      `<header><h2>${h(title)}</h2></header>
       <div class="body"><div>${h(message)}</div></div>
       <footer><button class="btn" data-close>キャンセル</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok autofocus>${h(okLabel)}</button></footer>`,
      { narrow: true },
    );
    m.el.querySelector('[data-ok]')!.addEventListener('click', () => {
      answered = true;
      m.close();
      resolve(true);
    });
    const obs = new MutationObserver(() => {
      if (!document.body.contains(m.el)) {
        obs.disconnect();
        if (!answered) resolve(false);
      }
    });
    obs.observe(document.body, { childList: true });
  });
}

/** data-tip 属性（HTML 可）を持つ要素にホバーでツールチップを出す。 */
export function installTooltips(): void {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  document.body.appendChild(tip);
  let current: HTMLElement | null = null;
  const place = (x: number, y: number) => {
    const r = tip.getBoundingClientRect();
    let left = x + 14;
    let top = y + 16;
    if (left + r.width > innerWidth - 8) left = x - r.width - 10;
    if (top + r.height > innerHeight - 8) top = y - r.height - 10;
    tip.style.left = Math.max(4, left) + 'px';
    tip.style.top = Math.max(4, top) + 'px';
  };
  document.addEventListener('mousemove', (e) => {
    const el = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null;
    if (!el) {
      if (current) {
        current = null;
        tip.hidden = true;
      }
      return;
    }
    if (el !== current) {
      current = el;
      tip.innerHTML = el.dataset.tip ?? '';
      tip.hidden = false;
    }
    place(e.clientX, e.clientY);
  });
  document.addEventListener('scroll', () => ((tip.hidden = true), (current = null)), true);
}

/** ツールチップ用の HTML を属性値として安全に埋め込む。 */
export const tipAttr = (title: string, lines: string[]): string =>
  `data-tip="${h(`<b>${h(title)}</b>` + lines.map((l) => `<span>${h(l)}</span>`).join('<br>'))}"`;

export function pager(total: number, page: number, size: number): string {
  const max = Math.max(1, Math.ceil(total / size));
  const from = total ? (page - 1) * size + 1 : 0;
  return `<div class="pager"><span class="num">${fmt(total)}件中 ${fmt(from)}〜${fmt(Math.min(total, page * size))}件</span>
    <span class="row"><button class="btn small" data-page="-1" ${page <= 1 ? 'disabled' : ''}>前へ</button>
    <span class="num">${page} / ${max}</span>
    <button class="btn small" data-page="1" ${page >= max ? 'disabled' : ''}>次へ</button></span></div>`;
}

/** 検索語（空白区切り）をすべて含むか。全角半角・大文字小文字は無視。 */
export function makeMatcher(query: string): (text: string) => boolean {
  const terms = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return () => true;
  return (text) => {
    const t = text.normalize('NFKC').toLowerCase();
    return terms.every((q) => t.includes(q));
  };
}
