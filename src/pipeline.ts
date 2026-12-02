import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dedupe } from './dedupe.ts';
import { applyCorrections, loadCorrections, loadDecisions } from './dupes.ts';
import type { Candidate, SubEntry } from './dedupe.ts';
import { openDb, writeAll } from './db.ts';
import { ingestFile } from './ingest.ts';
import type { IngestResult } from './ingest.ts';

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
  const results = files.map((f) => ingestFile(join(dir, f)));
  const db = openDb(dbPath);
  applyCorrections(results, loadCorrections(db)); // 人工修正在去重之前套用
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
  const results: IngestResult[] = [];
  let skipped = 0;
  for (const b of batches) {
    for (const f of readdirSync(join(root, b)).filter((x) => x.toLowerCase().endsWith('.eml')).sort()) {
      const res = ingestFile(join(root, b, f));
      if (seen.has(res.sha256)) { skipped++; continue; }
      seen.add(res.sha256);
      results.push({ ...res, file: `${b}/${f}` });
    }
  }
  const db = openDb(dbPath);
  applyCorrections(results, loadCorrections(db));
  const { entries, candidates, links } = dedupe(results, loadDecisions(db));
  writeAll(db, results, entries, candidates, links);
  db.close();
  return { results, entries, candidates, batches: batches.length, skippedDuplicates: skipped };
}
