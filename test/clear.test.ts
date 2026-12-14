// 清除資料按鈕驗收：需輸入確認字、自動備份、可選擇是否保留人工覆核。使用暫存資料庫，不碰正式資料。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openDb, rebuildMachineTables } from '../src/db.ts';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT } from '../src/pipeline.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'c.db') };
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const clear = (body: object) => fetch(`${base}/api/clear`, { method: 'POST', headers: H, body: JSON.stringify(body) });
const count = (t: string): number => {
  const db = new DatabaseSync(ctx.dbPath);
  const n = (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n;
  db.close();
  return n;
};

before(async () => {
  const db = openDb(ctx.dbPath);
  rebuildMachineTables(db);
  db.exec("INSERT INTO emails (file, sha256, kind) VALUES ('x.eml', 'h', 'resume')");
  db.exec("INSERT INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES ('J01:1', '備取', '理由', '', '2026-10-05T09:00:00+08:00')");
  db.close();
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('刪除全部資料', () => {
  it('沒有輸入 del 就不刪除（舊的「刪除」二字也不行）；缺少自訂標頭被擋', async () => {
    assert.equal((await clear({ confirm: '' })).status, 400);
    assert.equal((await clear({ confirm: '刪除' })).status, 400);
    assert.equal((await fetch(`${base}/api/clear`, { method: 'POST', body: '{"confirm":"del"}' })).status, 403);
    assert.equal(count('emails'), 1);
    assert.equal(count('manual_review'), 1);
  });
  it('輸入 del：先備份，再把匯入資料與人工覆核全部清空', async () => {
    const r = await clear({ confirm: 'del' });
    assert.equal(r.status, 200);
    assert.equal(count('emails'), 0);
    assert.equal(count('manual_review'), 0);
    assert.equal(count('review_log'), 0);
    assert.ok(readdirSync(tmp).some((f) => f.startsWith('backup-')));
  });
  it('首頁只剩一個刪除按鈕，提示輸入 del', async () => {
    const html = await (await fetch(base)).text();
    assert.equal((html.match(/class="clr"/g) ?? []).length, 1);
    // 說明文字集中在 Q&A 分頁（2026-12-14）
    assert.ok(!/需輸入「del」確認/.test(html));
    assert.match(await (await fetch(base + '/web/qa.js')).text(), /需輸入「del」確認/);
    assert.ok(!/清除匯入資料|保留人工覆核/.test(html));
  });
});
