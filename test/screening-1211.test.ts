// 2026-12-11 初篩履歷驗收：逐條必要條件（符合／待確認／未達，每條附理由與原文，沒有原文寫「履歷未提供足夠資訊」）、
// 彙總（任一未達＝未達；無未達有待確認＝待確認；全符合＝符合；沒有必要條件＝尚未設定必要條件，列為待確認交由人資）、
// 先分組再依加分排序（高加分的未達仍在未達組）、改條件後重算且保留人工覆核。規則檔用暫存副本。
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { listCandidates, saveReview, saveReviews } from '../src/review.ts';
import { listJudgements } from '../src/judgements.ts';
import { NO_EVIDENCE } from '../src/judge.ts';
import { getRulesPath, setRulesPath, validateRules } from '../src/rules.ts';
import type { RulesFile } from '../src/rules.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 's.db');
const rulesFile = join(tmp, 'rules.json');
copyFileSync(getRulesPath(), rulesFile);
setRulesPath(rulesFile);
const baseRules = JSON.parse(readFileSync(rulesFile, 'utf8')) as RulesFile;
const setRules = (f: (r: RulesFile) => void): void => { const r = structuredClone(baseRules); f(r); writeFileSync(rulesFile, JSON.stringify(r)); };

const mail = (name: string, job: string, phone: string, exp: string, skills: string): string =>
  `From: ${phone}@example.com\r\nTo: hr@example.com\r\nSubject: 應徵${job}－${name}\r\nDate: Thu, 01 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某某大學 資訊工程學系 學士（2018 畢）\n${exp}專長：${skills}\n手機：${phone}\nEmail：${phone}@example.com\n居住地：臺北市內湖區\n期望待遇：面議\r\n`;

const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const job = (code: string) => withDb((db) => listJudgements(db)).jobs.find((j) => j.code === code)!;
const row = (code: string, name: string) => job(code).rows.find((r) => r.name === name)!;

before(() => {
  setRules(() => {});
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  // J01 必要條件：Java 相關正職年資 2 年以上、SQL；加分：Spring Boot、Docker、雲端、金融
  writeFileSync(join(d, 'a.eml'), mail('三年', 'Java 後端工程師', '0911333001', '工作經歷：\n・2022/10～2025/09　甲公司　Java 工程師（全職）\n   1. 以 Java 開發 API\n', 'Java、SQL'));
  writeFileSync(join(d, 'b.eml'), mail('沒寫', 'Java 後端工程師', '0911333002', '', 'Java、SQL'));
  writeFileSync(join(d, 'c.eml'), mail('一年', 'Java 後端工程師', '0911333003', '工作經歷：\n・2025/10～2026/09　乙公司　Java 工程師（全職）\n   1. 以 Java 開發 API\n', 'Java、SQL、Spring Boot、Docker、AWS、金融'));
  writeFileSync(join(d, 'e.eml'), mail('前端', '前端工程師', '0911333005', '', 'Vue、HTML'));
  importInbox(dbPath);
});
after(() => { setRulesPath(null); rmSync(tmp, { recursive: true, force: true }); });

describe('初篩：逐條必要條件', () => {
  it('需有 2 年相關經驗：明載 3 年＝符合、未提及年資＝待確認、明載只有 1 年＝未達', () => {
    const y = (n: string) => row('J01', n).must.find((m) => m.id === 'java-years')!;
    assert.equal(y('三年').status, 'pass');
    assert.equal(y('沒寫').status, 'pending');
    assert.equal(y('一年').status, 'fail');
    assert.equal(row('J01', '三年').status, 'pass');
    assert.equal(row('J01', '沒寫').status, 'pending');
    assert.equal(row('J01', '一年').status, 'fail');
  });
  it('每條都有判定理由與原文；找不到原文寫「履歷未提供足夠資訊」', () => {
    for (const r of job('J01').rows) for (const m of r.must) { assert.ok(m.reason.trim(), `${r.name}/${m.label} 有理由`); assert.ok(m.evidence.length, `${r.name}/${m.label} 有原文或說明`); }
    assert.deepEqual(row('J01', '沒寫').must.find((m) => m.id === 'java-years')!.evidence, [NO_EVIDENCE]);
    assert.match(row('J01', '三年').must.find((m) => m.id === 'java-years')!.evidence.join(''), /甲公司/);
  });
});

describe('初篩：彙總與排序', () => {
  it('先依符合→待確認→未達分組，加分只影響組內排序；高加分的未達仍在未達組；畫面資料有加分項目與總分', () => {
    const rows = job('J01').rows;
    assert.deepEqual(rows.map((r) => r.name), ['三年', '沒寫', '一年']);
    const c = row('J01', '一年');
    assert.ok(c.bonusCount > row('J01', '三年').bonusCount, '一年的加分最高');
    assert.equal(c.rank, null, '未達沒有名次');
    assert.equal(c.bonus.length, 4);
    assert.match(c.rankReason, /加分 4\/4 分（Spring Boot/);
  });
  it('職缺尚未設定必要條件：列為待確認並標示「尚未設定必要條件」，不當成符合、不做跨職缺推薦', () => {
    setRules((r) => { r.jobs.J02.must = []; });
    assert.deepEqual(validateRules(JSON.parse(readFileSync(rulesFile, 'utf8'))), [], '可以存');
    importInbox(dbPath);
    const e = row('J02', '前端');
    assert.equal(e.status, 'pending');
    assert.equal(e.noMust, true);
    assert.match(e.rankReason, /尚未設定必要條件/);
    assert.ok(!withDb((db) => listJudgements(db)).recommended.some((r) => r.targetJob === 'J02'), '沒有必要條件的職缺不推薦');
    setRules(() => {}); importInbox(dbPath);
  });
});

describe('初篩：串接既有流程', () => {
  it('人資修改條件後依新設定重算判定與排序，人工覆核與理由保留', () => {
    const key = withDb((db) => (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '一年'").get() as { k: string }).k);
    withDb((db) => assert.ok(saveReview(db, { key, decision: '備取', reason: '年資不足但技能完整' }).ok));
    setRules((r) => { r.jobs.J01.must.find((m) => m.id === 'java-years')!.minYears = 1; });
    importInbox(dbPath);
    assert.equal(row('J01', '一年').status, 'pass', '改成 1 年後符合');
    assert.equal(job('J01').rows[0].name, '一年', '符合組內加分最高排第一');
    const c = withDb((db) => listCandidates(db)).find((x) => x.key === key)!;
    assert.equal(c.decision, '備取');
    assert.equal(c.reason, '年資不足但技能完整');
    setRules(() => {}); importInbox(dbPath);
  });
});

describe('覆核：一次標多位、各階段備註（2026-12-11）', () => {
  const keyOf = (n: string) => withDb((db) => (db.prepare('SELECT candidate_key k FROM candidates WHERE name = ?').get(n) as { k: string }).k);
  const cOf = (k: string) => withDb((db) => listCandidates(db)).find((x) => x.key === k)!;
  it('一次標多位；其中一位不合規定時全部不存，並說是哪一位', () => {
    const a = keyOf('三年'), b = keyOf('沒寫');
    const bad = withDb((db) => saveReviews(db, [{ key: a, decision: '進面試', reason: '技能完整' }, { key: b, decision: '進面試', reason: '' }]));
    assert.equal(bad.ok, false);
    assert.match((bad as { error: string }).error, /沒寫/);
    assert.equal(cOf(a).decision, null, '有錯時第一位也沒存');
    assert.ok(withDb((db) => saveReviews(db, [{ key: a, decision: '進面試', reason: '技能完整' }, { key: b, decision: '備取', reason: '年資待確認' }])).ok);
    assert.equal(cOf(a).decision, '進面試');
    assert.equal(cOf(b).decision, '備取');
    assert.equal(cOf(b).reason, '年資待確認');
  });
  it('各階段的備註分開保存：面試寫的備註，改成不適合後仍在；覆核備註不受影響；重新匯入後保留', () => {
    const a = keyOf('三年');
    assert.ok(withDb((db) => saveReview(db, { key: a, stageNotes: { 進面試: '10/8 面試，溝通佳' } })).ok);
    assert.ok(withDb((db) => saveReview(db, { key: a, decision: '不適合', stageNotes: { 不適合: '薪資談不攏' } })).ok);
    importInbox(dbPath);
    const c = cOf(a);
    assert.equal(c.decision, '不適合');
    assert.equal(c.reason, '技能完整');
    assert.deepEqual(c.stageNotes, { 進面試: '10/8 面試，溝通佳', 不適合: '薪資談不攏' });
    assert.ok(withDb((db) => saveReview(db, { key: a, stageNotes: { 進面試: '' } })).ok, '清空一個階段');
    assert.deepEqual(cOf(a).stageNotes, { 不適合: '薪資談不攏' });
    assert.equal(withDb((db) => saveReview(db, { key: a, stageNotes: { 錄取: 'x' } as never })).ok, false, '只接受三種階段');
  });
});
