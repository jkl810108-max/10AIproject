// 人才庫回撈（暫定，config/rules.json 的 talentPool）：
// - 名單：曾在任一職缺被您標「備取」或「不適合」的人，目前符合其他「開放中」職缺的全部必要條件（＝建議推薦）。
// - 主動提醒：在「評分條件設定」試算或儲存時（例如重新開放職缺、放寬條件），列出「原本不符合、依新條件變成符合」的這些人。
// 只提醒，不改任何人工決定與理由；同一人投多個職缺時，以「人」為單位合併。
import type { DatabaseSync } from 'node:sqlite';
import { personGroupsOf } from './dupes.ts';
import type { JudgeOutput, MustResult } from './judge.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import type { RulesFile } from './rules.ts';
import { POLICY } from './policy.ts';

type Row = Record<string, unknown>;
export interface PastDecision { job: string; decision: string; reason: string }
export interface TalentRow { key: string; name: string; targetJob: string; previous: PastDecision[]; must: MustResult[] }
export interface TalentAlert { name: string; job: string; via: 'applied' | 'other'; previous: PastDecision[] }

/** 哪些人工決定算「人才庫」（暫定，預設備取、不適合）。 */
export const talentDecisions = (rules: RulesFile): string[] => {
  const d = rules.talentPool?.decisions;
  return Array.isArray(d) && d.length ? d : ['備取', '不適合'];
};

/** 每個人（合併同一人的各職缺）過去被標的備取／不適合決定。 */
function pastDecisions(db: DatabaseSync, decisions: string[]): { root: (k: string) => string; byRoot: Map<string, PastDecision[]> } {
  const group = personGroupsOf(db);
  const root = (k: string): string => group.get(k) ?? k;
  const byRoot = new Map<string, PastDecision[]>();
  const rows = db.prepare(`SELECT m.candidate_key k, m.decision, m.reason, c.job_code FROM manual_review m JOIN candidates c ON c.candidate_key = m.candidate_key
    WHERE m.decision IN (${decisions.map(() => '?').join(',')}) ORDER BY c.job_code`).all(...decisions) as Row[];
  for (const r of rows) {
    const k = root(r.k as string);
    byRoot.set(k, [...(byRoot.get(k) ?? []), { job: r.job_code as string, decision: r.decision as string, reason: (r.reason as string) ?? '' }]);
  }
  return { root, byRoot };
}

/** 人才庫名單：曾標備取／不適合、目前符合其他開放中職缺（已關閉的職缺本來就不產生推薦）。 */
export function talentPool(db: DatabaseSync, rules: RulesFile): TalentRow[] {
  if (!POLICY.retention.talentPool) return []; // 人資規則選項（第 5 題 c）
  const { root, byRoot } = pastDecisions(db, talentDecisions(rules));
  if (!byRoot.size) return [];
  const recs = db.prepare(`SELECT e.candidate_key k, e.job_code, e.detail, c.name FROM evaluations e JOIN candidates c ON c.candidate_key = e.candidate_key
    WHERE e.kind = 'recommended' AND e.status = 'pass' ORDER BY e.job_code, c.first_received_at`).all() as Row[];
  const seen = new Set<string>();
  const out: TalentRow[] = [];
  for (const r of recs) {
    const k = root(r.k as string);
    const prev = byRoot.get(k);
    if (!prev || seen.has(k + '|' + r.job_code)) continue;
    seen.add(k + '|' + r.job_code);
    out.push({ key: r.k as string, name: r.name as string, targetJob: r.job_code as string, previous: prev, must: (JSON.parse(r.detail as string) as { must: MustResult[] }).must });
  }
  return out;
}

/** 主動提醒：改條件前後比較，列出「依新條件才變成符合」的備取／不適合者（原應徵職缺或其他職缺）。 */
export function newlyQualified(db: DatabaseSync, rules: RulesFile, before: JudgeOutput, after: JudgeOutput): TalentAlert[] {
  if (!POLICY.retention.talentPool) return []; // 人資規則選項（第 5 題 c）
  const { root, byRoot } = pastDecisions(db, talentDecisions(rules));
  if (!byRoot.size) return [];
  const passes = (o: JudgeOutput): Map<string, { key: string; job: string; via: TalentAlert['via'] }> => {
    const m = new Map<string, { key: string; job: string; via: TalentAlert['via'] }>();
    for (const a of o.applied) if (a.status === 'pass') m.set(root(a.candidateKey) + '|' + a.jobCode, { key: a.candidateKey, job: a.jobCode, via: 'applied' });
    for (const r of o.recommended) if (r.tier === 'recommend' && !m.has(root(r.candidateKey) + '|' + r.jobCode)) m.set(root(r.candidateKey) + '|' + r.jobCode, { key: r.candidateKey, job: r.jobCode, via: 'other' });
    return m;
  };
  const was = passes(before), now = passes(after);
  const names = new Map((db.prepare('SELECT candidate_key k, name FROM candidates').all() as Row[]).map((r) => [r.k as string, r.name as string]));
  const out: TalentAlert[] = [];
  for (const [id, x] of now) {
    if (was.has(id)) continue;
    const prev = byRoot.get(root(x.key));
    if (prev) out.push({ name: names.get(x.key) ?? '?', job: x.job, via: x.via, previous: prev });
  }
  return out.sort((a, b) => a.job.localeCompare(b.job) || a.name.localeCompare(b.name));
}

const jt = (code: string): string => jobName(code);
/** 提醒的一行文字（畫面與修改紀錄用）。 */
export const alertText = (a: TalentAlert): string =>
  `${jt(a.job)}：${a.name}（先前 ${a.previous.map((p) => `${jobName(p.job)} ${p.decision}`).join('、')}）${a.via === 'applied' ? '－原應徵的職缺，依新條件已符合' : '－符合這個職缺的全部必要條件'}`;
