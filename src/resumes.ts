// 履歷資料庫：把信件匯入後從履歷抓出的欄位原樣列成表格（不評分、不排序、不做任何判斷）。
// 同一個人（電話或 Email 相同）不論投幾個職缺、走幾個管道，在這裡合併成一列，並列出每次投遞的明細。
// （人工覆核仍以「人＋職缺」為單位，因為決定是針對某個職缺的。）
// 不含自傳全文；性別、年齡等敏感欄位在解析時就已丟棄，這裡不會出現。
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { personGroupsOf } from './dupes.ts';
import { monthsText, tenureText } from './lib/exp.ts';
import { rankWarnings } from './lib/warnings.ts';
import { countyOfResidence } from './report.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
const jobTitle = (code: string): string => JOBS.find((j) => j.code === code)?.title ?? code;
const uniq = <T>(a: T[]): T[] => [...new Set(a)];

export interface ExperienceRow {
  company: string; title: string; period: string; type: string; months: string; duties: string;
}

export interface JobApplied { code: string; title: string; candidateKey: string; submissions: number }

export interface SubmissionDetail {
  receivedAt: string; receivedAtSource: string; channel: string; jobCode: string; jobTitle: string; forwardedBy: string; file: string; sha256: string;
}

export interface ResumeRow {
  key: string; name: string; phone: string; email: string; residence: string; commute: string;
  /** 居住縣市（此人各份應徵的居住地辨識成縣市；認不出＝未填／無法辨識），與進階搜尋、儀表板同一個 countyOfResidence()。 */ counties: string[];
  jobs: JobApplied[]; channels: string[]; submissions: number; firstReceivedAt: string; submissionDetails: SubmissionDetail[];
  sameNameHints: string[];
  desiredSalary: string; availableDate: string; desiredLocation: string; employmentStatus: string;
  education: string[]; skills: string; certs: string; languages: string; portfolioUrls: string[];
  fulltime: string; fulltimeFreeText: boolean; fulltimeMonths: number; fulltimeUnknown: number; fulltimeTentative: number; salaryType: string; salaryAmount: number | null;
  /** C 打工平台的篩選題答案（可排班時段）原文。 */
  screeningAnswer: string;
  otherExperienceNotes: string[]; experiences: ExperienceRow[]; freeTextExperience: string;
  /** 提醒：「需要處理」排前面；warnAction＝需要處理的項數，其餘是「僅供參考」。 */
  warnings: string[]; warnAction: number; securityFlags: string[];
}

const salaryFields = (raw: string): { salaryType: string; salaryAmount: number | null } => {
  const p = parseSalary(raw);
  return { salaryType: p.type, salaryAmount: p.amount };
};

const period = (x: Row): string => {
  const start = (x.start as string) || '?';
  const end = x.ongoing ? '至今' : (x.end as string) || '?';
  return `${start} ～ ${end}`;
};

/** 期望薪資拆成「類型＋金額」供篩選；不換算（月薪與時薪不互相比較）。 */
export function parseSalary(raw: string): { type: string; amount: number | null } {
  const s = (raw ?? '').trim();
  if (!s) return { type: '未填', amount: null };
  if (s.includes('面議')) return { type: '面議', amount: null };
  const kind = /^(月薪|時薪|日薪|年薪)/.exec(s)?.[1];
  const amount = salaryAmount(s);
  if (kind && amount !== null) return { type: kind, amount };
  return { type: '其他', amount: null };
}

/**
 * 金額：「90,000」「9 萬」「4.5萬」「9萬5千」「9萬5」「90k」都換成元。範圍（5–6 萬）取第一個數字（下限）；
 * 單位只寫在後面（5-6萬）時，前面的數字套同一個單位。全形數字先轉半形。
 */
export function salaryAmount(raw: string): number | null {
  const s = (raw ?? '').normalize('NFKC').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const m = /(\d+(?:\.\d+)?)\s*(萬|千|[kK])?\s*(?:(\d+(?:\.\d+)?)\s*(千)?)?/.exec(s);
  if (!m) return null;
  let unit = m[2];
  if (!unit) { // 「5-6萬」「5~6 萬」：單位在範圍後面
    const r = /^\s*[-－–~～至到]\s*\d+(?:\.\d+)?\s*(萬|千|[kK])/.exec(s.slice((m.index ?? 0) + m[0].length));
    if (r) unit = r[1];
  }
  const n = Number(m[1]);
  if (unit === '萬') return Math.round(n * 10000 + (m[3] ? Number(m[3]) * (m[4] ? 1000 : Number(m[3]) < 10 ? 1000 : 1) : 0));
  if (unit === '千' || unit === 'k' || unit === 'K') return Math.round(n * 1000);
  return n;
}

export function listResumes(db: DatabaseSync): ResumeRow[] {
  const cands = db.prepare('SELECT * FROM candidates ORDER BY job_code, first_received_at').all() as Row[];
  const subs = db.prepare('SELECT * FROM submissions ORDER BY received_at, id').all() as Row[];
  const shaOf = new Map((db.prepare('SELECT file, sha256 FROM emails').all() as Row[]).map((r) => [r.file as string, r.sha256 as string]));
  const expCount = new Map((db.prepare('SELECT submission_id id, COUNT(*) n FROM experiences GROUP BY submission_id').all() as Row[]).map((r) => [r.id as number, r.n as number]));
  const exps = db.prepare('SELECT * FROM experiences WHERE submission_id = ? ORDER BY id');
  const candByKey = new Map(cands.map((c) => [c.candidate_key as string, c]));
  // 「人」的分組由匯入時的去重算好（含人工判定同一人／不是同一人），這裡只照著分
  const personOf = personGroupsOf(db);
  const groups = new Map<string, string[]>();
  for (const c of cands) { const p = personOf.get(c.candidate_key as string) ?? (c.candidate_key as string); groups.set(p, [...(groups.get(p) ?? []), c.candidate_key as string]); }

  const people = [...groups.values()].map((keys) => {
    const mine = subs.filter((s) => keys.includes(s.candidate_key as string));
    // 顯示用的履歷：經歷最完整的一份；一樣多就取最新的（與去重時選代表履歷的規則相同）
    const show = [...mine].sort((a, b) => (expCount.get(b.id as number) ?? 0) - (expCount.get(a.id as number) ?? 0) || String(b.received_at).localeCompare(String(a.received_at)))[0];
    const c = candByKey.get(show.candidate_key as string) as Row;
    return { keys, mine, show, c };
  });

  const byName = new Map<string, number[]>();
  people.forEach((p, i) => { const n = (p.show.name as string) ?? ''; if (n) byName.set(n, [...(byName.get(n) ?? []), i]); });

  const rows = people.map((p, i): ResumeRow => {
    const { keys, mine, show, c } = p;
    const expRows = exps.all(show.id as number) as Row[];
    const freeText = !expRows.length && !!((show.free_text_experience as string) ?? '').trim();
    const ft = c.fulltime_months as number;
    const unknown = c.fulltime_unknown_count as number;
    const tentative = (c.fulltime_tentative_count as number) ?? 0;
    const jobs: JobApplied[] = keys
      .map((k) => candByKey.get(k) as Row)
      .map((x) => ({ code: x.job_code as string, title: jobTitle(x.job_code as string), candidateKey: x.candidate_key as string, submissions: x.submission_count as number }))
      .sort((a, b) => a.code.localeCompare(b.code));
    const hints = (byName.get((show.name as string) ?? '') ?? []).filter((j) => j !== i).map((j) => {
      const o = people[j];
      return `另一位同名者（電話 ${(o.show.phone as string) || '無'}、${(o.show.email as string) || '無 Email'}；投遞 ${uniq(o.mine.map((s) => jobTitle(s.job_code as string))).join('、')}），${(o.show.phone && o.show.phone === show.phone) || (o.show.email && String(o.show.email).toLowerCase() === String(show.email).toLowerCase()) ? "聯絡方式相同，但已人工判定不是同一人" : "電話與 Email 都不同，視為不同人"}`;
    });
    return {
      key: jobs[0].candidateKey, name: show.name as string, phone: (show.phone as string) ?? '', email: (show.email as string) ?? '', residence: (show.residence as string) ?? '', commute: (show.commute as string) ?? '',
      counties: uniq(keys.map((k) => countyOfResidence((candByKey.get(k) as Row).residence))),
      jobs, channels: uniq(mine.map((s) => s.channel as string)), submissions: mine.length, firstReceivedAt: mine[0].received_at as string,
      submissionDetails: mine.map((s) => ({
        receivedAt: s.received_at as string, receivedAtSource: (s.received_at_source as string) ?? '', channel: s.channel as string,
        jobCode: s.job_code as string, jobTitle: jobTitle(s.job_code as string), forwardedBy: (s.forwarded_by as string) ?? '', file: s.file as string, sha256: shaOf.get(s.file as string) ?? '',
      })),
      sameNameHints: hints,
      desiredSalary: (show.desired_salary as string) ?? '', availableDate: (show.available_date as string) ?? '',
      desiredLocation: (show.desired_location as string) ?? '', employmentStatus: (show.employment_status as string) ?? '',
      education: arr(show.education), skills: (show.skills as string) ?? '', certs: (show.certs as string) ?? '', languages: (show.languages as string) ?? '',
      portfolioUrls: arr(show.portfolio_urls),
      fulltimeMonths: ft, fulltimeUnknown: unknown, fulltimeTentative: tentative, ...salaryFields((show.desired_salary as string) ?? ''),
      fulltime: tenureText({ months: ft, unknownCount: unknown, tentativeCount: tentative, freeText }), fulltimeFreeText: freeText && !ft && !unknown,
      screeningAnswer: (show.screening_answer as string) ?? '',
      otherExperienceNotes: arr(c.other_experience_notes),
      experiences: expRows.map((x) => ({
        company: (x.company as string) ?? '', title: (x.title as string) ?? '', period: period(x),
        type: x.type_basis === 'assumed' ? '未註明（正職待確認）' : (x.employment_type as string) ?? '', months: x.months === null || x.months === undefined ? '不明' : monthsText(x.months as number),
        duties: (x.duties as string) ?? '',
      })),
      freeTextExperience: (show.free_text_experience as string) ?? '',
      ...rankWarnings(uniq(keys.flatMap((k) => arr((candByKey.get(k) as Row).warnings)))),
      securityFlags: uniq(keys.flatMap((k) => arr((candByKey.get(k) as Row).security_flags))),
    };
  });
  return rows.sort((a, b) => a.jobs[0].code.localeCompare(b.jobs[0].code) || a.firstReceivedAt.localeCompare(b.firstReceivedAt));
}
