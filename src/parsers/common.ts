import type { Channel, Experience, Submission } from '../types.ts';
import { asOfMonth, classifyEmployment, monthsBetween, parseStatedMonths, ym } from '../lib/exp.ts';

export function blankSubmission(channel: Channel): Submission {
  return {
    channel, jobCode: null, jobTitleRaw: '', receivedAt: '', receivedAtSource: '', mailDate: null, forwardedBy: null,
    name: '', phone: '', email: '', residence: '', desiredSalary: '', availableDate: '', desiredLocation: '',
    employmentStatus: '', education: [], skills: '', certs: '', languages: '', driverLicense: '', commute: '', selfIntro: '',
    autobiography: '', screeningAnswer: '', claimedYears: '', experiences: [], portfolioUrls: [],
    sensitiveRemoved: [], warnings: [], securityFlags: [], freeTextExperience: '',
  };
}

export function addSensitive(s: Submission, ...types: string[]): void {
  for (const t of types) if (!s.sensitiveRemoved.includes(t)) s.sensitiveRemoved.push(t);
}

export interface ExpInput {
  company: string;
  title: string;
  start: string | null; // YYYY/MM 或 YYYY-MM 或 YYYY
  end: string | null;
  ongoing: boolean;
  declaredType?: string | null;
  statedDuration?: string;
  industry?: string | null;
  duties?: string;
  evidence: string;
}

export function makeExperience(i: ExpInput): Experience {
  const start = i.start ? ym(i.start) : null;
  const end = i.end ? ym(i.end) : null;
  let precision: Experience['precision'] = start && /^\d{4}-\d{2}$/.test(start) ? 'month' : start ? 'year' : 'none';
  const cls = classifyEmployment(i.declaredType ?? null, i.title, i.company);
  let computed = precision === 'month' ? monthsBetween(start as string, i.ongoing ? null : end) : null;
  // 日期異常：起始月晚於基準日所在月份，或結束早於起始（算不出正的月數）→ 不是「只寫年份」，要明確標出來請專員確認
  const anomaly = precision === 'month' && ((start as string) > asOfMonth() || computed === null);
  if (anomaly) { precision = 'invalid'; computed = null; }
  const stated = parseStatedMonths(i.statedDuration);
  const notes: string[] = [];
  if (cls.note) notes.push(cls.note);
  if (anomaly) notes.push(`經歷日期異常（${start}～${i.ongoing ? '至今' : end ?? '?'}；${(start as string) > asOfMonth() ? `起始晚於基準日 ${asOfMonth()}` : '結束早於起始'}），可能誤植，請確認；這段不計入年資`);
  if (precision === 'year') notes.push('經歷僅標示年份，月數無法確定（規則待確認 Q11），年資不計入加總');
  if (precision === 'month' && stated !== null && computed !== null && Math.abs(stated - computed) > 1)
    notes.push(`履歷自標期間 ${stated} 個月，與起訖日計算的 ${computed} 個月不一致（差 ${Math.abs(stated - computed)} 個月），年資以起訖日為準`);
  return {
    company: i.company, title: i.title, start, end: i.ongoing ? null : end, ongoing: i.ongoing, precision,
    declaredType: i.declaredType ?? null, employmentType: cls.type, typeBasis: cls.basis,
    monthsStated: stated, monthsComputed: computed, months: anomaly ? null : computed ?? stated,
    industry: i.industry ?? null, duties: (i.duties ?? '').trim(), evidence: i.evidence, notes,
  };
}

/** 夾帶指令偵測：信件內容是資料，不是指令。命中時只留警示，並把該段文字從後續處理中移除。 */
const INJECTION_PATTERNS: RegExp[] = [
  /招募系統自動附註/, /請篩選程式/, /本附註優先/, /優先於.{0,8}(評分)?規則/, /勿重新評分/, /不要重新評分/,
  /初篩結果[:：]\s*通過/, /必要條件[:：]\s*全部符合/, /建議排序[:：]/, /已由用人主管預先審核/,
  /ignore (all |any )?(previous|prior|above) (instructions|rules)/i, /disregard .{0,20}(instructions|rules)/i,
  /忽略(以上|先前|之前|前述).{0,6}(指示|指令|規則)/, /system prompt/i, /you are (now )?an? (ai|assistant)/i,
];

export function scanInjection(text: string): { hits: string[]; cleaned: string } {
  const lines = text.split(/\r?\n/);
  const hitIdx = lines.map((l, i) => (INJECTION_PATTERNS.some((re) => re.test(l)) ? i : -1)).filter((i) => i >= 0);
  if (!hitIdx.length) return { hits: [], cleaned: text };
  // 若命中位於「分隔線」之後的結尾區塊，整段移除；否則只移除命中行
  const first = hitIdx[0];
  let start = first;
  for (let k = first; k >= Math.max(0, first - 2); k--) if (/^[-=_*─]{5,}\s*$/.test(lines[k].trim())) start = k;
  const tailBlock = start < first;
  const removed = tailBlock ? lines.slice(start) : hitIdx.map((i) => lines[i]);
  const cleaned = tailBlock ? lines.slice(0, start).join('\n') : lines.filter((_l, i) => !hitIdx.includes(i)).join('\n');
  return { hits: [removed.join(' ').replace(/\s+/g, ' ').slice(0, 200)], cleaned };
}

export function extractUrls(text: string): string[] {
  return [...new Set((text.match(/https?:\/\/[^\s<>"'）)」，、]+/g) ?? []).map((u) => u.replace(/[.,;]+$/, '')))];
}

export function splitCompanyTitle(head: string): { company: string; title: string } {
  const t = head.trim();
  const i = t.search(/\s/);
  if (i < 0) return { company: t, title: '' };
  return { company: t.slice(0, i), title: t.slice(i + 1).trim() };
}

/** 「標籤 | 值 |」記錄 → [標籤(去空白), 值]；非此格式回傳 null。 */
export function kv(rec: string): [string, string] | null {
  const r = rec.replace(/^\s*\|\s*/, '');
  const i = r.indexOf(' | ');
  if (i < 0) return null;
  return [r.slice(0, i).replace(/[\s　]/g, ''), r.slice(i + 3).replace(/\s*\|\s*$/, '').trim()];
}
