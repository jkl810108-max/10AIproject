// 人資規則選項（p13）：預設＝原本做法、每個選項切換後的效果、試算不寫檔、儲存要原因／版本／備份／紀錄、可還原。
// policy.json、report.json、rules.json、rejection-template.txt 都改用暫存副本，不動正式的 config。
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx, runImport } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT } from '../src/pipeline.ts';
import { openDb } from '../src/db.ts';
import { judge, judgeAll, loadJudgeViews } from '../src/judge.ts';
import type { JudgeExp, JudgeView } from '../src/judge.ts';
import { getRulesPath, loadRules, setRulesPath } from '../src/rules.ts';
import { buildReport, renderMailDraft, renderManagerHtml } from '../src/report.ts';
import { computeFlags } from '../src/flags.ts';
import { JOBS } from '../src/lib/jobs.ts';
import { gaps, tenure, tenureKind } from '../src/lib/exp.ts';
import type { Experience } from '../src/types.ts';
import { managerList, rejectionDraft, saveReview } from '../src/review.ts';
import { expandGroups } from '../src/lib/synonyms.ts';
import { DEFAULT_POLICY, POLICY, defaultValues, elapsedDays, fillTemplate, handled, policyPath, policyValues, reportWeek, setPolicyPath, setTemplatePath, templatePath, validateValues, withPolicy } from '../src/policy.ts';
import type { PolicyValues } from '../src/policy.ts';
import { reportConfigPath, setReportConfigPath } from '../src/settings.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const polFile = join(tmp, 'policy.json'), repFile = join(tmp, 'report.json'), rulesFile = join(tmp, 'rules.json'), tplFile = join(tmp, 'rejection-template.txt');
copyFileSync(policyPath(), polFile); copyFileSync(reportConfigPath(), repFile); copyFileSync(getRulesPath(), rulesFile); copyFileSync(templatePath(), tplFile);
setPolicyPath(polFile); setReportConfigPath(repFile); setRulesPath(rulesFile); setTemplatePath(tplFile);
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'p.db') };
const histDir = join(tmp, 'policy-history');
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const post = async (path: string, body: unknown, headers: Record<string, string> = H) => {
  const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as Record<string, any> };
};
const with_ = (o: Partial<PolicyValues>) => ({ ...policyValues(), ...o });

before(async () => {
  if (!SKIP) runImport(ctx, SAMPLE_DIR as string);
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  setTemplatePath(null); setPolicyPath(null); setReportConfigPath(null); setRulesPath(null);
  rmSync(tmp, { recursive: true, force: true });
});

const rules = loadRules();
const exp = (o: Partial<JudgeExp> & { start: string; months: number }): JudgeExp => ({
  company: '某公司', title: 'Java 工程師', duties: '', industry: '', employmentType: '正職', typeBasis: 'declared', precision: 'month', notes: [], ...o,
});
const view = (o: Partial<JudgeView> = {}): JudgeView => ({
  key: 'k', jobCode: 'J01', name: '甲', channels: ['自薦'], firstReceivedAt: '2026-10-01T10:00:00+08:00', appliedJobs: ['J01'], experiences: [], hasStructuredExp: true,
  skills: '', certs: '', languages: '', education: [], selfIntro: '', screening: '', links: [], freeText: '', jobTitleRaw: '', residence: '', desiredLocation: '',
  driverLicense: '', availableDate: '', desiredSalary: '', ...o,
});
const must = (j: ReturnType<typeof judge>, id: string) => j.must.find((m) => m.id === id)!;

describe('人資規則選項：預設值＝原本的做法', () => {
  it('測試用設定檔全部是預設值；沒有檔案時也補成預設值', () => {
    assert.deepEqual(policyValues(), defaultValues());
    const missing = join(tmp, 'nope.json');
    setPolicyPath(missing);
    try { assert.equal(POLICY.version, 1); assert.deepEqual(policyValues(), defaultValues()); assert.deepEqual(POLICY.judge, DEFAULT_POLICY.judge); } finally { setPolicyPath(polFile); }
  });
  it('預設：日曆天、標了決定就停止逾期、統計截止日前 7 天', () => {
    assert.equal(elapsedDays('2026-10-05', '2026-10-02'), 3);
    assert.equal(handled({ decision: '備取' }), true);
    assert.deepEqual(reportWeek('2026-10-07'), { weekStart: '2026-09-30', weekEnd: '2026-10-06' });
  });
});

describe('人資規則選項：逾期與週報期間', () => {
  it('第 9 題 a：工作天不算週六日（週五收件到週一＝1 個工作天）', () => {
    withPolicy(with_({ overdueUnit: 'workday' }), () => assert.equal(elapsedDays('2026-10-05', '2026-10-02'), 1));
  });
  it('第 9 題 c：一定要勾已回覆才停止逾期', () => {
    withPolicy(with_({ overdueStopOn: 'replied' }), () => {
      assert.equal(handled({ decision: '備取' }), false);
      assert.equal(handled({ decision: '備取', replied_at: '2026-10-03' }), true);
    });
  });
  it('第 7 題：上一個週一到週日', () => {
    withPolicy(with_({ week: 'monSun' }), () => assert.deepEqual(reportWeek('2026-10-07'), { weekStart: '2026-09-28', weekEnd: '2026-10-04' }));
  });
});

describe('人資規則選項：判定細節', () => {
  const sql = { skills: 'MySQL' };
  it('第 11 題 d：只算明寫正職 → 工作性質未註明的經歷不計入，年資不足判未達並寫明', () => {
    const v = view({ ...sql, experiences: [exp({ start: '2020-01', months: 48, typeBasis: 'assumed' })] });
    assert.equal(must(judge(v, 'J01', rules.jobs.J01), 'java-years').status, 'pending');
    withPolicy(with_({ unspecifiedType: 'declaredOnly' }), () => {
      const m = must(judge(v, 'J01', rules.jobs.J01), 'java-years');
      assert.equal(m.status, 'fail');
      assert.match(m.reason + m.evidence.join(''), /人資規則選項|只算明寫/);
    });
  });
  it('第 12 題 b：不使用同義詞表時只比對原詞', () => {
    assert.ok(expandGroups([['SRS']])[0].includes('需求規格書'));
    withPolicy(with_({ useSynonyms: false }), () => assert.deepEqual(expandGroups([['SRS']]), [['SRS']]));
  });
  it('J1：J04 出差依履歷（寫可以＝符合、寫明不行＝未達、沒寫＝條件待確認）', () => {
    const cs = (duties: string) => view({ jobCode: 'J04', experiences: [exp({ start: '2020-01', months: 48, company: '客服公司', title: '客服專員', duties: '客服中心接聽' + duties })] });
    assert.equal(must(judge(cs('，可配合出差'), 'J04', rules.jobs.J04), 'travel').status, 'pending');
    withPolicy(with_({ manualMode: 'resume' }), () => {
      const yes = must(judge(cs('，可配合出差'), 'J04', rules.jobs.J04), 'travel');
      assert.equal(yes.status, 'pass');
      assert.match(yes.reason, /依人資規則選項/);
      assert.equal(must(judge(cs('，無法配合出差'), 'J04', rules.jobs.J04), 'travel').status, 'fail');
      assert.equal(must(judge(cs(''), 'J04', rules.jobs.J04), 'travel').status, 'pending');
    });
  });
  it('J4：J05 週末時數不計 → 週三、五、六各 9 小時只算 18 小時，判未達', () => {
    const v = view({ jobCode: 'J05', screening: '週三、五、六 10:00-19:00' });
    assert.equal(judge(v, 'J05', rules.jobs.J05).status, 'pass');
    withPolicy(with_({ weekendHours: 'exclude' }), () => {
      const m = must(judge(v, 'J05', rules.jobs.J05), 'schedule');
      assert.equal(m.status, 'fail');
      assert.match(m.reason, /每週最多 18 小時（只算營業日）/);
    });
  });
});

const xp = (o: Partial<Experience>): Experience => ({
  company: '某公司', title: '工程師', start: '2021-01', end: '2022-12', ongoing: false, precision: 'month', declaredType: '全職', employmentType: '正職', typeBasis: 'declared',
  monthsStated: null, monthsComputed: 24, months: 24, industry: null, duties: '', evidence: '', notes: [], ...o,
});

describe('人資規則選項：年資計算', () => {
  it('第 11 題 e：只寫年份——預設月數不明；推算＝整年計入（可選標正職待確認）', () => {
    const y = xp({ start: '2021', end: '2022', precision: 'year', months: null, monthsComputed: null });
    assert.equal(tenureKind(y).kind, 'unknownPeriod');
    assert.equal(tenure([y]).months, 0);
    withPolicy(with_({ yearOnly: 'estimate' }), () => {
      assert.equal(tenureKind(y).kind, 'confirmed');
      assert.equal(tenure([y]).months, 24);
      assert.match(tenureKind(y).why, /依整年推算/);
    });
    withPolicy(with_({ yearOnly: 'estimateTentative' }), () => {
      assert.equal(tenureKind(y).kind, 'tentative');
      assert.equal(tenure([y]).tentativeCount, 1);
    });
  });
  it('第 11 題 f：約聘、派遣——預設正職待確認；可改算正職或不算', () => {
    const c = xp({ declaredType: '約聘', employmentType: '未知' });
    assert.equal(tenureKind(c).kind, 'tentative');
    withPolicy(with_({ contractType: 'fulltime' }), () => assert.equal(tenureKind(c).kind, 'confirmed'));
    withPolicy(with_({ contractType: 'exclude' }), () => { assert.equal(tenureKind(c).kind, 'excluded'); assert.equal(tenure([c]).months, 0); });
    withPolicy(with_({ contractType: 'exclude' }), () => assert.equal(tenureKind(xp({ title: '派遣工程師', declaredType: null, typeBasis: 'assumed' })).kind, 'excluded'));
  });
  it('第 11 題：空窗期——預設不標；設 6 個月時列出 7 個月的空窗', () => {
    const list = [xp({ start: '2019-01', end: '2020-05', months: 17 }), xp({ start: '2021-01', end: '2022-12' })];
    assert.deepEqual(gaps(list), []);
    withPolicy(with_({ gapMonths: 6 }), () => assert.deepEqual(gaps(list), [{ from: '2020-06', to: '2020-12', months: 7 }]));
    withPolicy(with_({ gapMonths: 8 }), () => assert.deepEqual(gaps(list), []));
  });
});

describe('人資規則選項：代表份、旗標、範本', () => {
  it('第 8 題 d：結果最好的一份——代表份未達、另一份符合時改用另一份並註明', () => {
    const weak = view({ skills: 'MySQL', experiences: [exp({ start: '2025-01', months: 12 })] });
    const strong = view({ skills: 'MySQL', channels: ['A人力銀行'], firstReceivedAt: '2026-09-20T10:00:00+08:00', experiences: [exp({ start: '2020-01', months: 48 })] });
    const v = { ...weak, others: [strong] };
    assert.equal(judge(v, 'J01', rules.jobs.J01).status, 'fail');
    withPolicy(with_({ representative: 'best' }), () => {
      const j = judge(v, 'J01', rules.jobs.J01);
      assert.equal(j.status, 'pass');
      assert.match((j.notes ?? []).join(''), /結果最好的一份.*A人力銀行.*2026-09-20/);
    });
  });
  it('第 4 題：通勤提醒不看自傳；第 15 題：年薪 ÷14', () => {
    const job = JOBS.find((x) => x.code === 'J01')!;
    const v = view({ residence: '高雄市', selfIntro: '可北上工作' });
    const t = (f: ReturnType<typeof computeFlags>) => f.filter((x) => x.kind === 'commute').map((x) => x.text).join('');
    assert.match(t(computeFlags(v, job, '2026-10-05')), /可北上/);
    withPolicy(with_({ commuteSelfIntro: false }), () => assert.doesNotMatch(t(computeFlags(v, job, '2026-10-05')), /可北上/));
    const sal = view({ desiredSalary: '年薪 140 萬', residence: '臺北市' });
    const st = (f: ReturnType<typeof computeFlags>) => f.filter((x) => x.kind === 'salary').map((x) => x.text).join('');
    assert.match(st(computeFlags(sal, job, '2026-10-05')), /以 12 個月概算/);
    withPolicy(with_({ annualMonths: 14 }), () => assert.match(st(computeFlags(sal, job, '2026-10-05')), /以 14 個月概算約月薪 100,000/));
  });
  it('範本：代入欄位、不認得的欄位擋下、預設的主管信與原本格式相同', () => {
    assert.equal(fillTemplate('{姓名} 您好，{不存在}', { 姓名: '甲' }), '甲 您好，{不存在}');
    const bad = validateValues({ ...policyValues(), rejectBody: '{名字} 您好' }, ['J01']);
    assert.equal(bad.ok, false);
    assert.match((bad as { error: string }).error, /\{名字\}/);
    assert.equal(validateValues({ ...policyValues(), rejectSubject: '  ' }, ['J01']).ok, false);
    const fake = { weekStart: '2026-09-28', weekEnd: '2026-10-04', asOf: '2026-10-05', generatedAt: '2026-12-08', email: ['甲', '乙'], overview: { mails: 1, resumes: 1, people: 1 }, overdue: [], scarcest: null } as unknown as Parameters<typeof renderMailDraft>[0];
    assert.equal(renderMailDraft(fake), '【草稿｜請招募專員確認後自行寄出，系統不會自動寄送】\n收件人：（用人主管）\n主旨：招募週報 9/28–10/4\n\n1. 甲\n2. 乙\n\n詳細數據見附件「招募週報」。\n');
    withPolicy(with_({ managerMail: '主管您好：{期間}共 {履歷封數} 封履歷。\n{重點摘要}' }), () => assert.match(renderMailDraft(fake), /^【草稿｜.*】\n主管您好：9\/28–10\/4共 1 封履歷。\n1\. 甲/));
  });
});

describe('人資規則選項：推薦與週報（範例信件）', { skip: SKIP }, () => {
  it('第 14 題 b：每人最多推薦 1 個職缺', () => {
    const db = openDb(ctx.dbPath);
    try {
      const views = loadJudgeViews(db);
      const all = judgeAll(views, loadRules()).recommended;
      const one = withPolicy(with_({ maxPerPerson: 1 }), () => judgeAll(views, loadRules()).recommended);
      const pOf = new Map(views.map((v) => [v.key, v.personKey || v.key]));
      const per = new Map<string, number>();
      for (const r of one) { const k = pOf.get(r.candidateKey) ?? r.candidateKey; per.set(k, (per.get(k) ?? 0) + 1); }
      assert.ok([...per.values()].every((n) => n === 1));
      assert.ok(one.length <= all.length);
    } finally { db.close(); }
  });
  it('週報：可約改「已進面試」、管道合併內推自薦、全部一起比較、不寫建議、名額、排除已關閉職缺', () => {
    const db = openDb(ctx.dbPath);
    try {
      const r0 = buildReport(db);
      const r1 = withPolicy(with_({ available: 'interview', mergeReferral: true, channelGroup: 'all', advice: false, quota: { J01: 5 } }), () => buildReport(db));
      assert.equal(r1.labels.available, '已進面試');
      assert.ok(r1.channels.every((c) => c.name !== '內推' && c.name !== '自薦'));
      if (r0.channels.some((c) => c.name === '內推' || c.name === '自薦')) assert.ok(r1.channels.some((c) => c.name === '內推／自薦'));
      assert.ok(r1.channelGroups.filter((g) => g.type !== '未對應職缺').length <= 1);
      assert.ok(!r1.email.some((l) => l.startsWith('下週建議')));
      assert.equal(r1.scarcest?.code, 'J01');
      assert.equal(r1.scarcest?.quota, 5);
      // 排除已關閉職缺：把 J07 設成關閉
      const orig = readFileSync(rulesFile, 'utf8');
      const rf = JSON.parse(orig);
      rf.jobs.J07.closed = true;
      writeFileSync(rulesFile, JSON.stringify(rf));
      try {
        assert.ok(buildReport(db).jobs.some((j) => j.code === 'J07'));
        const r2 = withPolicy(with_({ excludeClosed: true }), () => buildReport(db));
        assert.ok(!r2.jobs.some((j) => j.code === 'J07'));
      } finally { writeFileSync(rulesFile, orig); }
    } finally { db.close(); }
  });
});

describe('人資規則選項：覆核、主管名單、週報（範例信件）', { skip: SKIP }, () => {
  it('第 6 題 a：理由必填範圍；第 1 題 c、d：主管名單含備取、不列作品集；婉拒信用範本', () => {
    const db = openDb(ctx.dbPath);
    try {
      const keys = (db.prepare('SELECT candidate_key k FROM candidates ORDER BY candidate_key LIMIT 3').all() as Array<{ k: string }>).map((r) => r.k);
      assert.equal(saveReview(db, { key: keys[0], decision: '備取', reason: '' }).ok, false);
      withPolicy(with_({ reasonRequired: 'unsuitable' }), () => {
        assert.equal(saveReview(db, { key: keys[0], decision: '備取', reason: '' }).ok, true);
        assert.equal(saveReview(db, { key: keys[1], decision: '不適合', reason: '' }).ok, false);
      });
      withPolicy(with_({ reasonRequired: 'none' }), () => assert.equal(saveReview(db, { key: keys[1], decision: '不適合', reason: '' }).ok, true));
      assert.equal(saveReview(db, { key: keys[2], decision: '進面試', reason: '測試' }).ok, true);
      assert.ok(managerList(db).every((r) => r.decision === '進面試'));
      withPolicy(with_({ managerBackup: true, managerPortfolio: false }), () => {
        const ml = managerList(db);
        assert.ok(ml.some((r) => r.decision === '備取'));
        assert.ok(ml.every((r) => r.links.length === 0));
      });
      const d0 = rejectionDraft(db, keys[1]);
      assert.ok(d0.ok && d0.subject.startsWith('應徵結果通知｜') && d0.body.includes('您好'));
      withPolicy(with_({ rejectSubject: '【{職缺}】應徵結果', rejectBody: '親愛的 {姓名}：謝謝您。' }), () => {
        const d = rejectionDraft(db, keys[1]);
        assert.ok(d.ok && /^【.+】應徵結果$/.test(d.subject) && /親愛的 .+：謝謝您。/.test(d.body));
      });
      for (const k of keys) saveReview(db, { key: k, decision: null, reason: '' });
    } finally { db.close(); }
  });
  it('第 16 題 b：專員版週報列未達姓名，主管版仍沒有；第 7 題：轉寄時間選項可切換', () => {
    const db = openDb(ctx.dbPath);
    try {
      assert.ok(buildReport(db).jobs.every((j) => j.failNames.length === 0));
      const r = withPolicy(with_({ failNames: true }), () => buildReport(db));
      const names = r.jobs.flatMap((j) => j.failNames);
      assert.ok(names.length > 0);
      const html = renderManagerHtml(r);
      for (const n of names) assert.ok(!html.includes(n), '主管版不可有未達者姓名：' + n);
      const fw = withPolicy(with_({ forwardTime: 'forwarded' }), () => buildReport(db));
      assert.ok(fw.overview.resumes >= 0);
    } finally { db.close(); }
  });
});

describe('人資規則選項：網頁 API', () => {
  type Meta = { version: number; values: PolicyValues; defaults: PolicyValues; options: Array<{ key: string }>; jobs: Array<{ code: string }>; linked: unknown[]; history: Array<{ backup: string; fromVersion: number; reason: string; changes: string[] }> };
  const getMeta = async () => (await (await fetch(base + '/api/policy')).json()) as Meta;

  it('首頁有「人資規則選項」分頁與 policy.js；讀得到選項、預設值與已在評分條件設定的項目', async () => {
    const html = await (await fetch(base)).text();
    assert.ok(html.includes('data-p="p13">人資規則選項') && html.includes('/web/policy.js'));
    assert.equal((await fetch(base + '/web/policy.js')).status, 200);
    const m = await getMeta();
    assert.deepEqual(m.values, m.defaults);
    assert.ok(m.options.length >= 15 && m.linked.length >= 3 && m.jobs.length === 7);
  });
  it('沒有自訂標頭不能寫入', async () => {
    const m = await getMeta();
    for (const p of ['/api/policy-preview', '/api/policy-save', '/api/policy-restore']) {
      const { status } = await post(p, { values: m.values, reason: 'x', baseVersion: m.version }, { 'Content-Type': 'application/json' });
      assert.equal(status, 403);
    }
  });
  it('試算不寫檔：回傳數字前後、受影響的人、信件草稿前後', async () => {
    const before_ = readFileSync(polFile, 'utf8');
    const m = await getMeta();
    const { j } = await post('/api/policy-preview', { values: { ...m.values, overdueUnit: 'workday', manualMode: 'resume' } });
    assert.equal(j.ok, true);
    assert.equal(j.changes.length, 2);
    assert.ok(Array.isArray(j.rows) && j.rows.length > 0);
    assert.ok(Array.isArray(j.affected.judge) && Array.isArray(j.affected.overdue) && Array.isArray(j.affected.recommend));
    assert.ok(j.mail.before.length > 0 && j.mail.after.length > 0);
    assert.equal(readFileSync(polFile, 'utf8'), before_);
    assert.deepEqual((await getMeta()).values, m.values);
    assert.equal(POLICY.judge.manualMode, 'phone');
  });
  it('擋下：選項不正確、沒填原因、版本不符', async () => {
    const m = await getMeta();
    assert.equal((await post('/api/policy-preview', { values: { ...m.values, overdueUnit: 'xx' } })).j.ok, false);
    assert.match((await post('/api/policy-save', { values: { ...m.values, advice: false }, reason: ' ', baseVersion: m.version })).j.error, /原因/);
    assert.equal((await post('/api/policy-save', { values: { ...m.values, advice: false }, reason: 'x', baseVersion: m.version + 5 })).j.ok, false);
  });
  it('儲存：備份舊版、寫紀錄、立即生效；主管版週報沒有姓名；可還原', async () => {
    const m = await getMeta();
    const { j } = await post('/api/policy-save', { values: { ...m.values, manualMode: 'resume', overdueUnit: 'workday' }, reason: '人資回覆 J1、第 9 題', baseVersion: m.version });
    assert.equal(j.ok, true, j.error);
    assert.equal(j.version, m.version + 1);
    assert.equal(j.rescored, true);
    assert.equal(POLICY.judge.manualMode, 'resume');
    assert.equal(JSON.parse(readFileSync(polFile, 'utf8')).judge.manualMode, 'resume');
    const m2 = await getMeta();
    assert.equal(m2.history.length, 1);
    assert.equal(m2.history[0].reason, '人資回覆 J1、第 9 題');
    assert.ok(existsSync(join(histDir, m2.history[0].backup, 'policy.json')));
    assert.ok(readdirSync(histDir).includes('log.jsonl'));
    // 主管版：只有彙總數字
    const html = await (await fetch(base + '/report-manager.html')).text();
    assert.match(html, /個工作天/);
    if (!SKIP) {
      const db = openDb(ctx.dbPath);
      try { for (const n of buildReport(db).jobs.flatMap((x) => x.passNames)) assert.ok(!html.includes(n), `主管版不可有姓名：${n}`); } finally { db.close(); }
    }
    // 還原：要原因
    assert.equal((await post('/api/policy-restore', { backup: m2.history[0].backup, reason: '' })).j.ok, false);
    const r = await post('/api/policy-restore', { backup: m2.history[0].backup, reason: '先改回' });
    assert.equal(r.j.ok, true, r.j.error);
    assert.equal(POLICY.judge.manualMode, 'phone');
    assert.equal(POLICY.overdue.unit, 'calendar');
    assert.equal((await getMeta()).history.length, 2);
    assert.equal((await post('/api/policy-restore', { backup: '../x', reason: 'x' })).j.ok, false);
  });
  it('範本：試算列出婉拒信前後；儲存寫入範本檔（policy.json 不放內文）；還原改回', async () => {
    const m = await getMeta();
    const orig = readFileSync(tplFile, 'utf8');
    const pv = await post('/api/policy-preview', { values: { ...m.values, rejectBody: '{姓名} 您好：測試範本' } });
    assert.equal(pv.j.ok, true);
    assert.match(pv.j.reject.after.body, /王小明 您好：測試範本/);
    assert.equal(readFileSync(tplFile, 'utf8'), orig);
    const { j } = await post('/api/policy-save', { values: { ...m.values, rejectBody: '{姓名} 您好：測試範本' }, reason: '測試範本', baseVersion: m.version });
    assert.equal(j.ok, true, j.error);
    assert.equal(readFileSync(tplFile, 'utf8'), '{姓名} 您好：測試範本\n');
    assert.ok(!('rejectionBody' in JSON.parse(readFileSync(polFile, 'utf8')).templates));
    const h = (await getMeta()).history[0];
    assert.equal((await post('/api/policy-restore', { backup: h.backup, reason: '改回' })).j.ok, true);
    assert.equal(readFileSync(tplFile, 'utf8').replace(/\r\n/g, '\n').trimEnd(), orig.replace(/\r\n/g, '\n').trimEnd());
  });
});
