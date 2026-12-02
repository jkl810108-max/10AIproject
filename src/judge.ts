// 必要條件判定：符合（必要條件都過）／待確認（需要再打電話問）／未達（必要條件有一條不符）。
// 不淘汰：未達也保留紀錄。加分條件每條 1 分，只用來排序。受保護的個人資料與自傳不參與判定。
import type { DatabaseSync } from 'node:sqlite';
import { has, matchResume, norm, JUDGE_SCOPES } from './lib/match.ts';
import type { MatchExp, MatchView } from './lib/match.ts';
import type { BonusRule, JobRules, MustRule, RulesFile } from './rules.ts';
import { computeFlags } from './flags.ts';
import type { Flag } from './flags.ts';
import { JOBS } from './lib/jobs.ts';
import { REPORT_CONFIG } from './settings.ts';

export type Status = 'pass' | 'pending' | 'fail';
export const STATUS_LABEL: Record<Status, string> = { pass: '符合', pending: '待確認', fail: '未達' };
const STATUS_ORDER: Record<Status, number> = { pass: 0, pending: 1, fail: 2 };

export interface JudgeExp extends MatchExp {
  start: string | null; months: number | null; employmentType: string; typeBasis: string; precision: string; notes: string[];
}
export interface JudgeView extends MatchView {
  key: string; jobCode: string; name: string; channels: string[]; firstReceivedAt: string; appliedJobs: string[]; experiences: JudgeExp[];
  hasStructuredExp: boolean;
}

export interface MustResult { id: string; label: string; status: Status; reason: string; evidence: string[] /* 已跳脫的 HTML */ }
export interface BonusHit { id: string; label: string; evidence: string }
export interface Judgement {
  candidateKey: string; jobCode: string; status: Status; must: MustResult[]; bonus: BonusHit[]; bonusTotal: number;
  relatedMonths: number | null; allFulltimeMonths: number;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function fmtMonths(n: number): string {
  const y = Math.floor(n / 12);
  const m = n % 12;
  return `${y ? `${y} 年` : ''}${m ? `${y ? ' ' : ''}${m} 個月` : y ? '' : '0 個月'}`;
}

const NON_FULLTIME = ['兼職', '實習', '接案/自由工作'];
const isConflict = (e: JudgeExp): boolean => e.notes.some((n) => n.includes('但職稱／公司含'));
/** 可以放心算進正職年資：履歷明載全職、沒有矛盾、有起訖月份。 */
const countsAsFulltime = (e: JudgeExp): boolean => e.employmentType === '正職' && e.typeBasis !== 'assumed' && !isConflict(e) && e.precision === 'month' && !!e.months && !!e.start;

/** 月份聯集：重疊的期間不重複計算。 */
export function monthsUnion(exps: JudgeExp[]): number {
  const set = new Set<number>();
  for (const e of exps) {
    const m = /^(\d{4})-(\d{2})$/.exec(e.start ?? '');
    if (!m || !e.months) continue;
    const base = +m[1] * 12 + +m[2] - 1;
    for (let i = 0; i < e.months; i++) set.add(base + i);
  }
  return set.size;
}

const groupsMatch = (text: string, groups: string[][]): string[] | null => {
  const hits: string[] = [];
  for (const g of groups) {
    const f = g.find((w) => has(text, w));
    if (!f) return null;
    hits.push(f);
  }
  return hits;
};

const DAY: Record<string, number> = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };
export interface Schedule { days: number[]; hours: number; weekly: number; start: number }

/** 解析「可排班的星期與時段」。無法確定就回傳 null（需詢問）。 */
export function parseSchedule(ans: string): Schedule | null {
  const t = (ans ?? '').normalize('NFKC');
  const tm = /(\d{1,2}):(\d{2})\s*[-~～到至]\s*(\d{1,2}):(\d{2})/.exec(t);
  if (!tm) return null;
  const start = +tm[1] + +tm[2] / 60;
  const end = +tm[3] + +tm[4] / 60;
  if (!(end > start)) return null;
  const hours = end - start;
  const dp = t.slice(0, tm.index);
  const days = new Set<number>();
  const rg = /[週周]([一二三四五六日天])\s*(?:到|至|～|~|-)\s*[週周]?([一二三四五六日天])/.exec(dp);
  if (rg) {
    const a = DAY[rg[1]], b = DAY[rg[2]];
    if (a <= b) for (let i = a; i <= b; i++) days.add(i);
  } else {
    if (/每天|每日|天天/.test(dp)) for (let i = 0; i < 7; i++) days.add(i);
    if (dp.includes('平日')) for (let i = 0; i < 5; i++) days.add(i);
    if (/週末|假日/.test(dp)) { days.add(5); days.add(6); }
    for (const ch of dp.replace(/平日|假日|週末|每日|每天|白天|日間/g, '').match(/[一二三四五六日天]/g) ?? []) days.add(DAY[ch]);
  }
  if (!days.size) return null;
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  return { days: [...days].sort(), hours: r1(hours), weekly: r1(hours * days.size), start };
}

const scheduleCalc = (s: Schedule): string => `週${s.days.map((d) => '一二三四五六日'[d]).join('、')}，每次 ${s.hours} 小時，每週最多 ${s.weekly} 小時`;

function evalYears(r: MustRule, v: JudgeView): MustResult {
  const need = (r.minYears as number) * 12;
  const related: Array<{ e: JudgeExp; label: string; hits: string[] }> = [];
  const lines: string[] = [];
  let unknown = false;
  for (const e of v.experiences) {
    const text = `${e.company} ${e.title}\n${e.duties}`;
    const hits = groupsMatch(text, r.groups ?? []);
    if (!hits) continue;
    const label = `${e.start ?? '?'} ${e.company} ${e.title}`.trim();
    const ex = (r.exclude ?? []).filter((w) => w && norm(text).includes(norm(w)));
    if (ex.length) { lines.push(`不計入：${esc(label)}（含「${esc(ex.join('、'))}」，依規則不列計）`); continue; }
    if (countsAsFulltime(e)) { related.push({ e, label, hits }); continue; }
    if (NON_FULLTIME.includes(e.employmentType)) { lines.push(`不計入：${esc(label)}（${esc(e.employmentType)}，不計入正職年資）`); continue; }
    unknown = true;
    const why = isConflict(e) ? '工作性質標示與職稱矛盾' : e.typeBasis === 'assumed' ? '工作性質未註明' : '期間只有年份，無法計算月數';
    lines.push(`待確認：${esc(label)}（${why}）`);
  }
  const got = monthsUnion(related.map((x) => x.e));
  const ev = [...related.map((x) => `計入：${esc(x.label)}（${fmtMonths(x.e.months as number)}，命中「${esc(x.hits.join('、'))}」）`), ...lines];
  const base = { id: r.id, label: r.label, evidence: ev };
  if (got >= need) return { ...base, status: 'pass', reason: `相關正職經驗 ${fmtMonths(got)}，達 ${r.minYears} 年` };
  if (unknown) return { ...base, status: 'pending', reason: `可確認的相關正職經驗 ${fmtMonths(got)}；另有經歷的工作性質或期間待確認` };
  if (!v.hasStructuredExp) return { ...base, status: 'pending', reason: v.freeText ? '經歷為敘述文字，無法逐段計算，需人工確認' : '履歷沒有條列工作經歷，需詢問' };
  return { ...base, status: 'fail', reason: `相關正職經驗 ${fmtMonths(got)}，未達 ${r.minYears} 年` };
}

function evalKeyword(r: MustRule, v: JudgeView): MustResult {
  const crs = matchResume(v, r.groups ?? [], JUDGE_SCOPES);
  const missing = crs.filter((c) => !c.matched).map((c) => c.alts.join(' 或 '));
  const evidence = crs.flatMap((c) => c.hits.slice(0, 1).map((h) => `${esc(h.field)}：${h.snippet}`));
  if (!missing.length) return { id: r.id, label: r.label, status: 'pass', reason: `履歷提到：${crs.map((c) => c.hits[0].kw[0]).join('、')}`, evidence };
  return { id: r.id, label: r.label, status: 'pending', reason: `履歷沒有寫到：${missing.join('；')}（需詢問）`, evidence };
}

function evalLicense(r: MustRule, v: JudgeView): MustResult {
  const lic = v.driverLicense.trim();
  const base = { id: r.id, label: r.label, evidence: lic ? [`駕照：${esc(lic)}`] : [] };
  if (lic && groupsMatch(lic, r.groups ?? [])) return { ...base, status: 'pass', reason: `持有駕照：${lic}` };
  if (lic) return { ...base, status: 'fail', reason: `履歷寫明的駕照為「${lic}」，不含要求的駕照` };
  return { ...base, status: 'pending', reason: '履歷沒有寫駕照，需詢問' };
}

function evalSchedule(r: MustRule, v: JudgeView, forceManual: boolean): MustResult {
  const ans = v.screening.trim();
  if (!ans) return { id: r.id, label: r.label, status: 'pending', reason: '履歷沒有可排班時段的資料，需詢問', evidence: [] };
  const s = parseSchedule(ans);
  if (!s) return { id: r.id, label: r.label, status: 'pending', reason: `無法從回答判斷排班時數，需詢問（回答：${ans}）`, evidence: [`篩選題回答：${esc(ans)}`] };
  const ev = [`篩選題回答：${esc(ans)}`, `系統計算：${scheduleCalc(s)}`];
  if (forceManual) return { id: r.id, label: r.label, status: 'pending', reason: `需電話確認（系統計算僅供參考：${scheduleCalc(s)}）`, evidence: ev };
  const wOk = s.weekly >= (r.minWeeklyHours ?? 24);
  const hOk = s.hours >= (r.minSessionHours ?? 4);
  if (wOk && hOk) return { id: r.id, label: r.label, status: 'pass', reason: scheduleCalc(s), evidence: ev };
  const why = [!wOk && `每週最多 ${s.weekly} 小時，未達 ${r.minWeeklyHours ?? 24} 小時`, !hOk && `每次 ${s.hours} 小時，未達 ${r.minSessionHours ?? 4} 小時`].filter(Boolean);
  return { id: r.id, label: r.label, status: 'fail', reason: why.join('；'), evidence: ev };
}

function evalManual(r: MustRule, v: JudgeView): MustResult {
  if (r.showSchedule) {
    const x = evalSchedule(r, v, true);
    return { ...x, reason: x.reason.startsWith('需電話') ? x.reason : `需電話確認：${r.question}。${x.reason}` };
  }
  const evidence: string[] = [];
  if (r.hintGroups?.length) {
    const crs = matchResume(v, r.hintGroups, JUDGE_SCOPES);
    if (crs.every((c) => c.matched)) evidence.push(...crs.flatMap((c) => c.hits.slice(0, 1).map((h) => `履歷提到（仍需電話確認）－${esc(h.field)}：${h.snippet}`)));
  }
  return { id: r.id, label: r.label, status: 'pending', reason: `需電話確認：${r.question}`, evidence };
}

function evalMust(r: MustRule, v: JudgeView): MustResult {
  switch (r.type) {
    case 'years': return evalYears(r, v);
    case 'keyword': return evalKeyword(r, v);
    case 'license': return evalLicense(r, v);
    case 'schedule': return evalSchedule(r, v, false);
    case 'manual': return evalManual(r, v);
  }
}

function evalBonus(r: BonusRule, v: JudgeView): BonusHit | null {
  if (r.type === 'keyword') {
    const crs = matchResume(v, r.groups ?? [], JUDGE_SCOPES);
    if (crs.length && crs.every((c) => c.matched)) return { id: r.id, label: r.label, evidence: `${esc(crs[0].hits[0].field)}：${crs[0].hits[0].snippet}` };
  } else if (r.type === 'toeic') {
    const txt = `${v.languages} ${v.certs} ${v.selfIntro}`;
    const m = /(?:多益|toeic)\D{0,6}(\d{3})/i.exec(txt.normalize('NFKC'));
    if (m && +m[1] >= (r.min ?? 650)) return { id: r.id, label: r.label, evidence: `多益 ${m[1]} 分` };
  } else if (r.type === 'weekday_daytime') {
    const s = v.screening ? parseSchedule(v.screening) : null;
    if (s && s.days.some((d) => d < 5) && s.start < 12) return { id: r.id, label: r.label, evidence: `篩選題回答：${esc(v.screening)}` };
  }
  return null;
}

export function judge(v: JudgeView, job: string, rules: JobRules): Judgement {
  const must = rules.must.map((r) => evalMust(r, v));
  const st = must.map((m) => m.status);
  const status: Status = st.includes('fail') ? 'fail' : st.includes('pending') ? 'pending' : 'pass';
  const bonus = rules.bonus.map((b) => evalBonus(b, v)).filter((b): b is BonusHit => !!b);
  const yearsRule = rules.must.find((r) => r.type === 'years');
  const related = yearsRule
    ? monthsUnion(v.experiences.filter((e) => countsAsFulltime(e) && groupsMatch(`${e.company} ${e.title}\n${e.duties}`, yearsRule.groups ?? []) && !(yearsRule.exclude ?? []).some((w) => w && norm(`${e.company} ${e.title}\n${e.duties}`).includes(norm(w)))))
    : null;
  return {
    candidateKey: v.key, jobCode: job, status, must, bonus, bonusTotal: rules.bonus.length, relatedMonths: related,
    allFulltimeMonths: monthsUnion(v.experiences.filter(countsAsFulltime)),
  };
}

export interface Ranked extends Judgement { rank: number | null; rankReason: string }

/** 排序：符合 → 待確認 → 未達；同層分數（符合的加分條件數）高者先，同分依投遞時間先到先排。名次只給「符合」者。 */
export function rankJob(rows: Array<{ j: Judgement; v: JudgeView }>): Ranked[] {
  const sorted = [...rows].sort((a, b) => STATUS_ORDER[a.j.status] - STATUS_ORDER[b.j.status] || b.j.bonus.length - a.j.bonus.length || a.v.firstReceivedAt.localeCompare(b.v.firstReceivedAt));
  let pos = 0;
  return sorted.map(({ j }) => {
    if (j.status === 'pass') pos++;
    const rel = j.relatedMonths === null ? '' : `相關正職年資 ${fmtMonths(j.relatedMonths)}；`;
    return {
      ...j, rank: j.status === 'pass' ? pos : null,
      rankReason: `${STATUS_LABEL[j.status]}；加分 ${j.bonus.length}/${j.bonusTotal} 分${j.bonus.length ? `（${j.bonus.map((b) => b.label).join('、')}）` : ''}；${rel}全部正職年資 ${fmtMonths(j.allFulltimeMonths)}${j.status === 'pass' ? '。排序：分數高者先，同分依投遞時間先到先排' : ''}`,
    };
  });
}

export interface JudgeOutput { applied: Ranked[]; recommended: Array<{ candidateKey: string; jobCode: string; j: Judgement }> }

export function judgeAll(views: JudgeView[], rules: RulesFile): JudgeOutput {
  const applied: Ranked[] = [];
  for (const job of Object.keys(rules.jobs)) {
    const rows = views.filter((v) => v.jobCode === job).map((v) => ({ v, j: judge(v, job, rules.jobs[job]) }));
    applied.push(...rankJob(rows));
  }
  // 跨職缺推薦：必要條件全過、且本人沒投過的職缺；另列，不計入該職缺的符合人數
  const recommended: JudgeOutput['recommended'] = [];
  for (const v of views) {
    for (const job of Object.keys(rules.jobs)) {
      if (v.appliedJobs.includes(job)) continue;
      const j = judge(v, job, rules.jobs[job]);
      if (j.status === 'pass') recommended.push({ candidateKey: v.key, jobCode: job, j });
    }
  }
  return { applied, recommended };
}

export function loadJudgeViews(db: DatabaseSync): JudgeView[] {
  type Row = Record<string, unknown>;
  const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
  const cands = db.prepare('SELECT * FROM candidates').all() as Row[];
  const sub = db.prepare('SELECT * FROM submissions WHERE id = ?');
  const exps = db.prepare('SELECT * FROM experiences WHERE submission_id = ? ORDER BY id');
  return cands.map((c) => {
    const s = sub.get(c.primary_submission_id as number) as Row;
    const xs = (exps.all(c.primary_submission_id as number) as Row[]).map((x): JudgeExp => ({
      company: x.company as string, title: x.title as string, duties: (x.duties as string) ?? '', industry: (x.industry as string) ?? '',
      start: (x.start as string) ?? null, months: (x.months as number | null) ?? null, employmentType: x.employment_type as string,
      typeBasis: x.type_basis as string, precision: x.precision as string, notes: arr(x.notes),
    }));
    return {
      key: c.candidate_key as string, jobCode: c.job_code as string, name: c.name as string, channels: arr(c.channels), firstReceivedAt: c.first_received_at as string,
      appliedJobs: [c.job_code as string, ...arr(c.other_jobs)], experiences: xs, hasStructuredExp: xs.length > 0,
      skills: (s.skills as string) ?? '', certs: (s.certs as string) ?? '', languages: (s.languages as string) ?? '', education: arr(s.education),
      selfIntro: (s.self_intro as string) ?? '', screening: (s.screening_answer as string) ?? '', links: arr(s.portfolio_urls),
      freeText: (s.free_text_experience as string) ?? '', jobTitleRaw: (s.job_title_raw as string) ?? '', residence: (s.residence as string) ?? '',
      desiredLocation: (s.desired_location as string) ?? '', driverLicense: (s.driver_license as string) ?? '', availableDate: (s.available_date as string) ?? '',
      desiredSalary: (s.desired_salary as string) ?? '',
    };
  });
}

/** 依目前資料與規則重算全部判定，寫入 evaluations（機器表，每次匯入重建）。 */
export function rescore(db: DatabaseSync, rules: RulesFile): JudgeOutput {
  const views = loadJudgeViews(db);
  const byKey = new Map(views.map((v) => [v.key, v]));
  const out = judgeAll(views, rules);
  // 旗標：只標示，不影響判定
  const flagsOf = (key: string, job: string): Flag[] => {
    const jd = JOBS.find((x) => x.code === job);
    const v = byKey.get(key);
    return jd && v ? computeFlags(v, jd, REPORT_CONFIG.asOf) : [];
  };
  db.exec('DELETE FROM evaluations');
  const ins = db.prepare('INSERT INTO evaluations (candidate_key, job_code, kind, status, bonus_count, bonus_total, rank, rank_reason, detail, rules_version) VALUES (?,?,?,?,?,?,?,?,?,?)');
  db.exec('BEGIN');
  try {
    for (const e of out.applied) ins.run(e.candidateKey, e.jobCode, 'applied', e.status, e.bonus.length, e.bonusTotal, e.rank, e.rankReason, JSON.stringify({ must: e.must, bonus: e.bonus, relatedMonths: e.relatedMonths, allFulltimeMonths: e.allFulltimeMonths, flags: flagsOf(e.candidateKey, e.jobCode) }), rules.version);
    for (const r of out.recommended) ins.run(r.candidateKey, r.jobCode, 'recommended', r.j.status, r.j.bonus.length, r.j.bonusTotal, null, '', JSON.stringify({ must: r.j.must, bonus: r.j.bonus, relatedMonths: r.j.relatedMonths, allFulltimeMonths: r.j.allFulltimeMonths, flags: flagsOf(r.candidateKey, r.jobCode) }), rules.version);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return out;
}
