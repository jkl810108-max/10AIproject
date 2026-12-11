// 疑似重複與人工修正（人工表，用信件內容 sha256 當鍵，重新匯入不會消失）。
// 原則：系統只「建議」；合併、判定不同人、修正欄位都由招募專員決定，並留下紀錄、可復原。
//  - 已經由電話／Email 自動合併的人，不會再出現在建議裡；
//  - 建議的是「聯絡方式不同、但姓名加上學歷或經歷相同」的疑似同一人，以及「只有姓名相同」（可能是不同人）；
//  - 「不是同一人」會阻止自動合併（例如兩個人共用一支電話）；
//  - 修正只改你指定的欄位，重新匯入不會被覆蓋；清空即還原系統值。
import type { DatabaseSync } from 'node:sqlite';
import type { IngestResult } from './ingest.ts';
import { dateToIsoTaipei, normEmail, normPhone } from './lib/text.ts';
import { mergeTag } from './review.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import { makeExperience } from './parsers/common.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);

export const HUMAN_DDL = `
CREATE TABLE IF NOT EXISTS dup_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sha_a TEXT NOT NULL, sha_b TEXT NOT NULL,            -- 已排序（a < b）
  decision TEXT NOT NULL CHECK (decision IN ('same','different')),
  note TEXT NOT NULL DEFAULT '', decided_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS dup_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,                                 -- merge | unmerge | not_same | undo_not_same
  sha_a TEXT NOT NULL, sha_b TEXT NOT NULL, basis TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '', acted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS corrections (
  sha TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL, original TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '', corrected_at TEXT NOT NULL,
  PRIMARY KEY (sha, field)
);
CREATE TABLE IF NOT EXISTS correction_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sha TEXT NOT NULL, field TEXT NOT NULL, old_value TEXT NOT NULL DEFAULT '', new_value TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '', logged_at TEXT NOT NULL
);`;

export const ACTION_LABEL: Record<string, string> = { merge: '確認同一人並合併', unmerge: '取消合併', not_same: '判定不是同一人', undo_not_same: '撤銷「不是同一人」' };
export const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

// ---------------------------------------------------------------- 匯入時使用
export interface Decisions { same: Array<[string, string]>; different: Array<[string, string]> }

export function loadDecisions(db: DatabaseSync): Decisions {
  const rows = db.prepare('SELECT sha_a, sha_b, decision FROM dup_decisions WHERE active = 1').all() as Row[];
  const pick = (d: string): Array<[string, string]> => rows.filter((r) => r.decision === d).map((r) => [r.sha_a as string, r.sha_b as string]);
  return { same: pick('same'), different: pick('different') };
}

export type CorrectionMap = Map<string, Map<string, string>>;
export function loadCorrections(db: DatabaseSync): CorrectionMap {
  const m: CorrectionMap = new Map();
  for (const r of db.prepare('SELECT sha, field, value FROM corrections').all() as Row[]) {
    const f = m.get(r.sha as string) ?? new Map<string, string>();
    f.set(r.field as string, r.value as string);
    m.set(r.sha as string, f);
  }
  return m;
}

export const EMP_TYPES = ['正職', '兼職', '實習', '接案/自由工作'] as const;
export const FIELDS: Array<[string, string, string]> = [
  ['name', '姓名', 'name'], ['phone', '電話', 'phone'], ['email', 'Email', 'email'], ['residence', '居住地', 'residence'],
  ['desiredSalary', '期望待遇', 'desired_salary'], ['availableDate', '可到職日', 'available_date'], ['driverLicense', '駕照', 'driver_license'],
  ['skills', '技能', 'skills'], ['certs', '證照', 'certs'], ['languages', '語文能力', 'languages'],
];
/** #43（2026-12-08 依使用者要求）另外可修正：應徵職缺（值＝職缺代碼）、學歷（每行一筆，第一行＝最高學歷）。 */
export const EXTRA_FIELDS: Array<[string, string, string]> = [['jobCode', '應徵職缺', 'job_code'], ['education', '學歷', 'education']];
const ALL_FIELDS = [...FIELDS, ...EXTRA_FIELDS];
/** #43 每段經歷可修正的部分：exp:<第幾段>:<部分>。改了公司／職稱／起訖就用系統同一個函式（makeExperience）重算月數與工作性質。 */
export const EXP_PARTS: Record<string, string> = { company: '公司', title: '職稱', start: '起始年月', end: '結束年月', type: '工作性質' };
const EXP_FIELD = /^exp:(\d+):(company|title|start|end|type)$/;
/** F1（2026-12-08）人工新增經歷：newexp:<序號>:<部分>。系統沒解析出逐段經歷（例如經歷是敘述文字）時，人資可補上；匯入時接在系統解析的經歷之後，依序號排列。 */
const NEWEXP_FIELD = /^newexp:(\d+):(company|title|start|end|type|duties)$/;
/** 人工新增的經歷多一個「工作內容」（判定的相關年資要看公司、職稱、工作內容有沒有提到條件的關鍵字）。 */
export const NEWEXP_PARTS: Record<string, string> = { ...EXP_PARTS, duties: '工作內容' };
/** 依修正紀錄算出人工新增的經歷序號（由小到大）；有任一部分有值才算。 */
const addedKeys = (fields: Iterable<string>): number[] => [...new Set([...fields].map((f) => NEWEXP_FIELD.exec(f)).filter((m): m is RegExpExecArray => !!m).map((m) => +m[1]))].sort((a, b) => a - b);
const ONGOING = /^(仍在職|至今|迄今|在職中|present|now)$/i;
const SIMPLE = new Set(FIELDS.map(([k]) => k));
const CONFLICT_NOTE = /但職稱／公司含|視為正職，請人工確認|未標示工作性質/;

/** 年月寫法統一成 YYYY-MM（只寫年份就是 YYYY）；看不懂回 null。接受 2023-04、2023/4、2023.04、2023年4月、2023。 */
export function normYm(v: string): string | null {
  const m = /^(\d{4})(?:\s*[-/.年]\s*(\d{1,2})\s*月?)?$/.exec(v.trim());
  if (!m) return null;
  if (!m[2]) return m[1];
  const mo = +m[2];
  return mo >= 1 && mo <= 12 ? `${m[1]}-${String(mo).padStart(2, '0')}` : null;
}
const eduLines = (v: string): string[] => v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

/** 經歷起訖檢查（2026-12-09 驗收第 1 項）：結束早於起始回傳說明，否則 null。「仍在職」、空白或看不懂的寫法不在這裡擋；只寫年份時只比年份。 */
export function expRangeError(start: string, end: string): string | null {
  if (!start || !end || ONGOING.test(end.trim())) return null;
  const s = normYm(start), e = normYm(end);
  if (!s || !e) return null;
  const [sy, sm] = s.split('-').map(Number), [ey, em] = e.split('-').map(Number);
  const early = ey < sy || (ey === sy && sm !== undefined && em !== undefined && em < sm);
  return early ? `結束年月（${e}）早於起始年月（${s}），請檢查；還在職請寫「仍在職」` : null;
}

/** 把人工修正套用到解析結果（匯入時、去重之前）。回傳套用的欄位數。 */
export function applyCorrections(results: IngestResult[], corr: CorrectionMap): number {
  let n = 0;
  for (const r of results) {
    const s = r.submission;
    const fix = corr.get(r.sha256);
    if (!s || !fix) continue;
    const expFix = new Map<number, Map<string, string>>();
    const newFix = new Map<number, Map<string, string>>();
    for (const [field, value] of fix) {
      if (SIMPLE.has(field)) { (s as unknown as Record<string, string>)[field] = value; n++; continue; }
      if (field === 'jobCode') {
        if (!JOBS.some((j) => j.code === value)) continue; // 職缺已不存在：不套用，維持系統對應
        s.jobCode = value;
        s.warnings = s.warnings.filter((w) => !w.startsWith('無法對應職缺'));
        n++; continue;
      }
      if (field === 'education') { s.education = eduLines(value); n++; continue; }
      const nm = NEWEXP_FIELD.exec(field);
      if (nm) { const p = newFix.get(+nm[1]) ?? new Map<string, string>(); p.set(nm[2], value); newFix.set(+nm[1], p); continue; }
      const m = EXP_FIELD.exec(field);
      if (!m) continue;
      const p = expFix.get(+m[1]) ?? new Map<string, string>();
      p.set(m[2], value);
      expFix.set(+m[1], p);
    }
    for (const [idx, p] of expFix) {
      let e = s.experiences[idx];
      if (!e) continue;
      const changed = ['company', 'title', 'start', 'end'].filter((k) => p.has(k));
      if (changed.length) {
        const endV = p.get('end');
        const ongoing = endV !== undefined ? ONGOING.test(endV) : e.ongoing;
        const x = makeExperience({
          company: p.get('company') ?? e.company, title: p.get('title') ?? e.title,
          start: p.has('start') ? normYm(p.get('start') as string) : e.start,
          end: ongoing ? null : endV !== undefined ? normYm(endV) : e.end, ongoing,
          declaredType: e.declaredType, industry: e.industry, duties: e.duties, evidence: e.evidence,
        });
        // 平台自標的期間保留作對照；起訖算得出月數時一律以起訖為準（年資規則：月數以起訖日計算）
        x.monthsStated = e.monthsStated;
        if (x.precision !== 'invalid' && x.monthsComputed === null) x.months = e.monthsStated;
        x.notes.push(`人工修正${changed.map((k) => EXP_PARTS[k]).join('、')}`);
        s.experiences[idx] = x;
        e = x;
        n += changed.length;
      }
      const t = p.get('type');
      if (t && (EMP_TYPES as readonly string[]).includes(t)) {
        e.employmentType = t as typeof e.employmentType;
        e.typeBasis = 'declared';
        e.notes = [...e.notes.filter((x) => !CONFLICT_NOTE.test(x)), `人工修正工作性質為「${t}」`];
        n++;
      }
    }
    for (const k of [...newFix.keys()].sort((a, b) => a - b)) {
      const p = newFix.get(k) as Map<string, string>;
      const endV = p.get('end') ?? '';
      const ongoing = ONGOING.test(endV);
      const type = p.get('type') ?? '';
      const x = makeExperience({
        company: p.get('company') ?? '', title: p.get('title') ?? '', start: normYm(p.get('start') ?? ''), end: ongoing ? null : normYm(endV), ongoing,
        declaredType: (EMP_TYPES as readonly string[]).includes(type) ? type : null, duties: p.get('duties') ?? '', evidence: `人工新增經歷：${p.get('company') ?? ''}／${p.get('title') ?? ''}`,
      });
      if ((EMP_TYPES as readonly string[]).includes(type)) { x.employmentType = type as typeof x.employmentType; x.typeBasis = 'declared'; x.notes = x.notes.filter((t) => !CONFLICT_NOTE.test(t)); }
      x.notes.push('人工新增的經歷');
      s.experiences.push(x);
      n++;
    }
    s.warnings.push(`有 ${fix.size} 個欄位經招募人員人工修正`);
  }
  return n;
}

// ---------------------------------------------------------------- 疑似重複
interface Side {
  sha: string; candidateKey: string; name: string; phone: string; email: string; jobCode: string; channel: string; receivedAt: string;
  residence: string; education: string; latestExp: string; expKeys: Set<string>;
}
export interface SideInfo { name: string; phone: string; email: string; jobCode: string; channel: string; receivedAt: string; residence: string; education: string; latestExp: string }
export interface Suggestion { shaA: string; shaB: string; level: 'high' | 'medium' | 'name_only'; basis: string[]; conflicts: string[]; sameJob: boolean; a: SideInfo; b: SideInfo }
export const LEVEL_LABEL = { high: '高度疑似', medium: '疑似', name_only: '僅姓名相同（可能是不同人）' } as const;

const nz = (s: string): string => (s ?? '').normalize('NFKC').trim().toLowerCase();
export const normName = (s: string): string => nz(s).replace(/[（(].*?[）)]/g, '').replace(/\s+/g, '');

export function compareSides(a: Side, b: Side): Omit<Suggestion, 'shaA' | 'shaB' | 'a' | 'b'> | null {
  const basis: string[] = [];
  const conflicts: string[] = [];
  const ea = normEmail(a.email), eb = normEmail(b.email);
  const pa = normPhone(a.phone), pb = normPhone(b.phone);
  const na = normName(a.name), nb = normName(b.name);
  const sameEmail = !!ea && ea === eb, samePhone = pa.length >= 9 && pa === pb, sameName = !!na && na === nb;
  if (sameEmail) basis.push(`Email 相同（${a.email}）`); else if (ea && eb) conflicts.push('Email 不同');
  if (samePhone) basis.push(`電話相同（${a.phone}）`); else if (pa && pb) conflicts.push('電話不同');
  if (sameName) basis.push(`姓名相同（${a.name}）`); else if (na && nb) conflicts.push('姓名不同');
  const sameEdu = !!a.education && nz(a.education) === nz(b.education);
  if (sameEdu) basis.push('學歷相同（學校、科系、畢業年）'); else if (a.education && b.education) conflicts.push('學歷不同');
  const common = [...a.expKeys].filter((k) => b.expKeys.has(k));
  if (common.length) basis.push(`有 ${common.length} 段相同的工作經歷（公司與起始年月）`);
  const level = sameEmail || samePhone ? 'high' : sameName && (sameEdu || common.length) ? 'medium' : sameName ? 'name_only' : null;
  return level ? { level, basis, conflicts, sameJob: !!a.jobCode && a.jobCode === b.jobCode } : null;
}

function loadSides(db: DatabaseSync): Side[] {
  const rows = db.prepare(`SELECT s.id, e.sha256 sha, s.candidate_key, s.name, s.phone, s.email, s.job_code, s.channel, s.received_at, s.residence, s.education
    FROM candidates c JOIN submissions s ON s.id = c.primary_submission_id JOIN emails e ON e.file = s.file`).all() as Row[];
  const exps = db.prepare('SELECT company, title, start, ongoing, end FROM experiences WHERE submission_id = ? ORDER BY id');
  return rows.map((r) => {
    const xs = exps.all(r.id as number) as Row[];
    const last = xs[0];
    return {
      sha: r.sha as string, candidateKey: r.candidate_key as string, name: r.name as string, phone: r.phone as string, email: r.email as string,
      jobCode: r.job_code as string, channel: r.channel as string, receivedAt: r.received_at as string, residence: (r.residence as string) ?? '',
      education: arr(r.education)[0] ?? '', latestExp: last ? `${last.company} ${last.title}（${last.start ?? '?'}～${last.ongoing ? '仍在職' : (last.end ?? '?')}）` : '',
      expKeys: new Set(xs.filter((x) => x.company && x.start).map((x) => `${String(x.company).replace(/\s+/g, '').toLowerCase()}|${x.start}`)),
    };
  });
}

const info = (s: Side): SideInfo => ({ name: s.name, phone: s.phone, email: s.email, jobCode: s.jobCode, channel: s.channel, receivedAt: s.receivedAt, residence: s.residence, education: s.education, latestExp: s.latestExp });

/**
 * 人（跨職缺）的分組：候選人鍵 → 人的鍵。匯入時由去重算好（電話／Email 相同、人工確認同一人，並尊重「不是同一人」），
 * 存在 candidates.person_key。履歷資料庫、週報人數、跨職缺推薦、人才庫、搜尋都用這一份，不可各算各的。
 */
export function personGroupsOf(db: DatabaseSync): Map<string, string> {
  const rows = db.prepare("SELECT candidate_key k, person_key p FROM candidates").all() as Row[];
  return new Map(rows.map((r) => [r.k as string, (r.p as string) || (r.k as string)]));
}

/** 舊資料庫（還沒有 person_key 欄位）開啟時補上：用舊的分組方式（電話／Email＋人工連結）算一次，重新匯入後就改用新算法。 */
export function backfillPersonKeys(db: DatabaseSync): void {
  const g = legacyPersonGroups(db);
  const up = db.prepare('UPDATE candidates SET person_key = ? WHERE candidate_key = ?');
  for (const [k, root] of g) up.run(root, k);
}

function legacyPersonGroups(db: DatabaseSync): Map<string, string> {
  const keys = (db.prepare('SELECT candidate_key FROM candidates').all() as Row[]).map((r) => r.candidate_key as string);
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r && parent.get(r) !== undefined) r = parent.get(r) as string; return r; };
  const union = (a: string, b: string): void => { parent.set(find(a), find(b)); };
  const owner = new Map<string, string>();
  for (const c of db.prepare('SELECT candidate_key, phone, email FROM submissions').all() as Row[]) {
    for (const id of [normPhone(c.phone as string).length >= 9 ? `p:${normPhone(c.phone as string)}` : '', normEmail(c.email as string) ? `e:${normEmail(c.email as string)}` : '']) {
      if (!id) continue;
      const o = owner.get(id);
      if (o === undefined) owner.set(id, c.candidate_key as string); else union(c.candidate_key as string, o);
    }
  }
  for (const l of db.prepare('SELECT a, b FROM candidate_links').all() as Row[]) if (parent.has(l.a as string) && parent.has(l.b as string)) union(l.a as string, l.b as string);
  return new Map(keys.map((k) => [k, find(k)]));
}

export function suggestions(db: DatabaseSync): Suggestion[] {
  const sides = loadSides(db);
  const group = personGroupsOf(db);
  const done = new Set((db.prepare('SELECT sha_a, sha_b FROM dup_decisions WHERE active = 1').all() as Row[]).map((r) => pairKey(r.sha_a as string, r.sha_b as string)));
  const out: Suggestion[] = [];
  for (let i = 0; i < sides.length; i++) for (let j = i + 1; j < sides.length; j++) {
    const a = sides[i], b = sides[j];
    if (group.get(a.candidateKey) === group.get(b.candidateKey) || done.has(pairKey(a.sha, b.sha))) continue;
    const c = compareSides(a, b);
    if (c) out.push({ shaA: a.sha, shaB: b.sha, ...c, a: info(a), b: info(b) });
  }
  const order = { high: 0, medium: 1, name_only: 2 };
  return out.sort((x, y) => order[x.level] - order[y.level] || x.a.name.localeCompare(y.a.name));
}

export function pendingSuggestionCount(db: DatabaseSync): number { return suggestions(db).filter((s) => s.level !== 'name_only').length; }

// ---------------------------------------------------------------- 判定（合併／不是同一人）
export interface DecisionRow { id: number; decision: 'same' | 'different'; shaA: string; shaB: string; a: string; b: string; note: string; decidedAt: string }
export interface LogRow { action: string; label: string; a: string; b: string; basis: string[]; note: string; at: string }

const nameOfSha = (db: DatabaseSync, sha: string): string => {
  const r = db.prepare('SELECT s.name, s.job_code FROM submissions s JOIN emails e ON e.file = s.file WHERE e.sha256 = ?').get(sha) as Row | undefined;
  return r ? `${r.name}（${jobName(r.job_code as string)}）` : '（信件已不在）';
};

export function listDecisions(db: DatabaseSync): { decisions: DecisionRow[]; log: LogRow[] } {
  const d = (db.prepare('SELECT * FROM dup_decisions WHERE active = 1 ORDER BY id DESC').all() as Row[]).map((r): DecisionRow => ({
    id: r.id as number, decision: r.decision as DecisionRow['decision'], shaA: r.sha_a as string, shaB: r.sha_b as string, a: nameOfSha(db, r.sha_a as string),
    b: nameOfSha(db, r.sha_b as string), note: r.note as string, decidedAt: (r.decided_at as string).slice(0, 16).replace('T', ' '),
  }));
  const log = (db.prepare('SELECT * FROM dup_log ORDER BY id DESC LIMIT 100').all() as Row[]).map((r): LogRow => ({
    action: r.action as string, label: ACTION_LABEL[r.action as string] ?? (r.action as string), a: nameOfSha(db, r.sha_a as string), b: nameOfSha(db, r.sha_b as string),
    basis: arr(r.basis), note: r.note as string, at: (r.acted_at as string).slice(0, 16).replace('T', ' '),
  }));
  return { decisions: d, log };
}

export interface DecisionInput { action: 'same' | 'different'; shaA: string; shaB: string; note?: string; basis?: string[] }
export type Result = { ok: true } | { ok: false; error: string };

export function recordDecision(db: DatabaseSync, i: DecisionInput, now: Date = new Date()): Result {
  if (!['same', 'different'].includes(i.action)) return { ok: false, error: '動作不正確' };
  if (!i.shaA || !i.shaB || i.shaA === i.shaB) return { ok: false, error: '需要兩份不同的履歷' };
  const has = (sha: string) => !!db.prepare('SELECT 1 FROM emails WHERE sha256 = ?').get(sha);
  if (!has(i.shaA) || !has(i.shaB)) return { ok: false, error: '找不到這份履歷' };
  const [a, b] = i.shaA < i.shaB ? [i.shaA, i.shaB] : [i.shaB, i.shaA];
  const at = dateToIsoTaipei(now);
  const note = (i.note ?? '').trim().slice(0, 500);
  const basis = JSON.stringify((i.basis ?? []).slice(0, 12).map((x) => String(x).slice(0, 200)));
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE dup_decisions SET active = 0 WHERE sha_a = ? AND sha_b = ? AND active = 1').run(a, b);
    db.prepare('INSERT INTO dup_decisions (sha_a, sha_b, decision, note, decided_at) VALUES (?,?,?,?,?)').run(a, b, i.action, note, at);
    db.prepare('INSERT INTO dup_log (action, sha_a, sha_b, basis, note, acted_at) VALUES (?,?,?,?,?,?)').run(i.action === 'same' ? 'merge' : 'not_same', a, b, basis, note, at);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

/** 取消一筆判定（取消合併，或撤銷「不是同一人」）。紀錄保留。 */
export function undoDecision(db: DatabaseSync, id: number, now: Date = new Date()): Result {
  const r = db.prepare('SELECT * FROM dup_decisions WHERE id = ? AND active = 1').get(id) as Row | undefined;
  if (!r) return { ok: false, error: '找不到這筆判定' };
  const at = dateToIsoTaipei(now);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE dup_decisions SET active = 0 WHERE id = ?').run(id);
    db.prepare('INSERT INTO dup_log (action, sha_a, sha_b, note, acted_at) VALUES (?,?,?,?,?)').run(r.decision === 'same' ? 'unmerge' : 'undo_not_same', r.sha_a as string, r.sha_b as string, '', at);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

/** 兩份履歷各自所在的候選人鍵（供合併後把先前的覆核決定帶過去）。 */
export function candidateKeysOf(db: DatabaseSync, shas: string[]): string[] {
  const q = db.prepare('SELECT s.candidate_key k FROM submissions s JOIN emails e ON e.file = s.file WHERE e.sha256 = ?');
  return [...new Set(shas.map((s) => (q.get(s) as Row | undefined)?.k as string).filter(Boolean))];
}

/**
 * 合併後候選人的鍵可能改變：把舊鍵上的人工覆核（決定、理由）帶到新鍵，不蓋掉新鍵原有的內容，並在備註註明來源。
 * 舊鍵的資料保留（可復原、可追溯）。
 */
export function carryReview(db: DatabaseSync, oldKeys: string[], newKey: string, now: Date = new Date()): void {
  const at = dateToIsoTaipei(now);
  const get = db.prepare('SELECT * FROM manual_review WHERE candidate_key = ?');
  for (const ok of oldKeys) {
    if (ok === newKey) continue;
    const o = get.get(ok) as Row | undefined;
    if (!o || (!o.decision && !o.reason && !o.note && !o.replied_at)) continue;
    const n = get.get(newKey) as Row | undefined;
    const tag = mergeTag(o);
    if (!n) {
      db.prepare('INSERT INTO manual_review (candidate_key, decision, reason, note, replied_at, updated_at, stage_notes) VALUES (?,?,?,?,?,?,?)').run(newKey, o.decision as string | null, o.reason as string, `${o.note ?? ''}${tag}`.trim(), o.replied_at as string | null, at, (o.stage_notes as string | null) ?? null);
    } else if ((n.decision !== o.decision || n.reason !== o.reason) && !String(n.note ?? '').includes(tag)) {
      db.prepare('UPDATE manual_review SET note = ?, updated_at = ? WHERE candidate_key = ?').run(`${n.note ?? ''}${tag}`.trim(), at, newKey);
    }
    const cur = get.get(newKey) as Row;
    db.prepare('INSERT INTO review_log (candidate_key, decision, reason, note, replied_at, logged_at) VALUES (?,?,?,?,?,?)').run(newKey, cur.decision as string | null, cur.reason as string, `合併：帶入 ${ok} 的覆核`, cur.replied_at as string | null, at);
  }
}

// ---------------------------------------------------------------- 人工修正
export interface FixField { field: string; label: string; value: string; original: string | null; kind?: 'job' | 'lines' }
export interface FixExp {
  index: number; duties: string;
  /** 修正欄位的前綴：系統解析的經歷是 exp:<i>，人工新增的是 newexp:<序號> */
  base: string; added: boolean; company: string; title: string; start: string; end: string; period: string; type: string;
  /** 工作性質的系統原判（沿用舊欄位名稱） */
  original: string | null;
  /** 各部分的系統原值（沒修正過是 null） */
  originals: Record<string, string | null>;
}
export interface FixTarget { sha: string; name: string; jobCode: string; channel: string; receivedAt: string; fields: FixField[]; experiences: FixExp[]; manual: boolean; nextNew: number; freeText: string }

const fieldValue = (r: Row, f: string, col: string): string => (f === 'education' ? arr(r[col]).join('\n') : ((r[col] as string) ?? ''));
const expValue = (x: Row, part: string): string =>
  part === 'end' ? (x.ongoing ? '仍在職' : ((x.end as string) ?? '')) : part === 'type' ? (x.employment_type as string) : ((x[part] as string) ?? '');

export function listFixTargets(db: DatabaseSync, q: string): FixTarget[] {
  const like = `%${q.trim()}%`;
  const rows = db.prepare(`SELECT s.*, e.sha256 sha FROM submissions s JOIN emails e ON e.file = s.file
    WHERE ? = '%%' OR s.name LIKE ? OR s.phone LIKE ? OR s.email LIKE ? ORDER BY s.name, s.received_at LIMIT 30`).all(like, like, like, like) as Row[];
  const corr = db.prepare('SELECT field, original FROM corrections WHERE sha = ?');
  const exps = db.prepare('SELECT company, title, start, ongoing, end, employment_type, duties FROM experiences WHERE submission_id = ? ORDER BY id');
  const manual = db.prepare('SELECT 1 FROM mail_as_resume WHERE sha256 = ?');
  return rows.map((r): FixTarget => {
    const orig = new Map((corr.all(r.sha as string) as Row[]).map((c) => [c.field as string, c.original as string]));
    const o = (f: string): string | null => (orig.has(f) ? (orig.get(f) as string) : null);
    const added = addedKeys(orig.keys());
    const xs = exps.all(r.id as number) as Row[];
    const sysCount = Math.max(0, xs.length - added.length);
    return {
      sha: r.sha as string, name: r.name as string, jobCode: r.job_code as string, channel: r.channel as string, receivedAt: r.received_at as string,
      fields: ALL_FIELDS.map(([f, label, col]) => ({ field: f, label, value: fieldValue(r, f, col), original: o(f), ...(f === 'jobCode' ? { kind: 'job' as const } : f === 'education' ? { kind: 'lines' as const } : {}) })),
      nextNew: added.length ? added[added.length - 1] + 1 : 0, freeText: (r.free_text_experience as string) ?? '',
      experiences: xs.map((x, i): FixExp => ({
        index: i, duties: (x.duties as string) ?? '', base: i < sysCount ? `exp:${i}` : `newexp:${added[i - sysCount]}`, added: i >= sysCount, company: x.company as string, title: x.title as string, start: expValue(x, 'start'), end: expValue(x, 'end'),
        period: `${x.start ?? '?'}～${x.ongoing ? '仍在職' : (x.end ?? '?')}`, type: x.employment_type as string,
        original: i < sysCount ? o(`exp:${i}:type`) : null, originals: Object.fromEntries(Object.keys(EXP_PARTS).map((p) => [p, i < sysCount ? o(`exp:${i}:${p}`) : null])),
      })),
      manual: !!manual.get(r.sha as string),
    };
  });
}

export interface FixInput { sha: string; field: string; value: string; reason?: string }
export interface FixBatch { sha: string; changes: Array<{ field: string; value: string }>; reason?: string }

/** 儲存一個欄位的人工修正；value 留空 = 還原系統值。 */
export function saveCorrection(db: DatabaseSync, i: FixInput, now: Date = new Date()): Result {
  if (!i || typeof i.sha !== 'string' || !i.sha || typeof i.field !== 'string') return { ok: false, error: '缺少要修正的履歷或欄位' };
  return saveCorrections(db, { sha: i.sha, changes: [{ field: i.field, value: i.value }], reason: i.reason }, now);
}

/** 一次儲存同一份履歷的多個欄位（例如同一段經歷的公司、職稱、起訖），共用一個原因、同一個交易。value 留空 = 還原系統值。 */
export function saveCorrections(db: DatabaseSync, b: FixBatch, now: Date = new Date()): Result {
  if (!b || typeof b.sha !== 'string' || !b.sha || !Array.isArray(b.changes) || !b.changes.length) return { ok: false, error: '缺少要修正的履歷或欄位' };
  const sub = db.prepare('SELECT s.*, s.id sid FROM submissions s JOIN emails e ON e.file = s.file WHERE e.sha256 = ?').get(b.sha) as Row | undefined;
  if (!sub) return { ok: false, error: '找不到這份履歷' };
  const reason = (typeof b.reason === 'string' ? b.reason : '').trim().slice(0, 500);
  const exps = db.prepare('SELECT company, title, start, ongoing, end, employment_type FROM experiences WHERE submission_id = ? ORDER BY id').all(sub.sid as number) as Row[];
  const plan: Array<{ field: string; value: string; current: string }> = [];
  for (const c of b.changes) {
    if (!c || typeof c.field !== 'string') return { ok: false, error: '缺少要修正的欄位' };
    if (c.value !== undefined && c.value !== null && typeof c.value !== 'string') return { ok: false, error: '修正值格式不正確' };
    const field = c.field;
    let value = (c.value ?? '').trim();
    let current: string;
    const em = EXP_FIELD.exec(field) ?? NEWEXP_FIELD.exec(field);
    if (em) {
      const isNew = field.startsWith('newexp:');
      const x = isNew ? null : exps[+em[1]];
      if (!isNew && !x) return { ok: false, error: '找不到這段經歷' };
      const part = em[2];
      current = isNew ? (((db.prepare('SELECT value FROM corrections WHERE sha = ? AND field = ?').get(b.sha, field) as Row | undefined)?.value as string) ?? '') : expValue(x as Row, part);
      if (value && part === 'type' && !(EMP_TYPES as readonly string[]).includes(value)) return { ok: false, error: `工作性質只能是：${EMP_TYPES.join('、')}` };
      if (value && part === 'start') {
        const v = normYm(value);
        if (!v) return { ok: false, error: '起始年月請寫成 2023-04（只知道年份可寫 2023）' };
        value = v;
      }
      if (value && part === 'end') {
        const v = ONGOING.test(value) ? '仍在職' : normYm(value);
        if (!v) return { ok: false, error: '結束年月請寫成 2023-04，還在職請寫「仍在職」' };
        value = v;
      }
      value = value.slice(0, part === 'duties' ? 3000 : 200);
    } else if (field === 'jobCode') {
      current = (sub.job_code as string) ?? '';
      if (value && !JOBS.some((j) => j.code === value)) return { ok: false, error: '請選應徵職缺' };
    } else if (field === 'education') {
      current = arr(sub.education).join('\n');
      value = eduLines(value).join('\n').slice(0, 500);
    } else if (SIMPLE.has(field)) {
      current = (sub[FIELDS.find(([f]) => f === field)?.[2] as string] as string) ?? '';
      value = value.slice(0, 500);
    } else return { ok: false, error: '這個欄位不能修正' };
    const corrected = !!db.prepare('SELECT 1 FROM corrections WHERE sha = ? AND field = ?').get(b.sha, field);
    if (!value && !corrected) continue; // 本來就是系統值，不必還原
    if (value && value === current && !corrected) continue; // 跟系統值一樣，不算修正
    plan.push({ field, value, current });
  }
  if (!plan.length) return { ok: false, error: '沒有要修改的內容（跟目前的值一樣）' };
  // 人工新增的經歷：新增時起始年月與公司或職稱必填
  const existing = new Set((db.prepare('SELECT field FROM corrections WHERE sha = ?').all(b.sha) as Row[]).map((r) => r.field as string));
  for (const k of addedKeys(plan.map((p) => p.field))) {
    const val = (part: string): string => plan.find((p) => p.field === `newexp:${k}:${part}`)?.value ?? '';
    const isCreate = !Object.keys(NEWEXP_PARTS).some((part) => existing.has(`newexp:${k}:${part}`));
    if (isCreate && (!val('start') || !(val('company') || val('title')))) return { ok: false, error: '新增經歷請至少填公司或職稱，以及起始年月' };
  }
  // 起訖檢查：新增經歷與修改既有經歷都套用；沒改到的那一端用目前的值（還原的用系統原值）
  const touched = new Set(plan.map((p) => (EXP_FIELD.test(p.field) || NEWEXP_FIELD.test(p.field) ? p.field.replace(/:[a-z]+$/, '') : '')).filter(Boolean));
  for (const base of touched) {
    const eff = (part: string): string => {
      const f = `${base}:${part}`;
      const p = plan.find((x) => x.field === f);
      const prev = db.prepare('SELECT value, original FROM corrections WHERE sha = ? AND field = ?').get(b.sha, f) as Row | undefined;
      if (p) return p.value || (prev ? ((prev.original as string) ?? '') : p.current);
      if (base.startsWith('newexp:')) return prev ? ((prev.value as string) ?? '') : '';
      const x = exps[+base.split(':')[1]];
      return x ? expValue(x, part) : '';
    };
    const err = expRangeError(eff('start'), eff('end'));
    if (err) return { ok: false, error: err };
  }
  if (plan.some((p) => p.value) && !reason) return { ok: false, error: '請寫修正原因（修正時原因必填）' };
  const at = dateToIsoTaipei(now);
  db.exec('BEGIN');
  try {
    for (const { field, value, current } of plan) {
      const prev = db.prepare('SELECT * FROM corrections WHERE sha = ? AND field = ?').get(b.sha, field) as Row | undefined;
      const original = prev ? (prev.original as string) : current;
      if (!value) db.prepare('DELETE FROM corrections WHERE sha = ? AND field = ?').run(b.sha, field);
      else db.prepare(`INSERT INTO corrections (sha, field, value, original, reason, corrected_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(sha, field) DO UPDATE SET value = excluded.value, reason = excluded.reason, corrected_at = excluded.corrected_at`).run(b.sha, field, value, original, reason, at);
      db.prepare('INSERT INTO correction_log (sha, field, old_value, new_value, reason, logged_at) VALUES (?,?,?,?,?,?)').run(b.sha, field, current, value || original, value ? reason : '還原系統值', at);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

/** 修正紀錄的欄位名稱；應徵職缺的值顯示職缺名稱。 */
function fieldLabel(field: string): string {
  const m = EXP_FIELD.exec(field);
  if (m) return `第 ${+m[1] + 1} 段經歷的${EXP_PARTS[m[2]]}`;
  const nm = NEWEXP_FIELD.exec(field);
  if (nm) return `人工新增經歷（${+nm[1] + 1}）的${NEWEXP_PARTS[nm[2]]}`;
  return ALL_FIELDS.find(([f]) => f === field)?.[1] ?? field;
}
const showValue = (field: string, v: string): string => (field === 'jobCode' && v ? jobName(v) : field === 'education' ? v.split('\n').join('；') : v);

export function correctionLog(db: DatabaseSync): Array<{ name: string; field: string; oldValue: string; newValue: string; reason: string; at: string }> {
  return (db.prepare('SELECT * FROM correction_log ORDER BY id DESC LIMIT 100').all() as Row[]).map((r) => ({
    name: nameOfSha(db, r.sha as string), field: fieldLabel(String(r.field)),
    oldValue: showValue(String(r.field), r.old_value as string), newValue: showValue(String(r.field), r.new_value as string), reason: r.reason as string, at: (r.logged_at as string).slice(0, 16).replace('T', ' '),
  }));
}
