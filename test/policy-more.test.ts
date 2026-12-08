// 人資規則選項（2026-12-08 第二批，《人資確認問題》第 4、5、6、9、10、13 題）：預設＝原本的做法，切換後才改變。
// 一律用 withPolicy() 暫時套用（不寫檔）；匯入用暫存資料庫（data/test-*），不動正式資料與 config。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { computeFlags } from '../src/flags.ts';
import { ingestFile } from '../src/ingest.ts';
import { judge, judgeAll, loadJudgeViews } from '../src/judge.ts';
import type { JudgeView } from '../src/judge.ts';
import { monthsBetween, tenure, tenureKind } from '../src/lib/exp.ts';
import { JOBS } from '../src/lib/jobs.ts';
import { ROOT, importDir } from '../src/pipeline.ts';
import { policyValues, withPolicy } from '../src/policy.ts';
import type { PolicyValues } from '../src/policy.ts';
import { monthsBefore, retentionDue } from '../src/retention.ts';
import { loadRules } from '../src/rules.ts';
import { talentPool } from '../src/talent.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const with_ = (o: Partial<PolicyValues>) => ({ ...policyValues(), ...o });
const xp = (o: Record<string, unknown> = {}) => ({ start: '2024-01', end: '2024-12', months: 12, employmentType: '正職', typeBasis: 'declared', precision: 'month', notes: [] as string[], ...o });
const view = (o: Partial<JudgeView> = {}): JudgeView => ({
  key: 'k', jobCode: 'J01', name: '甲', channels: ['自薦'], firstReceivedAt: '2026-10-01T10:00:00+08:00', appliedJobs: ['J01'], experiences: [], hasStructuredExp: true,
  skills: '', certs: '', languages: '', education: [], selfIntro: '', screening: '', links: [], freeText: '', jobTitleRaw: '', residence: '臺北市', desiredLocation: '',
  driverLicense: '', availableDate: '', desiredSalary: '', ...o,
});
const texts = (f: ReturnType<typeof computeFlags>, kind: string) => f.filter((x) => x.kind === kind).map((x) => x.text).join('｜');
const J01 = JOBS.find((j) => j.code === 'J01')!;
const J06 = JOBS.find((j) => j.code === 'J06')!;

describe('人資規則選項：年資（第 10 題）', () => {
  it('頭尾月份：預設都算；可改只算相差', () => {
    assert.equal(monthsBetween('2024-01', '2024-12'), 12);
    withPolicy(with_({ monthCount: 'exclusive' }), () => {
      assert.equal(monthsBetween('2024-01', '2024-12'), 11);
      assert.equal(monthsBetween('2024-05', '2024-05'), 1); // 同一個月仍算 1 個月
    });
  });
  it('重疊：預設只算一次；可改分開加總', () => {
    const list = [xp(), xp({ start: '2024-07', end: '2025-06' })];
    assert.equal(tenure(list).months, 18);
    withPolicy(with_({ overlap: 'sum' }), () => assert.equal(tenure(list).months, 24));
  });
  it('全職但職稱是工讀生：預設正職待確認；可改算正職或不算', () => {
    const c = xp({ title: '工讀生', notes: ['標示「全職」但職稱／公司含「工讀|打工」字樣，依履歷標示計為正職，請人工確認'] });
    assert.equal(tenureKind(c).kind, 'tentative');
    withPolicy(with_({ contradict: 'confirmed' }), () => assert.equal(tenureKind(c).kind, 'confirmed'));
    withPolicy(with_({ contradict: 'exclude' }), () => assert.equal(tenureKind(c).kind, 'excluded'));
  });
});

describe('人資規則選項：提醒（第 13 題）', () => {
  it('沒寫居住地：預設提醒；可關', () => {
    const v = view({ residence: '' });
    assert.match(texts(computeFlags(v, J01, '2026-10-05'), 'commute'), /居住地未提供/);
    withPolicy(with_({ noResidence: false }), () => assert.equal(texts(computeFlags(v, J01, '2026-10-05'), 'commute'), ''));
  });
  it('可到職日：預設從基準日算；可改從投遞日算；看不懂的寫法可不提醒', () => {
    const v = view({ availableDate: '2026/10/20', firstReceivedAt: '2026-09-10T10:00:00+08:00' });
    assert.equal(texts(computeFlags(v, J01, '2026-10-05'), 'available'), '');
    withPolicy(with_({ availableBase: 'received' }), () => assert.match(texts(computeFlags(v, J01, '2026-10-05'), 'available'), /超過一個月/));
    const odd = view({ availableDate: '看情況' });
    assert.match(texts(computeFlags(odd, J01, '2026-10-05'), 'available'), /無法判斷/);
    withPolicy(with_({ unclearAvailable: false }), () => assert.equal(texts(computeFlags(odd, J01, '2026-10-05'), 'available'), ''));
  });
  it('薪資：底薪職缺可改成只提醒；面議可提醒；計薪方式不同可不提醒', () => {
    const hi = view({ desiredSalary: '月薪 50000' });
    assert.match(texts(computeFlags(hi, J06, '2026-10-05'), 'salary'), /超過職缺範圍/);
    withPolicy(with_({ salesBase: 'confirm' }), () => {
      const t = texts(computeFlags(hi, J06, '2026-10-05'), 'salary');
      assert.doesNotMatch(t, /超過職缺範圍/);
      assert.match(t, /底薪加獎金/);
    });
    const neg = view({ desiredSalary: '面議' });
    assert.equal(texts(computeFlags(neg, J01, '2026-10-05'), 'salary'), '');
    withPolicy(with_({ negotiable: true }), () => assert.match(texts(computeFlags(neg, J01, '2026-10-05'), 'salary'), /面議/));
    const hour = view({ desiredSalary: '時薪 200' });
    assert.match(texts(computeFlags(hour, J01, '2026-10-05'), 'salary'), /計薪方式不同/);
    withPolicy(with_({ unitMismatch: false }), () => assert.equal(texts(computeFlags(hour, J01, '2026-10-05'), 'salary'), ''));
  });
});

describe('人資規則選項：個資（第 4 題）', () => {
  it('駕照不存：駕照條件一律電話確認', () => {
    const rules = loadRules();
    const v = view({ jobCode: 'J06', appliedJobs: ['J06'], driverLicense: '普通小型車' });
    const lic = (j: ReturnType<typeof judge>) => j.must.find((m) => m.id === 'license')!;
    assert.equal(lic(judge(v, 'J06', rules.jobs.J06)).status, 'pass');
    withPolicy(with_({ driverLicense: 'drop' }), () => {
      const m = lic(judge(v, 'J06', rules.jobs.J06));
      assert.equal(m.status, 'pending');
      assert.match(m.reason, /不存駕照/);
    });
  });
  it('匯入時不存駕照與自傳（範例信件）', { skip: SKIP }, () => {
    const p = join(tmp, 'priv.db');
    withPolicy(with_({ driverLicense: 'drop', autobiography: 'drop' }), () => importDir(SAMPLE_DIR as string, p));
    const db = openDb(p);
    try {
      const r = db.prepare("SELECT SUM(driver_license <> '') a, SUM(autobiography <> '') b, COUNT(*) n FROM submissions").get() as { a: number; b: number; n: number };
      assert.ok(r.n > 0);
      assert.equal(r.a, 0);
      assert.equal(r.b, 0);
    } finally { db.close(); }
  });
});

describe('人資規則選項：投遞時間（第 6 題）', { skip: SKIP }, () => {
  it('A 人力銀行可改用通知信時間；B 可不補時分', () => {
    const files = readdirSync(SAMPLE_DIR as string).filter((f) => f.endsWith('.eml')).map((f) => join(SAMPLE_DIR as string, f));
    const res = files.map((f) => ({ f, r: ingestFile(f) }));
    const a = res.find(({ r }) => r.submission?.channel === 'A人力銀行' && r.submission.receivedAtSource === 'A 應徵快照' && r.mailDate && r.mailDate !== r.submission.receivedAt);
    if (a) {
      const r2 = withPolicy(with_({ aTime: 'notice' }), () => ingestFile(a.f));
      assert.equal(r2.submission?.receivedAt, a.r.mailDate);
      assert.match(r2.submission?.receivedAtSource ?? '', /通知信時間/);
    }
    const b = res.find(({ r }) => r.submission?.channel === 'B人力銀行' && /補上時分/.test(r.submission.receivedAtSource));
    if (b) {
      const r2 = withPolicy(with_({ bFill: false }), () => ingestFile(b.f));
      assert.equal(r2.submission?.receivedAtSource, 'B 應徵時間（僅日期）');
    }
    assert.ok(a || b, '範例信件裡應該至少有一封 A 或 B');
  });
});

describe('人資規則選項：保存與再聯絡（第 5 題，範例信件）', { skip: SKIP }, () => {
  const p = join(tmp, 'ret.db');
  it('不比對沒投的職缺：沒有跨職缺推薦；人才庫可關', () => {
    importDir(SAMPLE_DIR as string, p);
    const db = openDb(p);
    try {
      const views = loadJudgeViews(db);
      assert.ok(judgeAll(views, loadRules()).recommended.length > 0);
      withPolicy(with_({ crossJob: false }), () => assert.equal(judgeAll(views, loadRules()).recommended.length, 0));
      withPolicy(with_({ talentPool: false }), () => assert.deepEqual(talentPool(db, loadRules()), []));
    } finally { db.close(); }
  });
  it('保存期限：預設不設；設了只列最後投遞早於期限、沒進面試的人', () => {
    assert.equal(monthsBefore('2026-10-05', 1), '2026-09-05');
    assert.equal(monthsBefore('2026-03-31', 1), '2026-02-28');
    const db = openDb(p);
    try {
      assert.deepEqual(retentionDue(db), []);
      const list = retentionDue(db, 1);
      assert.ok(list.every((r) => r.last < '2026-09-05'));
    } finally { db.close(); }
  });
});
