// 2026-12-10 人資需求：個別職缺覆核期限、加分權重、系統排序與人資決定對照、人才庫轉介（草稿＋建立應徵紀錄）、
// 進階搜尋居住縣市、履歷資料表常用檢視、覆核優先欄位。規則檔用暫存副本，不動正式設定。
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { listCandidates, saveReview } from '../src/review.ts';
import { buildReport } from '../src/report.ts';
import { getRulesPath, setRulesPath } from '../src/rules.ts';
import type { RulesFile } from '../src/rules.ts';
import { createTransfer, inquiryDraft, listTransfers, undoTransfer } from '../src/transfer.ts';
import { deleteView, listViews, saveView } from '../src/views.ts';
import { searchPeople } from '../src/search.ts';
import { listJudgements } from '../src/judgements.ts';
import { buildSettings, currentSettings } from '../src/rules-edit.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'h.db');
const rulesFile = join(tmp, 'rules.json');
const official = getRulesPath();
copyFileSync(official, rulesFile);
setRulesPath(rulesFile);
const baseRules = JSON.parse(readFileSync(rulesFile, 'utf8')) as RulesFile;
const setRules = (f: (r: RulesFile) => void): void => { const r = structuredClone(baseRules); f(r); writeFileSync(rulesFile, JSON.stringify(r)); };

const mail = (name: string, job: string, phone: string, date: string, home: string, skills: string, exp = 'Java 工程師'): string =>
  `From: ${phone}@example.com\r\nTo: hr@example.com\r\nSubject: 應徵${job}－${name}\r\nDate: ${date}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2019/01～2023/12　甲公司　${exp}（全職）\n   1. 開發 API\n專長：${skills}\n手機：${phone}\nEmail：${phone}@example.com\n居住地：${home}，隨時可上班。\n期望待遇：面議\r\n`;

const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const keyOf = (name: string, job = 'J01'): string => withDb((db) => (db.prepare('SELECT candidate_key k FROM candidates WHERE name = ? AND job_code = ?').get(name, job) as { k: string } | undefined)?.k ?? '');
let server: ReturnType<typeof createReviewServer>;
let base = '';
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };

before(async () => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'a.eml'), mail('甲一', 'Java 後端工程師', '0911222001', 'Thu, 01 Oct 2026 10:00:00 +0800', '臺北市內湖區', 'Java、SQL、Docker'));
  writeFileSync(join(d, 'b.eml'), mail('乙二', 'Java 後端工程師', '0911222002', 'Thu, 01 Oct 2026 11:00:00 +0800', '新北市板橋區', 'Java、SQL、Spring Boot、AWS'));
  writeFileSync(join(d, 'c.eml'), mail('丙三', '前端工程師', '0911222003', 'Thu, 01 Oct 2026 12:00:00 +0800', '新北市中和區', 'Vue、HTML、CSS、JavaScript', 'Vue 前端工程師'));
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); }
  setRulesPath(null);
  rmSync(tmp, { recursive: true, force: true });
});

describe('加分權重', () => {
  it('權重不設＝每條 1 分，排序與原本相同；設了權重就依權重合計排序，理由寫出分數', () => {
    setRules(() => {}); importInbox(dbPath);
    let j01 = withDb((db) => listJudgements(db)).jobs.find((j) => j.code === 'J01')!;
    assert.deepEqual(j01.rows.map((r) => r.name), ['乙二', '甲一'], 'Spring Boot＋AWS 2 分 > Docker 1 分');
    assert.equal(j01.rows[0].bonusCount, 2);
    setRules((r) => { r.jobs.J01.bonus.find((b) => b.id === 'docker-k8s')!.weight = 3; });
    importInbox(dbPath);
    j01 = withDb((db) => listJudgements(db)).jobs.find((j) => j.code === 'J01')!;
    assert.deepEqual(j01.rows.map((r) => r.name), ['甲一', '乙二'], 'Docker 權重 3 > 2');
    assert.equal(j01.rows[0].bonusCount, 3);
    assert.match(j01.rows[0].rankReason, /加分 3\/6 分/);
    assert.match(j01.rows[0].rankReason, /3 分/);
    setRules(() => {}); importInbox(dbPath);
  });
  it('權重超出範圍擋下', () => {
    const cur = currentSettings();
    const jobs = structuredClone(cur.rules.jobs);
    (jobs.J01.bonus[0] as { weight?: number }).weight = 20;
    const r = buildSettings({ jobs, jobDefs: cur.jobs.jobs }, cur);
    assert.equal(r.ok, false);
  });
});

describe('個別職缺的覆核期限', () => {
  it('沒設＝用人資規則選項（3 天）；有設就照該職缺算，履歷覆核與週報一致', () => {
    setRules(() => {}); importInbox(dbPath);
    const od = (name: string) => withDb((db) => listCandidates(db)).find((c) => c.name === name)!;
    assert.equal(od('甲一').overdue, true, '10/01 收件到 10/05 已 4 天 > 3');
    assert.equal(od('甲一').overdueLimit, 3);
    setRules((r) => { r.jobs.J01.overdue = { days: 10 }; r.jobs.J02.overdue = { days: 1, unit: 'workday' }; });
    assert.equal(od('甲一').overdue, false, 'J01 期限 10 天');
    assert.equal(od('丙三').overdue, true, 'J02：10/01（四）到 10/05（一）是 2 個工作天 > 1');
    assert.equal(od('丙三').daysElapsed, 2);
    assert.equal(od('丙三').dayUnit, '個工作天');
    const rep = withDb((db) => buildReport(db));
    assert.deepEqual(rep.overdue.map((x) => x.name).sort(), ['丙三']);
    assert.ok(rep.overdueJobs.some((j) => j.code === 'J01' && j.days === 10));
    assert.match(rep.provisional.join('\n'), /個別職缺另有期限/);
    setRules(() => {});
  });
  it('評分條件設定：存得進去、檢查範圍、覆核優先欄位只接受認得的欄位', () => {
    const cur = currentSettings();
    const jobs = structuredClone(cur.rules.jobs) as unknown as Record<string, Record<string, unknown>>;
    jobs.J01.overdue = { days: 2, unit: 'workday' };
    jobs.J01.reviewFields = ['screeningAnswer', 'residence', 'bogus'];
    const r = buildSettings({ jobs, jobDefs: cur.jobs.jobs }, cur);
    assert.ok(r.ok);
    if (r.ok) {
      assert.deepEqual(r.settings.rules.jobs.J01.overdue, { days: 2, unit: 'workday' });
      assert.deepEqual(r.settings.rules.jobs.J01.reviewFields, ['screeningAnswer', 'residence']);
    }
    jobs.J01.overdue = { days: 0 };
    assert.equal(buildSettings({ jobs, jobDefs: cur.jobs.jobs }, cur).ok, false);
  });
  it('覆核優先欄位會隨判定資料送到畫面', () => {
    setRules((r) => { r.jobs.J01.reviewFields = ['residence', 'skills']; });
    const j = withDb((db) => listJudgements(db));
    assert.deepEqual(j.rules.J01.reviewFields, [['residence', '居住地'], ['skills', '技能']]);
    setRules(() => {});
  });
});

describe('人才庫轉介', () => {
  it('詢問意願草稿：代入姓名與職缺，不留未代入的欄位', () => {
    const r = withDb((db) => inquiryDraft(db, keyOf('甲一'), 'J02'));
    assert.ok(r.ok);
    if (r.ok) { assert.match(r.text, /甲一/); assert.match(r.text, /前端工程師/); assert.match(r.text, /Java 後端工程師/); assert.doesNotMatch(r.text, /\{/); assert.equal(r.to, '0911222001@example.com'); }
  });
  it('建立應徵紀錄：重新匯入後出現在新職缺（管道人才庫轉介），原覆核保留；已應徵過的職缺擋下；可取消', () => {
    withDb((db) => assert.ok(saveReview(db, { key: keyOf('甲一'), decision: '進面試', reason: '面談' }).ok));
    assert.equal(withDb((db) => createTransfer(db, { key: keyOf('甲一'), jobCode: 'J02', reason: '' })).ok, false, '理由必填');
    assert.equal(withDb((db) => createTransfer(db, { key: keyOf('甲一'), jobCode: 'J01', reason: '試' })).ok, false, '已應徵');
    const r = withDb((db) => createTransfer(db, { key: keyOf('甲一'), jobCode: 'J02', reason: '已電話確認有意願', date: '2026-10-04' }));
    assert.ok(r.ok);
    importInbox(dbPath);
    const k2 = keyOf('甲一', 'J02');
    assert.ok(k2, '有 J02 的應徵');
    const sub = withDb((db) => db.prepare('SELECT channel, received_at FROM submissions WHERE candidate_key = ?').get(k2)) as { channel: string; received_at: string };
    assert.equal(sub.channel, '人才庫轉介');
    assert.match(sub.received_at, /^2026-10-04/);
    const old = withDb((db) => listCandidates(db)).find((c) => c.key === keyOf('甲一'))!;
    assert.equal(old.decision, '進面試', '原職缺覆核保留');
    assert.equal((withDb((db) => db.prepare("SELECT COUNT(DISTINCT person_key) n FROM candidates WHERE name = '甲一'").get()) as { n: number }).n, 1, '仍是同一人');
    assert.equal(withDb((db) => createTransfer(db, { key: keyOf('甲一'), jobCode: 'J02', reason: '再一次' })).ok, false, '不重複建立');
    // 重新匯入不會消失
    importInbox(dbPath);
    assert.ok(keyOf('甲一', 'J02'));
    const t = withDb((db) => listTransfers(db))[0];
    assert.equal(withDb((db) => undoTransfer(db, { id: t.id, reason: '' })).ok, false);
    assert.ok(withDb((db) => undoTransfer(db, { id: t.id, reason: '對方改變心意' })).ok);
    importInbox(dbPath);
    assert.equal(keyOf('甲一', 'J02'), '');
    assert.equal(withDb((db) => listTransfers(db))[0].active, false);
  });
  it('API：需要 X-Requested-By；草稿 API 回文字', async () => {
    const bad = await fetch(base + '/api/transfer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(bad.status, 403);
    const d = await (await fetch(base + '/api/inquiry-draft?key=' + encodeURIComponent(keyOf('乙二')) + '&job=J02')).json() as { ok: boolean; text: string };
    assert.ok(d.ok); assert.match(d.text, /乙二/);
  });
  it('跨職缺推薦勾選「進面試」（2026-12-11）：整批建立應徵紀錄並標進面試；任何一位不合規定就整批不存', async () => {
    const post = (b: unknown) => fetch(base + '/api/transfer-interview', { method: 'POST', headers: H, body: JSON.stringify(b) });
    assert.equal((await fetch(base + '/api/transfer-interview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const n0 = withDb((db) => listTransfers(db)).length;
    assert.equal((await post({ items: [{ key: keyOf('乙二'), jobCode: 'J02' }], reason: '' })).status, 400, '理由必填');
    const bad = await post({ items: [{ key: keyOf('乙二'), jobCode: 'J02' }, { key: keyOf('丙三', 'J02'), jobCode: 'J02' }], reason: '已電話確認' });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /丙三 已經有「前端工程師」的應徵紀錄，整批都沒有存/);
    assert.equal(withDb((db) => listTransfers(db)).length, n0, '整批不存');
    const ok = (await (await post({ items: [{ key: keyOf('乙二'), jobCode: 'J02' }, { key: keyOf('乙二'), jobCode: 'J02' }], reason: '已電話確認' })).json()) as { ok: boolean; count: number };
    assert.ok(ok.ok); assert.equal(ok.count, 1, '同一人同職缺勾兩次只建一筆');
    const k2 = keyOf('乙二', 'J02');
    assert.ok(k2, '前端工程師多一筆乙二的應徵');
    const c2 = withDb((db) => listCandidates(db)).find((c) => c.key === k2)!;
    assert.equal(c2.decision, '進面試');
    assert.match(c2.reason, /^跨職缺推薦轉入面試：已電話確認/);
    assert.equal(withDb((db) => listCandidates(db)).find((c) => c.key === keyOf('乙二'))!.decision, null, '原應徵職缺的覆核不動');
    importInbox(dbPath);
    assert.equal(withDb((db) => listCandidates(db)).find((c) => c.key === keyOf('乙二', 'J02'))!.decision, '進面試', '重新匯入後仍在');
  });
});

describe('進階搜尋：居住縣市', () => {
  it('依居住縣市篩選，選項列出全部縣市', () => {
    const r = withDb((db) => searchPeople(db, { conditions: '', county: '新北市' }));
    assert.deepEqual(r.rows.map((x) => x.name).sort(), ['丙三', '乙二']);
    assert.ok(r.countyOptions.includes('臺北市'));
  });
});

describe('履歷資料表：常用檢視', () => {
  it('存、列出、覆蓋、刪除；檢查格式', async () => {
    withDb((db) => {
      assert.equal(saveView(db, '', { columns: ['name'] }).ok, false);
      assert.equal(saveView(db, '兼職排班', { columns: [] }).ok, false);
      assert.equal(saveView(db, '兼職排班', { columns: ['<x>'] }).ok, false);
      assert.ok(saveView(db, '兼職排班', { columns: ['name', 'screening', 'residence'], sort: { key: 'name', dir: 'desc' }, filters: { rjob: 'J05', ryu: true } }).ok);
      const v = listViews(db);
      assert.equal(v.length, 1);
      assert.deepEqual(v[0].settings.sort, { key: 'name', dir: 'desc' });
      assert.ok(deleteView(db, '兼職排班').ok);
      assert.equal(listViews(db).length, 0);
    });
    const r = await fetch(base + '/api/views', { method: 'POST', headers: H, body: JSON.stringify({ name: '我的檢視', settings: { columns: ['job', 'name'] } }) });
    assert.equal(r.status, 200);
    assert.equal(((await (await fetch(base + '/api/views')).json()) as { views: unknown[] }).views.length, 1);
  });
});
