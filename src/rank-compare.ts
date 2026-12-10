// 系統排序與人資決定的對照（2026-12-10 依使用者要求）：檢查系統的排序對人資實不實用。
// 系統順序＝履歷覆核的排序（符合 → 條件待確認 → 未達；同層加分高者先、同分先到先排），與 listJudgements 同一份資料。
// 只做對照、不改任何決定；含姓名，只在專員畫面顯示。
import type { DatabaseSync } from 'node:sqlite';
import { listJudgements } from './judgements.ts';

export interface RankCompareJob {
  code: string; title: string; total: number; decided: number;
  interview: number; backup: number; unsuitable: number;
  /** 系統前 N 名（N＝進面試人數）裡，有幾位人資也選了進面試。 */
  topHit: number;
  /** 各決定的人在系統順序裡的平均位置（1＝最前面）；沒有人就是 null。 */
  avgPos: { interview: number | null; backup: number | null; unsuitable: number | null };
  /** 對不上的人：人資選進面試但系統排在後段（未達、條件待確認或在前 N 名之外），或系統排前段（前 N 名）但人資標不適合。 */
  mismatches: Array<{ name: string; pos: number; status: string; decision: string; why: string }>;
}

const ST: Record<string, string> = { pass: '符合', pending: '條件待確認', fail: '未達' };

export function rankCompare(db: DatabaseSync): { jobs: RankCompareJob[] } {
  const jobs = listJudgements(db).jobs.map((j): RankCompareJob => {
    const rows = j.rows.map((r, i) => ({ ...r, pos: i + 1 }));
    const by = (d: string) => rows.filter((r) => r.decision === d);
    const avg = (xs: typeof rows): number | null => (xs.length ? Math.round((xs.reduce((n, r) => n + r.pos, 0) / xs.length) * 10) / 10 : null);
    const iv = by('進面試');
    const n = iv.length;
    const mismatches: RankCompareJob['mismatches'] = [];
    for (const r of rows) {
      if (r.decision === '進面試' && (r.status !== 'pass' || r.pos > n))
        mismatches.push({ name: r.name, pos: r.pos, status: ST[r.status], decision: r.decision, why: r.status !== 'pass' ? `系統判定${ST[r.status]}，人資仍選進面試` : `系統排第 ${r.pos}，在前 ${n} 名之外` });
      else if (r.decision === '不適合' && n > 0 && r.pos <= n)
        mismatches.push({ name: r.name, pos: r.pos, status: ST[r.status], decision: r.decision, why: `系統排在前 ${n} 名，人資標不適合` });
    }
    return {
      code: j.code, title: j.title, total: rows.length, decided: rows.filter((r) => r.decision).length,
      interview: n, backup: by('備取').length, unsuitable: by('不適合').length,
      topHit: rows.slice(0, n).filter((r) => r.decision === '進面試').length,
      avgPos: { interview: avg(iv), backup: avg(by('備取')), unsuitable: avg(by('不適合')) },
      mismatches: mismatches.sort((a, b) => a.pos - b.pos),
    };
  });
  return { jobs };
}
