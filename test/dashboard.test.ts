// 儀表板：數字與週報同一套算法；只有彙總數字、不含姓名與聯絡資料；空資料庫也能顯示。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildDashboard } from '../src/dashboard.ts';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { listCandidates, saveReview } from '../src/review.ts';
import { buildReport } from '../src/report.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');
const emptyPath = join(tmp, 'empty.db');

const mail = (name: string, job: string, phone: string, date: string): string =>
  `From: ${phone}@example.com\r\nTo: hr@example.com\r\nSubject: 應徵${job}－${name}\r\nDate: ${date}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2019/01～2023/12　甲公司　Java 工程師（全職）\n   1. 開發 API\n專長：Java、SQL\n手機：${phone}\nEmail：${phone}@example.com\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;

let server: ReturnType<typeof createReviewServer>;
let base = '';
const withDb = <T>(p: string, f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(p); try { return f(db); } finally { db.close(); } };

before(async () => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'a.eml'), mail('甲一', 'Java 後端工程師', '0911111001', 'Thu, 01 Oct 2026 10:00:00 +0800')); // 本週
  writeFileSync(join(d, 'b.eml'), mail('乙二', 'Java 後端工程師', '0911111002', 'Mon, 14 Sep 2026 10:00:00 +0800')); // 上週以前
  writeFileSync(join(d, 'c.eml'), mail('甲一', '前端工程師', '0911111001', 'Fri, 02 Oct 2026 10:00:00 +0800')); // 同一人投第二個職缺
  importInbox(dbPath);
  withDb(dbPath, (db) => {
    const k = (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '乙二'").get() as { k: string }).k;
    assert.ok(saveReview(db, { key: k, decision: '備取', reason: '年資略少' }).ok);
  });
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('儀表板', () => {
  it('全部：人數去重、履歷照實算；覆核決定與待覆核一致', () => {
    const d = withDb(dbPath, (db) => buildDashboard(db, 'all'));
    assert.equal(d.kpi.people, 2, '甲一投兩個職缺算 1 位');
    assert.equal(d.kpi.resumes, 3);
    const j01 = d.jobs.find((j) => j.code === 'J01')!;
    assert.equal(j01.people, 2);
    assert.equal(j01.backup, 1);
    assert.equal(j01.pass + j01.pending + j01.fail + j01.unscored, j01.people);
    assert.equal(d.kpi.undecided, d.jobs.reduce((n, j) => n + j.people, 0) - 1);
    assert.equal(d.todo.undecided, d.kpi.undecided);
  });
  it('逾期分「本週收件」與「上週以前的積件」，與週報一致；履歷覆核的每一列也標得出積件', () => {
    const p2 = join(tmp, 'od.db');
    const d2 = join(inboxDirOf(p2), '20261001000000');
    mkdirSync(d2, { recursive: true });
    writeFileSync(join(d2, 'a.eml'), mail('丙三', 'Java 後端工程師', '0922222001', 'Thu, 01 Oct 2026 10:00:00 +0800')); // 本週、4 天 → 逾期（本週）
    writeFileSync(join(d2, 'b.eml'), mail('丁四', 'Java 後端工程師', '0922222002', 'Mon, 14 Sep 2026 10:00:00 +0800')); // 上週以前 → 逾期積件
    importInbox(p2);
    const [d, rep, cs] = withDb(p2, (db) => [buildDashboard(db, 'all'), buildReport(db), listCandidates(db)] as const);
    assert.deepEqual([d.kpi.overdueWeek, d.kpi.overdueBacklog, d.kpi.overdue], [1, 1, 2]);
    assert.deepEqual([d.todo.overdueWeek, d.todo.overdueBacklog], [rep.overview.overdueWeek, rep.overview.overdueBacklog]);
    const by = (n: string) => cs.find((c) => c.name === n)!;
    assert.deepEqual([by('丙三').overdue, by('丙三').overdueBacklog], [true, false]);
    assert.deepEqual([by('丁四').overdue, by('丁四').overdueBacklog], [true, true]);
  });
  it('本週：與週報同一套算法（同樣的期間、人數、管道分組）；待辦仍是全部資料', () => {
    const [d, rep, all] = withDb(dbPath, (db) => [buildDashboard(db, 'week'), buildReport(db), buildDashboard(db, 'all')] as const);
    assert.deepEqual([d.from, d.to], [rep.weekStart, rep.weekEnd]);
    assert.equal(d.kpi.people, rep.overview.people);
    assert.equal(d.kpi.people, 1, '只有甲一本週有投遞');
    assert.deepEqual(d.channelGroups, rep.channelGroups);
    assert.deepEqual(d.todo, all.todo);
  });
  it('API：期間參數檢查；回應不含姓名、電話、Email', async () => {
    assert.equal((await fetch(`${base}/api/dashboard?scope=year`)).status, 400);
    for (const s of ['all', 'week']) {
      const r = await fetch(`${base}/api/dashboard?scope=${s}`);
      assert.equal(r.status, 200);
      const txt = await r.text();
      for (const x of ['甲一', '乙二', '0911111001', '@example.com']) assert.ok(!txt.includes(x), `${s} 不可含 ${x}`);
    }
  });
  it('頁面有儀表板程式與選單徽章；麵包屑只取按鈕文字', async () => {
    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('/web/dashboard.js'));
    assert.ok(html.includes('data-p="p4">履歷覆核<span class="nbadge'));
    assert.ok(html.includes('/web/common.js'));
    assert.ok((await (await fetch(base + '/web/common.js')).text()).includes('ct.firstChild.textContent'), '麵包屑在 common.js 的 showPage');
    assert.equal((await fetch(base + '/web/dashboard.js')).status, 200);
  });
  // 放最後：建立新資料庫在平行測試時可能要好幾秒，放中間會讓伺服器的閒置連線逾時
  it('空資料庫也能顯示（全部為 0）', () => {
    const d = withDb(emptyPath, (db) => buildDashboard(db, 'all'));
    assert.equal(d.kpi.people, 0);
    assert.equal(d.todo.overdue, 0);
  });
});
