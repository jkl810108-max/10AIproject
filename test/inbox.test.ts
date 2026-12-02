// 累加匯入驗收：新批次不會讓舊批次的資料消失；內容相同的信只算一次；清除會一併刪除信件副本。使用自製小信件，不需要範例信件。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { runClear, runImportInbox } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'i.db');
const ctx: Ctx = { dbPath };
after(() => rmSync(tmp, { recursive: true, force: true }));

const eml = (subject: string): string =>
  `From: a@example.com\r\nTo: hr@example.com\r\nSubject: ${subject}\r\nDate: Mon, 28 Sep 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${subject}\r\n`;
const put = (batch: string, name: string, subject: string): void => {
  const d = join(inboxDir(), batch);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), eml(subject));
};
const inboxDir = (): string => inboxDirOf(dbPath);
const emailCount = (): number => {
  const db = new DatabaseSync(dbPath);
  const n = (db.prepare('SELECT COUNT(*) n FROM emails').get() as { n: number }).n;
  db.close();
  return n;
};

describe('累加匯入', () => {
  it('第二批匯入後，第一批的信仍在；不同批次同名檔不會衝突', () => {
    put('20261001000000', 'a.eml', '甲');
    assert.equal(importInbox(dbPath).results.length, 1);
    put('20261002000000', 'a.eml', '乙'); // 同檔名、不同內容
    const o = importInbox(dbPath);
    assert.equal(o.results.length, 2);
    assert.equal(o.batches, 2);
    assert.equal(emailCount(), 2);
  });
  it('內容相同的信（再次選到同一封）只算一次', () => {
    put('20261003000000', 'copy.eml', '甲');
    const o = importInbox(dbPath);
    assert.equal(o.results.length, 2);
    assert.equal(o.skippedDuplicates, 1);
    assert.equal(emailCount(), 2);
  });
  it('網頁匯入動作回報累計批數與略過數', () => {
    const r = runImportInbox(ctx);
    assert.equal(r.ok, true);
    assert.match(r.message, /累計 3 批.*略過內容重複 1 封/);
  });
});

describe('清除會一併刪除信件副本', () => {
  it('清除後 inbox 不見，再匯入會提示沒有信件（資料不會被救回來）', () => {
    assert.ok(existsSync(inboxDir()));
    assert.equal(runClear(ctx, false).ok, true);
    assert.ok(!existsSync(inboxDir()));
    assert.equal(emailCount(), 0);
    const r = runImportInbox(ctx);
    assert.equal(r.ok, false);
    assert.match(r.message, /還沒有匯入過/);
  });
});
