// 「評分設定」分頁：在網頁上調整系統計算評分用的所有設定，並可新增職缺。
// 一次編輯、一起儲存的四個設定檔：
//   config/jobs.json      職缺基本資料（名稱、全職／兼職、對應關鍵字、薪資範圍、地點）——匯入時用來把履歷對應到職缺；旗標用薪資與全職／兼職
//   config/rules.json     各職缺的必要條件與加分條件、開放／關閉、跨職缺推薦門檻、人才庫的決定
//   config/synonyms.json  判定用的同義詞表
//   config/flags.json     旗標（住得遠的縣市範圍、可北上的字詞）
// - 儲存前必填修改原因；四個檔的舊版一起備份到 data/rules-history/，可隨時還原；每次修改留紀錄（log.jsonl）。
// - 可以新增職缺，也可以刪除職缺（2026-12-08 依使用者要求；刪除前試算會列出受影響的投遞與覆核紀錄）。只是暫停招募請設「已關閉」。
// - 儲存後：職缺新增、對應關鍵字或全職／兼職有改 → 從專案內的信件副本重新匯入（重新對應職缺）；其餘只重算判定。
//   兩種都不動人工覆核、理由與其他人工表。
// - 規則一律標「暫定」（provisional: true）。
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { BONUS_TYPES, MUST_TYPES, RESUME_FIELDS, RESUME_FIELD_KEYS, getRulesPath, loadRules, validateRules } from './rules.ts';
import type { BonusRule, JobRules, MustRule, RulesFile } from './rules.ts';
import { judgeAll, loadJudgeViews, rescore } from './judge.ts';
import type { JudgeOutput } from './judge.ts';
import { JOBS, getJobsPath, jobName, loadJobsFile, matchJob, reloadJobs } from './lib/jobs.ts';
import type { JobDef, JobsFile } from './lib/jobs.ts';
import { getSynonyms, getSynonymsPath, loadSynonyms, reloadSynonyms, setSynonyms } from './lib/synonyms.ts';
import type { SynonymFile, SynonymSet } from './lib/synonyms.ts';
import { getFlagsPath, loadFlags, reloadFlags } from './flags.ts';
import type { FlagConfig } from './flags.ts';
import { DECISIONS } from './review.ts';
import { importInbox, inboxDirOf } from './pipeline.ts';
import { REPORT_CONFIG } from './settings.ts';
import { POLICY } from './policy.ts';
import { alertText, newlyQualified, talentDecisions } from './talent.ts';

export interface JobCounts { pass: number; pending: number; fail: number; recommend: number; possible: number }
export type Counts = Record<string, JobCounts>;
export interface HistoryEntry { at: string; fromVersion: number; toVersion: number; reason: string; changes: string[]; backup: string; restoredFrom?: string; talent?: string[]; reimported?: boolean; before?: Counts; after?: Counts; moves?: string[] }
/** jobs＝各職缺的條件（沿用舊名）；其餘沒送就維持目前的設定。 */
export interface RulesEditInput { jobs?: unknown; jobDefs?: unknown; synonyms?: unknown; flags?: unknown; recommend?: unknown; talentPool?: unknown; baseVersion?: unknown; reason?: unknown }
type Fail = { ok: false; error: string; errors?: string[] };
export interface Settings { rules: RulesFile; jobs: JobsFile; synonyms: SynonymFile; flags: FlagConfig }

export const JOB_TYPES = ['全職', '兼職'];
export const SALARY_UNITS = ['月薪', '底薪', '時薪'];
/** 人才庫可選的決定（面試的人不算人才庫）。 */
export const TALENT_OPTIONS: string[] = DECISIONS.filter((d) => d !== '面試');

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const words = (v: unknown, max = 60): string[] => (Array.isArray(v) ? [...new Set(v.map((w) => str(w, max)).filter(Boolean))] : []);
const groupsOf = (v: unknown): string[][] => (Array.isArray(v) ? v.map((g) => words(g)).filter((g) => g.length) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** 內容比較（不管欄位順序與排版）。 */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** 只保留各類型會用到的欄位，其他一律丟掉（不信任瀏覽器送來的內容）。 */
function cleanMust(x: Record<string, unknown>): MustRule {
  const type = MUST_TYPES.includes(x.type as MustRule['type']) ? (x.type as MustRule['type']) : ('' as MustRule['type']);
  const m: MustRule = { id: str(x.id, 40), label: str(x.label), type };
  if (type === 'years') { m.groups = groupsOf(x.groups); m.exclude = words(x.exclude); m.minYears = num(x.minYears); }
  if (type === 'keyword' || type === 'license') m.groups = groupsOf(x.groups);
  if (type === 'schedule') { m.minWeeklyHours = num(x.minWeeklyHours); m.minSessionHours = num(x.minSessionHours); m.question = str(x.question) || undefined; m.showSchedule = true;
    const bd = Array.isArray(x.businessDays) ? [...new Set((x.businessDays as unknown[]).filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))].sort() : [];
    if (bd.length && bd.length < 7) m.businessDays = bd; }
  if (type === 'manual') { m.question = str(x.question); const h = groupsOf(x.hintGroups); if (h.length) m.hintGroups = h; }
  return m;
}
function cleanBonus(x: Record<string, unknown>): BonusRule {
  const type = BONUS_TYPES.includes(x.type as BonusRule['type']) ? (x.type as BonusRule['type']) : ('' as BonusRule['type']);
  const b: BonusRule = { id: str(x.id, 40), label: str(x.label), type };
  if (type === 'keyword') b.groups = groupsOf(x.groups);
  if (type === 'toeic') b.min = num(x.min);
  // 權重：1 分（預設）不寫進檔案，排序與原本相同
  const w = num(x.weight);
  if (w !== undefined && w !== 1) b.weight = w;
  return b;
}

/** 條件沒有 id（新增的）就產生一個不重複的 id。 */
function fillIds(def: JobRules): void {
  const used = new Set([...def.must, ...def.bonus].map((r) => r.id).filter(Boolean));
  let n = 1;
  for (const r of [...def.must, ...def.bonus]) {
    if (r.id && /^[\w-]+$/.test(r.id)) continue;
    while (used.has(`c${n}`)) n++;
    r.id = `c${n}`; used.add(r.id);
  }
}

export function currentSettings(): Settings {
  return { rules: loadRules(), jobs: loadJobsFile(), synonyms: loadSynonyms(), flags: loadFlags() };
}

/** 職缺基本資料：可新增（代碼 J＋數字、不可重複）、可刪除（至少保留一個職缺）。 */
function buildJobDefs(input: unknown, current: JobDef[], errs: string[]): JobDef[] {
  if (input === undefined) return current;
  if (!Array.isArray(input)) { errs.push('職缺資料格式不正確'); return current; }
  const out: JobDef[] = [];
  const codes = new Set<string>(), titles = new Set<string>();
  const kwOwner = new Map<string, string>();
  const titleOf = new Map<string, string>();
  for (const raw of input.slice(0, 60)) {
    const x = obj(raw);
    const code = str(x.code, 8).toUpperCase();
    const old = current.find((j) => j.code === code);
    const at = str(x.title) || '未命名的新職缺'; // 訊息只寫職缺名稱，代碼不顯示給使用者
    titleOf.set(code, at);
    if (!/^J\d{2,3}$/.test(code)) { errs.push(`${at}：職缺代碼要是 J 加數字（例如 J08）`); continue; }
    if (codes.has(code)) { errs.push(`${at}：職缺代碼重複`); continue; }
    codes.add(code);
    const title = str(x.title, 60);
    if (!title) errs.push(`${at}：請填寫職缺名稱`);
    else if (titles.has(title)) errs.push(`職缺名稱「${title}」重複`);
    titles.add(title);
    const type = str(x.type, 10);
    if (!JOB_TYPES.includes(type)) errs.push(`${at}：請選擇全職或兼職`);
    const keywords = words(x.keywords, 40);
    if (!keywords.length) errs.push(`${at}：請填寫至少一個「對應關鍵字」（應徵職務文字含這些字，才會歸到這個職缺）`);
    for (const k of keywords) {
      const key = k.replace(/\s+/g, '');
      const other = kwOwner.get(key);
      if (other && other !== code) errs.push(`${at}：對應關鍵字「${k}」與「${titleOf.get(other) ?? other}」重複，履歷會無法分辨`);
      kwOwner.set(key, code);
    }
    const s = obj(x.salary);
    const unit = str(s.unit, 10), min = num(s.min), max = num(s.max);
    if (!SALARY_UNITS.includes(unit)) errs.push(`${at}：請選擇計薪方式`);
    if (!(min !== undefined && max !== undefined && min > 0 && max >= min)) errs.push(`${at}：薪資範圍要填正數，且最高不低於最低`);
    out.push({ code, title, type, keywords, salary: { unit, min: min ?? 0, max: max ?? 0 }, location: str(x.location, 80), mustHave: old?.mustHave ?? [], niceToHave: old?.niceToHave ?? [] });
  }
  if (!out.length && !errs.length) errs.push('至少要保留一個職缺');
  return out;
}

function buildSynonyms(input: unknown, current: SynonymFile, errs: string[]): SynonymFile {
  if (input === undefined) return current;
  if (!Array.isArray(input)) { errs.push('同義詞表格式不正確'); return current; }
  const sets: SynonymSet[] = [];
  const names = new Set<string>();
  input.slice(0, 200).forEach((raw, i) => {
    const x = obj(raw);
    const name = str(x.name, 60), ws = words(x.words);
    if (!name && !ws.length) return; // 整列空白就略過
    const at = `同義詞第 ${i + 1} 組${name ? `「${name}」` : ''}`;
    if (!name) errs.push(`${at}：請填寫組名`);
    else if (names.has(name)) errs.push(`${at}：組名重複`);
    names.add(name);
    if (ws.length < 2) errs.push(`${at}：至少要有兩個詞`);
    sets.push({ name, words: ws });
  });
  return { ...current, provisional: true, sets };
}

function buildFlags(input: unknown, current: FlagConfig, errs: string[]): FlagConfig {
  if (input === undefined) return current;
  const x = obj(input);
  const commuteOk = words(x.commuteOk, 20), commuteOkParttime = words(x.commuteOkParttime, 20), northPhrases = words(x.northPhrases, 30);
  if (!commuteOk.length) errs.push('旗標：全職的通勤範圍至少要有一個縣市');
  if (!commuteOkParttime.length) errs.push('旗標：兼職的通勤範圍至少要有一個縣市');
  return { ...current, provisional: true, commuteOk, commuteOkParttime, northPhrases };
}

function buildRecommendTalent(input: RulesEditInput, current: RulesFile, maxMust: number, errs: string[]): Pick<RulesFile, 'recommend' | 'talentPool'> {
  let recommend = current.recommend, talentPool = current.talentPool;
  if (input.recommend !== undefined) {
    const p = obj(obj(input.recommend).possible);
    const enabled = p.enabled !== false;
    const minPassMust = num(p.minPassMust);
    if (enabled && !(minPassMust !== undefined && Number.isInteger(minPassMust) && minPassMust >= 1 && minPassMust <= Math.max(1, maxMust))) errs.push(`跨職缺推薦：「可能適合」至少已符合幾條必要條件，要填 1 到 ${Math.max(1, maxMust)} 的整數`);
    recommend = { ...(current.recommend ?? {}), possible: { enabled, minPassMust: minPassMust ?? current.recommend?.possible?.minPassMust ?? 1 } };
  }
  if (input.talentPool !== undefined) {
    const d = words(obj(input.talentPool).decisions, 10).filter((x) => TALENT_OPTIONS.includes(x));
    if (!d.length) errs.push('人才庫：至少要勾一種決定（備取或不適合）');
    talentPool = { ...(current.talentPool ?? {}), decisions: d };
  }
  return { recommend, talentPool };
}

/** 把瀏覽器送來的設定整理成四個設定檔的內容並檢查；有錯就全部不存。 */
export function buildSettings(input: RulesEditInput, current: Settings): { ok: true; settings: Settings } | Fail {
  const errs: string[] = [];
  const jobDefs = buildJobDefs(input.jobDefs, current.jobs.jobs, errs);
  const jobsIn = input.jobs;
  if (!jobsIn || typeof jobsIn !== 'object' || Array.isArray(jobsIn)) return { ok: false, error: '沒有收到條件內容' };
  const codes = jobDefs.map((j) => j.code);
  const keys = Object.keys(jobsIn);
  const extra = keys.filter((k) => !codes.includes(k));
  if (extra.length) errs.push(`條件裡有不存在的職缺：${extra.join('、')}`);
  const out: Record<string, JobRules> = {};
  for (const c of codes) {
    const d = (jobsIn as Record<string, { must?: unknown; bonus?: unknown; closed?: unknown; overdue?: unknown; reviewFields?: unknown }>)[c];
    if (!d) { errs.push(`${c}：缺少條件`); continue; }
    const must = Array.isArray(d.must) ? d.must.slice(0, 20).map((x) => cleanMust(obj(x))) : [];
    const bonus = Array.isArray(d.bonus) ? d.bonus.slice(0, 30).map((x) => cleanBonus(obj(x))) : [];
    out[c] = d.closed === true ? { closed: true, must, bonus } : { must, bonus };
    // 個別職缺的覆核期限（沒填＝用規則設定）與覆核優先欄位
    const od = obj(d.overdue);
    const days = num(od.days);
    const unit = od.unit === 'calendar' || od.unit === 'workday' ? od.unit : undefined;
    if (days !== undefined || unit) out[c].overdue = { ...(days !== undefined ? { days } : {}), ...(unit ? { unit } : {}) };
    if (Array.isArray(d.reviewFields)) {
      const rf = [...new Set(d.reviewFields.filter((f): f is string => typeof f === 'string' && RESUME_FIELD_KEYS.includes(f)))].slice(0, 8);
      if (rf.length) out[c].reviewFields = rf;
    }
    fillIds(out[c]);
  }
  const maxMust = Math.max(1, ...Object.values(out).map((d) => d.must.length));
  const rt = buildRecommendTalent(input, current.rules, maxMust, errs);
  const rules: RulesFile = { ...current.rules, ...rt, provisional: true, jobs: out };
  if (!rt.recommend) delete rules.recommend;
  if (!rt.talentPool) delete rules.talentPool;
  const synonyms = buildSynonyms(input.synonyms, current.synonyms, errs);
  const flags = buildFlags(input.flags, current.flags, errs);
  errs.push(...validateRules(rules).map(friendly(rules, jobDefs)));
  if (errs.length) return { ok: false, error: '設定有問題，尚未儲存', errors: errs };
  return { ok: true, settings: { rules, jobs: { ...current.jobs, jobs: jobDefs }, synonyms, flags } };
}

/** 把驗證訊息裡的 id 換成條件名稱，讓使用者看得懂。 */
function friendly(r: RulesFile, jobDefs: JobDef[]): (e: string) => string {
  const TYPE: Record<string, string> = { years: '年資', keyword: '關鍵字', license: '證照', schedule: '排班', manual: '電話確認' };
  const jt = (c: string) => jobDefs.find((j) => j.code === c)?.title || '新職缺';
  return (e) => {
    const whole = /^(J\d+)：(.*)$/.exec(e);
    if (whole) return `${jt(whole[1])}：${whole[2]}`;
    const m = /^(J\d+)\/([^：]*)：(.*)$/.exec(e);
    if (!m) return e;
    const job = r.jobs[m[1]];
    const rule = job && [...job.must, ...job.bonus].find((x) => x.id === m[2]);
    const msg = m[3].replace('years 需要 minYears 與 groups', '年資條件需要「至少幾年」與關鍵字').replace('需要 groups', '需要至少一組關鍵字')
      .replace('manual 需要 question', '電話確認條件需要填「要問的問題」').replace('schedule 需要 minWeeklyHours 與 minSessionHours', '排班條件需要每週與每次的時數')
      .replace('toeic 加分需要 min', '多益加分需要分數門檻').replace('keyword 加分需要 groups', '需要至少一組關鍵字').replace(/未知的類型.*/, '請選擇類型');
    return `${jt(m[1])}「${rule?.label || TYPE[rule?.type ?? ''] || '（未命名）'}」：${msg}`;
  };
}

export function countsOf(out: JudgeOutput, codes: string[] = JOBS.map((j) => j.code)): Counts {
  const c: Counts = {};
  for (const code of codes) c[code] = { pass: 0, pending: 0, fail: 0, recommend: 0, possible: 0 };
  for (const a of out.applied) c[a.jobCode] && c[a.jobCode][a.status]++;
  for (const r of out.recommended) c[r.jobCode] && c[r.jobCode][r.tier]++;
  return c;
}

/** 每位應徵者在原應徵職缺的狀態或名次有變動的，列出來（加分條件只影響名次，人數看不出差別）。 */
export function rankChanges(db: DatabaseSync, a: JudgeOutput, b: JudgeOutput): string[] {
  const LABEL: Record<string, string> = { pass: '符合', pending: '條件待確認', fail: '未達' };
  const names = new Map((db.prepare('SELECT candidate_key k, name FROM candidates').all() as Array<{ k: string; name: string }>).map((r) => [r.k, r.name]));
  const pos = (r: { status: string; rank: number | null; pendingRank: number | null }) => r.status === 'pass' ? `符合第 ${r.rank} 名` : r.status === 'pending' ? `條件待確認（待${r.pendingRank}）` : LABEL[r.status];
  const old = new Map(a.applied.map((r) => [r.jobCode + '|' + r.candidateKey, r]));
  const out: Array<[string, number, string]> = [];
  for (const r of b.applied) {
    const o = old.get(r.jobCode + '|' + r.candidateKey);
    const after = pos(r);
    if (!o) { out.push([r.jobCode, r.rank ?? 999, `${jobName(r.jobCode)} ${names.get(r.candidateKey) ?? '?'}：新對應到這個職缺，${after}`]); continue; }
    const before = pos(o);
    if (before !== after) out.push([r.jobCode, r.rank ?? 999, `${jobName(r.jobCode)} ${names.get(r.candidateKey) ?? '?'}：${before} → ${after}`]);
  }
  return out.sort((x, y) => x[0].localeCompare(y[0]) || x[1] - y[1]).map((x) => x[2]);
}

/** 列出改了哪些條件（給紀錄與畫面看）。 */
export function diffRules(a: RulesFile, b: RulesFile): string[] {
  const out: string[] = [];
  const sig = (r: MustRule | BonusRule): string => canon({ ...r, id: undefined, label: undefined }); // 不管欄位順序
  for (const code of Object.keys(b.jobs)) {
    if (!a.jobs[code]) continue; // 新職缺在 diffSettings 另外列
    const ca = !!a.jobs[code]?.closed, cb = !!b.jobs[code]?.closed;
    if (ca !== cb) out.push(cb ? `${jobName(code)} 改為已關閉（不再接受其他職缺應徵者的推薦）` : `${jobName(code)} 重新開放（恢復接受跨職缺推薦）`);
    const odText = (o: JobRules['overdue']): string => (o?.days || o?.unit ? `${o.days ?? '預設天數'} 個${o.unit === 'workday' ? '工作天' : o.unit === 'calendar' ? '日曆天' : '（預設單位）'}` : '用規則設定的設定');
    if (canon(a.jobs[code]?.overdue ?? null) !== canon(b.jobs[code]?.overdue ?? null)) out.push(`${jobName(code)} 覆核期限：${odText(a.jobs[code]?.overdue)} → ${odText(b.jobs[code]?.overdue)}`);
    const rfText = (x?: string[]): string => (x?.length ? x.map((k) => RESUME_FIELDS.find(([f]) => f === k)?.[1] ?? k).join('、') : '（未指定）');
    if ((a.jobs[code]?.reviewFields ?? []).join() !== (b.jobs[code]?.reviewFields ?? []).join()) out.push(`${jobName(code)} 覆核優先欄位：${rfText(a.jobs[code]?.reviewFields)} → ${rfText(b.jobs[code]?.reviewFields)}`);
    for (const kind of ['must', 'bonus'] as const) {
      const name = kind === 'must' ? '必要條件' : '加分條件';
      const A = a.jobs[code]?.[kind] ?? [], B = b.jobs[code]?.[kind] ?? [];
      for (const r of B) {
        const old = (A as Array<MustRule | BonusRule>).find((x) => x.id === r.id);
        if (!old) out.push(`${jobName(code)} 新增${name}「${r.label}」`);
        else if (old.label !== r.label || sig(old) !== sig(r)) out.push(`${jobName(code)} 修改${name}「${old.label}」${old.label !== r.label ? `→「${r.label}」` : ''}`);
      }
      for (const r of A) if (!(B as Array<MustRule | BonusRule>).some((x) => x.id === r.id)) out.push(`${jobName(code)} 刪除${name}「${r.label}」`);
      const order = (xs: Array<{ id: string }>) => xs.map((x) => x.id).filter((id) => A.some((y) => y.id === id) && B.some((y) => y.id === id)).join();
      if (order(A) !== order(B)) out.push(`${jobName(code)} 調整${name}順序`);
    }
  }
  return out;
}

/** 四個設定檔的所有差異（職缺、條件、推薦門檻、人才庫、同義詞、旗標）。 */
export function diffSettings(a: Settings, b: Settings): string[] {
  const out: string[] = [];
  const FIELD: Array<[keyof JobDef, string]> = [['title', '名稱'], ['type', '全職／兼職'], ['keywords', '對應關鍵字'], ['salary', '薪資範圍'], ['location', '工作地點']];
  for (const j of b.jobs.jobs) {
    const o = a.jobs.jobs.find((x) => x.code === j.code);
    if (!o) {
      const r = b.rules.jobs[j.code];
      out.push(`新增職缺「${j.title}」（${j.type}；必要條件 ${r?.must.length ?? 0} 條、加分條件 ${r?.bonus.length ?? 0} 條${r?.closed ? '；已關閉' : ''}）`);
      continue;
    }
    const changed = FIELD.filter(([k]) => !same(o[k], j[k])).map(([, t]) => t);
    if (changed.length) out.push(`${o.title || j.title} 修改職缺資料：${changed.join('、')}${o.title !== j.title ? `（「${o.title}」→「${j.title}」）` : ''}`);
  }
  for (const o of a.jobs.jobs) if (!b.jobs.jobs.some((x) => x.code === o.code)) out.push(`刪除職缺「${o.title}」`);
  out.push(...diffRules(a.rules, b.rules));
  const pa = a.rules.recommend?.possible, pb = b.rules.recommend?.possible;
  if (!same(pa, pb)) out.push(pb?.enabled === false ? '跨職缺推薦：不再列「可能適合」' : `跨職缺推薦：「可能適合」改為至少已符合 ${pb?.minPassMust ?? 1} 條必要條件${pa?.enabled === false ? '（重新列出）' : ''}`);
  if (!same(talentDecisions(a.rules), talentDecisions(b.rules))) out.push(`人才庫：改為曾標「${talentDecisions(b.rules).join('」或「')}」的人`);
  const sa = a.synonyms.sets, sb = b.synonyms.sets;
  for (const s of sb) {
    const o = sa.find((x) => x.name === s.name);
    if (!o) out.push(`同義詞：新增「${s.name}」（${s.words.join('、')}）`);
    else if (!same(o.words, s.words)) out.push(`同義詞：修改「${s.name}」（${s.words.join('、')}）`);
  }
  for (const s of sa) if (!sb.some((x) => x.name === s.name)) out.push(`同義詞：刪除「${s.name}」`);
  const FL: Array<[keyof FlagConfig, string]> = [['commuteOk', '全職通勤範圍'], ['commuteOkParttime', '兼職通勤範圍'], ['northPhrases', '可北上字詞']];
  for (const [k, t] of FL) if (!same(a.flags[k], b.flags[k])) out.push(`旗標：${t}改為 ${(b.flags[k] as string[]).join('、') || '（無）'}`);
  return out;
}

/** 新增或刪除職缺、或對應關鍵字／全職兼職有改 → 履歷要重新對應職缺（重新匯入）。 */
export function needsRemap(a: Settings, b: Settings): boolean {
  if (a.jobs.jobs.some((o) => !b.jobs.jobs.some((x) => x.code === o.code))) return true;
  return b.jobs.jobs.some((j) => {
    const o = a.jobs.jobs.find((x) => x.code === j.code);
    return !o || !same(o.keywords, j.keywords) || o.type !== j.type;
  });
}

/** 暫時套用另一份職缺清單與同義詞表來計算（同步執行，算完立即還原），試算時用。 */
function withSettings<T>(s: Settings, fn: () => T): T {
  const jobs = [...JOBS], syn = getSynonyms();
  JOBS.splice(0, JOBS.length, ...s.jobs.jobs);
  setSynonyms(s.synonyms.sets);
  try { return fn(); } finally { JOBS.splice(0, JOBS.length, ...jobs); setSynonyms(syn); }
}

/** 試算：哪些投遞的職缺對應會改變（例如新增職缺後，原本「未對應」的履歷改歸到新職缺）。 */
function remapPreview(db: DatabaseSync, next: Settings): string[] {
  const rows = db.prepare('SELECT s.job_title_raw raw, e.subject subj FROM submissions s JOIN emails e ON e.file = s.file').all() as Array<{ raw: string | null; subj: string | null }>;
  const map = () => rows.map((r) => { const c = matchJob(r.raw ?? '') ?? matchJob(r.subj ?? ''); return c ? jobName(c) : '未對應'; });
  const before = map();
  const after = withSettings(next, map);
  const n = new Map<string, number>();
  before.forEach((b, i) => { if (b !== after[i]) { const k = `${b} → ${after[i]}`; n.set(k, (n.get(k) ?? 0) + 1); } });
  return [...n].map(([k, c]) => `${k}：${c} 筆投遞`);
}

function formatJobs(f: JobsFile): string {
  const head = Object.entries(f).filter(([k]) => k !== 'jobs').map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const line = (j: JobDef) => `    ${JSON.stringify(j).replace(/":/g, '": ').replace(/,"/g, ', "').replace(/^\{/, '{ ').replace(/\}$/, ' }')}`;
  return `{\n${head.map((h) => h + ',\n').join('')}  "jobs": [\n${f.jobs.map(line).join(',\n')}\n  ]\n}\n`;
}
function formatSynonyms(f: SynonymFile): string {
  const head = Object.entries(f).filter(([k]) => k !== 'sets').map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  return `{\n${head.map((h) => h + ',\n').join('')}  "sets": [\n${f.sets.map((s) => `    { "name": ${JSON.stringify(s.name)}, "words": ${JSON.stringify(s.words).replace(/","/g, '", "')} }`).join(',\n')}\n  ]\n}\n`;
}
function formatFlags(f: FlagConfig): string {
  return `{\n${Object.entries(f).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v).replace(/","/g, '", "')}`).join(',\n')}\n}\n`;
}

/** 規則檔排版：每條條件一行，方便人工閱讀與 git 比對。 */
export function formatRules(r: RulesFile): string {
  const head = Object.entries(r).filter(([k]) => k !== 'jobs').map(([k, v]) => `  ${JSON.stringify(k)}: ${k === 'recommend' ? JSON.stringify(v, null, 2).replace(/\n/g, '\n  ') : JSON.stringify(v)}`);
  const jobs = Object.entries(r.jobs).map(([code, d]) => {
    const list = (xs: unknown[]) => (xs.length ? `[\n${xs.map((x) => `        ${JSON.stringify(x).replace(/":/g, '": ').replace(/,"/g, ', "').replace(/^\{/, '{ ').replace(/\}$/, ' }')}`).join(',\n')}\n      ]` : '[]');
    const one = (v: unknown): string => JSON.stringify(v).replace(/":/g, '": ').replace(/,"/g, ', "');
    const extra = (d.overdue ? `      "overdue": ${one(d.overdue)},\n` : '') + (d.reviewFields ? `      "reviewFields": ${one(d.reviewFields)},\n` : '');
    return `    ${JSON.stringify(code)}: {\n${d.closed ? '      "closed": true,\n' : ''}${extra}      "must": ${list(d.must)},\n      "bonus": ${list(d.bonus)}\n    }`;
  });
  return `{\n${head.join(',\n')},\n  "jobs": {\n${jobs.join(',\n')}\n  }\n}\n`;
}

const stamp = (d = new Date()): string => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const FILES = () => [['rules.json', getRulesPath()], ['jobs.json', getJobsPath()], ['synonyms.json', getSynonymsPath()], ['flags.json', getFlagsPath()]] as const;

function readLog(dir: string): HistoryEntry[] {
  const f = join(dir, 'log.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as HistoryEntry]; } catch { return []; } }).reverse();
}

export function getRulesForEdit(historyDir: string) {
  const s = currentSettings();
  return {
    version: s.rules.version,
    jobs: s.jobs.jobs.map((j) => ({ code: j.code, title: j.title, type: j.type, keywords: j.keywords, salary: j.salary, location: j.location })),
    rules: s.rules.jobs,
    recommend: { possible: { enabled: s.rules.recommend?.possible?.enabled !== false, minPassMust: s.rules.recommend?.possible?.minPassMust ?? 1 } },
    talentPool: { decisions: talentDecisions(s.rules) },
    synonyms: s.synonyms.sets,
    flags: { commuteOk: s.flags.commuteOk, commuteOkParttime: s.flags.commuteOkParttime, northPhrases: s.flags.northPhrases },
    options: { decisions: TALENT_OPTIONS, jobTypes: JOB_TYPES, salaryUnits: SALARY_UNITS, resumeFields: RESUME_FIELDS, overdueDefault: { days: REPORT_CONFIG.overdue.days, unit: POLICY.overdue.unit } },
    mustTypes: MUST_TYPES, bonusTypes: BONUS_TYPES,
    history: readLog(historyDir).slice(0, 50),
    usedCodes: [...usedJobCodes(historyDir)],
  };
}

/** 要刪除的職缺目前有幾位應徵者、幾筆人資覆核紀錄（刪除後應徵者改列「未對應職缺」，覆核紀錄保留在資料庫但不再顯示）。 */
function deletedImpact(db: DatabaseSync, a: Settings, b: Settings): string[] {
  return a.jobs.jobs.filter((o) => !b.jobs.jobs.some((x) => x.code === o.code)).map((o) => {
    const people = (db.prepare('SELECT COUNT(*) n FROM candidates WHERE job_code = ?').get(o.code) as { n: number }).n;
    const reviews = (db.prepare("SELECT COUNT(*) n FROM manual_review WHERE candidate_key LIKE ? AND decision IS NOT NULL AND decision <> ''").get(`${o.code}:%`) as { n: number }).n;
    return `刪除職缺「${o.title}」：目前 ${people} 位應徵者${people ? '（刪除後改列「未對應職缺」，可在「修正履歷欄位」改應徵職缺）' : ''}、${reviews} 筆人資決定${reviews ? '（保留在資料庫、不再顯示；重新建立同名職缺不會接回）' : ''}`;
  });
}

/** 試算：用新設定重算一次，回傳各職缺人數的前後比較；不寫檔、不改資料庫。 */
export function previewRules(db: DatabaseSync, input: RulesEditInput) {
  const current = currentSettings();
  const b = buildSettings(input, current);
  if (!b.ok) return b;
  const next = b.settings;
  const views = loadJudgeViews(db);
  const A = judgeAll(views, current.rules);
  const B = withSettings(next, () => judgeAll(views, next.rules));
  const codes = next.jobs.jobs.map((j) => j.code);
  const remap = needsRemap(current, next) ? remapPreview(db, next) : [];
  return { ok: true as const, deleted: deletedImpact(db, current, next), before: countsOf(A, codes), after: countsOf(B, codes), changes: diffSettings(current, next), moves: rankChanges(db, A, B), talent: withSettings(next, () => newlyQualified(db, next.rules, A, B).map(alertText)), remap, remapNeeded: needsRemap(current, next) };
}

const hasInbox = (dbPath: string): boolean => {
  const root = inboxDirOf(dbPath);
  return existsSync(root) && readdirSync(root).some((b) => statSync(join(root, b)).isDirectory());
};
function reloadAll(): void { reloadJobs(); reloadSynonyms(); reloadFlags(); }

function writeSettings(db: DatabaseSync, dbPath: string | undefined, current: Settings, next: Settings, reason: string, historyDir: string, restoredFrom?: string) {
  const changes = diffSettings(current, next);
  if (!changes.length) return { ok: false as const, error: '設定沒有任何變更' };
  const A = judgeAll(loadJudgeViews(db), current.rules);
  // 先把四個檔的目前版本一起備份，再寫新版
  mkdirSync(historyDir, { recursive: true });
  const backup = `settings-v${current.rules.version}-${stamp()}`;
  mkdirSync(join(historyDir, backup));
  for (const [name, path] of FILES()) copyFileSync(path, join(historyDir, backup, name));
  const saved: Settings = { ...next, rules: { ...next.rules, version: current.rules.version + 1, provisional: true } };
  const data: Record<string, unknown> = { 'rules.json': saved.rules, 'jobs.json': saved.jobs, 'synonyms.json': saved.synonyms, 'flags.json': saved.flags };
  const text: Record<string, string> = { 'rules.json': formatRules(saved.rules), 'jobs.json': formatJobs(saved.jobs), 'synonyms.json': formatSynonyms(saved.synonyms), 'flags.json': formatFlags(saved.flags) };
  const restoreOld = () => { for (const [name, path] of FILES()) copyFileSync(join(historyDir, backup, name), path); reloadAll(); };
  const remap = needsRemap(current, next);
  let reimported = false;
  try {
    const changed = FILES().filter(([name, path]) => canon(JSON.parse(readFileSync(path, 'utf8'))) !== canon(data[name])); // 只寫內容有變的檔
    for (const [name, path] of changed) writeFileSync(path + '.tmp', text[name], 'utf8');
    for (const [, path] of changed) renameSync(path + '.tmp', path);
    reloadAll();
    if (remap && dbPath && hasInbox(dbPath)) { importInbox(dbPath); reimported = true; } // 重新匯入（含重算判定）；人工表不動
    else rescore(db, saved.rules);
  } catch (e) {
    restoreOld();
    try { rescore(db, current.rules); } catch { /* 維持原資料 */ }
    return { ok: false as const, error: `儲存失敗，已還原成原本的設定：${e instanceof Error ? e.message : String(e)}` };
  }
  const B = judgeAll(loadJudgeViews(db), saved.rules);
  const codes = saved.jobs.jobs.map((j) => j.code);
  const before = countsOf(A, codes), after = countsOf(B, codes), moves = rankChanges(db, A, B), talent = newlyQualified(db, saved.rules, A, B).map(alertText);
  const entry: HistoryEntry = { at: new Date().toISOString(), fromVersion: current.rules.version, toVersion: saved.rules.version, reason, changes, backup, before, after, moves, ...(restoredFrom ? { restoredFrom } : {}), ...(talent.length ? { talent } : {}), ...(reimported ? { reimported } : {}) };
  appendFileSync(join(historyDir, 'log.jsonl'), JSON.stringify(entry) + '\n', 'utf8');
  const note = remap && !reimported ? '職缺對應有變動，但專案內沒有信件副本可重新匯入；請到「履歷資料庫」重新匯入信件，履歷才會對應到新職缺。' : '';
  return { ok: true as const, version: saved.rules.version, changes, before, after, moves, talent, reimported, note };
}

/** 儲存：必填原因、版本要對得上（避免兩個視窗互相覆蓋）；舊版先備份，寫檔後立即重算判定（必要時重新匯入）。 */
export function saveRules(db: DatabaseSync, input: RulesEditInput, historyDir: string, dbPath?: string) {
  const reason = str(input.reason, 500);
  if (!reason) return { ok: false as const, error: '請填寫修改原因' };
  const current = currentSettings();
  if (num(input.baseVersion) !== current.rules.version) return { ok: false as const, error: `設定已被修改過（目前第 ${current.rules.version} 版），請重新整理後再改` };
  const b = buildSettings(input, current);
  if (!b.ok) return b;
  const used = usedJobCodes(historyDir);
  const reused = b.settings.jobs.jobs.filter((j) => !current.jobs.jobs.some((o) => o.code === j.code) && used.has(j.code));
  if (reused.length) return { ok: false as const, error: `新職缺的代碼 ${reused.map((j) => j.code).join('、')} 以前被刪除的職缺用過，請重新整理後再新增` };
  return writeSettings(db, dbPath, current, b.settings, reason, historyDir);
}

/** 曾經用過的職缺代碼（目前的＋所有備份裡的）；新增職缺時跳過，刪掉的職缺代碼不重複使用。 */
export function usedJobCodes(historyDir: string): Set<string> {
  const out = new Set(JOBS.map((j) => j.code));
  if (existsSync(historyDir)) for (const d of readdirSync(historyDir)) {
    const f = join(historyDir, d, 'jobs.json');
    if (!existsSync(f)) continue;
    try { for (const j of (JSON.parse(readFileSync(f, 'utf8')) as JobsFile).jobs) out.add(j.code); } catch { /* 壞掉的備份略過 */ }
  }
  return out;
}

/** 刪除後可加回的職缺：備份裡有、目前沒有的；每個取最新一份含它的備份（就是刪除那次修改前的樣子）。 */
export function deletedJobs(historyDir: string): Array<{ code: string; title: string; at: string; reason: string; backup: string }> {
  const seen = new Set(loadJobsFile().jobs.map((j) => j.code));
  const out: Array<{ code: string; title: string; at: string; reason: string; backup: string }> = [];
  for (const h of readLog(historyDir)) {
    const f = join(historyDir, h.backup, 'jobs.json');
    if (!existsSync(f)) continue;
    let jobs: JobDef[];
    try { jobs = (JSON.parse(readFileSync(f, 'utf8')) as JobsFile).jobs; } catch { continue; }
    for (const j of jobs) if (!seen.has(j.code)) { seen.add(j.code); out.push({ code: j.code, title: j.title, at: h.at, reason: h.reason, backup: h.backup }); }
  }
  return out;
}

/** 只把刪掉的那個職缺（基本資料與條件）加回來，其他設定維持目前的樣子；一樣備份、留紀錄。 */
export function restoreDeletedJob(db: DatabaseSync, code: unknown, reason: unknown, historyDir: string, dbPath?: string) {
  const hit = deletedJobs(historyDir).find((d) => d.code === str(code, 8));
  if (!hit) return { ok: false as const, error: '找不到這個已刪除的職缺（可能已經加回）' };
  const why = str(reason, 500);
  if (!why) return { ok: false as const, error: '請填寫還原原因' };
  const current = currentSettings();
  const read = <T>(f: string): T => JSON.parse(readFileSync(join(historyDir, hit.backup, f), 'utf8')) as T;
  const def = read<JobsFile>('jobs.json').jobs.find((j) => j.code === hit.code)!;
  const rule = read<RulesFile>('rules.json').jobs[hit.code];
  if (!rule) return { ok: false as const, error: '備份裡沒有這個職缺的條件' };
  const num_ = (c: string) => Number(c.replace(/\D/g, ''));
  const b = buildSettings({
    jobs: { ...current.rules.jobs, [hit.code]: rule }, jobDefs: [...current.jobs.jobs, def].sort((x, y) => num_(x.code) - num_(y.code)),
    recommend: current.rules.recommend, talentPool: current.rules.talentPool,
  }, current);
  if (!b.ok) return b;
  return writeSettings(db, dbPath, current, b.settings, why, historyDir, hit.backup);
}

/**
 * 還原到某個備份（還原本身也是一次修改：會備份目前版本並留紀錄）。
 * 新格式（settings-v…資料夾）四個檔一起還原；舊格式（rules-v….json）只還原條件。
 * 備份裡沒有的職缺（之後才新增的）不能用還原刪掉，會擋下。
 */
export function restoreRules(db: DatabaseSync, backup: unknown, reason: unknown, historyDir: string, dbPath?: string) {
  const name = str(backup, 80);
  const isDir = /^settings-v\d+-\d{8}-\d{6}$/.test(name), isOld = /^rules-v\d+-\d{8}-\d{6}\.json$/.test(name);
  if (!(isDir || isOld) || !existsSync(join(historyDir, name))) return { ok: false as const, error: '找不到這個備份' };
  const why = str(reason, 500);
  if (!why) return { ok: false as const, error: '請填寫還原原因' };
  const current = currentSettings();
  const read = <T>(f: string): T => JSON.parse(readFileSync(join(historyDir, name, f), 'utf8')) as T;
  const oldRules = isDir ? read<RulesFile>('rules.json') : (JSON.parse(readFileSync(join(historyDir, name), 'utf8')) as RulesFile);
  const oldJobs = isDir ? read<JobsFile>('jobs.json').jobs : current.jobs.jobs;
  const lost = current.jobs.jobs.filter((j) => !oldJobs.some((o) => o.code === j.code) || !oldRules.jobs[j.code]);
  if (lost.length) return { ok: false as const, error: `這個備份沒有 ${lost.map((j) => j.title).join('、')}（是之後才新增的職缺），還原會順便刪除職缺；要刪除請在上方選該職缺按「刪除這個職缺」，或改還原較新的版本` };
  const input: RulesEditInput = {
    jobs: oldRules.jobs, jobDefs: oldJobs,
    recommend: oldRules.recommend ?? current.rules.recommend, talentPool: oldRules.talentPool ?? current.rules.talentPool,
    ...(isDir ? { synonyms: read<SynonymFile>('synonyms.json').sets, flags: read<FlagConfig>('flags.json') } : {}),
  };
  const b = buildSettings(input, current);
  if (!b.ok) return b;
  return writeSettings(db, dbPath, current, b.settings, why, historyDir, name);
}
