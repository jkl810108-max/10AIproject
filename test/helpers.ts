// 測試用的範例信件：不再讀 001/ 資料夾，而是使用「已經用網頁匯入、放進專案 data/inbox」的信件。
// 找最多信的那一批（至少 100 封）；找不到就讓相關測試明確標示為略過，並告訴你怎麼補。
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DB_PATH, inboxDirOf } from '../src/pipeline.ts';

function findSample(): string | null {
  const root = inboxDirOf(DB_PATH);
  if (!existsSync(root)) return null;
  let best: { dir: string; n: number } | null = null;
  for (const b of readdirSync(root)) {
    const dir = join(root, b);
    if (!statSync(dir).isDirectory()) continue;
    const n = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.eml')).length;
    if (n >= 100 && (!best || n > best.n)) best = { dir, n };
  }
  return best?.dir ?? null;
}

export const SAMPLE_DIR: string | null = findSample();
export const SKIP: string | false = SAMPLE_DIR ? false : '找不到範例信件：請先在網頁「匯入資料」匯入 105 封範例信件（會放進 data/inbox）；「刪除全部資料」會把它一併刪掉';
