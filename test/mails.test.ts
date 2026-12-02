// 非履歷郵件與垃圾桶驗收：使用自製小信件（會被分類成非履歷），不需要範例信件。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx, runClear, runImportInbox } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT, inboxDirOf } from '../src/pipeline.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'm.db') };
const inbox = inboxDirOf(ctx.dbPath);
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const eml = (subject: string): string =>
  `From: a@example.com\r\nTo: hr@example.com\r\nSubject: ${subject}\r\nDate: Mon, 28 Sep 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${subject}\r\n`;
const put = (batch: string, name: string, subject: string): string => {
  const d = join(inbox, batch);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), eml(subject));
  return join(d, name);
};
type Mails = { inbox: Array<{ sha256: string; subject: string }>; trash: Array<{ sha256: string; subject: string; trashedAt: string }> };
const mails = async (): Promise<Mails> => (await (await fetch(`${base}/api/mails`)).json()) as Mails;
const move = (sha256: string, action: string) => fetch(`${base}/api/mail-move`, { method: 'POST', headers: H, body: JSON.stringify({ sha256, action }) });
let fileA: string, fileACopy: string;

before(async () => {
  fileA = put('20261001000000', 'a.eml', '甲');
  fileACopy = put('20261002000000', 'a_copy.eml', '甲'); // 內容相同的重複副本
  put('20261001000000', 'b.eml', '乙');
  assert.equal(runImportInbox(ctx).ok, true);
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('非履歷郵件頁', () => {
  it('首頁有「非履歷郵件」分頁、郵件匣與垃圾桶', async () => {
    const html = await (await fetch(base)).text();
    assert.match(html, /data-p="p3">非履歷郵件/);
    assert.match(html, /<h2>郵件匣<\/h2>/);
    assert.match(html, /<h2>垃圾桶<\/h2>/);
  });
  it('非履歷信列在郵件匣（相同內容只列一次），垃圾桶是空的', async () => {
    const m = await mails();
    assert.deepEqual(m.inbox.map((x) => x.subject).sort(), ['乙', '甲']);
    assert.equal(m.trash.length, 0);
  });
});

describe('垃圾桶', () => {
  it('移到垃圾桶 → 從郵件匣消失、出現在垃圾桶；檔案仍在', async () => {
    const sha = (await mails()).inbox.find((x) => x.subject === '甲')!.sha256;
    assert.equal((await move(sha, 'trash')).status, 200);
    const m = await mails();
    assert.deepEqual(m.inbox.map((x) => x.subject), ['乙']);
    assert.deepEqual(m.trash.map((x) => x.subject), ['甲']);
    assert.ok(existsSync(fileA));
  });
  it('垃圾桶狀態在重新匯入後仍在（人工資料不被洗掉）', async () => {
    put('20261003000000', 'c.eml', '丙');
    assert.equal(runImportInbox(ctx).ok, true);
    const m = await mails();
    assert.deepEqual(m.trash.map((x) => x.subject), ['甲']);
    assert.deepEqual(m.inbox.map((x) => x.subject).sort(), ['丙', '乙']);
  });
  it('還原後回到郵件匣', async () => {
    const sha = (await mails()).trash[0].sha256;
    assert.equal((await move(sha, 'restore')).status, 200);
    assert.equal((await mails()).trash.length, 0);
  });
  it('沒放進垃圾桶的信不能永久刪除；找不到的信、未知動作、缺少標頭都被擋', async () => {
    const sha = (await mails()).inbox.find((x) => x.subject === '乙')!.sha256;
    assert.equal((await move(sha, 'delete')).status, 400);
    assert.equal((await move('0'.repeat(64), 'trash')).status, 400);
    assert.equal((await move(sha, 'explode')).status, 400);
    assert.equal((await fetch(`${base}/api/mail-move`, { method: 'POST', body: JSON.stringify({ sha256: sha, action: 'trash' }) })).status, 403);
  });
  it('永久刪除：連同不同批次的重複副本一起刪，之後重新匯入也不會復活', async () => {
    const sha = (await mails()).inbox.find((x) => x.subject === '甲')!.sha256;
    assert.equal((await move(sha, 'trash')).status, 200);
    assert.equal((await move(sha, 'delete')).status, 200);
    assert.ok(!existsSync(fileA) && !existsSync(fileACopy));
    assert.equal(runImportInbox(ctx).ok, true);
    const m = await mails();
    assert.ok(![...m.inbox, ...m.trash].some((x) => x.subject === '甲'));
  });
  it('刪除全部資料會一併清空垃圾桶紀錄', async () => {
    const sha = (await mails()).inbox[0].sha256;
    await move(sha, 'trash');
    assert.equal(runClear(ctx, true).ok, true);
    const m = await mails();
    assert.equal(m.trash.length + m.inbox.length, 0);
  });
});
