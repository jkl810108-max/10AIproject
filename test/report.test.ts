// 週報：統計期間、人數去重、管道照實算、符合率、最缺人、逾期、主管版不含個資、不寄信。自製信件，不依賴範例信件。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { buildReport, mailLines, renderMailDraft, renderManagerHtml, reportCharts } from '../src/report.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'r.db');

const DATES: Record<string, string> = { '9/20': 'Sun, 20 Sep 2026 10:00:00 +0800', '9/28': 'Mon, 28 Sep 2026 10:00:00 +0800', '9/30': 'Wed, 30 Sep 2026 10:00:00 +0800', '10/2': 'Fri, 02 Oct 2026 10:00:00 +0800', '10/4': 'Sun, 04 Oct 2026 10:00:00 +0800', '10/5': 'Mon, 05 Oct 2026 10:00:00 +0800' };
let seq = 0;
/** javaMonths>0 → 有 Java 全職經歷（符合：另有 SQL）；javaMonths=0 → 沒有 Java 經歷（未達）。 */
const pitch = (name: string, job: string, date: string, javaMonths: number, extra: { addr?: string; phone?: string } = {}): string => {
  const n = ++seq;
  const addr = extra.addr ?? `u${n}@example.com`;
  const exp = javaMonths > 0 ? `・2020/01～${2020 + Math.floor((javaMonths - 1) / 12)}/${String(((javaMonths - 1) % 12) + 1).padStart(2, '0')}　某公司　Java 工程師（全職）\n   1. 開發 API` : '・2020/01～2022/12　某公司　美髮設計師（全職）\n   1. 剪髮';
  return `From: ${addr} <${addr}>\r\nTo: hr@example.com\r\nSubject: 應徵${job}－${name}\r\nDate: ${DATES[date]}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某大學 資訊系 學士\n工作經歷：\n${exp}\n專長：SQL\n手機：${extra.phone ?? `0911${String(n).padStart(6, '0')}`}\nEmail：${addr}\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;
};
const put = (name: string, content: string): void => {
  const d = join(inboxDirOf(dbPath), '20261005000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), content);
};

let server: ReturnType<typeof createReviewServer>;
let base = '';

before(async () => {
  // J01：五位符合、兩位未達；另一位 9/20（週外）與一位 10/5（週外）不列入
  put('a1.eml', pitch('甲一', 'Java 後端工程師', '9/28', 36));
  put('a2.eml', pitch('甲二', 'Java 後端工程師', '9/28', 36));
  put('a3.eml', pitch('甲三', 'Java 後端工程師', '9/30', 36));
  put('a4.eml', pitch('甲四', 'Java 後端工程師', '10/2', 36));
  put('a5.eml', pitch('甲五', 'Java 後端工程師', '10/4', 36));
  put('b1.eml', pitch('乙一', 'Java 後端工程師', '9/30', 0));
  put('b2.eml', pitch('乙二', 'Java 後端工程師', '10/2', 0));
  put('w1.eml', pitch('週外一', 'Java 後端工程師', '9/20', 36));
  put('w2.eml', pitch('週外二', 'Java 後端工程師', '10/5', 36));
  // 同一人（電話相同）同職缺投兩次 → 1 位
  put('d1.eml', pitch('重複人', 'Java 後端工程師', '10/2', 36, { phone: '0988777666' }));
  put('d2.eml', pitch('重複人', 'Java 後端工程師', '10/4', 36, { phone: '0988777666' }));
  // J02：一位未達
  put('f1.eml', pitch('前端一', '前端工程師', '10/2', 0));
  // 非履歷：職缺到期提醒（週內）
  put('n1.eml', 'From: A人力銀行 <jobbank@bank-a.example.com>\r\nTo: hr@example.com\r\nSubject: 【A人力銀行職缺提醒】您的職缺將於 2026/10/10 到期下架\r\nDate: Fri, 02 Oct 2026 15:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n您的職缺將到期下架。\r\n');
  importInbox(dbPath);
  // 把管道改成 A 與 B：A 收 6 封（5 符合）、B 收 3 封（全未達；樣本少）、其餘自薦
  const db = openDb(dbPath);
  db.exec("UPDATE submissions SET channel = 'A人力銀行' WHERE file LIKE '%/a%' OR file LIKE '%/d%'");
  db.exec("UPDATE submissions SET channel = 'B人力銀行' WHERE file LIKE '%/b%'");
  db.close();
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
// 先關伺服器（它握著資料庫檔案），再刪暫存資料夾
after(async () => { await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

const report = (o = {}) => { const db = openDb(dbPath); const r = buildReport(db, o); db.close(); return r; };

describe('統計期間與人數', () => {
  it('期間為今天前 7 天（9/28–10/4）；週外的信不列入', () => {
    const r = report();
    assert.deepEqual([r.weekStart, r.weekEnd], ['2026-09-28', '2026-10-04']);
    assert.equal(r.overview.resumes, 9 + 1, '符合期間的履歷投遞：J01 共 9 封（甲 5、乙 2、重複人 2）＋J02 1 封');
  });
  it('收信量 = 履歷投遞 + 非履歷；同一人算 1 位', () => {
    const r = report();
    assert.equal(r.overview.nonResume, 1);
    assert.equal(r.overview.mails, r.overview.resumes + 1);
    assert.equal(r.overview.people, r.overview.resumes - 1, '重複人投兩次只算 1 位');
    assert.equal(r.overview.mergedExtra, 1);
  });
});

describe('管道（收信量照實算，不去重）', () => {
  const r = report();
  it('A 收 6 封（含重複人 2 封，照實算）、B 收 2 封、自薦 1 封', () => {
    const by = Object.fromEntries(r.channels.map((c) => [c.name, c]));
    assert.equal(by['A人力銀行'].resumes, 7 - 0, 'a1–a5＋d1、d2');
    assert.equal(by['B人力銀行'].resumes, 2);
    assert.equal(by['自薦'].resumes, 1);
    assert.equal(r.channels.reduce((a, c) => a + c.resumes, 0), r.overview.resumes);
  });
  it('符合率 = 符合封數 ÷ 履歷封數', () => {
    const a = r.channels.find((c) => c.name === 'A人力銀行')!;
    assert.equal(a.pass, 7);
    assert.equal(a.passRate, 1);
    const b = r.channels.find((c) => c.name === 'B人力銀行')!;
    assert.deepEqual([b.pass, b.fail, b.passRate], [0, 2, 0]);
  });
  const full = (o = {}) => report(o).channelGroups.find((g) => g.type === '全職')!;
  it('管道依職缺類型分組比較；同組樣本足夠的管道不足 2 個 → 資料不足、不排名（不再退而求其次硬選）', () => {
    assert.equal(r.channels.find((c) => c.name === 'B人力銀行')!.small, true);
    assert.equal(full({ minSample: 5 }).best, null, '只有 A 達 5 封 → 無從比較');
    assert.match(full({ minSample: 5 }).note, /資料不足/);
    assert.equal(full({ minSample: 100 }).best, null);
    assert.equal(full({ minSample: 1 }).best?.name, 'A人力銀行', '門檻 1 封時 A、B、自薦都可比較，A 符合率最高');
    assert.match(mailLines(report({ minSample: 5 })).join('\n'), /全職職缺資料不足/);
  });
  it('指標可切換：符合封數', () => assert.equal(full({ metric: 'pass_count', minSample: 1 }).best?.name, 'A人力銀行'));
  it('不同類型的職缺不放在同一組：兼職職缺的投遞不會和全職管道一起排名', () => {
    for (const g of report({ minSample: 1 }).channelGroups) assert.ok(g.jobs.every((j) => (g.type === '兼職') === (j === '兼職客服專員')), g.type + g.jobs.join());
  });
});

describe('各職缺與最缺人', () => {
  const r = report();
  it('J01：應徵 8 位（甲一至甲五、乙一、乙二、重複人），符合 6、未達 2', () => {
    const j = r.jobs.find((x) => x.code === 'J01')!;
    assert.deepEqual([j.people, j.pass, j.pending, j.fail], [8, 6, 0, 2]);
    assert.ok(j.passNames.includes('甲一') && j.passNames.includes('重複人'));
  });
  it('最缺人 = 符合人數最少的職缺（符合 0 者；同數再比待確認）', () => {
    assert.equal(r.scarcest?.pass, 0);
    assert.notEqual(r.scarcest?.code, 'J01');
  });
  it('各職缺人數加總 = 應徵者人數（沒有跨職缺重複）', () => assert.equal(r.jobs.reduce((a, j) => a + j.people, 0), r.overview.candidates));
});

describe('逾期未處理', () => {
  it('超過 3 天（收到日 ≤ 10/1）才算；10/2 起不算；上週以前收件的積件也列出', () => {
    const r = report();
    const names = r.overdue.map((x) => x.name).sort();
    assert.deepEqual(names, ['乙一', '甲一', '甲三', '甲二', '週外一'].sort());
    assert.ok(r.overdue.every((x) => x.days > 3));
    assert.equal(r.overdue.find((x) => x.name === '週外一')!.week, 'backlog', '9/20 收件＝上週以前的積件');
    assert.ok(r.overdue.filter((x) => x.name !== '週外一').every((x) => x.week === 'week'));
    assert.deepEqual([r.overview.overdueWeek, r.overview.overdueBacklog], [4, 1], '本週收件與積件分開算');
    assert.ok(!r.overdue.some((x) => x.name === '週外二'), '統計截止日當天收到的不算');
    assert.equal(r.overview.people, 9, '本週新收件人數不含積件');
  });
  it('已標決定、或勾了已回覆，就不算逾期', () => {
    const db = openDb(dbPath);
    const key = (n: string) => (db.prepare('SELECT candidate_key k FROM candidates WHERE name = ?').get(n) as { k: string }).k;
    db.prepare("INSERT INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES (?, '面試', '符合', '', '2026-10-05T09:00:00+08:00')").run(key('甲一'));
    db.prepare("INSERT INTO manual_review (candidate_key, decision, reason, note, replied_at, updated_at) VALUES (?, NULL, '', '', '2026-10-02T10:00:00+08:00', '2026-10-05T09:00:00+08:00')").run(key('甲二'));
    db.close();
    assert.deepEqual(report().overdue.map((x) => x.name).sort(), ['乙一', '甲三', '週外一'].sort());
    assert.equal(report({ overdueDays: 30 }).overdue.length, 0);
    const j = report().jobs.find((x) => x.code === 'J01')!;
    assert.equal(j.interview, 1);
  });
});

describe('給主管的信與主管版', () => {
  const r = report();
  it('信 3–5 行，每行有數據', () => {
    const l = mailLines(r);
    assert.ok(l.length >= 3 && l.length <= 5);
    for (const x of l) assert.match(x, /\d/);
  });
  it('主管版 HTML、信件草稿不含任何姓名、電話、Email', () => {
    const text = renderManagerHtml(r) + renderMailDraft(r);
    for (const n of ['甲一', '甲二', '乙一', '重複人', '前端一']) assert.ok(!text.includes(n), `不應含姓名 ${n}`);
    assert.ok(!/0911\d{6}|0988777666|@example\.com/.test(text));
    assert.ok(!/(男|女)性|\d+\s*歲|出生|婚/.test(text));
  });
  it('草稿註明系統不會寄送；待決事項列出職缺到期提醒', () => {
    assert.match(renderMailDraft(r), /不會自動寄送/);
    assert.match(renderManagerHtml(r), /待決事項[\s\S]*到期下架|待決事項[\s\S]*職缺/);
  });
  it('週報頁的圖與主管版 HTML 同一份，且不含姓名與聯絡資料（2026-12-16）', () => {
    const c = reportCharts(r);
    assert.equal(c.channels.length, r.channelGroups.length);
    const html = renderManagerHtml(r);
    for (const h of [c.overview, c.jobs, ...c.channels]) { assert.match(h, /^<div class="rpchart">[\s\S]*<svg/); assert.ok(html.includes(h)); }
    const all = c.overview + c.jobs + c.channels.join('');
    for (const n of ['甲一', '甲二', '乙一', '重複人', '前端一']) assert.ok(!all.includes(n), `不應含姓名 ${n}`);
    assert.ok(!/0911\d{6}|0988777666|@example\.com/.test(all));
  });
  it('暫定定義寫在報告裡', () => assert.ok(r.provisional.length >= 3 && r.provisional.every((p) => p.includes('暫定'))));
});

describe('網頁 API', () => {
  it('/api/report 是專員版（含姓名）；/report-manager.html 是主管版（無姓名）', async () => {
    const j = (await (await fetch(`${base}/api/report`)).json()) as { overdue: Array<{ name: string }>; mailDraft: string };
    assert.ok(j.overdue.some((x) => x.name === '乙一'));
    assert.match(j.mailDraft, /不會自動寄送/);
    const html = await (await fetch(`${base}/report-manager.html`)).text();
    assert.match(html, /<h1>招募週報<\/h1>/);
    assert.doesNotMatch(html, /主管版/);
    // 一＝圓餅圖、二／三＝各管道／各職缺的橫向柱狀圖（內嵌 SVG、不連外），數字明細表收在圖下
    assert.match(html, /一、收信量與人數<\/h2><div class="rpchart"><div class="ov"><svg class="ring"/);
    assert.match(html, /二、各管道[\s\S]*?<div class="hbars"><div class="hrow">/);
    assert.match(html, /三、各職缺<\/h2><div class="rpchart"><div class="legend">[\s\S]*?<div class="hbars"><div class="hrow">/);
    assert.ok((html.match(/<summary>數字明細<\/summary><table>/g) ?? []).length >= 3);
    assert.doesNotMatch(html, /<script|https?:\/\//);
    assert.ok(!html.includes('乙一'));
  });
  it('參數檢查：指標不正確 → 400；離譜的數字被忽略而不是被採用', async () => {
    assert.equal((await fetch(`${base}/api/report?metric=hack`)).status, 400);
    const j = (await (await fetch(`${base}/api/report?overdueDays=999999&minSample=abc`)).json()) as { overdueDays: number; minSample: number };
    assert.deepEqual([j.overdueDays, j.minSample], [3, 5]);
  });
  it('分頁程式可取得', async () => assert.equal((await fetch(`${base}/web/report.js`)).status, 200));
});

describe('畫面只顯示職缺名稱（代碼只在系統內部用）', () => {
  it('週報資料附職缺名稱對照（jobLegend）；主管版 HTML 與信件草稿只寫職缺名稱、不出現代碼', async () => {
    const { JOBS } = await import('../src/lib/jobs.ts');
    const r = report();
    assert.deepEqual(r.jobLegend.map((j) => j.code), JOBS.map((j) => j.code));
    assert.ok(r.jobLegend.every((j) => j.title && j.type));
    const html = renderManagerHtml(r);
    assert.doesNotMatch(html, /職缺代碼說明/);
    assert.doesNotMatch(html, /\bJ\d{2,3}\b/, '主管版 HTML 不可出現職缺代碼');
    assert.doesNotMatch(r.email.join('\n'), /\bJ\d{2,3}\b/);
    for (const j of r.jobs) assert.ok(html.includes(`<td>${j.title}</td>`), j.title);
  });
});
