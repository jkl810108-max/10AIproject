import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dedupe } from './dedupe.ts';
import type { Candidate, SubEntry } from './dedupe.ts';
import { openDb, writeAll } from './db.ts';
import { ingestFile } from './ingest.ts';
import type { IngestResult } from './ingest.ts';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DB_PATH = join(ROOT, 'data', 'recruit.db');
export const XLSX_PATH = join(ROOT, 'output', '階段1_匯入結果.xlsx');

export interface ImportOutcome {
  results: IngestResult[];
  entries: SubEntry[];
  candidates: Candidate[];
}

/** 解析整個資料夾的 .eml，去重後寫入資料庫（dbPath 可指定，供測試使用）。 */
export function importDir(dir: string, dbPath: string = DB_PATH): ImportOutcome {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.eml')).sort();
  const results = files.map((f) => ingestFile(join(dir, f)));
  const { entries, candidates } = dedupe(results);
  const db = openDb(dbPath);
  writeAll(db, results, entries, candidates);
  db.close();
  return { results, entries, candidates };
}
