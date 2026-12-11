// 判定結果的查詢（給網頁「判定結果」分頁用）：每職缺的排名、必要條件逐條理由與引用、加分、人工標記、跨職缺推薦。
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { RESUME_FIELDS, loadRules } from './rules.ts';
import { talentDecisions, talentPool } from './talent.ts';
import type { TalentRow } from './talent.ts';
import type { BonusHit, MustResult } from './judge.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);

export interface JudgementRow {
  key: string; name: string; jobCode: string; channels: string[]; firstReceivedAt: string; submissions: number;
  status: 'pass' | 'pending' | 'fail'; rank: number | null; pendingRank: number | null; bonusCount: number; bonusTotal: number; rankReason: string;
  must: MustResult[]; bonus: BonusHit[]; relatedMonths: number | null; relatedConfirmedMonths: number | null; allFulltimeMonths: number; allTentativeCount: number;
  decision: string | null; reason: string; flags: Array<{ kind: string; level: string; text: string }>;
  /** 職缺尚未設定必要條件（整體列為條件待確認，交由人資確認）。 */ noMust: boolean;
}
export interface RecommendedRow {
  key: string; name: string; appliedJobs: string[]; targetJob: string; bonusCount: number; bonusTotal: number; must: MustResult[]; bonus: BonusHit[];
  /** recommend＝建議推薦（必要條件全符合）；possible＝可能適合（有待確認、無未達）。 */
  tier: 'recommend' | 'possible'; status: 'pass' | 'pending';
}
export interface JudgementsOut {
  rulesVersion: number; note: string;
  jobs: Array<{ code: string; title: string; closed: boolean; counts: { pass: number; pending: number; fail: number }; rows: JudgementRow[] }>;
  recommended: RecommendedRow[];
  /** 人才庫回撈：曾標備取／不適合、目前符合其他開放中職缺的人（暫定）。 */
  talent: TalentRow[]; talentDecisions: string[];
  rules: Record<string, { must: string[]; bonus: string[]; reviewFields: Array<[string, string]> }>;
}

export function listJudgements(db: DatabaseSync): JudgementsOut {
  const rules = loadRules();
  const rows = db.prepare(`
    SELECT e.*, c.name, c.channels, c.first_received_at, c.submission_count, c.other_jobs, c.job_code AS applied_job, m.decision, m.reason
    FROM evaluations e JOIN candidates c ON c.candidate_key = e.candidate_key
    LEFT JOIN manual_review m ON m.candidate_key = e.candidate_key
    WHERE e.kind = 'applied'
    ORDER BY e.job_code, CASE e.status WHEN 'pass' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, e.bonus_count DESC, c.first_received_at`).all() as Row[];
  const recs = db.prepare(`
    SELECT e.*, c.name, c.job_code AS applied_job, c.other_jobs FROM evaluations e JOIN candidates c ON c.candidate_key = e.candidate_key
    WHERE e.kind = 'recommended' ORDER BY e.job_code, CASE e.status WHEN 'pass' THEN 0 ELSE 1 END, e.bonus_count DESC, c.first_received_at`).all() as Row[];
  const jobs = JOBS.map((j) => {
    const mine = rows.filter((r) => r.job_code === j.code).map((r): JudgementRow => {
      const d = JSON.parse(r.detail as string) as { must: MustResult[]; bonus: BonusHit[]; relatedMonths: number | null; relatedConfirmedMonths?: number | null; allFulltimeMonths: number; allTentativeCount?: number; pendingRank?: number | null; flags?: JudgementRow['flags']; noMust?: boolean };
      return {
        key: r.candidate_key as string, name: r.name as string, jobCode: j.code, channels: arr(r.channels), firstReceivedAt: r.first_received_at as string,
        submissions: r.submission_count as number, status: r.status as JudgementRow['status'], rank: (r.rank as number) ?? null, pendingRank: d.pendingRank ?? null,
        bonusCount: r.bonus_count as number, bonusTotal: r.bonus_total as number, rankReason: (r.rank_reason as string) ?? '', must: d.must, bonus: d.bonus,
        relatedMonths: d.relatedMonths, relatedConfirmedMonths: d.relatedConfirmedMonths ?? d.relatedMonths, allFulltimeMonths: d.allFulltimeMonths, allTentativeCount: d.allTentativeCount ?? 0,
        decision: (r.decision as string) ?? null, reason: (r.reason as string) ?? '', flags: d.flags ?? [], noMust: !!d.noMust,
      };
    });
    const counts = { pass: 0, pending: 0, fail: 0 };
    for (const r of mine) counts[r.status]++;
    return { code: j.code, title: j.title, closed: !!rules.jobs[j.code]?.closed, counts, rows: mine };
  });
  const recommended = recs.map((r): RecommendedRow => {
    const d = JSON.parse(r.detail as string) as { must: MustResult[]; bonus: BonusHit[]; tier?: RecommendedRow['tier'] };
    const status = r.status as RecommendedRow['status'];
    return {
      key: r.candidate_key as string, name: r.name as string, appliedJobs: [r.applied_job as string, ...arr(r.other_jobs)], targetJob: r.job_code as string,
      bonusCount: r.bonus_count as number, bonusTotal: r.bonus_total as number, must: d.must, bonus: d.bonus, status, tier: d.tier ?? (status === 'pass' ? 'recommend' : 'possible'),
    };
  });
  return {
    rulesVersion: rules.version, note: rules.note, jobs, recommended, talent: talentPool(db, rules), talentDecisions: talentDecisions(rules),
    rules: Object.fromEntries(Object.entries(rules.jobs).map(([k, v]) => [k, { must: v.must.map((m) => m.label), bonus: v.bonus.map((b) => b.label + (b.weight && b.weight !== 1 ? `（${b.weight} 分）` : '')), reviewFields: (v.reviewFields ?? []).map((f): [string, string] => [f, RESUME_FIELDS.find(([x]) => x === f)?.[1] ?? f]) }])),
  };
}
