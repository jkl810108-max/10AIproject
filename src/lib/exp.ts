import type { EmploymentType, Experience } from '../types.ts';

export const AS_OF = '2026-10-05'; // 題目設定的「今天」

/** 月數計算：起訖月份皆含；仍在職計至「今天」所在月份。平台自標期間與此常差 1 個月，僅作對照。 */
export function monthsBetween(start: string, end: string | null): number | null {
  const s = /^(\d{4})-(\d{2})$/.exec(start);
  if (!s) return null;
  let ey: number, em: number;
  if (end === null) {
    [ey, em] = AS_OF.split('-').map(Number);
  } else {
    const e = /^(\d{4})-(\d{2})$/.exec(end);
    if (!e) return null;
    ey = +e[1];
    em = +e[2];
  }
  const n = (ey - +s[1]) * 12 + (em - +s[2]) + 1;
  return n > 0 ? n : null;
}

export function parseStatedMonths(s: string | undefined): number | null {
  if (!s) return null;
  const m = /(?:(\d+)\s*年)?\s*(?:(\d+)\s*個月)?/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  return (m[1] ? +m[1] : 0) * 12 + (m[2] ? +m[2] : 0);
}

export function ym(s: string): string {
  return s.replace(/\//g, '-');
}

const NON_FULL_KEYWORDS: Array<[RegExp, EmploymentType]> = [
  [/實習/, '實習'],
  [/工讀|打工/, '兼職'],
  [/兼職|part[- ]?time/i, '兼職'],
  [/接案|自由工作|freelance/i, '接案/自由工作'],
];

export function classifyEmployment(
  declared: string | null,
  title: string,
  company: string,
): { type: EmploymentType; basis: Experience['typeBasis']; note?: string } {
  const text = `${company} ${title}`;
  const kw = NON_FULL_KEYWORDS.find(([re]) => re.test(text));
  if (declared) {
    const type: EmploymentType = /全職|正職/.test(declared) ? '正職' : /兼職/.test(declared) ? '兼職' : /實習/.test(declared) ? '實習' : '未知';
    const note = type === '正職' && kw ? `標示「${declared}」但職稱／公司含「${kw[0].source}」字樣，依履歷標示計為正職，請人工確認` : undefined;
    return { type, basis: 'declared', note };
  }
  if (kw) return { type: kw[1], basis: 'keyword' };
  return { type: '正職', basis: 'assumed', note: '履歷未標示工作性質，依履歷內容視為正職，請人工確認' };
}

export function fullTimeMonths(exps: Experience[]): { months: number | null; unknownCount: number } {
  let total = 0;
  let unknown = 0;
  for (const e of exps) {
    if (e.employmentType !== '正職') continue;
    if (e.months === null) unknown++;
    else total += e.months;
  }
  return { months: total, unknownCount: unknown };
}

/** 任兩段（月份精度）經歷的月份有重疊（起訖月皆含）。 */
export function overlaps(exps: Experience[]): boolean {
  const iv = exps
    .filter((e) => e.precision === 'month' && e.start)
    .map((e) => ({ s: e.start as string, e: e.end ?? '9999-12' }))
    .sort((a, b) => a.s.localeCompare(b.s));
  let maxEnd = '';
  for (const x of iv) {
    if (maxEnd && x.s <= maxEnd) return true;
    if (x.e > maxEnd) maxEnd = x.e;
  }
  return false;
}
