import type { EmploymentType, Experience } from '../types.ts';

import { REPORT_CONFIG } from '../settings.ts';

/** 基準日（「今天」）：唯一來源是 config/report.json 的 asOf（題目設定 2026-10-05），年資、逾期、旗標、週報都用它。 */
export const asOf = (): string => REPORT_CONFIG.asOf;
/** 基準日所在月份（YYYY-MM）。 */
export const asOfMonth = (): string => asOf().slice(0, 7);

/** 月數計算：起訖月份皆含；仍在職計至「今天」所在月份。平台自標期間與此常差 1 個月，僅作對照。 */
export function monthsBetween(start: string, end: string | null): number | null {
  const s = /^(\d{4})-(\d{2})$/.exec(start);
  if (!s) return null;
  let ey: number, em: number;
  if (end === null) {
    [ey, em] = asOf().split('-').map(Number);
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

export function monthsText(m: number): string {
  const y = Math.floor(m / 12);
  const r = m % 12;
  return `${y ? `${y}年` : ''}${r || !y ? `${r}個月` : ''}`;
}

// ---------------------------------------------------------------- 正職年資（履歷資料表、判定、主管名單、搜尋共用同一套）
/** 年資計算需要的經歷欄位（Experience 與判定用的 JudgeExp 都符合）。 */
export interface TenureExp { start: string | null; months: number | null; employmentType: string; typeBasis: string; precision: string; notes: string[] }
/**
 * confirmed：履歷明載正職、有起訖月份 → 計入。
 * tentative：工作性質未註明／標示無法辨識／標示與職稱矛盾 → 仍照期間計入，但標「正職待確認」。
 * excluded：兼職、實習、接案（含工讀、打工字樣）→ 一律不計入。
 * unknownPeriod：只有年份或期間不完整 → 無法計算月數，不計入、列為月數不明。
 * invalidDate：日期異常（起始晚於基準日、結束早於起始）→ 不計入，列為待確認（不是「只寫年份」）。
 */
export type TenureKind = 'confirmed' | 'tentative' | 'excluded' | 'unknownPeriod' | 'invalidDate';
const NON_FULLTIME = ['兼職', '實習', '接案/自由工作'];

export function tenureKind(e: TenureExp): { kind: TenureKind; why: string } {
  if (NON_FULLTIME.includes(e.employmentType)) return { kind: 'excluded', why: `${e.employmentType}，不計入正職年資` };
  if (e.precision === 'invalid') return { kind: 'invalidDate', why: '經歷日期異常（起始晚於基準日或結束早於起始），可能誤植，需確認' };
  if (e.precision !== 'month' || !e.start || !e.months) return { kind: 'unknownPeriod', why: '期間只有年份或不完整，無法計算月數' };
  if (e.employmentType !== '正職') return { kind: 'tentative', why: '工作性質標示無法辨識，正職待確認' };
  if (e.typeBasis === 'assumed') return { kind: 'tentative', why: '工作性質未註明，正職待確認' };
  if (e.notes.some((n) => n.includes('但職稱／公司含'))) return { kind: 'tentative', why: '工作性質標示與職稱矛盾，正職待確認' };
  return { kind: 'confirmed', why: '履歷明載正職' };
}

/** 月份聯集：重疊的期間不重複計算（起始月起算 months 個月）。 */
export function monthsUnion(exps: Array<Pick<TenureExp, 'start' | 'months'>>): number {
  const set = new Set<number>();
  for (const e of exps) {
    const m = /^(\d{4})-(\d{2})$/.exec(e.start ?? '');
    if (!m || !e.months) continue;
    const base = +m[1] * 12 + +m[2] - 1;
    for (let i = 0; i < e.months; i++) set.add(base + i);
  }
  return set.size;
}

export interface Tenure {
  /** 正職年資（明載正職＋正職待確認，重疊不重複）。 */
  months: number;
  /** 只算明載正職的部分。 */
  confirmedMonths: number;
  /** 計入但「正職待確認」的段數。 */
  tentativeCount: number;
  /** 月數不明（只有年份）的段數。 */
  unknownCount: number;
  /** 日期異常的段數。 */
  invalidCount: number;
}

export function tenure(exps: TenureExp[]): Tenure {
  const k = exps.map((e) => ({ e, kind: tenureKind(e).kind }));
  const of = (...ks: TenureKind[]) => k.filter((x) => ks.includes(x.kind)).map((x) => x.e);
  return {
    months: monthsUnion(of('confirmed', 'tentative')), confirmedMonths: monthsUnion(of('confirmed')),
    tentativeCount: of('tentative').length, unknownCount: of('unknownPeriod').length, invalidCount: of('invalidDate').length,
  };
}

/** 年資的顯示文字（各頁一致）。 */
export function tenureText(t: Pick<Tenure, 'months' | 'tentativeCount' | 'unknownCount'>): string {
  if (!t.months) return t.unknownCount ? '不明（僅標示年份）' : '0';
  return monthsText(t.months) + (t.tentativeCount ? `（含 ${t.tentativeCount} 段工作性質未註明，正職待確認）` : '') + (t.unknownCount ? `（另有 ${t.unknownCount} 段月數不明）` : '');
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
