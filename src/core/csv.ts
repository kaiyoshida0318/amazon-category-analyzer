/** CSV の読み書きと文字コード判定。DOM に依存しない。 */

export interface Decoded {
  text: string;
  encoding: 'utf-8' | 'shift_jis';
}

/**
 * バイト列を文字列にする。UTF-8（BOM あり/なし）と Shift-JIS / CP932 に対応。
 * UTF-8 として厳密に読めなければ Shift-JIS とみなす
 * （TextDecoder の shift_jis は CP932 の拡張文字も扱える）。
 */
export function decodeBytes(bytes: Uint8Array): Decoded {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'shift_jis' };
  }
}

/** RFC 4180 相当の CSV パーサー。引用符内の改行・カンマ・"" に対応。 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i++;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // 完全な空行は捨てる
  return rows.filter((r) => r.some((c) => c !== ''));
}

/** Excel で開けるよう BOM 付き・CRLF の CSV 文字列にする。 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '\ufeff' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

/** 見出し名から列番号を引く。前後の空白と全角/半角の揺れを吸収する。 */
export function headerIndex(header: string[]): (names: string[], opts?: { prefix?: boolean }) => number {
  const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const cols = header.map(norm);
  return (names, opts) => {
    for (const name of names) {
      const t = norm(name);
      const exact = cols.indexOf(t);
      if (exact >= 0) return exact;
    }
    if (opts?.prefix) {
      for (const name of names) {
        const t = norm(name);
        const i = cols.findIndex((c) => c.startsWith(t));
        if (i >= 0) return i;
      }
    }
    return -1;
  };
}
