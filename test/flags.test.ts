// 旗標：住得遠、可到職日超過一個月、期望薪資超過範圍。只標示，不影響判定與排序。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { availabilityFlag, computeFlags } from '../src/flags.ts';
import { judge } from '../src/judge.ts';
import type { JudgeView } from '../src/judge.ts';
import { JOBS } from '../src/lib/jobs.ts';
import { listJudgements } from '../src/judgements.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { loadRules } from '../src/rules.ts';

const ASOF = '2026-10-05';
const job = (code: string) => JOBS.find((j) => j.code === code)!;
const view = (o: Partial<JudgeView> = {}): JudgeView => ({
  key: 'k', jobCode: 'J01', name: '甲', channels: ['自薦'], firstReceivedAt: '2026-10-01T10:00:00+08:00', appliedJobs: ['J01'], experiences: [], hasStructuredExp: true,
  skills: '', certs: '', languages: '', education: [], selfIntro: '', screening: '', links: [], freeText: '', jobTitleRaw: '', residence: '臺北市', desiredLocation: '',
  driverLicense: '', availableDate: '隨時', desiredSalary: '面議', ...o,
});
const kinds = (v: JudgeView, j: string) => computeFlags(v, job(j), ASOF).map((f) => f.kind);

describe('通勤旗標', () => {
  it('台中、高雄投內湖正職 → 標示；沒寫可以北上就提醒要問通勤', () => {
    const f = computeFlags(view({ residence: '臺中市' }), job('J01'), ASOF);
    assert.equal(f.length, 1);
    assert.match(f[0].text, /臺中市.*較遠.*需詢問通勤/);
  });
  it('有寫可以北上 → 同樣標示，但註明履歷寫可北上', () => {
    const f = computeFlags(view({ residence: '高雄市', selfIntro: '我可以北上工作' }), job('J01'), ASOF);
    assert.match(f[0].text, /履歷寫可北上／可搬遷/);
  });
  it('新北、桃園、基隆對正職不標；「台」「臺」寫法都認得', () => {
    for (const r of ['新北市三重區', '桃園市', '基隆市', '台北市']) assert.deepEqual(kinds(view({ residence: r }), 'J01'), []);
  });
  it('兼職範圍更小：桃園、基隆投兼職客服要標，並提醒特別注意', () => {
    const f = computeFlags(view({ residence: '桃園市' }), job('J05'), ASOF);
    assert.match(f[0].text, /兼職職缺請特別注意/);
    assert.deepEqual(kinds(view({ residence: '新北市' }), 'J05'), []);
  });
  it('居住地沒寫 → 提醒要問', () => assert.match(computeFlags(view({ residence: '' }), job('J01'), ASOF)[0].text, /居住地未提供/));
});

describe('可到職日旗標（超過一個月才標，基準日 2026-10-05）', () => {
  const asOf = new Date('2026-10-05T00:00:00Z');
  it('一個月內、兩週內、隨時、錄取後隨時 → 不標', () => {
    for (const t of ['一個月內', '兩週內', '隨時', '錄取後隨時']) assert.equal(availabilityFlag(t, asOf), null, t);
  });
  it('兩個月內、半年、三個月 → 標示超過一個月', () => {
    for (const t of ['兩個月內', '半年內', '三個月後']) assert.match(availabilityFlag(t, asOf)?.text ?? '', /超過一個月/, t);
  });
  it('具體日期：11/05 當天不標，11/06 起標', () => {
    assert.equal(availabilityFlag('2026/11/05', asOf), null);
    assert.match(availabilityFlag('2026/11/06', asOf)?.text ?? '', /超過一個月/);
  });
  it('沒寫 → 提示未提供；看不懂的寫法 → 要求確認，不亂猜', () => {
    assert.equal(availabilityFlag('', asOf)?.level, 'info');
    assert.match(availabilityFlag('再說', asOf)?.text ?? '', /無法判斷/);
  });
});

describe('期望薪資旗標', () => {
  it('超過職缺範圍 → 標示（J01 上限 80,000）；等於上限不標', () => {
    assert.match(computeFlags(view({ desiredSalary: '月薪 90,000 元' }), job('J01'), ASOF).find((f) => f.kind === 'salary')?.text ?? '', /超過職缺範圍/);
    assert.deepEqual(kinds(view({ desiredSalary: '月薪 80,000 元' }), 'J01'), []);
  });
  it('中文金額「萬」與阿拉伯數字結果相同：月薪 9 萬元＝月薪 90,000 元，都超過上限而提醒', () => {
    const t = (s: string) => computeFlags(view({ desiredSalary: s }), job('J01'), ASOF).filter((f) => f.kind === 'salary').map((f) => f.level);
    assert.deepEqual(t('月薪 9 萬元'), ['warn']);
    assert.deepEqual(t('月薪 9 萬元'), t('月薪 90,000 元'));
    for (const s of ['月薪9萬', '月薪 ９萬', '月薪 8萬5千', '月薪 90k']) assert.deepEqual(t(s), ['warn'], s);
    for (const s of ['月薪 8 萬', '月薪 7.5萬', '月薪 5-6萬']) assert.deepEqual(t(s), [], s + ' 不超過上限');
  });
  it('面議、沒填不標；時薪與月薪不互相換算，只提醒計薪方式不同', () => {
    assert.deepEqual(kinds(view({ desiredSalary: '面議' }), 'J01'), []);
    assert.deepEqual(kinds(view({ desiredSalary: '' }), 'J01'), []);
    const f = computeFlags(view({ desiredSalary: '時薪 200 元' }), job('J01'), ASOF).find((x) => x.kind === 'salary');
    assert.equal(f?.level, 'info');
  });
  it('兼職：時薪 250 超過 220 → 標示', () => {
    assert.match(computeFlags(view({ residence: '新北市', desiredSalary: '時薪 250 元' }), job('J05'), ASOF)[0].text, /超過職缺範圍/);
  });
});

describe('旗標不影響判定', () => {
  const rules = loadRules();
  it('同一份履歷，不論有沒有旗標，判定與加分完全一樣', () => {
    const exps = [{ company: '甲', title: 'Java 工程師', duties: '', industry: '', start: '2020-01', months: 48, employmentType: '正職', typeBasis: 'declared', precision: 'month', notes: [] }];
    const clean = judge(view({ skills: 'SQL', experiences: exps }), 'J01', rules.jobs.J01);
    const flagged = judge(view({ skills: 'SQL', experiences: exps, residence: '高雄市', availableDate: '三個月後', desiredSalary: '月薪 150,000 元' }), 'J01', rules.jobs.J01);
    assert.deepEqual([flagged.status, flagged.bonus.length], [clean.status, clean.bonus.length]);
    assert.equal(computeFlags(view({ residence: '高雄市', availableDate: '三個月後', desiredSalary: '月薪 150,000 元' }), job('J01'), ASOF).length, 3);
  });
});

describe('匯入後旗標出現在判定結果', () => {
  mkdirSync(join(ROOT, 'data'), { recursive: true });
  const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
  const dbPath = join(tmp, 'f.db');
  after(() => rmSync(tmp, { recursive: true, force: true }));
  it('高雄的 Java 工程師 → 通勤旗標；判定仍是符合', () => {
    const d = join(inboxDirOf(dbPath), '20261001000000');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'a.eml'), 'From: a@example.com <a@example.com>\r\nTo: hr@example.com\r\nSubject: 應徵Java 後端工程師－甲\r\nDate: Sat, 03 Oct 2026 14:48:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某大學 資訊系 學士\n工作經歷：\n・2020/01～2023/12　某公司　Java 工程師（全職）\n   1. 開發 API\n專長：SQL\n手機：0911000001\nEmail：a@example.com\n居住地：高雄市，隨時可上班。\n期望待遇：月薪 99,000 元\r\n');
    importInbox(dbPath);
    const db = openDb(dbPath);
    const row = listJudgements(db).jobs.find((j) => j.code === 'J01')!.rows[0];
    db.close();
    assert.equal(row.status, 'pass');
    assert.deepEqual(row.flags.map((f) => f.kind).sort(), ['commute', 'salary']);
  });
});
