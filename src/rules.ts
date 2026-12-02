// 規則檔格式與驗證。規則由招募專員在 config/rules.json 設定；程式本身不內建任何必要條件或權重。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type Role = 'must' | 'nice' | 'ignore' | 'unset';
export type CriterionType = 'education_level' | 'major' | 'fulltime_years' | 'keyword' | 'url_present' | 'license' | 'manual';
export type OnMissing = 'fail' | 'unknown';

export interface Criterion {
  id: string;
  label: string;
  source?: string; // 職缺說明原文
  note?: string; // 訪談或備註
  role: Role;
  type: CriterionType;
  /** 履歷沒有這項資訊時視為：fail（未達）或 unknown（待確認）。啟用的條件必須明確指定。 */
  onMissing?: OnMissing | null;
  level?: string; // education_level：專科｜大學｜碩士｜博士
  any?: string[]; // major / keyword / license：命中任一關鍵字即符合
  min?: number; // fulltime_years：最少年數（含）
  related?: string[] | null; // fulltime_years：只計與這些關鍵字相關的正職經歷；null = 任何正職
  exclude?: string[]; // fulltime_years：含這些字樣的經歷不計
  where?: Array<'experience' | 'skills' | 'certs' | 'languages' | 'freeText'>; // keyword 搜尋範圍
  question?: string; // manual：需要電話確認的問題
}

export type RankKey = 'must_pass_count' | 'nice_count' | 'fulltime_months' | 'received_at';

export interface RulesFile {
  version: number;
  ranking: { order: Array<{ key: RankKey; dir?: 'asc' | 'desc' }> };
  jobs: Record<string, { criteria: Criterion[] }>;
}

export const RANK_KEYS: RankKey[] = ['must_pass_count', 'nice_count', 'fulltime_months', 'received_at'];
const TYPES: CriterionType[] = ['education_level', 'major', 'fulltime_years', 'keyword', 'url_present', 'license', 'manual'];
const LEVELS = ['高中', '專科', '大學', '碩士', '博士'];

export function validateRules(r: RulesFile): string[] {
  const errs: string[] = [];
  for (const o of r.ranking?.order ?? []) if (!RANK_KEYS.includes(o.key)) errs.push(`排序鍵 ${o.key} 不存在，可用：${RANK_KEYS.join('、')}`);
  for (const [job, def] of Object.entries(r.jobs)) {
    const ids = new Set<string>();
    for (const c of def.criteria) {
      const at = `${job}/${c.id}`;
      if (ids.has(c.id)) errs.push(`${at}：id 重複`);
      ids.add(c.id);
      if (!TYPES.includes(c.type)) errs.push(`${at}：type「${c.type}」不存在`);
      if (!['must', 'nice', 'ignore', 'unset'].includes(c.role)) errs.push(`${at}：role 必須是 must / nice / ignore / unset`);
      if (c.role !== 'must' && c.role !== 'nice') continue; // 只驗證啟用中的條件
      if (c.type !== 'manual' && c.onMissing !== 'fail' && c.onMissing !== 'unknown') errs.push(`${at}：請指定 onMissing（履歷沒寫時算 fail 未達，或 unknown 待確認）`);
      if (c.type === 'education_level' && !LEVELS.includes(c.level ?? '')) errs.push(`${at}：level 必須是 ${LEVELS.join('／')}`);
      if (['major', 'keyword', 'license'].includes(c.type) && !c.any?.length) errs.push(`${at}：需要 any 關鍵字清單`);
      if (c.type === 'fulltime_years' && !(typeof c.min === 'number' && c.min > 0)) errs.push(`${at}：需要 min（年）`);
      if (c.type === 'manual' && !c.question) errs.push(`${at}：manual 需要 question`);
    }
  }
  return errs;
}

export function loadRules(path = fileURLToPath(new URL('../config/rules.json', import.meta.url))): RulesFile {
  const r = JSON.parse(readFileSync(path, 'utf8')) as RulesFile;
  const errs = validateRules(r);
  if (errs.length) throw new Error(`規則檔有問題：\n- ${errs.join('\n- ')}`);
  return r;
}

export const activeCriteria = (r: RulesFile, job: string): Criterion[] =>
  (r.jobs[job]?.criteria ?? []).filter((c) => c.role === 'must' || c.role === 'nice');

/** 該職缺是否已設定至少一條必要條件；沒有就不評分。 */
export const jobHasRules = (r: RulesFile, job: string): boolean => activeCriteria(r, job).some((c) => c.role === 'must');
