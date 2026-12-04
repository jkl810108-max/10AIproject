// 各項功能的共用動作：終端機指令（cli.ts）與網頁按鈕（server.ts）呼叫同一套，結果一致。
import { copyFileSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openDb, rebuildMachineTables } from './db.ts';
import { DB_PATH, ROOT, importDir, importInbox, inboxDirOf } from './pipeline.ts';

export interface Ctx {
  dbPath: string;
}

export interface ActionResult { ok: boolean; message: string; files: string[]; errors?: string[] }

export const defaultCtx = (): Ctx => ({
  dbPath: DB_PATH,
});

const fail = (message: string, errors?: string[]): ActionResult => ({ ok: false, message, files: [], errors });
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 解析信件資料夾：相對路徑以專案根目錄為準；必須存在且含 .eml。 */
export function resolveMailDir(dir?: string): { ok: true; dir: string } | { ok: false; error: string } {
  if (!dir?.trim()) return { ok: false, error: '請指定信件資料夾' };
  const d = resolve(ROOT, dir.trim());
  if (!existsSync(d) || !statSync(d).isDirectory()) return { ok: false, error: `找不到資料夾：${d}` };
  if (!readdirSync(d).some((f) => f.toLowerCase().endsWith('.eml'))) return { ok: false, error: `資料夾內沒有 .eml 信件：${d}` };
  return { ok: true, dir: d };
}

export function runImportInbox(ctx: Ctx): ActionResult {
  const root = inboxDirOf(ctx.dbPath);
  if (!existsSync(root) || !readdirSync(root).length) return fail('專案內還沒有匯入過的信件。');
  try {
    const o = importInbox(ctx.dbPath);
    const resume = o.results.filter((x) => x.kind === 'resume').length;
    return {
      ok: true, files: [],
      message: `累計 ${o.batches} 批、${o.results.length} 封不重複的信件（略過內容重複 ${o.skippedDuplicates} 封）：履歷 ${resume}、非履歷 ${o.results.length - resume}；履歷投遞 ${o.entries.length} 筆，合併後候選人 ${o.candidates.length} 位（同職缺同一人已合併，每次投遞皆保留）。`,
    };
  } catch (e) { return fail(`匯入失敗：${msg(e)}`); }
}

export function runImport(ctx: Ctx, dir?: string): ActionResult {
  const r = resolveMailDir(dir);
  if (!r.ok) return fail(r.error);
  try {
    const o = importDir(r.dir, ctx.dbPath);
    const kinds: Record<string, number> = {};
    for (const x of o.results) kinds[x.kind] = (kinds[x.kind] ?? 0) + 1;
    const nonResume = o.results.length - (kinds.resume ?? 0);
    return {
      ok: true, files: [],
      message: `讀取 ${o.results.length} 封信：履歷 ${kinds.resume ?? 0}、非履歷 ${nonResume}；履歷投遞 ${o.entries.length} 筆，合併後候選人 ${o.candidates.length} 位（同職缺同一人已合併，每次投遞皆保留）。`,
    };
  } catch (e) { return fail(`匯入失敗：${msg(e)}`); }
}

/**
 * 清除資料庫內容。刪除前先自動備份成 data 資料夾內的 backup-時間.db（避免誤刪後無法復原；備份同樣含個資，不需要時請自行刪除）。
 * includeReview=false：只清匯入資料（候選人、投遞、經歷、評分、通知），保留專員的勾選與理由。
 * includeReview=true：連人工覆核紀錄一併清除。
 */
export function runClear(ctx: Ctx, includeReview: boolean): ActionResult {
  if (!existsSync(ctx.dbPath)) return fail('資料庫不存在，沒有資料可清除。');
  let db;
  try {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const backup = join(dirname(ctx.dbPath), `backup-${stamp}.db`);
    db = openDb(ctx.dbPath);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    db = undefined;
    copyFileSync(ctx.dbPath, backup);
    db = openDb(ctx.dbPath);
    rebuildMachineTables(db);
    rmSync(inboxDirOf(ctx.dbPath), { recursive: true, force: true }); // 一併清掉專案內的信件副本，否則下次匯入會把資料救回來
    if (includeReview) { db.exec('DELETE FROM manual_review'); db.exec('DELETE FROM review_log'); db.exec('DELETE FROM mail_trash'); db.exec('DELETE FROM mail_as_resume'); db.exec('DELETE FROM mail_as_resume_log'); }
    return { ok: true, files: [], message: `已清除${includeReview ? '全部資料（含人工覆核紀錄）' : '匯入資料（人工覆核紀錄保留）'}，專案內的信件副本也已刪除（原始信件不受影響）。刪除前已備份資料庫：${backup}（內含個資，不需要時請自行刪除）。` };
  } catch (e) { return fail(`清除失敗：${msg(e)}`); } finally { db?.close(); }
}

export interface Status { candidates: number; submissions: number }

export function getStatus(ctx: Ctx): Status {
  let candidates = 0, submissions = 0;
  try {
    const db = openDb(ctx.dbPath);
    try {
      candidates = (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n;
      submissions = (db.prepare('SELECT COUNT(*) n FROM submissions').get() as { n: number }).n;
    } catch { /* 尚未匯入過，資料表還不存在 */ }
    db.close();
  } catch { /* 資料庫尚未建立 */ }
  return { candidates, submissions };
}
