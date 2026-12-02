// 職缺條件規則（config/rules.json）。必要條件決定「符合／待確認／未達」；加分條件每條 1 分，只用來排序。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type MustType = 'years' | 'keyword' | 'license' | 'schedule' | 'manual';
export type BonusType = 'keyword' | 'toeic' | 'weekday_daytime';

export interface MustRule {
  id: string;
  label: string;
  type: MustType;
  /** 每一組至少命中一個詞，全部組都命中才算（years、keyword、license 使用）。 */
  groups?: string[][];
  /** years：經歷含這些字就不計入「相關」年資（仍計入全部正職年資）。 */
  exclude?: string[];
  minYears?: number;
  minWeeklyHours?: number;
  minSessionHours?: number;
  /** manual：一律「待確認」，需電話詢問；hintGroups 命中時只在依據裡引用，不改變狀態。 */
  question?: string;
  hintGroups?: string[][];
  showSchedule?: boolean;
}

export interface BonusRule { id: string; label: string; type: BonusType; groups?: string[][]; min?: number }
export interface JobRules { must: MustRule[]; bonus: BonusRule[] }
/** 跨職缺推薦的「可能適合」層（暫定）：沒有未達、有待確認，且至少 minPassMust 條必要條件已符合。 */
export interface RecommendConfig { note?: string; possible?: { enabled?: boolean; minPassMust?: number } }
export interface RulesFile { version: number; provisional: boolean; note: string; jobs: Record<string, JobRules>; recommend?: RecommendConfig }

export function validateRules(r: RulesFile): string[] {
  const errs: string[] = [];
  for (const [job, def] of Object.entries(r.jobs)) {
    const ids = new Set<string>();
    for (const m of [...def.must, ...def.bonus]) {
      const at = `${job}/${m.id}`;
      if (ids.has(m.id)) errs.push(`${at}：id 重複`);
      ids.add(m.id);
    }
    for (const m of def.must) {
      const at = `${job}/${m.id}`;
      if (m.type === 'years' && !(typeof m.minYears === 'number' && m.minYears > 0 && m.groups?.length)) errs.push(`${at}：years 需要 minYears 與 groups`);
      if ((m.type === 'keyword' || m.type === 'license') && !m.groups?.length) errs.push(`${at}：需要 groups`);
      if (m.type === 'manual' && !m.question) errs.push(`${at}：manual 需要 question`);
    }
    for (const b of def.bonus) if (b.type === 'keyword' && !b.groups?.length) errs.push(`${job}/${b.id}：keyword 加分需要 groups`);
  }
  return errs;
}

export function loadRules(path = fileURLToPath(new URL('../config/rules.json', import.meta.url))): RulesFile {
  const r = JSON.parse(readFileSync(path, 'utf8')) as RulesFile;
  const errs = validateRules(r);
  if (errs.length) throw new Error(`規則檔有問題：\n- ${errs.join('\n- ')}`);
  return r;
}
