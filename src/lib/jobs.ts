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

const cfg = JSON.parse(readFileSync(fileURLToPath(new URL('../../config/jobs.json', import.meta.url)), 'utf8')) as { jobs: JobDef[] };
export const JOBS: JobDef[] = cfg.jobs;

/** 由應徵職務文字對應職缺代碼。兼職客服優先於其他含「客服」字樣的職缺。 */
export function matchJob(text: string): string | null {
  const t = text.replace(/\s+/g, '');
  for (const j of [...JOBS].sort((a, b) => Number(b.type === '兼職') - Number(a.type === '兼職'))) {
    if (j.keywords.some((k) => t.includes(k.replace(/\s+/g, '')))) return j.code;
  }
  return null;
}
