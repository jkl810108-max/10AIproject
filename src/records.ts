import { existsSync, readFileSync } from 'node:fs';
// 「操作紀錄」分頁（2026-12-14 依使用者要求）：把系統裡現有的處理紀錄與修改紀錄依類別整理成唯讀表格。
// 只讀取、不寫入；還原仍在原本的畫面（評分設定、規則設定等）。
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { correctionLog, listDecisions } from './dupes.ts';
import { jobName } from './lib/jobs.ts';

export interface RecordTable { title: string; columns: string[]; widths: number[]; rows: string[][] }
export interface RecordCategory { id: string; name: string; tables: RecordTable[] }

type Row = Record<string, unknown>;
const LIMIT = 500;
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
/** 紀錄的時間一律顯示成「YYYY-MM-DD HH:mm」（UTC 的 ISO 字串轉成台北時間）。 */
function when(v: unknown): string {
  const s = str(v);
  const d = s.endsWith('Z') ? new Date(Date.parse(s) + 8 * 3600_000).toISOString() : s;
  return d.slice(0, 16).replace('T', ' ');
}
const rows = (db: DatabaseSync, sql: string): Row[] => db.prepare(sql).all() as Row[];
const detailOf = (v: unknown): Row => { try { return JSON.parse(str(v)) as Row; } catch { return {}; } };

/** 覆核紀錄每列是當時的完整狀態：和同一人前一列比較，分成「決定」「備註」「已回覆」三張表。 */
function reviewTables(db: DatabaseSync): { decision: string[][]; note: string[][]; replied: string[][] } {
  const names = new Map(rows(db, 'SELECT candidate_key k, name FROM candidates').map((r) => [str(r.k), str(r.name)]));
  // 這個職缺現在沒有這個人（例如改派職缺）：同一電話／Email 在別的職缺時顯示姓名並註明
  const elsewhere = (key: string): string => {
    const id = key.split('~')[0].slice(key.indexOf(':'));
    const hit = [...names].find(([k]) => k.split('~')[0].endsWith(id));
    return hit ? `${hit[1]}（已不在此職缺）` : '（已不在名單）';
  };
  const noteOf = (r: Row): string => [str(r.reason), str(r.note), ...Object.entries(detailOf(r.stage_notes)).map(([k, v]) => `${k}：${str(v)}`)].filter(Boolean).join('；');
  const out = { decision: [] as string[][], note: [] as string[][], replied: [] as string[][] };
  const last = new Map<string, { decision: string; note: string; replied: boolean }>();
  for (const r of rows(db, 'SELECT * FROM review_log ORDER BY id')) {
    const key = str(r.candidate_key);
    const prev = last.get(key) ?? { decision: '', note: '', replied: false };
    const now = { decision: str(r.decision), note: noteOf(r), replied: !!r.replied_at };
    last.set(key, now);
    const head = [when(r.logged_at), names.get(key) ?? names.get(key.split('~')[0]) ?? elsewhere(key), jobName(key.split(':')[0])];
    if (now.decision !== prev.decision) out.decision.push([...head, prev.decision || '待覆核', now.decision || '待覆核']);
    if (now.note !== prev.note) out.note.push([...head, now.note || '（清空）']);
    if (now.replied !== prev.replied) out.replied.push([...head, now.replied ? '勾已回覆' : '取消已回覆']);
  }
  const newest = (x: string[][]): string[][] => x.reverse().slice(0, LIMIT);
  return { decision: newest(out.decision), note: newest(out.note), replied: newest(out.replied) };
}

/** 一張記錄表的內容（轉成履歷、退回）：含改回。 */
function mailLog(db: DatabaseSync, table: 'mail_as_resume_log' | 'resume_as_mail_log', labels: Record<string, string>): string[][] {
  const mail = mailSubjects(db);
  return rows(db, `SELECT * FROM ${table} ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => {
    const d = detailOf(r.detail);
    return [when(r.logged_at), labels[str(r.action)] ?? str(r.action), str(d.name), mail.get(str(r.sha256)) ?? '（信件已不在）', str(r.reason)];
  });
}
const mailSubjects = (db: DatabaseSync): Map<string, string> => new Map(rows(db, 'SELECT sha256 s, subject FROM emails').map((r) => [str(r.s), str(r.subject)]));
function trashRows(db: DatabaseSync): string[][] {
  const mail = mailSubjects(db);
  return rows(db, 'SELECT * FROM mail_trash ORDER BY trashed_at DESC').map((r) => [when(r.trashed_at), mail.get(str(r.sha256)) ?? '（信件已不在）']);
}

function transferRows(db: DatabaseSync, action: 'create' | 'undo'): string[][] {
  return rows(db, `SELECT * FROM job_transfer_log WHERE action = '${action}' ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => {
    const d = detailOf(r.detail);
    return [when(r.logged_at), str(d.name), str(d.job), str(r.reason)];
  });
}

/** 評分設定與規則設定的修改紀錄（data/*-history/log.jsonl）。 */
function historyRows(dir: string): string[][] {
  const file = join(dir, 'log.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).reverse().slice(0, LIMIT).map((line) => {
    const h = detailOf(line);
    const changes = Array.isArray(h.changes) ? h.changes.map(str).join('；') : '';
    return [when(h.at), changes, str(h.reason)];
  });
}

/** 系統操作紀錄（system_log）：依種類各一張表。 */
function systemRows(db: DatabaseSync, actions: string[]): string[][] {
  return (db.prepare(`SELECT action, detail, logged_at FROM system_log WHERE action IN (${actions.map(() => '?').join(',')}) ORDER BY id DESC LIMIT ${LIMIT}`).all(...actions) as Row[])
    .map((r) => [when(r.logged_at), str(r.action), str(r.detail)]);
}
/** 從垃圾桶救回的信：主旨查詢時才帶出（信件刪掉後就不再顯示）。 */
function rescuedRows(db: DatabaseSync): string[][] {
  const mail = mailSubjects(db);
  return systemRows(db, ['垃圾桶救回']).map(([at, , sha]) => [at, mail.get(sha) ?? '（信件已不在）']);
}

export function allRecords(db: DatabaseSync, rulesDir: string, policyDir: string): RecordCategory[] {
  const table = (title: string, columns: string[], widths: number[], r: string[][]): RecordTable => ({ title, columns, widths, rows: r });
  const settings = (title: string, dir: string) => table(title, ['時間', '修改內容', '原因'], [16, 56, 28], historyRows(dir));
  const review = reviewTables(db);
  const dupLog = listDecisions(db).log;
  const dup = (title: string, action: string) => table(title, ['時間', '履歷 A', '履歷 B', '備註'], [16, 30, 30, 24], dupLog.filter((l) => l.action === action).map((l) => [l.at, l.a, l.b, l.note || '']));
  const mailCols = ['時間', '動作', '姓名', '信件主旨', '原因'], mailW = [14, 14, 10, 36, 26];
  const moveCols = ['時間', '姓名', '目標職缺', '原因'], moveW = [18, 16, 24, 42];
  return [
    { id: 'review', name: '履歷覆核', tables: [
      table('決定', ['時間', '姓名', '職缺', '原本', '改為'], [18, 18, 28, 18, 18], review.decision),
      table('備註', ['時間', '姓名', '職缺', '備註'], [16, 14, 18, 52], review.note),
      table('已回覆', ['時間', '姓名', '職缺', '動作'], [22, 24, 32, 22], review.replied),
    ] },
    { id: 'mail', name: '郵件匣', tables: [
      table('轉成履歷', mailCols, mailW, mailLog(db, 'mail_as_resume_log', { convert: '轉成履歷', undo: '改回無法判別' })),
      table('退回', mailCols, mailW, mailLog(db, 'resume_as_mail_log', { return: '履歷退回無法判別', undo: '改回履歷' })),
      table('垃圾桶', ['移入時間', '信件主旨'], [24, 76], trashRows(db)),
      table('垃圾桶救回', ['救回時間', '信件主旨'], [24, 76], rescuedRows(db)),
    ] },
    { id: 'fix', name: '履歷修正', tables: [
      dup('合併', 'merge'),
      dup('取消合併', 'unmerge'),
      dup('判定不是同一人', 'not_same'),
      dup('撤銷判定', 'undo_not_same'),
      table('欄位修正', ['時間', '姓名', '欄位', '修改前', '修改後', '原因'], [16, 12, 14, 20, 20, 18], correctionLog(db).map((l) => [l.at, l.name, l.field, l.oldValue, l.newValue, l.reason])),
    ] },
    { id: 'transfer', name: '人才庫轉介', tables: [
      table('建立應徵紀錄', moveCols, moveW, transferRows(db, 'create')),
      table('取消轉介', moveCols, moveW, transferRows(db, 'undo')),
    ] },
    { id: 'rules', name: '評分設定', tables: [settings('評分設定修改紀錄', rulesDir)] },
    { id: 'policy', name: '規則設定', tables: [settings('規則設定修改紀錄', policyDir)] },
    { id: 'system', name: '系統', tables: ([['匯入資料', ['匯入資料']], ['基準日', ['基準日']], ['寄件網域', ['寄件網域']], ['AI 設定', ['AI 設定']], ['信箱', ['信箱設定', '信箱匯入']], ['登入', ['登入設定']], ['備份與刪除', ['從備份還原', '刪除全部資料']]] as Array<[string, string[]]>)
      .map(([t, a]) => table(t, ['時間', '動作', '內容'], [18, 18, 64], systemRows(db, a))) },
  ];
}
