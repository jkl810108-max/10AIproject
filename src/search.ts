// 關鍵字搜尋與並排比較。以「人」為單位（同一人跨職缺、跨管道合併成一列）。
// 不計分、不淘汰：只告訴你每個條件命中了哪個詞、在哪個欄位、原文是什麼。受保護的個人資料與自傳本來就不在比對欄位中。
import type { DatabaseSync } from 'node:sqlite';
import { personGroupsOf } from './dupes.ts';
import { loadJudgeViews } from './judge.ts';
import type { JudgeView } from './judge.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import { DEFAULT_SEARCH_SCOPES, SCOPES, matchResume, norm, parseConditions } from './lib/match.ts';
import type { CondResult } from './lib/match.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { loadRules } from './rules.ts';
import { monthsText, tenureText } from './lib/exp.ts';
import { NO_COUNTY, countyOfResidence } from './report.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);

export const SEARCH_DDL = `
CREATE TABLE IF NOT EXISTS search_presets (job_code TEXT PRIMARY KEY, conditions TEXT NOT NULL, scopes TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS search_preset_log (id INTEGER PRIMARY KEY AUTOINCREMENT, job_code TEXT NOT NULL, old_conditions TEXT NOT NULL, new_conditions TEXT NOT NULL, logged_at TEXT NOT NULL);`;

export interface SearchParams {
  conditions: string; mode?: 'all' | 'any'; scopes?: string[]; minYears?: number; includeUnknown?: boolean;
  channel?: string; job?: string; /** 居住縣市（countyOfResidence；認不出＝未填／無法辨識）。 */ county?: string; sort?: 'received' | 'hits' | 'tenure' | 'name'; showAll?: boolean;
  /** 也比對姓名（履歷資料庫的搜尋框，2026-12-11 兩個搜尋合併）：條件的任一寫法出現在姓名裡就算命中。 */ withName?: boolean;
}
export interface PersonView {
  key: string; /** 此人所有的候選人鍵（每個應徵職缺一個） */ keys: string[]; view: JudgeView; name: string; jobs: string[]; channels: string[]; firstReceivedAt: string; months: number; unknown: number; tentative: number;
  judge: Array<{ job: string; status: string; bonus: number }>;
  /** 居住縣市（此人各份履歷的居住地辨識成縣市）。 */ counties: string[];
}
export interface SearchRow {
  key: string; /** 此人所有的候選人鍵（前端依鍵對回履歷資料庫的列） */ keys: string[]; name: string; jobs: string[]; channels: string[]; firstReceivedAt: string; fulltime: string; months: number; unknown: number;
  matchedCount: number; passes: boolean; judge: PersonView['judge']; counties: string[];
  conditions: Array<{ alts: string[]; matched: boolean; hits: Array<{ kw: string[]; field: string; snippet: string }> }>;
}

/** 把候選人（人＋職缺）合併成「人」：每人取經歷最完整的一份履歷來比對。 */
export function loadPeople(db: DatabaseSync): PersonView[] {
  const views = loadJudgeViews(db);
  const group = personGroupsOf(db);
  const cand = new Map((db.prepare('SELECT * FROM candidates').all() as Row[]).map((c) => [c.candidate_key as string, c]));
  const ev = db.prepare("SELECT job_code, status, bonus_count FROM evaluations WHERE candidate_key = ? AND kind = 'applied'");
  const byRoot = new Map<string, JudgeView[]>();
  for (const v of views) byRoot.set(group.get(v.key) ?? v.key, [...(byRoot.get(group.get(v.key) ?? v.key) ?? []), v]);
  return [...byRoot.values()].map((vs) => {
    const best = [...vs].sort((a, b) => b.experiences.length - a.experiences.length || b.firstReceivedAt.localeCompare(a.firstReceivedAt))[0];
    const c = cand.get(best.key) as Row;
    return {
      key: best.key, keys: vs.map((v) => v.key), view: best, name: best.name, jobs: [...new Set(vs.map((v) => v.jobCode))].sort(), channels: [...new Set(vs.flatMap((v) => v.channels))],
      firstReceivedAt: vs.map((v) => v.firstReceivedAt).sort()[0], months: (c.fulltime_months as number) ?? 0, unknown: (c.fulltime_unknown_count as number) ?? 0,
      tentative: (c.fulltime_tentative_count as number) ?? 0,
      judge: vs.flatMap((v) => (ev.all(v.key) as Row[]).map((e) => ({ job: e.job_code as string, status: e.status as string, bonus: e.bonus_count as number }))),
      counties: [...new Set(vs.map((v) => countyOfResidence(cand.get(v.key)?.residence)))],
    };
  });
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const validScopes = (s: string[] | undefined): string[] => { const ok = new Set(SCOPES.map(([k]) => k)); const v = (s ?? []).filter((x) => ok.has(x)); return v.length ? v : DEFAULT_SEARCH_SCOPES; };
const fulltimeText = (pr: PersonView): string => tenureText({ months: pr.months, unknownCount: pr.unknown, tentativeCount: pr.tentative, freeText: !pr.view.experiences.length && !!(pr.view.freeText ?? '').trim() });

export function searchPeople(db: DatabaseSync, p: SearchParams): { total: number; shown: number; conditions: string[][]; rows: SearchRow[]; countyOptions: string[] } {
  const conds = parseConditions(p.conditions);
  const scopes = validScopes(p.scopes);
  const mode = p.mode === 'any' ? 'any' : 'all';
  const all = loadPeople(db);
  const rows: SearchRow[] = [];
  for (const pr of all) {
    if (p.job && !pr.jobs.includes(p.job)) continue;
    if (p.channel && !pr.channels.includes(p.channel)) continue;
    if (p.county && !pr.counties.includes(p.county)) continue;
    const yrs = Number(p.minYears);
    if (yrs > 0 && !(pr.months >= yrs * 12 || (p.includeUnknown && pr.unknown > 0 && pr.months < yrs * 12))) continue;
    const res: CondResult[] = conds.length ? matchResume(pr.view, conds, scopes).map(asSearch) : [];
    if (p.withName) {
      const nm = norm(pr.name);
      res.forEach((r, i) => {
        const a = conds[i].find((x) => !!norm(x) && nm.includes(norm(x)));
        if (a) res[i] = { ...r, matched: true, hits: [{ kw: [a], field: '姓名', snippet: '<mark>' + esc(pr.name) + '</mark>' } as CondResult['hits'][number], ...r.hits] };
      });
    }
    const matchedCount = res.filter((r) => r.matched).length;
    const passes = !conds.length || (mode === 'all' ? matchedCount === conds.length : matchedCount > 0);
    if (!passes && !p.showAll) continue;
    rows.push({
      key: pr.key, keys: pr.keys, name: pr.name, jobs: pr.jobs, channels: pr.channels, firstReceivedAt: pr.firstReceivedAt, fulltime: fulltimeText(pr),
      months: pr.months, unknown: pr.unknown, matchedCount, passes, judge: pr.judge, counties: pr.counties,
      conditions: res.map((r) => ({ alts: r.alts, matched: r.matched, hits: r.hits.slice(0, 3) })),
    });
  }
  const sort = p.sort ?? 'received';
  rows.sort((a, b) => (sort === 'hits' ? b.matchedCount - a.matchedCount || a.firstReceivedAt.localeCompare(b.firstReceivedAt)
    : sort === 'tenure' ? b.months - a.months : sort === 'name' ? a.name.localeCompare(b.name) : a.firstReceivedAt.localeCompare(b.firstReceivedAt)));
  const countyOptions = [...new Set(all.flatMap((x) => x.counties))].sort((a, b) => (a === NO_COUNTY ? 1 : b === NO_COUNTY ? -1 : a.localeCompare(b, 'zh-Hant')));
  return { total: all.length, shown: rows.length, conditions: conds, rows, countyOptions };
}

/**
 * 「履歷資料庫」與「判定結果」上方的搜尋框：與「進階搜尋」用同一套比對（預設搜尋範圍、含工作內容、
 * 英文以完整單字比對、全形半形與大小寫視為相同、可用「|」或「或」表示任一），另外也比對姓名。
 * 回傳命中者的所有候選人鍵，讓前端依鍵篩選。
 */
/**
 * 搜尋不計分、不淘汰：只出現在否定句裡的詞（「不會 SQL」）也列出來，但在欄位名稱註明是否定句，讓專員自己判斷。
 * （判定則不同：否定句不算具備，見 judge.ts。）
 */
function asSearch(r: CondResult): CondResult {
  const neg = r.negated.map((h) => ({ ...h, field: `${h.field}（否定句：寫不會／沒有）` }));
  return { ...r, hits: [...r.hits, ...neg], matched: r.matched || neg.length > 0 };
}

export function quickSearch(db: DatabaseSync, q: string): { keys: string[] } {
  const text = (q ?? '').trim().slice(0, 200);
  if (!text) return { keys: [] };
  const conds = parseConditions(text);
  const nq = norm(text);
  const keys: string[] = [];
  for (const pr of loadPeople(db)) {
    const name = norm(pr.name);
    const byName = name.includes(nq);
    // F5（2026-12-08）「|」與「或」也適用於姓名：每個條件只要姓名或履歷內容命中其中一種寫法即可（「王小明 | 李小華」兩人都會列出）
    const texts = conds.length ? matchResume(pr.view, conds, DEFAULT_SEARCH_SCOPES).map(asSearch) : [];
    const byCond = conds.length > 0 && conds.every((alts, i) => texts[i].matched || alts.some((a) => !!norm(a) && name.includes(norm(a))));
    if (byName || byCond) keys.push(...pr.keys);
  }
  return { keys };
}

// ---------------------------------------------------------------- 並排比較
export interface CompareCol {
  key: string; name: string; jobs: string; channels: string; firstReceivedAt: string; education: string; fulltime: string; judge: string;
  experiences: string; skills: string; certs: string; languages: string; driverLicense: string; residence: string; commute: string; availableDate: string; desiredSalary: string;
  hits: Array<{ alts: string[]; matched: boolean }>;
}
export const COMPARE_ROWS: Array<[keyof Omit<CompareCol, 'key' | 'name' | 'hits'>, string]> = [
  ['jobs', '應徵職缺'], ['channels', '管道'], ['firstReceivedAt', '首次投遞'], ['judge', '判定'], ['education', '學歷'], ['fulltime', '正職年資'], ['experiences', '工作經歷'],
  ['skills', '技能'], ['certs', '證照'], ['languages', '語文能力'], ['driverLicense', '駕照'], ['residence', '居住地'], ['commute', '通勤（應徵者自填）'], ['availableDate', '可到職日'], ['desiredSalary', '期望待遇'],
];
const STATUS_ZH: Record<string, string> = { pass: '符合', pending: '條件待確認', fail: '未達' };
const jt = (code: string): string => jobName(code);

export function comparePeople(db: DatabaseSync, keys: string[], conditions = ''): { ok: true; cols: CompareCol[]; rows: typeof COMPARE_ROWS; differs: Record<string, boolean> } | { ok: false; error: string } {
  const uniq = [...new Set(keys)];
  if (uniq.length < 2 || uniq.length > 4) return { ok: false, error: '請選 2 到 4 位來比較' };
  const people = loadPeople(db);
  const conds = parseConditions(conditions);
  const cols: CompareCol[] = [];
  for (const k of uniq) {
    const pr = people.find((x) => x.keys.includes(k));
    if (!pr) return { ok: false, error: '找不到其中一位履歷' };
    const v = pr.view;
    cols.push({
      key: pr.key, name: pr.name, jobs: pr.jobs.map(jt).join('、'), channels: pr.channels.join('、'), firstReceivedAt: pr.firstReceivedAt.slice(0, 16).replace('T', ' '),
      education: v.education.join('；') || '未提供', fulltime: fulltimeText(pr), judge: pr.judge.map((j) => `${jobName(j.job)} ${STATUS_ZH[j.status] ?? j.status}（加分 ${j.bonus}）`).join('、') || '未評分',
      experiences: v.experiences.map((e) => `${e.company}／${e.title}（${e.start ?? '?'}，${e.employmentType}${e.months ? `，${monthsText(e.months)}` : ''}）`).join('\n') || (v.freeText ? '敘述文字（見履歷）' : '未提供'),
      skills: v.skills || '未提供', certs: v.certs || '未提供', languages: v.languages || '未提供', driverLicense: v.driverLicense || '未提供', residence: v.residence || '未提供', commute: v.commute || '未提供',
      availableDate: v.availableDate || '未提供', desiredSalary: v.desiredSalary || '未提供',
      hits: conds.length ? matchResume(v, conds, DEFAULT_SEARCH_SCOPES).map(asSearch).map((r) => ({ alts: r.alts, matched: r.matched })) : [],
    });
  }
  const differs = Object.fromEntries(COMPARE_ROWS.map(([f]) => [f, new Set(cols.map((c) => String(c[f]))).size > 1]));
  return { ok: true, cols, rows: COMPARE_ROWS, differs };
}

// ---------------------------------------------------------------- 搜尋條件（依職缺儲存）
export function getPresets(db: DatabaseSync): Array<{ jobCode: string; conditions: string; scopes: string[]; updatedAt: string }> {
  return (db.prepare('SELECT * FROM search_presets ORDER BY job_code').all() as Row[]).map((r) => ({ jobCode: r.job_code as string, conditions: r.conditions as string, scopes: arr(r.scopes), updatedAt: r.updated_at as string }));
}

export function savePreset(db: DatabaseSync, jobCode: string, conditions: string, scopes: string[], now: Date = new Date()): { ok: true } | { ok: false; error: string } {
  if (!JOBS.some((j) => j.code === jobCode)) return { ok: false, error: '找不到這個職缺' };
  const text = (conditions ?? '').slice(0, 4000);
  const old = (db.prepare('SELECT conditions FROM search_presets WHERE job_code = ?').get(jobCode) as Row | undefined)?.conditions as string | undefined;
  const at = dateToIsoTaipei(now);
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO search_presets (job_code, conditions, scopes, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(job_code) DO UPDATE SET conditions = excluded.conditions, scopes = excluded.scopes, updated_at = excluded.updated_at`).run(jobCode, text, JSON.stringify(validScopes(scopes)), at);
    db.prepare('INSERT INTO search_preset_log (job_code, old_conditions, new_conditions, logged_at) VALUES (?,?,?,?)').run(jobCode, old ?? '', text, at);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

/** 把該職缺的判定條件（必要＋加分）轉成搜尋條件文字，方便一鍵帶入再自行增刪。 */
export function conditionsFromRules(jobCode: string): string {
  const j = loadRules().jobs[jobCode];
  if (!j) return '';
  const line = (groups: string[][]): string[] => groups.map((g) => g.join(' | '));
  return [...j.must.flatMap((m) => line(m.groups ?? [])), ...j.bonus.flatMap((b) => line(b.groups ?? []))].join('\n');
}

export const SCOPE_OPTIONS = SCOPES;
