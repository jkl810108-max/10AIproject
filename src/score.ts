// 規則引擎：逐條判定（附履歷原文引用）→ 必要條件狀態 → 排序 → 跨職缺推薦。
// 引擎本身不含任何預設規則；沒有設定必要條件的職缺不評分。敏感欄位與自傳不參與判定。
import type { DatabaseSync } from 'node:sqlite';
import { activeCriteria, jobHasRules } from './rules.ts';
import type { Criterion, RulesFile } from './rules.ts';
import { monthsText } from './dedupe.ts';

export interface ExpView {
  company: string; title: string; duties: string; industry: string;
  employmentType: string; months: number | null; precision: string; evidence: string;
}

export interface CandidateView {
  key: string; jobCode: string; name: string; channels: string[]; firstReceivedAt: string;
  education: string[]; skills: string; certs: string; languages: string; driverLicense: string;
  portfolioUrls: string[]; freeText: string; experiences: ExpView[];
  appliedJobs: string[]; // 本人已投遞的職缺（不重複推薦）
}

export type Outcome = 'pass' | 'fail' | 'unknown';
export type Status = '符合' | '待確認' | '未達' | '未評分（規則未設定）';

export interface CriterionResult { id: string; label: string; role: 'must' | 'nice'; outcome: Outcome; evidence: string; months?: number }

export interface Evaluation {
  candidateKey: string; jobCode: string; status: Status;
  must: CriterionResult[]; nice: CriterionResult[];
  mustPass: number; nicePass: number; fulltimeMonths: number; relatedMonths: number;
}

const DEGREE_LEVEL: Array<[RegExp, number]> = [[/博士/, 5], [/碩士/, 4], [/學士|｜大學｜/, 3], [/專科|五專|二專/, 2], [/高中|高職/, 1]];
const LEVEL_NUM: Record<string, number> = { 高中: 1, 專科: 2, 大學: 3, 碩士: 4, 博士: 5 };

const clip = (s: string, n = 90): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const hit = (text: string, kws: string[]): string | undefined => kws.find((k) => text.toLowerCase().includes(k.toLowerCase()));
const fallback = (c: Criterion, why: string): { outcome: Outcome; evidence: string } =>
  ({ outcome: c.onMissing === 'fail' ? 'fail' : 'unknown', evidence: `履歷未提供：${why}` });

/** 在一段文字中找出含關鍵字的那一行，作為引用。 */
function quoteLine(text: string, kw: string): string {
  const line = text.split(/\n/).find((l) => l.toLowerCase().includes(kw.toLowerCase())) ?? text;
  return clip(line);
}

function evalOne(c: Criterion, v: CandidateView): { outcome: Outcome; evidence: string; months?: number } {
  switch (c.type) {
    case 'education_level': {
      let best = 0;
      let src = '';
      for (const e of v.education) for (const [re, n] of DEGREE_LEVEL) if (re.test(e) && n > best) { best = n; src = e; }
      if (!best) return fallback(c, '學歷');
      const need = LEVEL_NUM[c.level as string];
      return { outcome: best >= need ? 'pass' : 'fail', evidence: `學歷：「${src}」（要求${c.level}以上）` };
    }
    case 'major': {
      if (!v.education.length) return fallback(c, '學歷科系');
      for (const e of v.education) { const k = hit(e, c.any ?? []); if (k) return { outcome: 'pass', evidence: `學歷：「${e}」含「${k}」` }; }
      return { outcome: 'fail', evidence: `學歷：「${v.education[0]}」未含 ${c.any?.join('、')}` };
    }
    case 'fulltime_years': {
      const ft = v.experiences.filter((e) => e.employmentType === '正職');
      const related = ft.filter((e) => {
        const t = `${e.title}\n${e.duties}`;
        if (c.exclude?.length && hit(`${e.company} ${t}`, c.exclude)) return false;
        return !c.related || !!hit(t, c.related);
      });
      const sum = related.reduce((a, e) => a + (e.months ?? 0), 0);
      const need = (c.min as number) * 12;
      const unknownMonths = ft.some((e) => e.months === null);
      const noInfo = !v.experiences.length && !v.freeText;
      const list = related.map((e) => `${e.company} ${e.title}（${e.months ?? '月數不明'}個月）`).join('；');
      if (sum >= need) return { outcome: 'pass', months: sum, evidence: `${c.related ? '相關' : ''}正職年資 ${monthsText(sum)}（需 ${c.min} 年）：${list}` };
      if (noInfo) return { ...fallback(c, '工作經歷'), months: 0 };
      if (unknownMonths || (!v.experiences.length && v.freeText))
        return { outcome: 'unknown', months: sum, evidence: `${c.related ? '相關' : ''}正職年資已確認 ${monthsText(sum)}（需 ${c.min} 年），但有經歷僅年份或為敘述文字，月數無法確定${list ? `：${list}` : ''}` };
      return { outcome: 'fail', months: sum, evidence: `${c.related ? '相關' : ''}正職年資 ${sum ? monthsText(sum) : '0'}，未達 ${c.min} 年${list ? `：${list}` : ''}` };
    }
    case 'keyword': {
      const where = c.where ?? ['experience', 'skills', 'certs', 'languages', 'freeText'];
      const kws = c.any ?? [];
      if (where.includes('experience'))
        for (const e of v.experiences) {
          const t = `${e.title}\n${e.duties}`;
          const k = hit(t, kws);
          if (k) return { outcome: 'pass', evidence: `工作經歷「${e.company}／${e.title}」：「${quoteLine(t, k)}」` };
        }
      const fields: Array<['skills' | 'certs' | 'languages' | 'freeText', string, string]> = [['skills', '技能專長', v.skills], ['certs', '證照', v.certs], ['languages', '語文', v.languages], ['freeText', '自薦內文', v.freeText]];
      for (const [w, label, text] of fields) {
        if (!where.includes(w)) continue;
        const k = hit(text, kws);
        if (k) return { outcome: 'pass', evidence: `${label}：「${quoteLine(text, k)}」` };
      }
      return fallback(c, `${kws.join('／')}（未在經歷、技能、證照中出現）`);
    }
    case 'url_present': {
      const u = v.portfolioUrls[0] ?? (/github\.com\/\S+/i.exec(`${v.skills} ${v.freeText}`)?.[0]);
      return u ? { outcome: 'pass', evidence: `作品集／連結：${u}` } : fallback(c, '作品集或 GitHub 連結');
    }
    case 'license': {
      if (!v.driverLicense.trim()) return fallback(c, '駕照');
      const k = hit(v.driverLicense, c.any ?? []);
      return k ? { outcome: 'pass', evidence: `駕照：「${v.driverLicense}」` } : { outcome: 'fail', evidence: `駕照：「${v.driverLicense}」不含 ${c.any?.join('、')}` };
    }
    case 'manual':
      return { outcome: 'unknown', evidence: `需電話確認：${c.question}` };
  }
}

export function evaluate(v: CandidateView, job: string, rules: RulesFile): Evaluation | null {
  if (!jobHasRules(rules, job)) return null;
  const must: CriterionResult[] = [];
  const nice: CriterionResult[] = [];
  let related = 0;
  for (const c of activeCriteria(rules, job)) {
    const r = evalOne(c, v);
    const row: CriterionResult = { id: c.id, label: c.label, role: c.role as 'must' | 'nice', outcome: r.outcome, evidence: r.evidence, months: r.months };
    (c.role === 'must' ? must : nice).push(row);
    if (c.type === 'fulltime_years' && r.months !== undefined) related = Math.max(related, r.months);
  }
  const status: Status = must.some((m) => m.outcome === 'fail') ? '未達' : must.some((m) => m.outcome === 'unknown') ? '待確認' : '符合';
  const ft = v.experiences.filter((e) => e.employmentType === '正職').reduce((a, e) => a + (e.months ?? 0), 0);
  return {
    candidateKey: v.key, jobCode: job, status, must, nice,
    mustPass: must.filter((m) => m.outcome === 'pass').length, nicePass: nice.filter((m) => m.outcome === 'pass').length,
    fulltimeMonths: ft, relatedMonths: related,
  };
}

export interface RankedEval extends Evaluation { rank: number | null; rankReason: string }

const STATUS_ORDER: Status[] = ['符合', '待確認', '未達', '未評分（規則未設定）'];

/** 依規則檔 ranking.order 排序；沒設定時只依投遞時間，並明說未設定排序規則。 */
export function rankEvaluations(evals: Array<{ ev: Evaluation; view: CandidateView }>, rules: RulesFile): RankedEval[] {
  const order = rules.ranking?.order ?? [];
  const val = (e: { ev: Evaluation; view: CandidateView }, key: string): number | string => {
    switch (key) {
      case 'must_pass_count': return e.ev.mustPass;
      case 'nice_count': return e.ev.nicePass;
      case 'fulltime_months': return e.ev.relatedMonths || e.ev.fulltimeMonths;
      default: return e.view.firstReceivedAt;
    }
  };
  const cmp = (a: { ev: Evaluation; view: CandidateView }, b: { ev: Evaluation; view: CandidateView }): number => {
    const g = STATUS_ORDER.indexOf(a.ev.status) - STATUS_ORDER.indexOf(b.ev.status);
    if (g) return g;
    for (const o of order) {
      const x = val(a, o.key), y = val(b, o.key);
      if (x === y) continue;
      const asc = (o.dir ?? (o.key === 'received_at' ? 'asc' : 'desc')) === 'asc';
      return (x < y ? -1 : 1) * (asc ? 1 : -1);
    }
    return a.view.firstReceivedAt.localeCompare(b.view.firstReceivedAt);
  };
  const sorted = [...evals].sort(cmp);
  const label: Record<string, string> = { must_pass_count: '必要條件通過數', nice_count: '加分條件符合數', fulltime_months: '正職年資', received_at: '投遞時間（先到先排）' };
  const how = order.length ? `排序依序比較：${order.map((o) => label[o.key]).join(' → ')}` : '排序規則未設定，僅依投遞時間排列';
  let pos = 0;
  return sorted.map(({ ev }) => {
    const ranked = ev.status === '符合';
    if (ranked) pos++;
    const nicePassed = ev.nice.filter((n) => n.outcome === 'pass').map((n) => n.label);
    const reason =
      `${ev.status}；必要條件通過 ${ev.mustPass}/${ev.must.length}` +
      (ev.nice.length ? `；加分條件符合 ${ev.nicePass}/${ev.nice.length}${nicePassed.length ? `（${nicePassed.join('、')}）` : ''}` : '') +
      `；${ev.relatedMonths ? '相關' : ''}正職年資 ${monthsText(ev.relatedMonths || ev.fulltimeMonths)}` +
      (ranked ? `。${how}` : '');
    return { ...ev, rank: ranked ? pos : null, rankReason: reason };
  });
}

export function loadViews(db: DatabaseSync): CandidateView[] {
  const cands = db.prepare('SELECT * FROM candidates').all() as Array<Record<string, unknown>>;
  const sub = db.prepare('SELECT * FROM submissions WHERE id = ?');
  const exps = db.prepare('SELECT * FROM experiences WHERE submission_id = ? ORDER BY id');
  const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
  return cands.map((c) => {
    const s = sub.get(c.primary_submission_id as number) as Record<string, unknown>;
    const xs = exps.all(c.primary_submission_id as number) as Array<Record<string, unknown>>;
    return {
      key: c.candidate_key as string, jobCode: c.job_code as string, name: c.name as string, channels: arr(c.channels), firstReceivedAt: c.first_received_at as string,
      education: arr(s.education), skills: (s.skills as string) ?? '', certs: (s.certs as string) ?? '', languages: (s.languages as string) ?? '',
      driverLicense: (s.driver_license as string) ?? '', portfolioUrls: arr(s.portfolio_urls), freeText: (s.free_text_experience as string) ?? '',
      appliedJobs: [c.job_code as string, ...arr(c.other_jobs)],
      experiences: xs.map((x) => ({
        company: x.company as string, title: x.title as string, duties: (x.duties as string) ?? '', industry: (x.industry as string) ?? '',
        employmentType: x.employment_type as string, months: x.months as number | null, precision: x.precision as string, evidence: x.evidence as string,
      })),
    };
  });
}

export interface ScoreOutput { applied: RankedEval[]; recommended: Array<{ candidateKey: string; jobCode: string; ev: Evaluation }>; unscoredJobs: string[] }

/** 評分全部候選人：投遞職缺的評分＋對其他已設規則職缺的推薦（只推薦必要條件全過者）。 */
export function scoreAll(views: CandidateView[], rules: RulesFile, jobCodes: string[]): ScoreOutput {
  const unscoredJobs = jobCodes.filter((j) => !jobHasRules(rules, j));
  const applied: RankedEval[] = [];
  for (const job of jobCodes.filter((j) => jobHasRules(rules, j))) {
    const rows = views.filter((v) => v.jobCode === job).map((v) => ({ view: v, ev: evaluate(v, job, rules) as Evaluation }));
    applied.push(...rankEvaluations(rows, rules));
  }
  const recommended: ScoreOutput['recommended'] = [];
  for (const v of views) {
    for (const job of jobCodes) {
      if (v.appliedJobs.includes(job) || !jobHasRules(rules, job)) continue;
      const ev = evaluate(v, job, rules);
      if (ev && ev.status === '符合') recommended.push({ candidateKey: v.key, jobCode: job, ev });
    }
  }
  return { applied, recommended, unscoredJobs };
}
