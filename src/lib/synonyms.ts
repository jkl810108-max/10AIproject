// 判定用的同義詞表（config/synonyms.json，暫定）。同一組的詞視為相同；只用於判定，不用於關鍵字搜尋分頁。
import { configFile } from './config-dir.ts';
import { readFileSync } from 'node:fs';
import { norm } from './match.ts';
import { POLICY } from '../policy.ts';

export interface SynonymSet { name: string; words: string[] }
export interface SynonymFile { provisional: boolean; note: string; sets: SynonymSet[] }

const DEFAULT_PATH = configFile('synonyms.json');
let synPath = DEFAULT_PATH;
export const getSynonymsPath = (): string => synPath;

export function loadSynonyms(path = synPath): SynonymFile {
  const f = JSON.parse(readFileSync(path, 'utf8')) as SynonymFile;
  if (!Array.isArray(f.sets) || f.sets.some((s) => !s.name || !Array.isArray(s.words) || s.words.length < 2)) throw new Error('同義詞表格式錯誤：每組需要 name 與至少兩個 words');
  return f;
}

let current: SynonymSet[] = loadSynonyms().sets;
/** 測試或重新載入設定時使用。 */
export function setSynonyms(sets: SynonymSet[]): void { current = sets; }
export const getSynonyms = (): SynonymSet[] => current;
/** 「評分條件設定」儲存後重新載入。 */
export function reloadSynonyms(): void { current = loadSynonyms().sets; }
/** 測試可改成暫存檔；null 改回正式檔。 */
export function setSynonymsPath(p: string | null): void { synPath = p ?? DEFAULT_PATH; reloadSynonyms(); }

/** 把規則的每一組詞加上同義詞（不重複）。 */
export function expandGroups(groups: string[][]): string[][] {
  if (!POLICY.judge.useSynonyms) return groups.map((g) => [...g]); // 人資規則選項：不使用同義詞表（第 12 題 b）
  return groups.map((g) => {
    const out = [...g];
    const seen = new Set(g.map(norm));
    for (const w of g) for (const s of current) {
      if (!s.words.some((x) => norm(x) === norm(w))) continue;
      for (const x of s.words) if (!seen.has(norm(x))) { seen.add(norm(x)); out.push(x); }
    }
    return out;
  });
}

/** 命中的詞若不在規則原本那一組裡，說明是依哪一組同義詞比對到的；否則回傳空字串。 */
export function synonymNote(hit: string, original: string[]): string {
  if (original.some((w) => norm(w) === norm(hit))) return '';
  const s = current.find((x) => x.words.some((w) => norm(w) === norm(hit)) && x.words.some((w) => original.some((o) => norm(o) === norm(w))));
  if (!s) return '';
  const target = original.find((o) => s.words.some((w) => norm(w) === norm(o))) as string;
  return `（履歷寫「${hit}」，依同義詞表「${s.name}」視同「${target}」）`;
}
