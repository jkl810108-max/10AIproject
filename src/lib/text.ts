// 文字工具：HTML 轉列、docx 抽文字、電話／日期正規化、記錄切分
import { unzipSync, strFromU8 } from 'fflate';

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

export function decodeEntities(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|nbsp|#39);/g, (m) => ENTITIES[m] ?? m);
}

/** HTML → 純文字列；表格儲存格以「 | 」分隔，列尾以「 |」結束，便於後續切成「記錄」。 */
export function htmlToLines(html: string): string[] {
  const t = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/td>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(t)
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t ]+/g, ' ').trimEnd())
    .filter((l) => l.trim() !== '');
}

/** 把多行儲存格合併成記錄：以「 |」結尾的行代表一筆記錄結束。 */
export function toRecords(lines: string[]): string[] {
  const out: string[] = [];
  let buf: string[] = [];
  for (const line of lines) {
    buf.push(line);
    if (/\|\s*$/.test(line)) {
      out.push(buf.join('\n'));
      buf = [];
    }
  }
  if (buf.length) out.push(buf.join('\n'));
  return out;
}

export function docxToText(data: Buffer): string {
  const files = unzipSync(new Uint8Array(data));
  const xml = strFromU8(files['word/document.xml']);
  return decodeEntities(
    xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<[^>]+>/g, ''),
  );
}

/** 電話正規化為 09xxxxxxxx（台灣手機）；無法辨識則回傳去掉非數字的字串。 */
export function normPhone(s: string | undefined): string {
  if (!s) return '';
  let d = s.replace(/[^\d+]/g, '');
  if (d.startsWith('+886')) d = '0' + d.slice(4);
  else if (d.startsWith('886')) d = '0' + d.slice(3);
  return d.replace(/\D/g, '');
}

export function normEmail(s: string | undefined): string {
  return (s ?? '').trim().toLowerCase();
}

/** 台北時間（+08:00）的 ISO 字串，不依賴執行主機時區。 */
export function isoTaipei(y: number, mo: number, d: number, h = 0, mi = 0): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+08:00`;
}

export function dateToIsoTaipei(d: Date): string {
  const t = new Date(d.getTime() + 8 * 3600_000);
  return isoTaipei(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes());
}

/** 「CJK 部首補充區」沒有標準的 NFKC 對應，只收實際遇過的（⻑ 常出現在「專長」）；遇到新的再補。 */
const SUPPLEMENT_RADICALS: Record<string, string> = { '⻑': '長' };

/** PDF 常把常用字存成「康熙部首」或「相容漢字」（⼯、⼩、⾦、⽉…），看起來一樣但比對會失敗；只轉這兩個區段，標點與全形空白維持原樣。 */
export function fixCjkRadicals(s: string): string {
  return s.replace(/[⺀-⿟豈-﫿]/g, (c) => SUPPLEMENT_RADICALS[c] ?? c.normalize('NFKC'));
}
