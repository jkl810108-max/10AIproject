import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dedupe } from './dedupe.ts';
import { applyCorrections, loadCorrections, loadDecisions } from './dupes.ts';
import type { Candidate, SubEntry } from './dedupe.ts';
import { openDb, writeAll } from './db.ts';
import { ingestFile } from './ingest.ts';
import type { IngestResult } from './ingest.ts';
import { applyManualResumes, applyReturnedResumes, loadManualResumes, loadReturnedResumes } from './manual-resume.ts';
import { POLICY } from './policy.ts';
import { applyTransfers, loadTransfers } from './transfer.ts';

/** 人資規則選項（第 4 題）：選「不存」的欄位在匯入時清空（放在人工修正之後，修正填的也不留）。預設都存。 */
function applyPrivacy(results: IngestResult[]): void {
  for (const r of results) {
    const s = r.submission;
    if (!s) continue;
    if (POLICY.privacy.driverLicense === 'drop') s.driverLicense = '';
    if (POLICY.privacy.autobiography === 'drop') s.autobiography = '';
  }
}

/** 人才庫轉介：複製來源履歷（已套用人工修正）成目標職缺的應徵；轉介那份自己的人工修正再套一次。 */
function withTransfers(results: IngestResult[], db: ReturnType<typeof openDb>): IngestResult[] {
  const list = loadTransfers(db);
  if (!list.length) return results;
  const all = applyTransfers(results, list);
  applyCorrections(all.slice(results.length), loadCorrections(db));
  return all;
}

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DB_PATH = join(ROOT, 'data', 'recruit.db');

export interface ImportOutcome {
  results: IngestResult[];
  entries: SubEntry[];
  candidates: Candidate[];
}

/** 解析整個資料夾的 .eml，去重後寫入資料庫（dbPath 可指定，供測試使用）。 */
export function importDir(dir: string, dbPath: string = DB_PATH): ImportOutcome {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.eml')).sort();
  const db = openDb(dbPath);
  // 人工轉成履歷的信：在去重之前改成履歷
  // 人工轉成履歷／退回履歷：都在去重之前套用
  let results = applyReturnedResumes(applyManualResumes(files.map((f) => ({ path: join(dir, f), res: ingestFile(join(dir, f)) })), loadManualResumes(db)), loadReturnedResumes(db));
  applyCorrections(results, loadCorrections(db)); // 人工修正在去重之前套用
  results = withTransfers(results, db);
  applyPrivacy(results);
  const { entries, candidates, links } = dedupe(results, loadDecisions(db));
  writeAll(db, results, entries, candidates, links);
  db.close();
  return { results, entries, candidates };
}

export interface InboxOutcome extends ImportOutcome { batches: number; skippedDuplicates: number }

/** 專案內匯入檔案的存放處（data/inbox/<批次>/*.eml）。 */
export const inboxDirOf = (dbPath: string): string => join(dirname(dbPath), 'inbox');

/**
 * 累加匯入：把 inbox 內「所有批次」的 .eml 一起解析、去重後寫入資料庫，所以舊批次的資料不會消失。
 * 內容完全相同（sha256 相同）的信件只算一次；檔名加上批次前綴，避免不同批次同名檔互相衝突。
 */
export function importInbox(dbPath: string = DB_PATH): InboxOutcome {
  const root = inboxDirOf(dbPath);
  const batches = existsSync(root) ? readdirSync(root).filter((b) => statSync(join(root, b)).isDirectory()).sort() : [];
  const seen = new Set<string>();
  const raw: Array<{ path: string; res: IngestResult }> = [];
  let skipped = 0;
  for (const b of batches) {
    for (const f of readdirSync(join(root, b)).filter((x) => x.toLowerCase().endsWith('.eml')).sort()) {
      const res = ingestFile(join(root, b, f));
      if (seen.has(res.sha256)) { skipped++; continue; }
      seen.add(res.sha256);
      raw.push({ path: join(root, b, f), res: { ...res, file: `${b}/${f}` } });
    }
  }
  const db = openDb(dbPath);
  let results = applyReturnedResumes(applyManualResumes(raw, loadManualResumes(db)), loadReturnedResumes(db)); // 人工轉成履歷／退回履歷：都在去重之前套用
  applyCorrections(results, loadCorrections(db));
  results = withTransfers(results, db);
  applyPrivacy(results);
  const { entries, candidates, links } = dedupe(results, loadDecisions(db));
  writeAll(db, results, entries, candidates, links);
  db.close();
  return { results, entries, candidates, batches: batches.length, skippedDuplicates: skipped };
}
