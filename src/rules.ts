// 職缺條件規則（config/rules.json）。必要條件決定「符合／待確認／未達」；加分條件每條 1 分，只用來排序。
import { configFile } from './lib/config-dir.ts';
import { readFileSync } from 'node:fs';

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
  /** schedule：營業日（0＝週一 … 6＝週日）。只計算營業日的時數；只能在非營業日排班＝未達。不設＝每天都算（暫定）。 */
  businessDays?: number[];
  /** manual：一律「待確認」，需電話詢問；hintGroups 命中時只在依據裡引用，不改變狀態。 */
  question?: string;
  hintGroups?: string[][];
  showSchedule?: boolean;
}

/** weight：加分權重（2026-12-10 依使用者要求；不設＝1 分，排序與原本相同）。 */
export interface BonusRule { id: string; label: string; type: BonusType; groups?: string[][]; min?: number; weight?: number }
/** 個別職缺的覆核期限（2026-12-10 依使用者要求）：沒設＝用人資規則選項的天數與單位。 */
export interface JobOverdue { days?: number; unit?: 'calendar' | 'workday' }
/** closed：職缺已關閉（招滿或下架）→ 不再把其他職缺的應徵者推薦過來；原本投這個職缺的人仍照常判定（暫定）。
 *  overdue：這個職缺「履歷待覆核」的期限；reviewFields：履歷覆核時優先顯示的履歷欄位（RESUME_FIELD_KEYS）。 */
export interface JobRules { must: MustRule[]; bonus: BonusRule[]; closed?: boolean; overdue?: JobOverdue; reviewFields?: string[] }
/** 跨職缺推薦的「可能適合」層（暫定）：沒有未達、有待確認，且至少 minPassMust 條必要條件已符合。 */
export interface RecommendConfig { note?: string; possible?: { enabled?: boolean; minPassMust?: number } }
/** 人才庫回撈（暫定）：哪些人工決定算人才庫（預設備取、不適合）。 */
export interface TalentPoolConfig { note?: string; decisions?: string[] }
export interface RulesFile { version: number; provisional: boolean; note: string; jobs: Record<string, JobRules>; recommend?: RecommendConfig; talentPool?: TalentPoolConfig }

/** 覆核時可優先顯示的履歷欄位（key → 畫面名稱）。 */
export const RESUME_FIELDS: Array<[string, string]> = [
  ['residence', '居住地'], ['commute', '通勤（應徵者自填）'], ['screeningAnswer', '可排班時段（篩選題答案）'], ['availableDate', '可到職日'],
  ['desiredSalary', '期望待遇'], ['desiredLocation', '希望工作地點'], ['employmentStatus', '就業狀態'], ['fulltime', '正職年資'],
  ['education', '學歷'], ['experiences', '工作經歷'], ['skills', '技能'], ['certs', '證照'], ['languages', '語文能力'], ['portfolioUrls', '作品集'],
];
export const RESUME_FIELD_KEYS = RESUME_FIELDS.map(([k]) => k);
export const MUST_TYPES: MustType[] = ['years', 'keyword', 'license', 'schedule', 'manual'];
export const BONUS_TYPES: BonusType[] = ['keyword', 'toeic', 'weekday_daytime'];
const pos = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function validateRules(r: RulesFile): string[] {
  const errs: string[] = [];
  if (!r || typeof r.jobs !== 'object' || !r.jobs) return ['缺少 jobs'];
  for (const [job, def] of Object.entries(r.jobs)) {
    if (!Array.isArray(def?.must) || !Array.isArray(def?.bonus)) { errs.push(`${job}：缺少 must 或 bonus`); continue; }
    const ids = new Set<string>();
    for (const m of [...def.must, ...def.bonus]) {
      const at = `${job}/${m.id}`;
      if (!m.id) errs.push(`${job}：有條件缺少 id`);
      if (!m.label?.trim()) errs.push(`${at}：缺少名稱`);
      if (ids.has(m.id)) errs.push(`${at}：id 重複`);
      ids.add(m.id);
    }
    if (!def.must.length) errs.push(`${job}：至少要有一條必要條件`);
    if (def.overdue) {
      const o = def.overdue;
      if (o.days !== undefined && !(Number.isInteger(o.days) && o.days >= 1 && o.days <= 60)) errs.push(`${job}：覆核期限要是 1～60 的整數`);
      if (o.unit !== undefined && o.unit !== 'calendar' && o.unit !== 'workday') errs.push(`${job}：覆核期限的單位只能是日曆天或工作天`);
    }
    if (def.reviewFields !== undefined && (!Array.isArray(def.reviewFields) || def.reviewFields.some((f) => !RESUME_FIELD_KEYS.includes(f)))) errs.push(`${job}：覆核優先欄位有不認得的欄位`);
    for (const m of def.must) {
      const at = `${job}/${m.id}`;
      if (!MUST_TYPES.includes(m.type)) errs.push(`${at}：未知的類型 ${m.type}`);
      if (m.type === 'years' && !(pos(m.minYears) && m.groups?.length)) errs.push(`${at}：years 需要 minYears 與 groups`);
      if ((m.type === 'keyword' || m.type === 'license') && !m.groups?.length) errs.push(`${at}：需要 groups`);
      if (m.type === 'manual' && !m.question) errs.push(`${at}：manual 需要 question`);
      if (m.type === 'schedule' && !(pos(m.minWeeklyHours) && pos(m.minSessionHours))) errs.push(`${at}：schedule 需要 minWeeklyHours 與 minSessionHours`);
      if (m.groups?.some((g) => !Array.isArray(g) || !g.length || g.some((w) => typeof w !== 'string' || !w.trim()))) errs.push(`${at}：關鍵字組不可有空白`);
    }
    for (const b of def.bonus) {
      if (b.weight !== undefined && !(typeof b.weight === 'number' && Number.isFinite(b.weight) && b.weight > 0 && b.weight <= 10 && Math.round(b.weight * 10) === b.weight * 10)) errs.push(`${job}/${b.id}：權重要是 0.1～10（最多一位小數）`);
      if (!BONUS_TYPES.includes(b.type)) errs.push(`${job}/${b.id}：未知的類型 ${b.type}`);
      if (b.type === 'keyword' && !b.groups?.length) errs.push(`${job}/${b.id}：keyword 加分需要 groups`);
      if (b.type === 'toeic' && !pos(b.min)) errs.push(`${job}/${b.id}：toeic 加分需要 min`);
      if (b.groups?.some((g) => !Array.isArray(g) || !g.length || g.some((w) => typeof w !== 'string' || !w.trim()))) errs.push(`${job}/${b.id}：關鍵字組不可有空白`);
    }
  }
  return errs;
}

const DEFAULT_RULES_PATH = configFile('rules.json');
let rulesPath = DEFAULT_RULES_PATH;
/** 目前使用的規則檔路徑（測試可改成暫存檔，不動正式的 config/rules.json）。 */
export const getRulesPath = (): string => rulesPath;
export function setRulesPath(p: string | null): void { rulesPath = p ?? DEFAULT_RULES_PATH; }

export function loadRules(path = rulesPath): RulesFile {
  const r = JSON.parse(readFileSync(path, 'utf8')) as RulesFile;
  const errs = validateRules(r);
  if (errs.length) throw new Error(`規則檔有問題：\n- ${errs.join('\n- ')}`);
  return r;
}
