// 各項功能的共用動作：終端機指令（cli.ts）與網頁按鈕（server.ts）呼叫同一套，結果一致。
import { copyFileSync, existsSync, readdirSync, rmSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { logSystem, openDb, rebuildMachineTables } from './db.ts';
import { backfillPersonKeys, personGroupsOf } from './dupes.ts';
import { rescore } from './judge.ts';
import { loadRules } from './rules.ts';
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
/** 含應徵者個資的人工表（「刪除全部資料」時清除）。 */
export const PERSONAL_MANUAL_TABLES = ['manual_review', 'review_log', 'mail_trash', 'mail_as_resume', 'mail_as_resume_log', 'resume_as_mail', 'resume_as_mail_log', 'dup_decisions', 'dup_log', 'corrections', 'correction_log', 'job_transfers', 'job_transfer_log'];

/** 評分設定修改紀錄裡的應徵者姓名（人才庫提醒；舊紀錄的名次變動）。 */
function stripNames(file: string): void {
  if (!existsSync(file)) return;
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { const { moves: _m, talent: _t, ...h } = JSON.parse(l) as Record<string, unknown>; return JSON.stringify(h) + '\n'; });
  writeFileSync(file, lines.join(''), 'utf8');
}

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
    // 全部刪除＝所有含應徵者個資的人工紀錄都清掉（覆核、垃圾桶、轉成履歷、重複判定、欄位修正及其歷史），否則重新匯入時會自動套回。
    // 不刪：評分設定（只有關鍵字，不含個資）；修改紀錄裡的人名（名次變動、人才庫提醒）要清掉。
    if (includeReview) for (const t of PERSONAL_MANUAL_TABLES) db.exec(`DELETE FROM ${t}`);
    if (includeReview) stripNames(join(dirname(ctx.dbPath), 'rules-history', 'log.jsonl'));
    logSystem(db, '刪除全部資料', `刪除前備份：${backup.replace(/^.*[\\/]/, '')}`);
    return { ok: true, files: [], message: `已清除${includeReview ? '全部資料（含人工覆核、重複判定與欄位修正紀錄；評分設定保留）' : '匯入資料（人工覆核紀錄保留）'}，專案內的信件副本也已刪除（原始信件不受影響）。刪除前已備份資料庫：${backup}（內含個資，不需要時請自行刪除）。` };
  } catch (e) { return fail(`清除失敗：${msg(e)}`); } finally { db?.close(); }
}

/** candidates＝應徵（人＋職缺，同一人投兩個職缺算 2 筆）；people＝不重複的人（與儀表板「投遞人數」同一套分組）；submissions＝履歷信封數。 */
export interface Status { candidates: number; people: number; submissions: number }

export function getStatus(ctx: Ctx): Status {
  let candidates = 0, people = 0, submissions = 0;
  try {
    const db = openDb(ctx.dbPath);
    try {
      candidates = (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n;
      submissions = (db.prepare('SELECT COUNT(*) n FROM submissions').get() as { n: number }).n;
      people = new Set(personGroupsOf(db).values()).size;
    } catch { /* 尚未匯入過，資料表還不存在 */ }
    db.close();
  } catch { /* 資料庫尚未建立 */ }
  return { candidates, people, submissions };
}

// ---------------------------------------------------------------- 備份還原（系統頁）
export interface BackupFile { file: string; size: number; at: string }

/** data 資料夾內的資料庫備份（刪除前備份、還原前備份），新的在前。 */
export function listBackups(ctx: Ctx): BackupFile[] {
  const dir = dirname(ctx.dbPath);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^backup-[\w-]+\.db$/.test(f)).map((f) => {
    const st = statSync(join(dir, f));
    return { file: f, size: st.size, at: st.mtime.toISOString() };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * 從備份還原：先把目前的資料庫再備份一份（backup-before-restore-時間.db），再把備份檔裡的資料表內容整批換進來（同一個交易，失敗就整個還原）。
 * 用正在使用中的連線做（不覆蓋檔案），網頁不必重開。備份不含信件副本：之後要重新匯入時需重新上傳原信。
 */
export function runRestore(ctx: Ctx, db: import('node:sqlite').DatabaseSync, file: string): ActionResult {
  if (!/^backup-[\w-]+\.db$/.test(file ?? '')) return fail('備份檔名不正確');
  const dir = dirname(ctx.dbPath);
  const src = join(dir, file);
  if (!existsSync(src)) return fail('找不到這個備份檔');
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const before = join(dir, `backup-before-restore-${stamp}.db`);
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    copyFileSync(ctx.dbPath, before);
    db.prepare('ATTACH DATABASE ? AS bk').run(src);
    try {
      const tables = (sql: string) => (db.prepare(sql).all() as Array<{ name: string }>).map((t) => t.name).filter((n) => !n.startsWith('sqlite_'));
      const mine = new Set(tables("SELECT name FROM main.sqlite_master WHERE type = 'table'"));
      const theirs = tables("SELECT name FROM bk.sqlite_master WHERE type = 'table'").filter((t) => mine.has(t));
      const cols = (schema: string, t: string) => (db.prepare(`SELECT name FROM ${schema}.pragma_table_info(?)`).all(t) as Array<{ name: string }>).map((c) => c.name);
      db.exec('BEGIN');
      try {
        db.exec('PRAGMA defer_foreign_keys = ON');
        for (const t of mine) db.exec(`DELETE FROM main."${t}"`);
        for (const t of theirs) {
          const common = cols('bk', t).filter((c) => cols('main', t).includes(c)).map((c) => `"${c}"`).join(',');
          if (common) db.exec(`INSERT INTO main."${t}" (${common}) SELECT ${common} FROM bk."${t}"`);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } finally { db.exec('DETACH DATABASE bk'); }
    // 舊版備份可能沒有「人」的鍵、判定是舊規則算的：補上並依目前規則重算判定（人工表不動）
    if ((db.prepare("SELECT COUNT(*) n FROM candidates WHERE person_key = ''").get() as { n: number }).n) backfillPersonKeys(db);
    rescore(db, loadRules());
    logSystem(db, '從備份還原', `還原 ${file}；還原前另存 ${before.replace(/^.*[\\/]/, '')}`);
    return { ok: true, files: [before], message: `已從 ${file} 還原。還原前的資料已另存：${before}（內含個資，不需要時請自行刪除）。備份不含信件副本，之後若要重新匯入，請重新上傳原始信件。` };
  } catch (e) { return fail(`還原失敗，資料未變更：${msg(e)}`); }
}
