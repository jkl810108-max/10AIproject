// 儀表板（2026-12-07 依使用者提供的圖新增）：只放彙總數字，不含姓名與聯絡資料。
// 數字全部沿用週報的算法（buildReport），不另算一套：「全部」＝整段期間，「本週」＝週報的統計期間（統計截止日前 7 天）。
// 「待辦」是目前狀態，不受期間切換影響。
import type { DatabaseSync } from 'node:sqlite';
import { listMails } from './mails.ts';
import { POLICY } from './policy.ts';
import { retentionDue } from './retention.ts';
import { NO_COUNTY, buildReport, countyOfResidence, type ChannelGroup, type ReportFilter } from './report.ts';
import { channelName } from './policy.ts';
import { loadRules } from './rules.ts';

export type DashScope = 'all' | 'week' | 'range';
/** 招募區間成效（2026-12-10）：自訂期間＋篩選。「這段期間收到的履歷」為同一批，後續判定與覆核決定算到現在的狀態。 */
export interface DashOptions { from?: string; to?: string; filter?: ReportFilter }
export interface DashJob {
  code: string; title: string; closed: boolean; people: number;
  pass: number; pending: number; fail: number; unscored: number;
  interview: number; backup: number; unsuitable: number; recommendedIn: number;
}
export interface Dashboard {
  scope: DashScope; asOf: string; from: string | null; to: string | null;
  filter: ReportFilter; filtered: boolean;
  /** 這批履歷（期間＋篩選）的後續：投遞封數、人＋職缺、符合必要條件、條件待確認、未達、面試、備取、不適合、待覆核、已回覆。 */
  cohort: { resumes: number; applications: number; pass: number; pending: number; fail: number; unscored: number; interview: number; backup: number; unsuitable: number; undecided: number; replied: number };
  /** 篩選選單的選項（全部資料）。 */
  options: { counties: string[]; channels: string[] };
  kpi: { people: number; resumes: number; pass: number; undecided: number; overdue: number; overdueWeek: number; overdueBacklog: number };
  jobs: DashJob[];
  /** 目前狀態（全部資料），不受期間切換影響。 */
  todo: { overdue: number; overdueWeek: number; overdueBacklog: number; undecided: number; reviewQueue: number; unreplied: Record<string, number>; dupPending: number; unknownMails: number; retention?: { months: number; count: number } };
  channelGroups: ChannelGroup[]; minSample: number; metricLabel: string; overdueDays: number;
}

const ALL = { from: '0000-01-01', to: '9999-12-31' };

export function buildDashboard(db: DatabaseSync, scope: DashScope = 'all', opt: DashOptions = {}): Dashboard {
  const filter: ReportFilter = Object.fromEntries(Object.entries(opt.filter ?? {}).filter(([, v]) => v)) as ReportFilter;
  const filtered = Object.keys(filter).length > 0;
  const fo = filtered ? { filter } : {};
  // 待辦一律是全部資料的目前狀態（不受期間與篩選影響）
  const all = buildReport(db, ALL);
  const rep = scope === 'week' ? buildReport(db, fo) : scope === 'range' ? buildReport(db, { from: opt.from ?? ALL.from, to: opt.to ?? ALL.to, ...fo }) : filtered ? buildReport(db, { ...ALL, ...fo }) : all;
  // 逾期分「本週收件」與「上週以前的積件」：用週報預設期間（基準日前 7 天）分，與週報一致
  const wk = scope === 'week' ? rep : buildReport(db, fo);
  const od = { overdueWeek: wk.overview.overdueWeek, overdueBacklog: wk.overview.overdueBacklog };
  // 待辦不受篩選影響：有篩選時另用未篩選的週報期間分本週／積件
  const wkAll = filtered ? buildReport(db) : wk;
  const odAll = { overdueWeek: wkAll.overview.overdueWeek, overdueBacklog: wkAll.overview.overdueBacklog };
  const rules = loadRules();
  const jobs = rep.jobs.map((j): DashJob => ({
    code: j.code, title: j.title, closed: !!rules.jobs[j.code]?.closed, people: j.people,
    pass: j.pass, pending: j.pending, fail: j.fail, unscored: Math.max(0, j.people - j.pass - j.pending - j.fail),
    interview: j.interview, backup: j.backup, unsuitable: j.unsuitable, recommendedIn: j.recommendedIn,
  }));
  const undecidedOf = (js: Array<{ people: number; interview: number; backup: number; unsuitable: number }>): number =>
    js.reduce((n, j) => n + j.people - j.interview - j.backup - j.unsuitable, 0);
  // 這批履歷的後續：與各職缺漏斗同一份數字加總（人＋職缺）
  const sum = (k: keyof DashJob): number => jobs.reduce((n, j) => n + (j[k] as number), 0);
  const subs = db.prepare('SELECT channel, residence FROM submissions').all() as Array<{ channel: string; residence: string | null }>;
  const counties = [...new Set(subs.map((s) => countyOfResidence(s.residence)))].sort((a, b) => (a === NO_COUNTY ? 1 : b === NO_COUNTY ? -1 : a.localeCompare(b, 'zh-Hant')));
  return {
    scope, asOf: rep.asOf, from: scope === 'all' ? null : rep.weekStart, to: scope === 'all' ? null : rep.weekEnd,
    filter, filtered,
    cohort: {
      resumes: rep.overview.resumes, applications: sum('people'), pass: sum('pass'), pending: sum('pending'), fail: sum('fail'), unscored: sum('unscored'),
      interview: sum('interview'), backup: sum('backup'), unsuitable: sum('unsuitable'), undecided: undecidedOf(jobs), replied: rep.jobs.reduce((n, j) => n + j.replied, 0),
    },
    options: { counties, channels: [...new Set(subs.map((s) => channelName(s.channel)))].sort() },
    kpi: {
      people: rep.overview.people, resumes: rep.overview.resumes,
      pass: jobs.reduce((n, j) => n + j.pass, 0), // 各職缺合計：同一人投兩個職缺都符合，各算 1
      undecided: undecidedOf(jobs), overdue: rep.overdue.length, ...od,
    },
    jobs,
    todo: {
      overdue: all.overdue.length, ...odAll, undecided: undecidedOf(all.jobs), reviewQueue: reviewQueueOf(db), unreplied: unrepliedOf(db), dupPending: all.overview.dupPending, unknownMails: listMails(db).inbox.length,
      // 規則設定（第 5 題 a）：有設保存期限才列
      ...(POLICY.retention.months ? { retention: { months: POLICY.retention.months, count: retentionDue(db).length } } : {}),
    },
    channelGroups: rep.channelGroups, minSample: rep.minSample, metricLabel: rep.metricLabel, overdueDays: rep.overdueDays,
  };
}

/** 履歷覆核頁要處理的人數（左側徽章）：所有待覆核的人，含系統判定未達者（2026-12-15 依使用者要求；未達列在履歷覆核的另一張表）。 */
/** 已標決定、還沒勾「已回覆」的人數（依決定分）：履歷覆核的面試／備取／不適合子分頁的紅色數字，左側「履歷覆核」的數字也加上它（2026-12-16 依使用者要求：勾了已回覆才減少）。 */
export function unrepliedOf(db: DatabaseSync): Record<string, number> {
  const out: Record<string, number> = { 面試: 0, 備取: 0, 不適合: 0 };
  const rows = db.prepare(`SELECT m.decision d, COUNT(*) n FROM candidates c JOIN manual_review m ON m.candidate_key = c.candidate_key
    WHERE m.decision IN ('面試','備取','不適合') AND (m.replied_at IS NULL OR m.replied_at = '') GROUP BY m.decision`).all() as Array<{ d: string; n: number }>;
  for (const r of rows) out[r.d] = r.n;
  return out;
}
export function reviewQueueOf(db: DatabaseSync): number {
  const r = db.prepare(`SELECT COUNT(*) n FROM candidates c
    LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key
    WHERE (m.decision IS NULL OR m.decision = '')`).get() as { n: number };
  return r.n;
}
