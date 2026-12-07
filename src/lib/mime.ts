// 極簡 MIME 解析：只處理本專案會遇到的 eml（multipart、base64、quoted-printable、RFC2047 標頭）
// #46（2026-12-07）：支援非 UTF-8 信件（Big5、GB2312 等）——標頭編碼字（=?big5?B?…?=）、內文依 Content-Type 的 charset、
// 未編碼的 8 位元標頭（先試 UTF-8，不是才用信件宣告的 charset）、附件檔名 RFC 2231（filename*=charset''%XX，含分段 filename*0*=）。
// 原始信件一律用 latin1 讀成字串（一個位元組對一個字元，不會被提早轉壞），要顯示時才依 charset 轉成文字。
import { createHash } from 'node:crypto';

export interface MimePart {
  contentType: string;
  filename?: string;
  data: Buffer;
  /** 內文的 charset（Content-Type 的 charset 參數，小寫；沒寫就沒有） */
  charset?: string;
}

export interface ParsedMail {
  headers: Record<string, string>;
  subject: string;
  fromName: string;
  fromAddr: string;
  to: string;
  date: Date | null;
  dateRaw: string;
  textPlain: string;
  textHtml: string;
  attachments: MimePart[];
  sha256: string;
}

/** 依 charset 把位元組轉成文字；不認得的 charset 或沒寫就用 UTF-8。 */
export function decodeCharset(bytes: Buffer, charset?: string): string {
  const cs = (charset ?? '').trim().toLowerCase().replace(/^"|"$/g, '');
  if (cs && cs !== 'utf-8' && cs !== 'utf8' && cs !== 'us-ascii') {
    try { return new TextDecoder(cs).decode(bytes); } catch { /* 不認得的 charset：照 UTF-8 */ }
  }
  return bytes.toString('utf8');
}

/** 未編碼的標頭值（latin1 字串＝原始位元組）：純 ASCII 原樣；是合法 UTF-8 就用 UTF-8；否則用信件宣告的 charset。 */
function rawHeaderText(s: string, fallback?: string): string {
  if (!/[\x80-\xff]/.test(s)) return s;
  const bytes = Buffer.from(s, 'latin1');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* 不是 UTF-8 */ }
  return decodeCharset(bytes, fallback);
}

function wordBytes(enc: string, text: string): Buffer {
  if (enc.toLowerCase() === 'b') return Buffer.from(text, 'base64');
  const bytes = text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_a, h: string) => String.fromCharCode(parseInt(h, 16)));
  return Buffer.from(bytes, 'latin1');
}

/** RFC 2047 編碼字。相鄰且同 charset 的編碼字先把位元組接起來再轉（一個中文字可能被拆在兩段裡）。 */
export function decodeWords(s: string): string {
  const re = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g;
  let out = '';
  let last = 0;
  let pend: { cs: string; bytes: Buffer[] } | null = null;
  const flush = () => { if (pend) { out += decodeCharset(Buffer.concat(pend.bytes), pend.cs); pend = null; } };
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const between = s.slice(last, m.index);
    const cs = m[1].split('*')[0].toLowerCase(); // RFC 2231 語言標記 =?big5*zh?…
    if (pend && /^\s*$/.test(between) && (pend as { cs: string }).cs === cs) {
      (pend as { bytes: Buffer[] }).bytes.push(wordBytes(m[2], m[3]));
    } else {
      flush();
      // 兩個編碼字之間只有空白時，空白不顯示（RFC 2047）
      if (!(last > 0 && /^\s*$/.test(between))) out += between;
      pend = { cs, bytes: [wordBytes(m[2], m[3])] };
    }
    last = m.index + m[0].length;
  }
  flush();
  return out + s.slice(last);
}

function parseHeaders(block: string, fallback?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).toLowerCase()] = decodeWords(rawHeaderText(line.slice(i + 1).trim(), fallback));
  }
  return out;
}

function decodeBody(headers: Record<string, string>, body: string): Buffer {
  const enc = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  if (enc === 'base64') return Buffer.from(body.replace(/\s/g, ''), 'base64');
  if (enc === 'quoted-printable') {
    const raw = body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
    return Buffer.from(raw, 'latin1');
  }
  return Buffer.from(body, 'latin1'); // 7bit／8bit／binary：原始位元組
}

function splitHeaderBody(raw: string): [string, string] {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return [raw, ''];
  return [raw.slice(0, m.index), raw.slice(m.index + m[0].length)];
}

/** 取 Content-Type 的 charset 參數（只看原始標頭，未解碼前就要用）。 */
function charsetOf(headerBlock: string): string | undefined {
  const ct = /^content-type:(.*(?:\r?\n[ \t].*)*)/im.exec(headerBlock)?.[1] ?? '';
  return /charset\s*=\s*"?([^";\s]+)"?/i.exec(ct)?.[1]?.toLowerCase();
}

/** 附件檔名：RFC 2231（filename*=charset'lang'%XX、分段 filename*0*=…）優先，其次 filename="…"（可含 RFC 2047）、name="…"。 */
export function filenameOf(disp: string, ct: string): string | undefined {
  for (const h of [disp, ct]) {
    const key = h === disp ? 'filename' : 'name';
    // RFC 2231：收集 key*、key*0、key*0*、key*1*…
    const segs: { n: number; enc: boolean; v: string }[] = [];
    const re = new RegExp(`(?:^|;)\\s*${key}\\*(\\d+)?(\\*)?\\s*=\\s*("([^"]*)"|[^;]*)`, 'gi');
    for (let m = re.exec(h); m; m = re.exec(h)) {
      const single = m[1] === undefined; // key*=…（沒有分段號碼）一律是編碼值
      segs.push({ n: single ? 0 : Number(m[1]), enc: single || !!m[2], v: (m[4] ?? m[3]).trim() });
    }
    if (segs.length) {
      segs.sort((a, b) => a.n - b.n);
      let cs = 'utf-8';
      const bytes: Buffer[] = [];
      for (const [i, s] of segs.entries()) {
        let v = s.v;
        if (s.enc && i === 0) {
          const p = /^([^']*)'[^']*'(.*)$/.exec(v);
          if (p) { cs = p[1] || cs; v = p[2]; }
        }
        bytes.push(s.enc ? Buffer.from(v.replace(/%([0-9A-Fa-f]{2})/g, (_a, x: string) => String.fromCharCode(parseInt(x, 16))), 'latin1') : Buffer.from(v, 'latin1'));
      }
      return decodeCharset(Buffer.concat(bytes), cs);
    }
    const plain = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*("([^"]*)"|[^;]*)`, 'i').exec(h);
    if (plain) return decodeWords((plain[2] ?? plain[1]).trim());
  }
  return undefined;
}

function walk(raw: string, inherit?: string): MimePart[] {
  const [hb, body] = splitHeaderBody(raw);
  const charset = charsetOf(hb) ?? inherit;
  const headers = parseHeaders(hb, charset);
  const ct = headers['content-type'] ?? 'text/plain';
  const boundary = /boundary="?([^";\s]+)"?/i.exec(ct)?.[1];
  if (/multipart/i.test(ct) && boundary) {
    const parts: MimePart[] = [];
    for (const chunk of body.split('--' + boundary).slice(1)) {
      if (chunk.trim() === '--' || chunk.trim() === '') continue;
      parts.push(...walk(chunk.replace(/^\r?\n/, ''), inherit));
    }
    return parts;
  }
  const fn = filenameOf(headers['content-disposition'] ?? '', ct);
  return [{ contentType: ct.split(';')[0].trim().toLowerCase(), filename: fn || undefined, data: decodeBody(headers, body), charset: charsetOf(hb) }];
}

export function parseEml(buf: Buffer): ParsedMail {
  const raw = buf.toString('latin1');
  const [hb] = splitHeaderBody(raw);
  const parts = walk(raw);
  // 最外層標頭若有未編碼的 8 位元字，用第一個有寫 charset 的內文部分當參考
  const headers = parseHeaders(hb, charsetOf(hb) ?? parts.find((p) => p.charset)?.charset);
  const from = headers['from'] ?? '';
  const fm = /^(.*?)\s*<([^>]+)>\s*$/.exec(from);
  const dateRaw = headers['date'] ?? '';
  const d = dateRaw ? new Date(dateRaw) : null;
  const text = (ct: string) =>
    parts.filter((p) => p.contentType === ct && !p.filename).map((p) => decodeCharset(p.data, p.charset)).join('\n');
  return {
    headers,
    subject: headers['subject'] ?? '',
    fromName: fm ? fm[1].replace(/^"|"$/g, '') : from,
    fromAddr: (fm ? fm[2] : from).toLowerCase(),
    to: headers['to'] ?? '',
    date: d && !isNaN(d.getTime()) ? d : null,
    dateRaw,
    textPlain: text('text/plain'),
    textHtml: text('text/html'),
    attachments: parts.filter((p) => p.filename),
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}
