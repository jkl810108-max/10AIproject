// 「評分條件設定」分頁：在網頁上調整各職缺的必要條件與加分條件（寫回 config/rules.json）。
// - 儲存前必填修改原因；舊版自動備份到 data/rules-history/，可隨時還原；每次修改留紀錄（log.jsonl）。
// - 只能改條件內容，不能新增或刪除職缺（職缺清單在 config/jobs.json）。
// - 儲存後立即依新規則重算判定（機器表），人工覆核與理由不受影響。
// - 規則一律標「暫定」（provisional: true）。
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { BONUS_TYPES, MUST_TYPES, getRulesPath, loadRules, validateRules } from './rules.ts';
import type { BonusRule, JobRules, MustRule, RulesFile } from './rules.ts';
import { judgeAll, loadJudgeViews, rescore } from './judge.ts';
import type { JudgeOutput } from './judge.ts';
import { JOBS } from './lib/jobs.ts';
import { alertText, newlyQualified } from './talent.ts';

export interface JobCounts { pass: number; pending: number; fail: number; recommend: number; possible: number }
export type Counts = Record<string, JobCounts>;
export interface HistoryEntry { at: string; fromVersion: number; toVersion: number; reason: string; changes: string[]; backup: string; restoredFrom?: string; talent?: string[] }
export interface RulesEditInput { jobs?: unknown; baseVersion?: unknown; reason?: unknown }
type Fail = { ok: false; error: string; errors?: string[] };

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const words = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((w) => str(w, 60)).filter(Boolean))] : []);
const groupsOf = (v: unknown): string[][] => (Array.isArray(v) ? v.map(words).filter((g) => g.length) : []);

/** 只保留各類型會用到的欄位，其他一律丟掉（不信任瀏覽器送來的內容）。 */
function cleanMust(x: Record<string, unknown>): MustRule {
  const type = MUST_TYPES.includes(x.type as MustRule['type']) ? (x.type as MustRule['type']) : ('' as MustRule['type']);
  const m: MustRule = { id: str(x.id, 40), label: str(x.label), type };
  if (type === 'years') { m.groups = groupsOf(x.groups); m.exclude = words(x.exclude); m.minYears = num(x.minYears); }
  if (type === 'keyword' || type === 'license') m.groups = groupsOf(x.groups);
  if (type === 'schedule') { m.minWeeklyHours = num(x.minWeeklyHours); m.minSessionHours = num(x.minSessionHours); m.question = str(x.question) || undefined; m.showSchedule = true; }
  if (type === 'manual') { m.question = str(x.question); const h = groupsOf(x.hintGroups); if (h.length) m.hintGroups = h; }
  return m;
}
function cleanBonus(x: Record<string, unknown>): BonusRule {
  const type = BONUS_TYPES.includes(x.type as BonusRule['type']) ? (x.type as BonusRule['type']) : ('' as BonusRule['type']);
  const b: BonusRule = { id: str(x.id, 40), label: str(x.label), type };
  if (type === 'keyword') b.groups = groupsOf(x.groups);
  if (type === 'toeic') b.min = num(x.min);
  return b;
}

/** 條件沒有 id（新增的）就依名稱產生一個不重複的 id。 */
function fillIds(def: JobRules): void {
  const used = new Set([...def.must, ...def.bonus].map((r) => r.id).filter(Boolean));
  let n = 1;
  for (const r of [...def.must, ...def.bonus]) {
    if (r.id && /^[\w-]+$/.test(r.id)) continue;
    while (used.has(`c${n}`)) n++;
    r.id = `c${n}`; used.add(r.id);
  }
}

/** 把瀏覽器送來的條件整理成規則檔；職缺必須正好是 config/jobs.json 的 7 個。 */
export function buildRules(input: RulesEditInput, current: RulesFile): { ok: true; rules: RulesFile } | Fail {
  const jobs = input.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) return { ok: false, error: '沒有收到條件內容' };
  const codes = JOBS.map((j) => j.code);
  const keys = Object.keys(jobs);
  if (keys.length !== codes.length || !codes.every((c) => keys.includes(c))) return { ok: false, error: '職缺清單不符，不能在這裡新增或刪除職缺' };
  const out: Record<string, JobRules> = {};
  for (const c of codes) {
    const d = (jobs as Record<string, { must?: unknown; bonus?: unknown; closed?: unknown }>)[c] ?? {};
    const must = Array.isArray(d.must) ? d.must.slice(0, 20).map((x) => cleanMust((x ?? {}) as Record<string, unknown>)) : [];
    const bonus = Array.isArray(d.bonus) ? d.bonus.slice(0, 30).map((x) => cleanBonus((x ?? {}) as Record<string, unknown>)) : [];
    out[c] = d.closed === true ? { closed: true, must, bonus } : { must, bonus };
    fillIds(out[c]);
  }
  const rules: RulesFile = { ...current, provisional: true, jobs: out };
  const errs = validateRules(rules);
  if (errs.length) return { ok: false, error: '條件有問題，尚未儲存', errors: errs.map(friendly(rules)) };
  return { ok: true, rules };
}

/** 把驗證訊息裡的 id 換成條件名稱，讓使用者看得懂。 */
function friendly(r: RulesFile): (e: string) => string {
  const TYPE: Record<string, string> = { years: '年資', keyword: '關鍵字', license: '證照', schedule: '排班', manual: '電話確認' };
  return (e) => {
    const m = /^(J\d+)\/([^：]+)：(.*)$/.exec(e);
    if (!m) return e;
    const job = r.jobs[m[1]];
    const rule = job && [...job.must, ...job.bonus].find((x) => x.id === m[2]);
    const msg = m[3].replace('years 需要 minYears 與 groups', '年資條件需要「至少幾年」與關鍵字').replace('需要 groups', '需要至少一組關鍵字')
      .replace('manual 需要 question', '電話確認條件需要填「要問的問題」').replace('schedule 需要 minWeeklyHours 與 minSessionHours', '排班條件需要每週與每次的時數')
      .replace('toeic 加分需要 min', '多益加分需要分數門檻').replace('keyword 加分需要 groups', '需要至少一組關鍵字').replace(/未知的類型.*/, '請選擇類型');
    return `${m[1]}「${rule?.label || TYPE[rule?.type ?? ''] || '（未命名）'}」：${msg}`;
  };
}

export function countsOf(out: JudgeOutput): Counts {
  const c: Counts = {};
  for (const j of JOBS) c[j.code] = { pass: 0, pending: 0, fail: 0, recommend: 0, possible: 0 };
  for (const a of out.applied) c[a.jobCode] && c[a.jobCode][a.status]++;
  for (const r of out.recommended) c[r.jobCode] && c[r.jobCode][r.tier]++;
  return c;
}

/** 每位應徵者在原應徵職缺的狀態或名次有變動的，列出來（加分條件只影響名次，人數看不出差別）。 */
export function rankChanges(db: DatabaseSync, a: JudgeOutput, b: JudgeOutput): string[] {
  const LABEL: Record<string, string> = { pass: '符合', pending: '待確認', fail: '未達' };
  const names = new Map((db.prepare('SELECT candidate_key k, name FROM candidates').all() as Array<{ k: string; name: string }>).map((r) => [r.k, r.name]));
  const pos = (r: { status: string; rank: number | null; pendingRank: number | null }) => r.status === 'pass' ? `符合第 ${r.rank} 名` : r.status === 'pending' ? `待確認（待${r.pendingRank}）` : LABEL[r.status];
  const old = new Map(a.applied.map((r) => [r.jobCode + '|' + r.candidateKey, r]));
  const out: Array<[string, number, string]> = [];
  for (const r of b.applied) {
    const o = old.get(r.jobCode + '|' + r.candidateKey);
    if (!o) continue;
    const before = pos(o), after = pos(r);
    if (before !== after) out.push([r.jobCode, r.rank ?? 999, `${r.jobCode} ${names.get(r.candidateKey) ?? '?'}：${before} → ${after}`]);
  }
  return out.sort((x, y) => x[0].localeCompare(y[0]) || x[1] - y[1]).map((x) => x[2]);
}

/** 列出改了哪些條件（給紀錄與畫面看）。 */
export function diffRules(a: RulesFile, b: RulesFile): string[] {
  const out: string[] = [];
  const sig = (r: MustRule | BonusRule): string => JSON.stringify({ ...r, id: undefined, label: undefined });
  for (const j of JOBS) {
    const ca = !!a.jobs[j.code]?.closed, cb = !!b.jobs[j.code]?.closed;
    if (ca !== cb) out.push(cb ? `${j.code} 改為已關閉（不再接受其他職缺應徵者的推薦）` : `${j.code} 重新開放（恢復接受跨職缺推薦）`);
    for (const kind of ['must', 'bonus'] as const) {
      const name = kind === 'must' ? '必要條件' : '加分條件';
      const A = a.jobs[j.code]?.[kind] ?? [], B = b.jobs[j.code]?.[kind] ?? [];
      for (const r of B) {
        const old = (A as Array<MustRule | BonusRule>).find((x) => x.id === r.id);
        if (!old) out.push(`${j.code} 新增${name}「${r.label}」`);
        else if (old.label !== r.label || sig(old) !== sig(r)) out.push(`${j.code} 修改${name}「${old.label}」${old.label !== r.label ? `→「${r.label}」` : ''}`);
      }
      for (const r of A) if (!(B as Array<MustRule | BonusRule>).some((x) => x.id === r.id)) out.push(`${j.code} 刪除${name}「${r.label}」`);
      const order = (xs: Array<{ id: string }>) => xs.map((x) => x.id).filter((id) => A.some((y) => y.id === id) && B.some((y) => y.id === id)).join();
      if (order(A) !== order(B)) out.push(`${j.code} 調整${name}順序`);
    }
  }
  return out;
}

/** 規則檔排版：每條條件一行，方便人工閱讀與 git 比對。 */
export function formatRules(r: RulesFile): string {
  const head = Object.entries(r).filter(([k]) => k !== 'jobs').map(([k, v]) => `  ${JSON.stringify(k)}: ${k === 'recommend' ? JSON.stringify(v, null, 2).replace(/\n/g, '\n  ') : JSON.stringify(v)}`);
  const jobs = Object.entries(r.jobs).map(([code, d]) => {
    const list = (xs: unknown[]) => (xs.length ? `[\n${xs.map((x) => `        ${JSON.stringify(x).replace(/":/g, '": ').replace(/,"/g, ', "').replace(/^\{/, '{ ').replace(/\}$/, ' }')}`).join(',\n')}\n      ]` : '[]');
    return `    ${JSON.stringify(code)}: {\n${d.closed ? '      "closed": true,\n' : ''}      "must": ${list(d.must)},\n      "bonus": ${list(d.bonus)}\n    }`;
  });
  return `{\n${head.join(',\n')},\n  "jobs": {\n${jobs.join(',\n')}\n  }\n}\n`;
}

const stamp = (d = new Date()): string => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function readLog(dir: string): HistoryEntry[] {
  const f = join(dir, 'log.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as HistoryEntry]; } catch { return []; } }).reverse();
}

export function getRulesForEdit(historyDir: string) {
  const rules = loadRules();
  return {
    version: rules.version,
    jobs: JOBS.map((j) => ({ code: j.code, title: j.title, type: j.type })),
    rules: rules.jobs,
    mustTypes: MUST_TYPES, bonusTypes: BONUS_TYPES,
    history: readLog(historyDir).slice(0, 50),
  };
}

/** 試算：用新條件重算一次，回傳各職缺人數的前後比較；不寫檔、不改資料庫。 */
export function previewRules(db: DatabaseSync, input: RulesEditInput): { ok: true; before: Counts; after: Counts; changes: string[]; moves: string[]; talent: string[] } | Fail {
  const current = loadRules();
  const b = buildRules(input, current);
  if (!b.ok) return b;
  const views = loadJudgeViews(db);
  const A = judgeAll(views, current), B = judgeAll(views, b.rules);
  return { ok: true, before: countsOf(A), after: countsOf(B), changes: diffRules(current, b.rules), moves: rankChanges(db, A, B), talent: newlyQualified(db, b.rules, A, B).map(alertText) };
}

function writeRules(db: DatabaseSync, current: RulesFile, next: RulesFile, reason: string, historyDir: string, restoredFrom?: string) {
  const changes = diffRules(current, next);
  if (!changes.length) return { ok: false as const, error: '條件沒有任何變更' };
  mkdirSync(historyDir, { recursive: true });
  const backup = `rules-v${current.version}-${stamp()}.json`;
  const path = getRulesPath();
  writeFileSync(join(historyDir, backup), readFileSync(path)); // 先備份舊版，再寫新版
  const saved: RulesFile = { ...next, version: current.version + 1, provisional: true };
  writeFileSync(path + '.tmp', formatRules(saved), 'utf8');
  renameSync(path + '.tmp', path);
  const A = judgeAll(loadJudgeViews(db), current);
  const B = rescore(db, saved);
  const before = countsOf(A), after = countsOf(B), moves = rankChanges(db, A, B), talent = newlyQualified(db, saved, A, B).map(alertText);
  const entry: HistoryEntry = { at: new Date().toISOString(), fromVersion: current.version, toVersion: saved.version, reason, changes, backup, ...(restoredFrom ? { restoredFrom } : {}), ...(talent.length ? { talent } : {}) };
  appendFileSync(join(historyDir, 'log.jsonl'), JSON.stringify(entry) + '\n', 'utf8');
  return { ok: true as const, version: saved.version, changes, before, after, moves, talent };
}

/** 儲存：必填原因、版本要對得上（避免兩個視窗互相覆蓋）；舊版先備份，寫檔後立即重算判定。 */
export function saveRules(db: DatabaseSync, input: RulesEditInput, historyDir: string) {
  const reason = str(input.reason, 500);
  if (!reason) return { ok: false as const, error: '請填寫修改原因' };
  const current = loadRules();
  if (num(input.baseVersion) !== current.version) return { ok: false as const, error: `規則已被修改過（目前第 ${current.version} 版），請重新整理後再改` };
  const b = buildRules(input, current);
  if (!b.ok) return b;
  return writeRules(db, current, b.rules, reason, historyDir);
}

/** 還原到某個備份（還原本身也是一次修改：會備份目前版本並留紀錄）。 */
export function restoreRules(db: DatabaseSync, backup: unknown, reason: unknown, historyDir: string) {
  const name = str(backup, 80);
  if (!/^rules-v\d+-\d{8}-\d{6}\.json$/.test(name) || !existsSync(historyDir) || !readdirSync(historyDir).includes(name)) return { ok: false as const, error: '找不到這個備份' };
  const why = str(reason, 500);
  if (!why) return { ok: false as const, error: '請填寫還原原因' };
  const old = JSON.parse(readFileSync(join(historyDir, name), 'utf8')) as RulesFile;
  const current = loadRules();
  const b = buildRules({ jobs: old.jobs }, current);
  if (!b.ok) return b;
  return writeRules(db, current, b.rules, why, historyDir, name);
}
