// 儀表板「招募區間成效」（2026-12-10）：自訂期間＋職缺、居住縣市、管道、進度篩選；
// 這段期間收到的履歷為同一批，追蹤合格（系統判定符合）與覆核決定；待辦不受篩選影響。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildDashboard } from '../src/dashboard.ts';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { saveReview } from '../src/review.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'f.db');

const mail = (name: string, job: string, phone: string, date: string, home: string): string =>
  `From: ${phone}@example.com\r\nTo: hr@example.com\r\nSubject: 應徵${job}－${name}\r\nDate: ${date}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2019/01～2023/12　甲公司　Java 工程師（全職）\n   1. 開發 API\n專長：Java、SQL\n手機：${phone}\nEmail：${phone}@example.com\n居住地：${home}，隨時可上班。\n期望待遇：面議\r\n`;

let server: ReturnType<typeof createReviewServer>;
let base = '';
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const H = { 'X-Requested-By': 'recruit-ui' };

before(async () => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'a.eml'), mail('甲一', 'Java 後端工程師', '0911111001', 'Thu, 01 Oct 2026 10:00:00 +0800', '臺北市內湖區'));
  writeFileSync(join(d, 'b.eml'), mail('乙二', 'Java 後端工程師', '0911111002', 'Mon, 14 Sep 2026 10:00:00 +0800', '新北市板橋區'));
  writeFileSync(join(d, 'c.eml'), mail('丙三', '前端工程師', '0911111003', 'Fri, 02 Oct 2026 10:00:00 +0800', '新北市中和區'));
  importInbox(dbPath);
  withDb((db) => {
    const k = (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '乙二'").get() as { k: string }).k;
    assert.ok(saveReview(db, { key: k, decision: '進面試', reason: '條件符合', replied: true }).ok);
  });
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('儀表板：招募區間成效', () => {
  it('不篩選時，這批履歷的數字與各職缺漏斗加總一致', () => {
    const d = withDb((db) => buildDashboard(db, 'all'));
    assert.equal(d.filtered, false);
    assert.equal(d.cohort.resumes, 3);
    assert.equal(d.cohort.applications, 3);
    assert.equal(d.cohort.pass, d.jobs.reduce((n, j) => n + j.pass, 0));
    assert.equal(d.cohort.interview, 1);
    assert.equal(d.cohort.replied, 1);
    assert.equal(d.cohort.undecided, 2);
    assert.deepEqual(d.options.counties, ['新北市', '臺北市']);
  });
  it('自訂期間：只算期間內收到的履歷，統計截止日照基準日', () => {
    const d = withDb((db) => buildDashboard(db, 'range', { from: '2026-09-01', to: '2026-09-30' }));
    assert.equal(d.from, '2026-09-01');
    assert.equal(d.cohort.resumes, 1);
    assert.equal(d.cohort.interview, 1);
    assert.equal(d.asOf, '2026-10-05');
  });
  it('居住縣市、職缺、進度篩選；待辦不受影響', () => {
    const all = withDb((db) => buildDashboard(db, 'all'));
    const nt = withDb((db) => buildDashboard(db, 'all', { filter: { county: '新北市' } }));
    assert.equal(nt.cohort.resumes, 2);
    assert.equal(nt.kpi.people, 2);
    assert.deepEqual(nt.todo, all.todo, '待辦是全部資料的目前狀態');
    const fe = withDb((db) => buildDashboard(db, 'all', { filter: { job: 'J02' } }));
    assert.deepEqual(fe.jobs.map((j) => j.code), ['J02']);
    assert.equal(fe.cohort.resumes, 1);
    const todo = withDb((db) => buildDashboard(db, 'all', { filter: { progress: 'todo' } }));
    assert.equal(todo.cohort.applications, 2);
    assert.equal(todo.cohort.interview, 0);
    const iv = withDb((db) => buildDashboard(db, 'all', { filter: { progress: '進面試', county: '臺北市' } }));
    assert.equal(iv.cohort.resumes, 0);
    assert.equal(iv.kpi.overdue, 0);
  });
  it('API：參數檢查；回應不含姓名', async () => {
    const get = async (q: string) => { const r = await fetch(base + '/api/dashboard?' + q, { headers: H }); return { status: r.status, text: await r.text() }; };
    assert.equal((await get('scope=range&from=2026-10-05&to=2026-10-01')).status, 400);
    assert.equal((await get('scope=range&from=abc')).status, 400);
    assert.equal((await get('scope=all&job=J99')).status, 400);
    assert.equal((await get('scope=all&progress=xx')).status, 400);
    const ok = await get('scope=range&from=2026-10-01&to=2026-10-05&county=' + encodeURIComponent('新北市'));
    assert.equal(ok.status, 200);
    const d = JSON.parse(ok.text);
    assert.equal(d.cohort.resumes, 1);
    for (const n of ['甲一', '乙二', '丙三', '0911111']) assert.ok(!ok.text.includes(n), '不含 ' + n);
  });
});
