// 人工覆核：專員勾「進面試／備取／不適合」並寫理由；婉拒信只產草稿；主管名單只含進面試者且不含聯絡方式與敏感欄位。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { tenureText } from './lib/exp.ts';
import { REPORT_CONFIG } from './settings.ts';

export const DECISIONS = ['進面試', '備取', '不適合'] as const;
export type Decision = (typeof DECISIONS)[number];

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
const jobTitle = (code: string): string => JOBS.find((j) => j.code === code)?.title ?? code;

const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

export interface CandidateRow {
  key: string; jobCode: string; jobTitle: string; name: string; phone: string; email: string; channels: string[]; submissions: number;
  firstReceivedAt: string; overdue: boolean; daysElapsed: number; warnings: string[]; securityFlags: string[];
  decision: Decision | null; reason: string; note: string; repliedAt: string | null;
}

export function listCandidates(db: DatabaseSync): CandidateRow[] {
  const rows = db.prepare(`
    SELECT c.*, m.decision, m.reason, m.note, m.replied_at
    FROM candidates c
    LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key
    ORDER BY c.job_code, c.first_received_at`).all() as Row[];
  return rows.map((r) => {
    const days = dayDiff(REPORT_CONFIG.asOf, (r.first_received_at as string).slice(0, 10));
    return {
      key: r.candidate_key as string, jobCode: r.job_code as string, jobTitle: jobTitle(r.job_code as string), name: r.name as string,
      phone: r.phone as string, email: r.email as string, channels: arr(r.channels), submissions: r.submission_count as number,
      firstReceivedAt: r.first_received_at as string, daysElapsed: days, overdue: days > REPORT_CONFIG.overdue.days && !r.replied_at && !r.decision, // 已勾已回覆、或已標決定，就不算逾期
      warnings: arr(r.warnings), securityFlags: arr(r.security_flags),
      decision: (r.decision as Decision) ?? null, reason: (r.reason as string) ?? '', note: (r.note as string) ?? '', repliedAt: (r.replied_at as string) ?? null,
    };
  });
}

export interface ReviewInput { key: string; decision?: string | null; reason?: string; note?: string; replied?: boolean }
export type SaveResult = { ok: true } | { ok: false; error: string };

/** 儲存人工覆核。只改有傳進來的欄位；有決定就必須有理由。每次異動另存歷史。 */
export function saveReview(db: DatabaseSync, input: ReviewInput, now: Date = new Date()): SaveResult {
  const exists = db.prepare('SELECT 1 FROM candidates WHERE candidate_key = ?').get(input.key);
  if (!exists) return { ok: false, error: '找不到這位候選人' };
  const cur = (db.prepare('SELECT * FROM manual_review WHERE candidate_key = ?').get(input.key) as Row | undefined) ?? {};
  const decision = input.decision === undefined ? ((cur.decision as string) ?? null) : input.decision || null;
  if (decision !== null && !(DECISIONS as readonly string[]).includes(decision)) return { ok: false, error: `決定只能是：${DECISIONS.join('、')}` };
  const reason = (input.reason ?? (cur.reason as string) ?? '').trim();
  const note = (input.note ?? (cur.note as string) ?? '').trim();
  if (decision !== null && !reason) return { ok: false, error: '請寫一句理由（勾選決定時理由必填）' };
  const stamp = dateToIsoTaipei(now);
  const replied = input.replied === undefined ? ((cur.replied_at as string) ?? null) : input.replied ? ((cur.replied_at as string) ?? stamp) : null;
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO manual_review (candidate_key, decision, reason, note, replied_at, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(candidate_key) DO UPDATE SET decision=excluded.decision, reason=excluded.reason, note=excluded.note, replied_at=excluded.replied_at, updated_at=excluded.updated_at`)
      .run(input.key, decision, reason, note, replied, stamp);
    db.prepare('INSERT INTO review_log (candidate_key, decision, reason, note, replied_at, logged_at) VALUES (?,?,?,?,?,?)').run(input.key, decision, reason, note, replied, stamp);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return { ok: true };
}

const TEMPLATE_PATH = fileURLToPath(new URL('../config/rejection-template.txt', import.meta.url));

/** 婉拒信草稿：只有專員已標「不適合」（代表已看過）才產生；不含判斷理由；系統絕不寄送。 */
export function rejectionDraft(db: DatabaseSync, key: string, template: string = readFileSync(TEMPLATE_PATH, 'utf8')): { ok: true; subject: string; to: string; body: string } | { ok: false; error: string } {
  const c = db.prepare('SELECT c.name, c.job_code, c.email, m.decision, m.reason FROM candidates c LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key WHERE c.candidate_key = ?').get(key) as Row | undefined;
  if (!c) return { ok: false, error: '找不到這位候選人' };
  if (c.decision !== '不適合') return { ok: false, error: '只有專員已標示「不適合」的候選人才能產生婉拒信草稿（需先由您看過）' };
  const body = template.replace(/\{姓名\}/g, c.name as string).replace(/\{職缺\}/g, jobTitle(c.job_code as string));
  return { ok: true, subject: `應徵結果通知｜${jobTitle(c.job_code as string)}`, to: c.email as string, body: `【草稿｜請您確認後自行寄出，系統不會自動寄送】\n\n${body}` };
}

export interface RejectionDraftRow { key: string; name: string; jobCode: string; job: string; to: string; subject: string; body: string; repliedAt: string | null; decidedAt: string }

/** 婉拒信草稿清單：所有已標「不適合」的人各一封草稿，供專員複製後自行寄出。系統不寄信、不含內部判斷理由。 */
export function rejectionDrafts(db: DatabaseSync, template: string = readFileSync(TEMPLATE_PATH, 'utf8')): RejectionDraftRow[] {
  const rows = db.prepare(`SELECT c.candidate_key k, c.job_code, m.replied_at, m.updated_at FROM manual_review m JOIN candidates c ON c.candidate_key = m.candidate_key
    WHERE m.decision = '不適合' ORDER BY c.job_code, c.first_received_at`).all() as Row[];
  return rows.flatMap((r) => {
    const d = rejectionDraft(db, r.k as string, template);
    if (!d.ok) return [];
    const c = db.prepare('SELECT name FROM candidates WHERE candidate_key = ?').get(r.k as string) as Row;
    return [{ key: r.k as string, name: c.name as string, jobCode: r.job_code as string, job: jobTitle(r.job_code as string), to: d.to, subject: d.subject, body: d.body, repliedAt: (r.replied_at as string) ?? null, decidedAt: (r.updated_at as string) ?? '' }];
  });
}

export interface ManagerRow { name: string; jobCode: string; job: string; education: string; fulltime: string; reason: string; links: string[] }

/** 給用人主管的名單：只含「進面試」；不含電話、Email、性別、年齡等。 */
export function managerList(db: DatabaseSync): ManagerRow[] {
  const rows = db.prepare(`SELECT c.candidate_key k, c.name, c.job_code, c.fulltime_months, c.fulltime_unknown_count, c.fulltime_tentative_count, c.primary_submission_id pid, m.reason
    FROM manual_review m JOIN candidates c ON c.candidate_key = m.candidate_key
    WHERE m.decision = '進面試' ORDER BY c.job_code, c.first_received_at`).all() as Row[];
  const sub = db.prepare('SELECT education, portfolio_urls FROM submissions WHERE id = ?');
  return rows.map((r) => {
    const s = sub.get(r.pid as number) as Row;
    return {
      name: r.name as string, jobCode: r.job_code as string, job: jobTitle(r.job_code as string), education: arr(s.education)[0] ?? '（履歷未提供）',
      fulltime: tenureText({ months: r.fulltime_months as number, unknownCount: r.fulltime_unknown_count as number, tentativeCount: (r.fulltime_tentative_count as number) ?? 0 }),
      reason: r.reason as string, links: arr(s.portfolio_urls),
    };
  });
}
