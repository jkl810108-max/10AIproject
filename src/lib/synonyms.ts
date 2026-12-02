// 判定用的同義詞表（config/synonyms.json，暫定）。同一組的詞視為相同；只用於判定，不用於關鍵字搜尋分頁。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { norm } from './match.ts';

export interface SynonymSet { name: string; words: string[] }
export interface SynonymFile { provisional: boolean; note: string; sets: SynonymSet[] }

const PATH = fileURLToPath(new URL('../../config/synonyms.json', import.meta.url));

export function loadSynonyms(path = PATH): SynonymFile {
  const f = JSON.parse(readFileSync(path, 'utf8')) as SynonymFile;
  if (!Array.isArray(f.sets) || f.sets.some((s) => !s.name || !Array.isArray(s.words) || s.words.length < 2)) throw new Error('同義詞表格式錯誤：每組需要 name 與至少兩個 words');
  return f;
}

let current: SynonymSet[] = loadSynonyms().sets;
/** 測試或重新載入設定時使用。 */
export function setSynonyms(sets: SynonymSet[]): void { current = sets; }

/** 把規則的每一組詞加上同義詞（不重複）。 */
export function expandGroups(groups: string[][]): string[][] {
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
