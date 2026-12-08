// 人資規則選項（第 5 題 a，暫定）：沒錄取的人資料保存期限。預設 0＝不設期限（不提醒）。
// 只提醒專員，系統不會自己刪任何資料。以「人」合併（personGroupsOf），任一職缺被標「進面試」的人不列。
import type { DatabaseSync } from 'node:sqlite';
import { personGroupsOf } from './dupes.ts';
import { asOf } from './lib/exp.ts';
import { jobName } from './lib/jobs.ts';
import { POLICY } from './policy.ts';

export interface RetentionRow { name: string; jobs: string[]; last: string }

/** 基準日往前 months 個月的日期（YYYY-MM-DD；月底自動調整）。 */
export function monthsBefore(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const total = y * 12 + (m - 1) - months;
  const ny = Math.floor(total / 12), nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** 最後一次投遞早於「基準日－保存月數」、而且沒有被標進面試的人。 */
export function retentionDue(db: DatabaseSync, months: number = POLICY.retention.months): RetentionRow[] {
  if (!months) return [];
  const cutoff = monthsBefore(asOf(), months);
  const group = personGroupsOf(db);
  const rows = db.prepare(`SELECT c.candidate_key k, c.name, c.job_code, c.last_received_at last, m.decision FROM candidates c
    LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key`).all() as Array<Record<string, string | null>>;
  const people = new Map<string, { name: string; jobs: Set<string>; last: string; interview: boolean }>();
  for (const r of rows) {
    const p = group.get(r.k as string) ?? (r.k as string);
    const cur = people.get(p) ?? { name: (r.name as string) || '（無姓名）', jobs: new Set<string>(), last: '', interview: false };
    if (r.job_code) cur.jobs.add(jobName(r.job_code));
    if ((r.last ?? '') > cur.last) cur.last = r.last as string;
    if (r.decision === '進面試') cur.interview = true;
    people.set(p, cur);
  }
  return [...people.values()].filter((p) => !p.interview && p.last && p.last.slice(0, 10) < cutoff)
    .map((p) => ({ name: p.name, jobs: [...p.jobs], last: p.last.slice(0, 10) }))
    .sort((a, b) => a.last.localeCompare(b.last));
}
