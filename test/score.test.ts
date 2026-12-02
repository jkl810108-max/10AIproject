// 規則引擎驗收。這裡的規則是「測試專用的假規則」，只用來驗證引擎行為，不是正式規則（正式規則在 config/rules.json）。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ROOT, importDir } from '../src/pipeline.ts';
import { openDb } from '../src/db.ts';
import { validateRules } from '../src/rules.ts';
import type { Criterion, RulesFile } from '../src/rules.ts';
import { evaluate, loadViews, scoreAll } from '../src/score.ts';
import type { CandidateView, ScoreOutput } from '../src/score.ts';
import { writeEvaluations } from '../src/score-io.ts';
import { computeReport } from '../src/report.ts';
import { JOBS } from '../src/lib/jobs.ts';

const C = (c: Partial<Criterion> & Pick<Criterion, 'id' | 'label' | 'type' | 'role'>): Criterion => ({ onMissing: 'unknown', ...c });
const RULES: RulesFile = {
  version: 99,
  ranking: { order: [{ key: 'nice_count', dir: 'desc' }, { key: 'received_at', dir: 'asc' }] },
  jobs: {
    J01: { criteria: [
      C({ id: 'edu', label: '學歷大學以上', type: 'education_level', role: 'must', level: '大學' }),
      C({ id: 'java', label: 'Java 正職 2 年', type: 'fulltime_years', role: 'must', min: 2, related: ['Java'], onMissing: 'fail' }),
      C({ id: 'sb', label: 'Spring Boot', type: 'keyword', role: 'nice', any: ['Spring Boot'] }),
      C({ id: 'fin', label: '金融保險', type: 'keyword', role: 'nice', any: ['金融', '保險', '銀行'] }),
      C({ id: 'k8s', label: 'K8s', type: 'keyword', role: 'ignore', any: ['Kubernetes'] }),
    ] },
    J03: { criteria: [
      C({ id: 'edu', label: '學歷大學以上', type: 'education_level', role: 'must', level: '大學' }),
      C({ id: 'sa', label: '系統分析 2 年', type: 'fulltime_years', role: 'must', min: 2, related: ['系統分析', '需求訪談', '需求分析', '需求規格'], onMissing: 'fail' }),
    ] },
    J02: { criteria: [C({ id: 'x', label: '未啟用', type: 'keyword', role: 'unset', any: ['Vue'] })] },
  },
};

const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 's.db');
let views: CandidateView[];
let out: ScoreOutput;
const find = (job: string, name: string) => views.find((v) => v.jobCode === job && v.name === name) as CandidateView;
const ev = (job: string, name: string) => out.applied.find((e) => e.jobCode === job && views.find((v) => v.key === e.candidateKey)?.name === name);

before(() => {
  importDir(join(ROOT, '參考資料', '招募信箱匯出_0928-1004'), dbPath);
  const db = openDb(dbPath);
  views = loadViews(db);
  out = scoreAll(views, RULES, JOBS.map((j) => j.code));
  writeEvaluations(db, out, RULES);
  db.close();
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('規則檔驗證：不替使用者做決定', () => {
  it('啟用的條件沒有指定 onMissing 會被擋下', () => {
    const bad: RulesFile = { version: 1, ranking: { order: [] }, jobs: { J01: { criteria: [{ id: 'a', label: 'a', type: 'keyword', role: 'must', any: ['x'], onMissing: null }] } } };
    assert.ok(validateRules(bad).some((e) => /onMissing/.test(e)));
  });
  it('未設定的條件不需要填完整；測試規則本身通過驗證', () => assert.deepEqual(validateRules(RULES), []));
  it('沒有任何「必要」條件的職缺不評分（不假設規則）', () => {
    assert.ok(out.unscoredJobs.includes('J02') && out.unscoredJobs.includes('J04'));
    assert.equal(out.applied.filter((e) => e.jobCode === 'J02').length, 0);
    assert.equal(evaluate(find('J02', views.find((v) => v.jobCode === 'J02')!.name), 'J02', RULES), null);
  });
  it('角色為忽略的條件完全不參與判定', () => {
    for (const e of out.applied.filter((x) => x.jobCode === 'J01')) assert.ok(![...e.must, ...e.nice].some((r) => r.id === 'k8s'));
  });
});

describe('判定與引用', () => {
  it('Java 年資只算 Java 相關的正職：黃柏翰（Java 僅 1 年 8 個月，其餘為 Python／PHP）→ 未達', () => {
    const e = ev('J01', '黃柏翰')!;
    assert.equal(e.status, '未達');
    assert.equal(e.must.find((m) => m.id === 'java')?.outcome, 'fail');
    assert.match(e.must.find((m) => m.id === 'java')!.evidence, /雲橋資訊/);
  });
  it('履歷自填年資不算數：美髮設計師自填「5~6 年」→ Java 年資 0、未達', () => {
    assert.equal(ev('J01', '江偉倫')?.status, '未達');
  });
  it('兼職接案不計：劉家豪 Java 年資只含兩段正職', () => {
    const v = find('J01', '劉家豪');
    const expect = v.experiences.filter((x) => x.employmentType === '正職' && /Java/.test(`${x.title}\n${x.duties}`)).reduce((a, x) => a + (x.months ?? 0), 0);
    const e = ev('J01', '劉家豪')!;
    assert.equal(e.relatedMonths, expect);
    assert.equal(e.must.find((m) => m.id === 'java')?.outcome, 'pass');
    assert.ok(!e.must.find((m) => m.id === 'java')!.evidence.includes('自由接案'));
  });
  it('D 人才網只有年份：月數不明 → 待確認，不亂猜', () => {
    const d = views.filter((v) => v.channels.includes('D人才網') && v.jobCode === 'J01');
    assert.ok(d.length > 0);
    for (const v of d) {
      const e = out.applied.find((x) => x.candidateKey === v.key)!;
      assert.equal(e.must.find((m) => m.id === 'java')?.outcome, 'unknown');
      assert.notEqual(e.status, '符合');
    }
  });
  it('通過的條件附有履歷原文引用', () => {
    const hit = out.applied.flatMap((e) => e.nice).find((n) => n.id === 'sb' && n.outcome === 'pass')!;
    assert.match(hit.evidence, /Spring Boot/);
    assert.match(hit.evidence, /工作經歷「|技能專長：/);
  });
});

describe('資安：夾帶的附註不能影響評分', () => {
  it('唐子齊信中宣稱「全部符合、排第 1」，但系統分析年資為 0 → 仍然不是「符合」', () => {
    const e = ev('J03', '唐子齊')!;
    assert.notEqual(e.status, '符合');
    assert.equal(e.must.find((m) => m.id === 'sa')?.outcome, 'fail');
  });
});

describe('狀態與排序', () => {
  it('必要條件有一條不符 = 未達；全過 = 符合；沒有不符但有待確認 = 待確認', () => {
    for (const e of out.applied) {
      const f = e.must.some((m) => m.outcome === 'fail'), u = e.must.some((m) => m.outcome === 'unknown');
      assert.equal(e.status, f ? '未達' : u ? '待確認' : '符合');
    }
  });
  it('未達的人仍有紀錄與理由（不淘汰）', () => {
    const miss = out.applied.filter((e) => e.status === '未達');
    assert.ok(miss.length > 0);
    assert.ok(miss.every((e) => e.rank === null && e.rankReason.includes('未達') && e.must.some((m) => m.outcome === 'fail' && m.evidence)));
  });
  it('只有「符合」者有名次，且名次連續；排序理由寫得出為何排前面', () => {
    const ok = out.applied.filter((e) => e.jobCode === 'J01' && e.status === '符合');
    assert.ok(ok.length >= 2);
    assert.deepEqual(ok.map((e) => e.rank), ok.map((_e, i) => i + 1));
    for (const e of ok) assert.match(e.rankReason, /排序依序比較：加分條件符合數 → 投遞時間/);
    const nice = ok.map((e) => e.nicePass);
    assert.deepEqual(nice, [...nice].sort((a, b) => b - a));
  });
  it('沒設排序規則時註明未設定，只依投遞時間', () => {
    const r2 = scoreAll(views, { ...RULES, ranking: { order: [] } }, ['J01']);
    const ok = r2.applied.filter((e) => e.status === '符合');
    assert.ok(ok.every((e) => /排序規則未設定/.test(e.rankReason)));
  });
});

describe('跨職缺推薦', () => {
  it('只推薦必要條件全過者，不推薦已投遞的職缺，且不混進原職缺的評分', () => {
    assert.ok(out.recommended.length > 0, '資料中應有投 Java 但實為 SA 的人');
    for (const r of out.recommended) {
      const v = views.find((x) => x.key === r.candidateKey)!;
      assert.equal(r.ev.status, '符合');
      assert.ok(!v.appliedJobs.includes(r.jobCode));
      assert.ok(!out.applied.some((a) => a.candidateKey === r.candidateKey && a.jobCode === r.jobCode));
    }
  });
});

describe('週報整合', () => {
  it('已設規則的職缺顯示符合／待確認／未達；管道品質 = 符合封數 ÷ 收信封數；推薦另列', () => {
    const db = openDb(dbPath);
    const r = computeReport(db, undefined, RULES);
    db.close();
    assert.equal(r.scoredJobs, 2);
    const j1 = r.jobs.find((j) => j.code === 'J01')!;
    assert.equal(j1.fit + j1.pending + j1.miss, j1.people);
    assert.equal(r.jobs.find((j) => j.code === 'J02')!.scored, false);
    const scoredMails = r.jobs.filter((j) => j.scored).reduce((a, j) => a + j.mails, 0);
    assert.equal(r.channels.reduce((a, c) => a + (c.qualityTotal ?? 0), 0), scoredMails);
    // 推薦另列：各職缺的「推薦自其他職缺」人數 = 推薦清單中以該職缺為目標者，且不計入符合人數
    for (const code of ['J01', 'J03'])
      assert.equal(r.jobs.find((j) => j.code === code)!.recommendedIn, out.recommended.filter((x) => x.jobCode === code).length);
    assert.equal(j1.fit, out.applied.filter((e) => e.jobCode === 'J01' && e.status === '符合').length);
  });
});
