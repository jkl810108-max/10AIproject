import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface JobDef {
  code: string;
  title: string;
  type: string;
  keywords: string[];
  salary: { unit: string; min: number; max: number };
  location: string;
  mustHave: unknown[];
  niceToHave: unknown[];
}

export interface JobsFile { _說明?: string; jobs: JobDef[] }

const DEFAULT_JOBS_PATH = fileURLToPath(new URL('../../config/jobs.json', import.meta.url));
let jobsPath = DEFAULT_JOBS_PATH;
export const getJobsPath = (): string => jobsPath;
export function loadJobsFile(path = jobsPath): JobsFile { return JSON.parse(readFileSync(path, 'utf8')) as JobsFile; }

/** 職缺清單。「評分條件設定」儲存後會就地重新載入（陣列本身不換，各模組拿到的都是最新內容）。 */
export const JOBS: JobDef[] = [...loadJobsFile().jobs];
export function reloadJobs(): void { JOBS.splice(0, JOBS.length, ...loadJobsFile().jobs); }
/** 畫面上顯示的職缺名稱（職缺代碼 J01… 只在系統內部使用，不顯示給使用者；2026-12-07 依使用者要求）。 */
export function jobName(code: string | null | undefined): string { if (!code) return '未對應職缺'; return JOBS.find((j) => j.code === code)?.title || code; }
/** 測試可改成暫存檔（不動正式的 config/jobs.json）；null 改回正式檔。 */
export function setJobsPath(p: string | null): void { jobsPath = p ?? DEFAULT_JOBS_PATH; reloadJobs(); }

/** 由應徵職務文字對應職缺代碼。兼職客服優先於其他含「客服」字樣的職缺。 */
export function matchJob(text: string): string | null {
  const t = text.replace(/\s+/g, '');
  for (const j of [...JOBS].sort((a, b) => Number(b.type === '兼職') - Number(a.type === '兼職'))) {
    if (j.keywords.some((k) => t.includes(k.replace(/\s+/g, '')))) return j.code;
  }
  return null;
}
