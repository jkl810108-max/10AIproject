// 人才庫轉介（2026-12-10 依使用者要求）：同一位應徵者這次職缺不適合時保留原覆核；若有其他適合的職缺，
// 專員先用「詢問意願」草稿自己寄信（系統不寄信），對方同意後按「建立應徵紀錄」，為這個人新增該職缺的應徵。
// 人工決定存在 job_transfers（人工表，永不 drop），在「匯入時」套用（人工修正之後、去重之前）：
// 複製這個人代表份履歷的解析結果，改成目標職缺、管道「人才庫轉介」、投遞時間＝專員填的日期，所以重新匯入不會消失；之後照一般規則判定。
// 取消（需理由）只停用、不刪紀錄；兩者都記 job_transfer_log。
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { IngestResult } from './ingest.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import { asOf } from './lib/exp.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { personGroupsOf } from './dupes.ts';
import { POLICY, fillTemplate } from './policy.ts';

type Row = Record<string, unknown>;
export const TRANSFER_CHANNEL = '人才庫轉介';

export const TRANSFER_DDL = `
CREATE TABLE IF NOT EXISTS job_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_sha TEXT NOT NULL, job_code TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
  from_job TEXT NOT NULL DEFAULT '', received_on TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, undo_reason TEXT NOT NULL DEFAULT '', undone_at TEXT
);
CREATE TABLE IF NOT EXISTS job_transfer_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, transfer_id INTEGER NOT NULL, action TEXT NOT NULL CHECK (action IN ('create','undo')),
  detail TEXT NOT NULL, reason TEXT NOT NULL, logged_at TEXT NOT NULL
);`;

export interface Transfer { id: number; sourceSha: string; jobCode: string; name: string; fromJob: string; receivedOn: string; reason: string; createdAt: string; active: boolean; undoReason: string; undoneAt: string | null }
type Result = { ok: true; id?: number } | { ok: false; error: string };

const toT = (r: Row): Transfer => ({
  id: r.id as number, sourceSha: r.source_sha as string, jobCode: r.job_code as string, name: r.name as string, fromJob: r.from_job as string,
  receivedOn: r.received_on as string, reason: r.reason as string, createdAt: r.created_at as string, active: !!r.active,
  undoReason: (r.undo_reason as string) ?? '', undoneAt: (r.undone_at as string) ?? null,
});

export function loadTransfers(db: DatabaseSync): Transfer[] {
  return (db.prepare('SELECT * FROM job_transfers WHERE active = 1 ORDER BY id').all() as Row[]).map(toT);
}

/** 轉介建立的那份投遞的信件指紋（64 位十六進位，與一般信件同格式，人工修正、覆核紀錄都能用它當鍵）。 */
export const transferSha = (t: { id: number; sourceSha: string }): string => createHash('sha256').update(`transfer:${t.id}:${t.sourceSha}`).digest('hex');

/** 匯入時套用：複製來源履歷的解析結果，改成目標職缺。來源信不在（資料已刪）或不是履歷就略過。 */
export function applyTransfers(results: IngestResult[], list: Transfer[]): IngestResult[] {
  const out: IngestResult[] = [];
  for (const t of list) {
    const src = results.find((r) => r.sha256 === t.sourceSha && r.kind === 'resume' && r.submission);
    if (!src?.submission || !JOBS.some((j) => j.code === t.jobCode)) continue;
    const at = `${t.receivedOn}T09:00:00+08:00`;
    const s = structuredClone(src.submission);
    Object.assign(s, {
      channel: TRANSFER_CHANNEL, jobCode: t.jobCode, jobTitleRaw: jobName(t.jobCode), receivedAt: at, mailDate: at, forwardedBy: null,
      receivedAtSource: `人才庫轉介：專員建立（原應徵 ${t.fromJob || '其他職缺'}，理由：${t.reason}）`,
    });
    s.warnings = [...s.warnings, `人才庫轉介：這份應徵由專員依原履歷（${t.fromJob || '其他職缺'}）建立，不是應徵者新投遞的信`];
    out.push({ file: `人才庫轉介/${t.id}.eml`, sha256: transferSha(t), subject: `人才庫轉介：${jobName(t.jobCode)}－${s.name}`, fromAddr: '', mailDate: at, kind: 'resume', submission: s });
  }
  return [...results, ...out];
}

/** 候選人鍵 → 此人的代表份信件（最新一封履歷）與已應徵過的職缺。 */
function personOf(db: DatabaseSync, key: string): { name: string; sha: string; jobs: Set<string>; fromJob: string } | null {
  const groups = personGroupsOf(db);
  const root = groups.get(key);
  if (!root) return null;
  const keys = [...groups.entries()].filter(([, p]) => p === root).map(([k]) => k);
  const ph = keys.map(() => '?').join(',');
  const subs = db.prepare(`SELECT s.candidate_key, s.job_code, s.name, s.received_at, s.channel, e.sha256 FROM submissions s JOIN emails e ON e.file = s.file WHERE s.candidate_key IN (${ph}) ORDER BY s.received_at DESC`).all(...keys) as Row[];
  const real = subs.filter((s) => s.channel !== TRANSFER_CHANNEL);
  const best = real[0] ?? subs[0];
  if (!best) return null;
  return { name: best.name as string, sha: best.sha256 as string, jobs: new Set(subs.map((s) => s.job_code as string).filter(Boolean)), fromJob: [...new Set(real.map((s) => jobName(s.job_code as string)))].join('、') };
}

/** 建立應徵紀錄（尚未重新匯入；呼叫端存檔後要 importInbox）。 */
export function createTransfer(db: DatabaseSync, i: { key?: unknown; jobCode?: unknown; reason?: unknown; date?: unknown }, now: Date = new Date()): Result {
  const key = String(i.key ?? ''), job = String(i.jobCode ?? ''), reason = String(i.reason ?? '').trim();
  const date = String(i.date ?? '').trim() || asOf();
  if (!JOBS.some((j) => j.code === job)) return { ok: false, error: '請選要轉介的職缺' };
  if (!reason) return { ok: false, error: '請填理由（例如：已電話確認有意願）' };
  if (reason.length > 1000) return { ok: false, error: '理由太長' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return { ok: false, error: '日期格式要是 YYYY-MM-DD' };
  const p = personOf(db, key);
  if (!p) return { ok: false, error: '找不到這位應徵者' };
  if (p.jobs.has(job)) return { ok: false, error: `這個人已經有「${jobName(job)}」的應徵紀錄` };
  const at = dateToIsoTaipei(now);
  db.exec('BEGIN');
  try {
    const r = db.prepare('INSERT INTO job_transfers (source_sha, job_code, name, from_job, received_on, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.sha, job, p.name, p.fromJob, date, reason, at);
    const id = Number(r.lastInsertRowid);
    db.prepare('INSERT INTO job_transfer_log (transfer_id, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)').run(id, 'create', JSON.stringify({ name: p.name, job: jobName(job), from: p.fromJob, date }), reason, at);
    db.exec('COMMIT');
    return { ok: true, id };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/**
 * 一次替多位建立應徵紀錄（2026-12-11 依使用者要求：跨職缺推薦勾選後「進面試」）。先全部檢查，任何一位不合規定就整批不存並說是哪一位；
 * 同一個交易寫入。回傳每筆的轉介 id 與它在匯入後的檔名（`人才庫轉介/<id>.eml`），呼叫端 importInbox 後用檔名找到新的候選人鍵。
 */
export function createTransfers(db: DatabaseSync, items: Array<{ key?: unknown; jobCode?: unknown }>, reasonIn: unknown, now: Date = new Date()): { ok: true; created: Array<{ id: number; file: string; name: string; jobCode: string }> } | { ok: false; error: string } {
  const reason = String(reasonIn ?? '').trim();
  if (!Array.isArray(items) || !items.length) return { ok: false, error: '請先勾選要進面試的人' };
  if (items.length > 200) return { ok: false, error: '一次最多 200 位' };
  if (!reason) return { ok: false, error: '請填理由（例如：已電話確認有意願）' };
  if (reason.length > 1000) return { ok: false, error: '理由太長' };
  const date = asOf();
  const plan: Array<{ p: NonNullable<ReturnType<typeof personOf>>; job: string }> = [];
  const seen = new Set<string>();
  for (const it of items) {
    const key = String(it.key ?? ''), job = String(it.jobCode ?? '');
    const p = personOf(db, key);
    if (!p) return { ok: false, error: '找不到這位應徵者（' + key + '），整批都沒有存' };
    if (!JOBS.some((j) => j.code === job)) return { ok: false, error: `${p.name}：職缺不正確，整批都沒有存` };
    if (p.jobs.has(job)) return { ok: false, error: `${p.name} 已經有「${jobName(job)}」的應徵紀錄，整批都沒有存` };
    if (seen.has(p.sha + '|' + job)) continue; // 同一人同職缺勾了兩次只建一筆
    seen.add(p.sha + '|' + job);
    plan.push({ p, job });
  }
  const at = dateToIsoTaipei(now);
  const created: Array<{ id: number; file: string; name: string; jobCode: string }> = [];
  db.exec('BEGIN');
  try {
    for (const { p, job } of plan) {
      const r = db.prepare('INSERT INTO job_transfers (source_sha, job_code, name, from_job, received_on, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.sha, job, p.name, p.fromJob, date, reason, at);
      const id = Number(r.lastInsertRowid);
      db.prepare('INSERT INTO job_transfer_log (transfer_id, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)').run(id, 'create', JSON.stringify({ name: p.name, job: jobName(job), from: p.fromJob, date, via: '跨職缺推薦→進面試' }), reason, at);
      created.push({ id, file: `人才庫轉介/${id}.eml`, name: p.name, jobCode: job });
    }
    db.exec('COMMIT');
    return { ok: true, created };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** 取消轉介建立的應徵紀錄（需理由；只停用，紀錄保留）。 */
export function undoTransfer(db: DatabaseSync, i: { id?: unknown; reason?: unknown }, now: Date = new Date()): Result {
  const id = Number(i.id), reason = String(i.reason ?? '').trim();
  if (!reason) return { ok: false, error: '請填取消的理由' };
  const t = db.prepare('SELECT * FROM job_transfers WHERE id = ? AND active = 1').get(id) as Row | undefined;
  if (!t) return { ok: false, error: '找不到這筆轉介' };
  const at = dateToIsoTaipei(now);
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE job_transfers SET active = 0, undo_reason = ?, undone_at = ? WHERE id = ?').run(reason, at, id);
    db.prepare('INSERT INTO job_transfer_log (transfer_id, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)').run(id, 'undo', JSON.stringify({ name: t.name, job: jobName(t.job_code as string) }), reason, at);
    db.exec('COMMIT');
    return { ok: true };
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** 轉介紀錄（給畫面列出、可取消）：有效的在前。 */
export function listTransfers(db: DatabaseSync): Array<Transfer & { jobTitle: string }> {
  return (db.prepare('SELECT * FROM job_transfers ORDER BY active DESC, id DESC').all() as Row[]).map(toT).map((t) => ({ ...t, jobTitle: jobName(t.jobCode) }));
}

/** 詢問應徵意願的信件草稿（只產生文字，系統不寄信）。 */
export function inquiryDraft(db: DatabaseSync, key: string, job: string): { ok: true; text: string; to: string } | { ok: false; error: string } {
  if (!JOBS.some((j) => j.code === job)) return { ok: false, error: '請選職缺' };
  const p = personOf(db, key);
  if (!p) return { ok: false, error: '找不到這位應徵者' };
  const c = db.prepare('SELECT email FROM candidates WHERE candidate_key = ?').get(key) as Row | undefined;
  const text = fillTemplate(POLICY.templates.inquiryMail, { 姓名: p.name, 職缺: jobName(job), 原應徵職缺: p.fromJob || '其他' });
  return { ok: true, text, to: (c?.email as string) ?? '' };
}
