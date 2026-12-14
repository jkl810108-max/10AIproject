// 無法判別郵件（原「非履歷郵件」）：職缺到期提醒、應徵者詢問、無法判斷的信，集中放在這裡；可看原信、移到垃圾桶、從垃圾桶還原或永久刪除。
// 垃圾桶狀態存在 mail_trash（以信件內容 sha256 為鍵，屬於人工資料，重新匯入不會被洗掉）。
// 履歷信不在此列：履歷信屬於候選人，不能從這裡丟掉。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { dateToIsoTaipei, htmlToLines } from './lib/text.ts';
import { parseEml } from './lib/mime.ts';
import { extractAttachment } from './lib/attachments.ts';
import { maskSensitive } from './lib/sensitive.ts';
import { guessResume } from './manual-resume.ts';
import type { Guess } from './manual-resume.ts';

type Row = Record<string, unknown>;

export const KIND_LABEL: Record<string, string> = {
  job_expiry_reminder: '職缺到期提醒',
  candidate_inquiry: '應徵者詢問',
  unknown: '無法判斷',
};

export interface MailRow {
  sha256: string; file: string; kind: string; kindLabel: string; subject: string; from: string; date: string; summary: string; trashedAt: string | null;
  /** 曾人工轉成履歷、後來改回時的標註（最近一次紀錄是「改回」才有）。 */
  undoNote: string | null;
  /** #44 從履歷退回的信：退回的時間與理由（可「改回履歷」）。 */
  returnedNote: string | null;
}

export function listMails(db: DatabaseSync): { inbox: MailRow[]; trash: MailRow[] } {
  const rows = db.prepare(`SELECT e.sha256, e.file, e.kind, e.subject, e.from_addr, e.mail_date, n.summary, t.trashed_at
    FROM emails e LEFT JOIN notices n ON n.file = e.file LEFT JOIN mail_trash t ON t.sha256 = e.sha256
    WHERE e.kind != 'resume' ORDER BY e.mail_date DESC, e.file`).all() as Row[];
  // 每封信最近一次的「人工轉成履歷」紀錄：最近一次是「改回」就標註時間與理由
  const lastLog = new Map<string, Row>();
  for (const l of db.prepare('SELECT sha256, action, reason, logged_at FROM mail_as_resume_log WHERE id IN (SELECT MAX(id) FROM mail_as_resume_log GROUP BY sha256)').all() as Row[]) lastLog.set(l.sha256 as string, l);
  const noteOf = (sha: string): string | null => {
    const l = lastLog.get(sha);
    return l && l.action === 'undo' ? `曾轉成履歷，於 ${(l.logged_at as string).slice(0, 16).replace('T', ' ')} 改回（理由：${l.reason as string}）` : null;
  };
  const returned = new Map((db.prepare('SELECT sha256, reason, decided_at FROM resume_as_mail').all() as Row[]).map((r) => [r.sha256 as string, `招募專員於 ${(r.decided_at as string).slice(0, 16).replace('T', ' ')} 從履歷退回（理由：${r.reason as string}）`]));
  const all: MailRow[] = rows.map((r) => ({
    sha256: r.sha256 as string, file: r.file as string, kind: r.kind as string, kindLabel: KIND_LABEL[r.kind as string] ?? (r.kind as string),
    subject: (r.subject as string) ?? '', from: (r.from_addr as string) ?? '', date: (r.mail_date as string) ?? '',
    summary: (r.summary as string) ?? '', trashedAt: (r.trashed_at as string) ?? null, undoNote: noteOf(r.sha256 as string),
    returnedNote: returned.get(r.sha256 as string) ?? null,
  }));
  return { inbox: all.filter((m) => !m.trashedAt), trash: all.filter((m) => m.trashedAt) };
}

export type MailAction = 'trash' | 'restore' | 'delete';
export type MailResult = { ok: true; message: string } | { ok: false; error: string };

/** 找出專案信件副本中內容與 sha256 相同的所有檔案（含不同批次的重複副本）。 */
function copiesOf(inboxRoot: string, sha: string): string[] {
  if (!existsSync(inboxRoot)) return [];
  const found: string[] = [];
  for (const b of readdirSync(inboxRoot)) {
    const d = join(inboxRoot, b);
    if (!statSync(d).isDirectory()) continue;
    for (const f of readdirSync(d)) {
      if (!f.toLowerCase().endsWith('.eml')) continue;
      const p = join(d, f);
      if (createHash('sha256').update(readFileSync(p)).digest('hex') === sha) found.push(p);
    }
  }
  return found;
}

export function moveMail(db: DatabaseSync, sha: string, action: MailAction, inboxRoot: string, now: Date = new Date()): MailResult {
  const mail = db.prepare('SELECT kind FROM emails WHERE sha256 = ? LIMIT 1').get(sha) as Row | undefined;
  if (!mail) return { ok: false, error: '找不到這封信' };
  if (mail.kind === 'resume') return { ok: false, error: '履歷信不能從這裡丟棄' };
  const trashed = !!db.prepare('SELECT 1 FROM mail_trash WHERE sha256 = ?').get(sha);
  if (action === 'trash') {
    db.prepare('INSERT OR REPLACE INTO mail_trash (sha256, trashed_at) VALUES (?, ?)').run(sha, dateToIsoTaipei(now));
    return { ok: true, message: '已移到垃圾桶' };
  }
  if (action === 'restore') {
    db.prepare('DELETE FROM mail_trash WHERE sha256 = ?').run(sha);
    return { ok: true, message: '已還原' };
  }
  if (action === 'delete') {
    if (!trashed) return { ok: false, error: '請先移到垃圾桶，才能永久刪除' };
    const copies = copiesOf(inboxRoot, sha);
    if (!copies.length) return { ok: false, error: '這封信不在專案的信件副本內（不是從網頁匯入的），無法永久刪除；留在垃圾桶即可' };
    for (const p of copies) rmSync(p, { force: true }); // 連同重複副本一起刪，否則下次匯入會被救回來
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM notices WHERE file IN (SELECT file FROM emails WHERE sha256 = ?)').run(sha);
      db.prepare('DELETE FROM emails WHERE sha256 = ?').run(sha);
      db.prepare('DELETE FROM mail_trash WHERE sha256 = ?').run(sha);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return { ok: true, message: `已永久刪除（含 ${copies.length} 份信件副本）` };
  }
  return { ok: false, error: '未知的動作' };
}

// ── 看原信：讀專案內的信件副本，轉成純文字顯示（不渲染 HTML、不載入外部圖片），並遮掉敏感欄位 ──

export { MASK, maskSensitive } from './lib/sensitive.ts';

export interface MailContent {
  ok: true; file: string; subject: string; from: string; to: string; date: string; kindLabel: string;
  body: string[]; guess: Guess; attachments: { name: string; kind: string; size: number; status: string; message: string; text: string[] }[];
}

/** AI 讀字（OCR）用：取出某封信某個附件的原始位元組。限制同「看原信」（只讀專案內副本；系統自動認成的履歷信不提供）。 */
export function mailAttachment(db: DatabaseSync, sha: string, inboxRoot: string, name: string): { ok: true; name: string; mime: string; data: Buffer } | { ok: false; error: string } {
  if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, error: '信件代碼格式不對' };
  const row = db.prepare('SELECT file, kind FROM emails WHERE sha256 = ? LIMIT 1').get(sha) as Row | undefined;
  if (!row) return { ok: false, error: '找不到這封信' };
  if (row.kind === 'resume' && !db.prepare('SELECT 1 FROM mail_as_resume WHERE sha256 = ?').get(sha)) return { ok: false, error: '履歷信請到履歷資料庫查看' };
  const direct = join(inboxRoot, row.file as string);
  const sameSha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex') === sha;
  const path = existsSync(direct) && sameSha(direct) ? direct : copiesOf(inboxRoot, sha)[0];
  if (!path) return { ok: false, error: '專案內沒有這封信的副本' };
  const a = parseEml(readFileSync(path)).attachments.find((x) => extractAttachment(x.filename ?? '', x.contentType, x.data).name === name);
  if (!a) return { ok: false, error: '找不到這個附件' };
  return { ok: true, name, mime: a.contentType || 'application/octet-stream', data: a.data };
}

/** 讀出一封信的原始內容（只讀專案內的副本；找不到就回報）。 */
export function mailContent(db: DatabaseSync, sha: string, inboxRoot: string): MailContent | { ok: false; error: string } {
  if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, error: '信件代碼格式不對' };
  const row = db.prepare('SELECT file, kind FROM emails WHERE sha256 = ? LIMIT 1').get(sha) as Row | undefined;
  if (!row) return { ok: false, error: '找不到這封信' };
  if (row.kind === 'resume' && !db.prepare('SELECT 1 FROM mail_as_resume WHERE sha256 = ?').get(sha)) return { ok: false, error: '履歷信請到履歷資料庫查看' };
  const direct = join(inboxRoot, row.file as string);
  const sameSha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex') === sha;
  const path = existsSync(direct) && sameSha(direct) ? direct : copiesOf(inboxRoot, sha)[0];
  if (!path) return { ok: false, error: '專案內沒有這封信的副本（不是從網頁匯入的），無法顯示原信' };
  const mail = parseEml(readFileSync(path));
  const lines = mail.textHtml ? htmlToLines(mail.textHtml) : mail.textPlain.split(/\r?\n/);
  const clean = (ls: string[]): string[] => {
    const out = ls.map((l) => maskSensitive(l.replace(/\s*\|\s*$/, '').trimEnd())).filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim()));
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out;
  };
  return {
    ok: true, file: row.file as string, kindLabel: KIND_LABEL[row.kind as string] ?? (row.kind as string),
    subject: maskSensitive(mail.subject), from: mail.fromName ? `${mail.fromName} <${mail.fromAddr}>` : mail.fromAddr, to: mail.to,
    date: mail.date ? dateToIsoTaipei(mail.date) : mail.dateRaw,
    body: clean(lines),
    guess: guessResume(path),
    attachments: mail.attachments.map((a) => {
      const r = extractAttachment(a.filename ?? '', a.contentType, a.data);
      return { name: r.name, kind: r.kind, size: a.data.length, status: r.status, message: r.message, text: clean(r.text.split(/\r?\n/)) };
    }),
  };
}
