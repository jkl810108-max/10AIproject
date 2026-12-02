// 履歷資料表：把信件匯入後從履歷抓出的欄位原樣列成表格（不評分、不排序、不做任何判斷）。
// 同一個人（電話或 Email 相同）不論投幾個職缺、走幾個管道，在這裡合併成一列，並列出每次投遞的明細。
// （人工覆核仍以「人＋職缺」為單位，因為決定是針對某個職缺的。）
// 不含自傳全文；性別、年齡等敏感欄位在解析時就已丟棄，這裡不會出現。
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { normEmail, normPhone } from './lib/text.ts';
import { monthsText, tenureText } from './lib/exp.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
const jobTitle = (code: string): string => JOBS.find((j) => j.code === code)?.title ?? code;
const uniq = <T>(a: T[]): T[] => [...new Set(a)];

export interface ExperienceRow {
  company: string; title: string; period: string; type: string; months: string; duties: string;
}

export interface JobApplied { code: string; title: string; candidateKey: string; submissions: number }

export interface SubmissionDetail {
  receivedAt: string; receivedAtSource: string; channel: string; jobCode: string; jobTitle: string; forwardedBy: string; file: string;
}

export interface ResumeRow {
  key: string; name: string; phone: string; email: string; residence: string;
  jobs: JobApplied[]; channels: string[]; submissions: number; firstReceivedAt: string; submissionDetails: SubmissionDetail[];
  sameNameHints: string[];
  desiredSalary: string; availableDate: string; desiredLocation: string; employmentStatus: string;
  education: string[]; skills: string; certs: string; languages: string; portfolioUrls: string[];
  fulltime: string; fulltimeMonths: number; fulltimeUnknown: number; fulltimeTentative: number; salaryType: string; salaryAmount: number | null;
  /** C 打工平台的篩選題答案（可排班時段）原文。 */
  screeningAnswer: string;
  otherExperienceNotes: string[]; experiences: ExperienceRow[]; freeTextExperience: string;
  warnings: string[]; securityFlags: string[];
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
  const num = /(\d[\d,]*)/.exec(s)?.[1];
  if (kind && num) return { type: kind, amount: Number(num.replace(/,/g, '')) };
  return { type: '其他', amount: null };
}

/** 把「人＋職缺」的候選人依電話／Email 是否相同，合併成「人」。 */
function groupPeople(candKeys: string[], subs: Row[], links: Array<[string, string]> = []): Map<string, string[]> {
  const parent = new Map<string, string>(candKeys.map((k) => [k, k]));
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r) as string; parent.set(x, r); return r; };
  const owner = new Map<string, string>(); // 電話／Email → 第一個擁有它的候選人
  for (const s of subs) {
    const k = s.candidate_key as string;
    for (const id of [normPhone(s.phone as string) && `p:${normPhone(s.phone as string)}`, normEmail(s.email as string) && `e:${normEmail(s.email as string)}`]) {
      if (!id) continue;
      const o = owner.get(id);
      if (o === undefined) owner.set(id, k);
      else parent.set(find(k), find(o));
    }
  }
  for (const [a, b] of links) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b)); // 人工確認為同一人（投遞不同職缺）
  const groups = new Map<string, string[]>();
  for (const k of candKeys) { const r = find(k); groups.set(r, [...(groups.get(r) ?? []), k]); }
  return groups;
}

export function listResumes(db: DatabaseSync): ResumeRow[] {
  const cands = db.prepare('SELECT * FROM candidates ORDER BY job_code, first_received_at').all() as Row[];
  const subs = db.prepare('SELECT * FROM submissions ORDER BY received_at, id').all() as Row[];
  const expCount = new Map((db.prepare('SELECT submission_id id, COUNT(*) n FROM experiences GROUP BY submission_id').all() as Row[]).map((r) => [r.id as number, r.n as number]));
  const exps = db.prepare('SELECT * FROM experiences WHERE submission_id = ? ORDER BY id');
  const candByKey = new Map(cands.map((c) => [c.candidate_key as string, c]));
  const links = (db.prepare('SELECT a, b FROM candidate_links').all() as Row[]).map((r): [string, string] => [r.a as string, r.b as string]);
  const groups = groupPeople(cands.map((c) => c.candidate_key as string), subs, links);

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
    const ft = c.fulltime_months as number;
    const unknown = c.fulltime_unknown_count as number;
    const tentative = (c.fulltime_tentative_count as number) ?? 0;
    const jobs: JobApplied[] = keys
      .map((k) => candByKey.get(k) as Row)
      .map((x) => ({ code: x.job_code as string, title: jobTitle(x.job_code as string), candidateKey: x.candidate_key as string, submissions: x.submission_count as number }))
      .sort((a, b) => a.code.localeCompare(b.code));
    const hints = (byName.get((show.name as string) ?? '') ?? []).filter((j) => j !== i).map((j) => {
      const o = people[j];
      return `另一位同名者（電話 ${(o.show.phone as string) || '無'}、${(o.show.email as string) || '無 Email'}；投遞 ${uniq(o.mine.map((s) => s.job_code as string)).join('、')}），電話與 Email 都不同，視為不同人`;
    });
    return {
      key: jobs[0].candidateKey, name: show.name as string, phone: (show.phone as string) ?? '', email: (show.email as string) ?? '', residence: (show.residence as string) ?? '',
      jobs, channels: uniq(mine.map((s) => s.channel as string)), submissions: mine.length, firstReceivedAt: mine[0].received_at as string,
      submissionDetails: mine.map((s) => ({
        receivedAt: s.received_at as string, receivedAtSource: (s.received_at_source as string) ?? '', channel: s.channel as string,
        jobCode: s.job_code as string, jobTitle: jobTitle(s.job_code as string), forwardedBy: (s.forwarded_by as string) ?? '', file: s.file as string,
      })),
      sameNameHints: hints,
      desiredSalary: (show.desired_salary as string) ?? '', availableDate: (show.available_date as string) ?? '',
      desiredLocation: (show.desired_location as string) ?? '', employmentStatus: (show.employment_status as string) ?? '',
      education: arr(show.education), skills: (show.skills as string) ?? '', certs: (show.certs as string) ?? '', languages: (show.languages as string) ?? '',
      portfolioUrls: arr(show.portfolio_urls),
      fulltimeMonths: ft, fulltimeUnknown: unknown, fulltimeTentative: tentative, ...salaryFields((show.desired_salary as string) ?? ''),
      fulltime: tenureText({ months: ft, unknownCount: unknown, tentativeCount: tentative }),
      screeningAnswer: (show.screening_answer as string) ?? '',
      otherExperienceNotes: arr(c.other_experience_notes),
      experiences: (exps.all(show.id as number) as Row[]).map((x) => ({
        company: (x.company as string) ?? '', title: (x.title as string) ?? '', period: period(x),
        type: x.type_basis === 'assumed' ? '未註明（正職待確認）' : (x.employment_type as string) ?? '', months: x.months === null || x.months === undefined ? '不明' : monthsText(x.months as number),
        duties: (x.duties as string) ?? '',
      })),
      freeTextExperience: (show.free_text_experience as string) ?? '',
      warnings: uniq(keys.flatMap((k) => arr((candByKey.get(k) as Row).warnings))),
      securityFlags: uniq(keys.flatMap((k) => arr((candByKey.get(k) as Row).security_flags))),
    };
  });
  return rows.sort((a, b) => a.jobs[0].code.localeCompare(b.jobs[0].code) || a.firstReceivedAt.localeCompare(b.firstReceivedAt));
}
