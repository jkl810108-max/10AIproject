// 無法判斷郵件與垃圾桶驗收：使用自製小信件（會被分類成非履歷），不需要範例信件。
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
import { MASK, maskSensitive } from '../src/mails.ts';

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
  // 「刪除全部資料」在同一個程序裡同步執行，全部測試並行時可能卡住超過 5 秒；
  // 伺服器預設的 keep-alive 逾時（5 秒）會在這時關掉閒置連線，下一個請求就撞上 ECONNRESET。測試裡放寬即可。
  server.keepAliveTimeout = 60_000;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('無法判斷郵件頁', () => {
  it('左側選單：信件（郵件匣、垃圾桶、郵件紀錄）／履歷（履歷覆核、面試、備取、不適合、週報）／系統（評分條件設定、人資規則選項、系統、儀表板、履歷資料庫）', async () => {
    const html = await (await fetch(base)).text();
    const nav = html.slice(html.indexOf('<nav class="tabs">'), html.indexOf('</nav>'));
    const items = [...nav.matchAll(/<div class="grp">([^<]+)<\/div>|data-p="(p\d+)">([^<]+)/g)].map((m) => m[1] ? '#' + m[1] : m[2] + ' ' + m[3]);
    assert.deepEqual(items, ['#信件', 'p3 郵件匣', 'p12 垃圾桶', 'p18 郵件紀錄', '#履歷', 'p4 履歷覆核', 'p14 面試', 'p15 備取', 'p16 不適合', 'p5 週報', '#系統', 'p8 評分條件設定', 'p13 人資規則選項', 'p9 系統', 'p10 儀表板', 'p1 履歷資料庫', 'p17 Q&amp;A']);
    // 郵件匣＝匯入資料 → 無法判斷郵件 → 履歷修正（#p6）
    assert.match(html, /<div id="p3" class="page" hidden>\s*<h1>郵件匣<\/h1>[\s\S]*id="doImport"[\s\S]*<summary>無法判斷郵件[\s\S]*id="mrows"[\s\S]*<div id="p6" class="subsec"><\/div>\s*<\/div>/);
    assert.match(html, /<h1>郵件紀錄<\/h1>[\s\S]*data-log="p11">已人工轉成履歷的信[\s\S]*<div id="p11" class="logpane">[\s\S]*id="crows"/);
    assert.match(html, /<div id="p12" class="page" hidden>\s*<h1>垃圾桶<\/h1>[\s\S]*id="trows"/);
    // 2026-12-11：進階搜尋併入履歷資料庫的多行關鍵字框（仍是 #p7，舊的 showPage('p7') 會捲到這裡），search.js 已刪；履歷覆核（p4）由 judge.js 畫
    assert.match(html, /<div id="p1" class="page" hidden>\s*<h1>履歷資料庫<\/h1>[\s\S]*<div id="p7" class="rsq"><textarea id="rq"/);
    assert.ok(!html.includes('/web/search.js'));
    assert.match(html, /<div id="p4" class="page" hidden><div id="p4main"><\/div>/);
    assert.doesNotMatch(html, /id="rdlist"|開啟給主管的面試名單/);
    assert.doesNotMatch(html, /id="p2"|id="rows"/);
  });
  it('非履歷信列在郵件匣（相同內容只列一次），垃圾桶是空的', async () => {
    const m = await mails();
    assert.deepEqual(m.inbox.map((x) => x.subject).sort(), ['乙', '甲']);
    assert.equal(m.trash.length, 0);
  });
  it('看原信：回傳寄件者、主旨與內文文字', async () => {
    const sha = (await mails()).inbox.find((x) => x.subject === '乙')!.sha256;
    const j = (await (await fetch(`${base}/api/mail-content?sha=${sha}`)).json()) as { ok: boolean; subject: string; from: string; body: string[] };
    assert.equal(j.ok, true);
    assert.equal(j.subject, '乙');
    assert.match(j.from, /a@example.com/);
    assert.deepEqual(j.body, ['乙']);
  });
  it('看原信：代碼格式不對或找不到時回報錯誤', async () => {
    assert.equal((await fetch(`${base}/api/mail-content?sha=../../x`)).status, 400);
    assert.equal((await fetch(`${base}/api/mail-content?sha=${'0'.repeat(64)}`)).status, 400);
  });
  it('看原信：遮掉敏感欄位（表格、冒號、「30歲　男」寫法），其他欄位照常', () => {
    assert.equal(maskSensitive('性別 | 男'), `性別 | ${MASK}`);
    assert.equal(maskSensitive('Date of birth | 1990/01/01'), `Date of birth | ${MASK}`);
    assert.equal(maskSensitive('婚姻狀況 / Marital status | 未婚'), `婚姻狀況 / Marital status | ${MASK}`);
    assert.equal(maskSensitive('國籍：中華民國，現居台北'), `國籍：${MASK}，現居台北`);
    assert.equal(maskSensitive('王小明　30歲　男　應徵快照'), `王小明　${MASK}　應徵快照`);
    assert.equal(maskSensitive('E-mail | a@b.c'), 'E-mail | a@b.c');
    assert.equal(maskSensitive('最高學歷 | 資訊工程學士'), '最高學歷 | 資訊工程學士');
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
