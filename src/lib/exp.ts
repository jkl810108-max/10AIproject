import type { EmploymentType, Experience } from '../types.ts';

import { REPORT_CONFIG } from '../settings.ts';
import { POLICY } from '../policy.ts';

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
  if (n <= 0) return null;
  // 人資規則選項（第 10 題）：預設頭尾月份都算；選「只算相差的月數」時少算 1 個月（同一個月仍算 1 個月）
  return POLICY.tenure.monthCount === 'exclusive' && n > 1 ? n - 1 : n;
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
export interface TenureExp {
  start: string | null; months: number | null; employmentType: string; typeBasis: string; precision: string; notes: string[];
  /** 人資規則選項用（只寫年份推算、約聘派遣）；舊資料沒有也可以。 */
  end?: string | null; ongoing?: boolean; declaredType?: string | null; title?: string;
}

/**
 * 人資規則選項（第 11 題 e）：只寫年份的經歷。預設不推算（原樣回傳）；選「推算」時，起＝該年 1 月、訖＝結束年 12 月（仍在職算到基準日、
 * 不超過基準日），回傳月份精度的副本並標 estimated。年資、判定、履歷資料表都經過這裡，算法一致。
 */
export function effExp<T extends TenureExp>(e: T): T & { estimated?: boolean } {
  if (POLICY.tenure.yearOnly === 'unknown' || e.precision !== 'year' || !/^\d{4}/.test(e.start ?? '')) return e;
  const y = (e.start as string).slice(0, 4);
  const endY = e.ongoing ? null : /^\d{4}/.test(e.end ?? '') ? (e.end as string).slice(0, 4) : y;
  const cap = asOfMonth();
  const end = endY === null ? null : `${endY}-12` > cap ? cap : `${endY}-12`;
  const months = monthsBetween(`${y}-01`, end);
  if (!months) return e;
  return { ...e, start: `${y}-01`, months, precision: 'month', estimated: true };
}
const CONTRACT = /約聘|派遣|契約/;
/**
 * confirmed：履歷明載正職、有起訖月份 → 計入。
 * tentative：工作性質未註明／標示無法辨識／標示與職稱矛盾 → 仍照期間計入，但標「正職待確認」。
 * excluded：兼職、實習、接案（含工讀、打工字樣）→ 一律不計入。
 * unknownPeriod：只有年份或期間不完整 → 無法計算月數，不計入、列為月數不明。
 * invalidDate：日期異常（起始晚於基準日、結束早於起始）→ 不計入，列為待確認（不是「只寫年份」）。
 */
export type TenureKind = 'confirmed' | 'tentative' | 'excluded' | 'unknownPeriod' | 'invalidDate';
const NON_FULLTIME = ['兼職', '實習', '接案/自由工作'];

export function tenureKind(e0: TenureExp): { kind: TenureKind; why: string } {
  const e = effExp(e0);
  if (NON_FULLTIME.includes(e.employmentType)) return { kind: 'excluded', why: `${e.employmentType}，不計入正職年資` };
  if (e.precision === 'invalid') return { kind: 'invalidDate', why: '經歷日期異常（起始晚於基準日或結束早於起始），可能誤植，需確認' };
  if (e.precision !== 'month' || !e.start || !e.months) return { kind: 'unknownPeriod', why: '期間只有年份或不完整，無法計算月數' };
  // 人資規則選項（第 11 題 f）：約聘、派遣。預設沒有特別規則（照下面的一般判斷）
  const contract = POLICY.tenure.contractType !== 'asIs' && CONTRACT.test(`${e.declaredType ?? ''} ${e.title ?? ''}`);
  if (contract && POLICY.tenure.contractType === 'exclude') return { kind: 'excluded', why: '約聘／派遣，依人資規則選項不計入正職年資' };
  const est = e.estimated ? '只寫年份，依整年推算月數' : '';
  if (est && POLICY.tenure.yearOnly === 'estimateTentative') return { kind: 'tentative', why: `${est}，月數與正職待確認` };
  if (contract) return { kind: 'confirmed', why: `約聘／派遣，依人資規則選項視為正職${est ? `（${est}）` : ''}` };
  if (e.employmentType !== '正職') return { kind: 'tentative', why: '工作性質標示無法辨識，正職待確認' };
  if (e.typeBasis === 'assumed') return { kind: 'tentative', why: '工作性質未註明，正職待確認' };
  if (e.notes.some((n) => n.includes('但職稱／公司含'))) {
    // 人資規則選項（第 10 題）：預設標「正職待確認」
    if (POLICY.tenure.contradict === 'confirmed') return { kind: 'confirmed', why: '標示全職但職稱含工讀等字樣，依人資規則選項照履歷標示計為正職' };
    if (POLICY.tenure.contradict === 'exclude') return { kind: 'excluded', why: '標示全職但職稱含工讀等字樣，依人資規則選項不計入正職年資' };
    return { kind: 'tentative', why: '工作性質標示與職稱矛盾，正職待確認' };
  }
  return { kind: 'confirmed', why: est ? `履歷明載正職（${est}）` : '履歷明載正職' };
}

/** 月份聯集：重疊的期間不重複計算（起始月起算 months 個月）。人資規則選項（第 10 題）選「分開加總」時直接相加。 */
export function monthsUnion(exps: Array<Pick<TenureExp, 'start' | 'months'>>): number {
  if (POLICY.tenure.overlap === 'sum') return exps.reduce((n, e) => n + (/^\d{4}-\d{2}$/.test(e.start ?? '') && e.months ? e.months : 0), 0);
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
  const k = exps.map((e) => ({ e: effExp(e), kind: tenureKind(e).kind }));
  const of = (...ks: TenureKind[]) => k.filter((x) => ks.includes(x.kind)).map((x) => x.e);
  return {
    months: monthsUnion(of('confirmed', 'tentative')), confirmedMonths: monthsUnion(of('confirmed')),
    tentativeCount: of('tentative').length, unknownCount: of('unknownPeriod').length, invalidCount: of('invalidDate').length,
  };
}

/** 年資的顯示文字（各頁一致）。 */
/** freeText＝沒有逐段經歷、只有敘述文字（無法計算）：顯示「待確認」而不是 0（F1，2026-12-08）；真的沒有正職經歷者仍是 0。 */
export const TENURE_FREE_TEXT = '待確認（經歷為敘述文字，無法逐段計算）';
export function tenureText(t: Pick<Tenure, 'months' | 'tentativeCount' | 'unknownCount'> & { freeText?: boolean }): string {
  if (!t.months) return t.unknownCount ? '不明（僅標示年份）' : t.freeText ? TENURE_FREE_TEXT : '0';
  return monthsText(t.months) + (t.tentativeCount ? `（含 ${t.tentativeCount} 段工作性質未註明，正職待確認）` : '') + (t.unknownCount ? `（另有 ${t.unknownCount} 段月數不明）` : '');
}

/**
 * 人資規則選項（第 11 題）：正職經歷之間的空窗期（月份精度、依時間排序，重疊不算空窗）。min＝至少幾個月才列；0＝不標（預設）。
 */
export function gaps(exps: Experience[], min: number = POLICY.tenure.gapMonths): Array<{ from: string; to: string; months: number }> {
  if (!min) return [];
  const iv = exps.map((e) => effExp({ ...e, title: e.title, declaredType: e.declaredType }))
    .filter((e) => e.precision === 'month' && e.start && tenureKind(e).kind !== 'excluded')
    .map((e) => ({ s: e.start as string, e: e.ongoing || !e.end ? asOfMonth() : (e.end as string) }))
    .sort((a, b) => a.s.localeCompare(b.s));
  const idx = (m: string): number => +m.slice(0, 4) * 12 + +m.slice(5, 7) - 1;
  const fmt = (n: number): string => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
  const out: Array<{ from: string; to: string; months: number }> = [];
  let maxEnd = -1;
  for (const x of iv) {
    const s = idx(x.s), e = idx(x.e.length >= 7 ? x.e : `${x.e}-12`);
    if (maxEnd >= 0 && s - maxEnd - 1 >= min) out.push({ from: fmt(maxEnd + 1), to: fmt(s - 1), months: s - maxEnd - 1 });
    if (e > maxEnd) maxEnd = e;
  }
  return out;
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
