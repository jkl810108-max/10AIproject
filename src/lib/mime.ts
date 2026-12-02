// 極簡 MIME 解析：只處理本專案會遇到的 eml（multipart、base64、quoted-printable、RFC2047 標頭）
import { createHash } from 'node:crypto';

export interface MimePart {
  contentType: string;
  filename?: string;
  data: Buffer;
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

function decodeWords(s: string): string {
  return s
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, _cs: string, enc: string, text: string) => {
      if (enc.toLowerCase() === 'b') return Buffer.from(text, 'base64').toString('utf8');
      const bytes = text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_a, h: string) => String.fromCharCode(parseInt(h, 16)));
      return Buffer.from(bytes, 'latin1').toString('utf8');
    });
}

function parseHeaders(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).toLowerCase()] = decodeWords(line.slice(i + 1).trim());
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
  return Buffer.from(body, 'utf8');
}

function splitHeaderBody(raw: string): [string, string] {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return [raw, ''];
  return [raw.slice(0, m.index), raw.slice(m.index + m[0].length)];
}

function walk(raw: string): MimePart[] {
  const [hb, body] = splitHeaderBody(raw);
  const headers = parseHeaders(hb);
  const ct = headers['content-type'] ?? 'text/plain';
  const boundary = /boundary="?([^";\s]+)"?/i.exec(ct)?.[1];
  if (/multipart/i.test(ct) && boundary) {
    const parts: MimePart[] = [];
    for (const chunk of body.split('--' + boundary).slice(1)) {
      if (chunk.trim() === '--' || chunk.trim() === '') continue;
      parts.push(...walk(chunk.replace(/^\r?\n/, '')));
    }
    return parts;
  }
  const disp = headers['content-disposition'] ?? '';
  const fn = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disp + ';' + ct)?.[1];
  return [{ contentType: ct.split(';')[0].trim().toLowerCase(), filename: fn ? decodeWords(fn) : undefined, data: decodeBody(headers, body) }];
}

export function parseEml(buf: Buffer): ParsedMail {
  const raw = buf.toString('utf8');
  const [hb] = splitHeaderBody(raw);
  const headers = parseHeaders(hb);
  const parts = walk(raw);
  const from = headers['from'] ?? '';
  const fm = /^(.*?)\s*<([^>]+)>\s*$/.exec(from);
  const dateRaw = headers['date'] ?? '';
  const d = dateRaw ? new Date(dateRaw) : null;
  const text = (ct: string) =>
    parts.filter((p) => p.contentType === ct && !p.filename).map((p) => p.data.toString('utf8')).join('\n');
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
