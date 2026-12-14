import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';

describe('決定「進面試」改名「面試」：舊資料庫自動轉換', () => {
  it('覆核與歷史紀錄的值、階段備註一起轉換，其他內容不變', () => {
    mkdirSync('data', { recursive: true });
    const dir = mkdtempSync(join('data', 'test-rename-'));
    try {
      const file = join(dir, 'old.db');
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE manual_review (candidate_key TEXT PRIMARY KEY, decision TEXT CHECK (decision IN ('進面試','備取','不適合') OR decision IS NULL), reason TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', replied_at TEXT, updated_at TEXT NOT NULL, shas TEXT, stage_notes TEXT);
        CREATE TABLE review_log (id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_key TEXT NOT NULL, decision TEXT, reason TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', replied_at TEXT, logged_at TEXT NOT NULL, stage_notes TEXT)`);
      old.prepare('INSERT INTO manual_review VALUES (?,?,?,?,?,?,?,?)').run('J01:a', '進面試', '理由', '', null, '2026-10-01', '["x"]', '{"進面試":"約週三"}');
      old.prepare('INSERT INTO manual_review VALUES (?,?,?,?,?,?,?,?)').run('J01:b', '備取', '', '', null, '2026-10-01', null, null);
      old.prepare('INSERT INTO review_log (candidate_key, decision, logged_at) VALUES (?,?,?)').run('J01:a', '進面試', '2026-10-01');
      old.close();
      const db = openDb(file);
      const rows = db.prepare('SELECT decision, reason, shas, stage_notes FROM manual_review ORDER BY candidate_key').all() as Array<Record<string, string>>;
      assert.deepEqual(rows.map((r) => r.decision), ['面試', '備取']);
      assert.equal(rows[0].reason, '理由');
      assert.equal(rows[0].shas, '["x"]');
      assert.equal(rows[0].stage_notes, '{"面試":"約週三"}');
      assert.equal((db.prepare('SELECT decision FROM review_log').get() as { decision: string }).decision, '面試');
      db.close();
      openDb(file).close(); // 再開一次不重複轉換
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
