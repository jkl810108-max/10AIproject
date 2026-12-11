// 履歷資料庫的「常用檢視」（2026-12-10 依使用者要求）：要顯示哪些欄位、欄位順序、排序、篩選，存成有名字的檢視。
// 存在資料庫（人工表 table_views，永不 drop；不含個資，「刪除全部資料」時保留，與搜尋條件相同），換連接埠也不會不見。
import type { DatabaseSync } from 'node:sqlite';
import { dateToIsoTaipei } from './lib/text.ts';

export const VIEW_DDL = `
CREATE TABLE IF NOT EXISTS table_views (name TEXT PRIMARY KEY, settings TEXT NOT NULL, updated_at TEXT NOT NULL);`;

export interface ViewSettings {
  /** 要顯示的欄位（依顯示順序，欄位代碼由畫面定義）。 */ columns: string[];
  /** 排序：欄位代碼與方向。 */ sort?: { key: string; dir: 'asc' | 'desc' } | null;
  /** 篩選框的值（畫面元素 id → 值）。 */ filters?: Record<string, string | boolean>;
}
type Result = { ok: true } | { ok: false; error: string };

const code = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,30}$/.test(s);

export function listViews(db: DatabaseSync): Array<{ name: string; settings: ViewSettings; updatedAt: string }> {
  return (db.prepare('SELECT * FROM table_views ORDER BY name').all() as Array<Record<string, string>>).flatMap((r) => {
    try { return [{ name: r.name, settings: JSON.parse(r.settings) as ViewSettings, updatedAt: r.updated_at }]; } catch { return []; }
  });
}

function clean(x: unknown): ViewSettings | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (!Array.isArray(o.columns) || !o.columns.length || o.columns.length > 40 || !o.columns.every(code)) return null;
  const v: ViewSettings = { columns: [...new Set(o.columns as string[])] };
  const s = o.sort as Record<string, unknown> | null | undefined;
  if (s && code(s.key) && (s.dir === 'asc' || s.dir === 'desc')) v.sort = { key: s.key, dir: s.dir };
  if (o.filters && typeof o.filters === 'object') {
    const f: Record<string, string | boolean> = {};
    for (const [k, val] of Object.entries(o.filters as Record<string, unknown>).slice(0, 40)) {
      if (!code(k)) continue;
      if (typeof val === 'boolean') f[k] = val;
      else if (typeof val === 'string' && val.length <= 200) f[k] = val;
    }
    v.filters = f;
  }
  return v;
}

export function saveView(db: DatabaseSync, name: unknown, settings: unknown, now: Date = new Date()): Result {
  const n = String(name ?? '').trim();
  if (!n) return { ok: false, error: '請填檢視名稱' };
  if (n.length > 40) return { ok: false, error: '檢視名稱最多 40 個字' };
  const v = clean(settings);
  if (!v) return { ok: false, error: '檢視內容不正確（至少要顯示一個欄位）' };
  if ((db.prepare('SELECT COUNT(*) n FROM table_views').get() as { n: number }).n >= 50 && !db.prepare('SELECT 1 FROM table_views WHERE name = ?').get(n)) return { ok: false, error: '常用檢視最多 50 個，請先刪除不用的' };
  db.prepare('INSERT OR REPLACE INTO table_views (name, settings, updated_at) VALUES (?, ?, ?)').run(n, JSON.stringify(v), dateToIsoTaipei(now));
  return { ok: true };
}

export function deleteView(db: DatabaseSync, name: unknown): Result {
  const r = db.prepare('DELETE FROM table_views WHERE name = ?').run(String(name ?? ''));
  return r.changes ? { ok: true } : { ok: false, error: '找不到這個檢視' };
}
