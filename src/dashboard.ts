// 儀表板（2026-12-07 依使用者提供的圖新增）：只放彙總數字，不含姓名與聯絡資料。
// 數字全部沿用週報的算法（buildReport），不另算一套：「全部」＝整段期間，「本週」＝週報的統計期間（統計截止日前 7 天）。
// 「待辦」是目前狀態，不受期間切換影響。
import type { DatabaseSync } from 'node:sqlite';
import { listMails } from './mails.ts';
import { POLICY } from './policy.ts';
import { retentionDue } from './retention.ts';
import { buildReport, type ChannelGroup } from './report.ts';
import { loadRules } from './rules.ts';

export type DashScope = 'all' | 'week';
export interface DashJob {
  code: string; title: string; closed: boolean; people: number;
  pass: number; pending: number; fail: number; unscored: number;
  interview: number; backup: number; unsuitable: number; recommendedIn: number;
}
export interface Dashboard {
  scope: DashScope; asOf: string; from: string | null; to: string | null;
  kpi: { people: number; resumes: number; pass: number; undecided: number; overdue: number; overdueWeek: number; overdueBacklog: number };
  jobs: DashJob[];
  /** 目前狀態（全部資料），不受期間切換影響。 */
  todo: { overdue: number; overdueWeek: number; overdueBacklog: number; undecided: number; dupPending: number; unknownMails: number; retention?: { months: number; count: number } };
  channelGroups: ChannelGroup[]; minSample: number; metricLabel: string; overdueDays: number;
}

const ALL = { from: '0000-01-01', to: '9999-12-31' };

export function buildDashboard(db: DatabaseSync, scope: DashScope = 'all'): Dashboard {
  const all = buildReport(db, ALL);
  const rep = scope === 'week' ? buildReport(db) : all;
  // 逾期分「本週收件」與「上週以前的積件」：用週報預設期間（基準日前 7 天）分，與週報一致
  const wk = scope === 'week' ? rep : buildReport(db);
  const od = { overdueWeek: wk.overview.overdueWeek, overdueBacklog: wk.overview.overdueBacklog };
  const rules = loadRules();
  const jobs = rep.jobs.map((j): DashJob => ({
    code: j.code, title: j.title, closed: !!rules.jobs[j.code]?.closed, people: j.people,
    pass: j.pass, pending: j.pending, fail: j.fail, unscored: Math.max(0, j.people - j.pass - j.pending - j.fail),
    interview: j.interview, backup: j.backup, unsuitable: j.unsuitable, recommendedIn: j.recommendedIn,
  }));
  const undecidedOf = (js: Array<{ people: number; interview: number; backup: number; unsuitable: number }>): number =>
    js.reduce((n, j) => n + j.people - j.interview - j.backup - j.unsuitable, 0);
  return {
    scope, asOf: rep.asOf, from: scope === 'week' ? rep.weekStart : null, to: scope === 'week' ? rep.weekEnd : null,
    kpi: {
      people: rep.overview.people, resumes: rep.overview.resumes,
      pass: jobs.reduce((n, j) => n + j.pass, 0), // 各職缺合計：同一人投兩個職缺都符合，各算 1
      undecided: undecidedOf(jobs), overdue: rep.overdue.length, ...od,
    },
    jobs,
    todo: {
      overdue: all.overdue.length, ...od, undecided: undecidedOf(all.jobs), dupPending: all.overview.dupPending, unknownMails: listMails(db).inbox.length,
      // 人資規則選項（第 5 題 a）：有設保存期限才列
      ...(POLICY.retention.months ? { retention: { months: POLICY.retention.months, count: retentionDue(db).length } } : {}),
    },
    channelGroups: rep.channelGroups, minSample: rep.minSample, metricLabel: rep.metricLabel, overdueDays: rep.overdueDays,
  };
}
