// 必要條件判定、加分排序、跨職缺推薦：用自製信件與手工履歷驗證，不依賴範例信件。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { judge, judgeAll, loadJudgeViews, monthsUnion, parseSchedule } from '../src/judge.ts';
import type { JudgeExp, JudgeView } from '../src/judge.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { getRulesPath, loadRules, validateRules } from '../src/rules.ts';
import { OFFICIAL_CONFIG_DIR } from '../src/lib/config-dir.ts';
import { listJudgements } from '../src/judgements.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'j.db');
const rules = loadRules();
after(() => rmSync(tmp, { recursive: true, force: true }));

// ---------- 手工履歷
const exp = (o: Partial<JudgeExp> & { start: string; months: number }): JudgeExp => ({
  company: '某公司', title: 'Java 工程師', duties: '', industry: '', employmentType: '正職', typeBasis: 'declared', precision: 'month', notes: [], ...o,
});
const view = (o: Partial<JudgeView> = {}): JudgeView => ({
  key: 'k', jobCode: 'J01', name: '甲', channels: ['自薦'], firstReceivedAt: '2026-10-01T10:00:00+08:00', appliedJobs: ['J01'], experiences: [], hasStructuredExp: true,
  skills: '', certs: '', languages: '', education: [], selfIntro: '', screening: '', links: [], freeText: '', jobTitleRaw: '', residence: '', desiredLocation: '',
  driverLicense: '', availableDate: '', desiredSalary: '', ...o,
});
const mustOf = (j: ReturnType<typeof judge>, id: string) => j.must.find((m) => m.id === id)!;

describe('規則檔', () => {
  it('測試用固定規則（test/fixtures/config/rules.json）通過驗證，七個職缺都有必要條件', () => {
    assert.ok(getRulesPath().includes('fixtures'), '測試應使用固定設定，不讀正式的 config/');
    assert.deepEqual(validateRules(rules), []);
    for (const k of ['J01', 'J02', 'J03', 'J04', 'J05', 'J06', 'J07']) assert.ok(rules.jobs[k].must.length > 0);
  });
  it('正式的 config/rules.json 也通過驗證（人資改過條件也要是合法格式）', () => {
    const official = loadRules(join(OFFICIAL_CONFIG_DIR, 'rules.json'));
    assert.deepEqual(validateRules(official), []);
  });
});

describe('相關正職年資（J01：2 年 Java）', () => {
  const sql = { skills: 'MySQL' };
  it('達標 → 符合，並附計入的經歷與命中詞', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2021-01', months: 36 })] }), 'J01', rules.jobs.J01);
    assert.equal(j.status, 'pass');
    assert.match(mustOf(j, 'java-years').evidence.join(''), /計入.*命中「Java」/);
  });
  it('不足 → 未達（保留理由，不淘汰）', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2024-01', months: 14 })] }), 'J01', rules.jobs.J01);
    assert.equal(j.status, 'fail');
    assert.match(mustOf(j, 'java-years').reason, /未達 2 年/);
  });
  it('JavaScript 不算 Java（完整單字比對）', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2020-01', months: 60, title: '前端工程師', duties: '用 JavaScript 開發網站' })] }), 'J01', rules.jobs.J01);
    assert.equal(mustOf(j, 'java-years').status, 'fail');
  });
  it('兼職、實習不計入正職年資', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2020-01', months: 48, employmentType: '兼職' })] }), 'J01', rules.jobs.J01);
    assert.equal(mustOf(j, 'java-years').status, 'fail');
    assert.match(mustOf(j, 'java-years').evidence.join(''), /兼職，不計入正職年資/);
  });
  it('工作性質未註明 → 年資照期間計入、標「正職待確認」，判待確認並寫明原因（不歸零、不當成符合）', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2020-01', months: 48, typeBasis: 'assumed' })] }), 'J01', rules.jobs.J01);
    assert.equal(j.status, 'pending');
    assert.match(mustOf(j, 'java-years').reason, /4 年.*已達 2 年.*工作性質未註明（正職待確認）/);
    assert.match(mustOf(j, 'java-years').evidence.join(''), /計入（正職待確認）.*原文：/);
    assert.equal(j.relatedMonths, 48);
    assert.equal(j.relatedConfirmedMonths, 0);
    assert.equal(j.allFulltimeMonths, 48);
    assert.equal(j.allTentativeCount, 1);
  });
  it('工作性質未註明但期間不足 → 未達（即使當成正職也不夠）', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2025-01', months: 6, typeBasis: 'assumed' })] }), 'J01', rules.jobs.J01);
    assert.equal(mustOf(j, 'java-years').status, 'fail');
    assert.match(mustOf(j, 'java-years').reason, /已含正職待確認的經歷/);
  });
  it('只寫年份、無法算月數 → 待確認', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2020', months: null as unknown as number, precision: 'year' })] }), 'J01', rules.jobs.J01);
    assert.equal(mustOf(j, 'java-years').status, 'pending');
  });
  it('標示全職但職稱是工讀（矛盾）→ 待確認', () => {
    const j = judge(view({ ...sql, experiences: [exp({ start: '2020-01', months: 48, notes: ['標示「全職」但職稱／公司含「工讀|打工」字樣，請人工確認'] })] }), 'J01', rules.jobs.J01);
    assert.equal(mustOf(j, 'java-years').status, 'pending');
  });
  it('重疊的期間不重複計算：兩段各 12 與 17 個月、重疊 12 個月，聯集 17 個月 → 未達', () => {
    const e = [exp({ start: '2021-01', months: 12 }), exp({ start: '2021-01', months: 17 })];
    assert.equal(monthsUnion(e), 17);
    assert.equal(judge(view({ ...sql, experiences: e }), 'J01', rules.jobs.J01).status, 'fail');
  });
  it('完全沒有條列經歷 → 待確認', () => {
    const j = judge(view({ ...sql, hasStructuredExp: false }), 'J01', rules.jobs.J01);
    assert.equal(mustOf(j, 'java-years').status, 'pending');
  });
});

describe('履歷沒寫＝待確認，寫了不符＝未達（D12）', () => {
  const ok = [exp({ start: '2021-01', months: 36 })];
  it('沒寫 SQL → 待確認；有寫 → 符合', () => {
    assert.equal(judge(view({ experiences: ok }), 'J01', rules.jobs.J01).status, 'pending');
    assert.equal(judge(view({ experiences: ok, skills: 'Oracle' }), 'J01', rules.jobs.J01).status, 'pass');
  });
  it('J06 駕照：沒寫待確認、寫「無」未達、有普通小型車符合', () => {
    const sales = [exp({ start: '2021-01', months: 36, company: '甲科技', title: '業務專員', duties: '開發企業客戶' })];
    assert.equal(mustOf(judge(view({ jobCode: 'J06', experiences: sales }), 'J06', rules.jobs.J06), 'license').status, 'pending');
    assert.equal(mustOf(judge(view({ jobCode: 'J06', experiences: sales, driverLicense: '無' }), 'J06', rules.jobs.J06), 'license').status, 'fail');
    const j = judge(view({ jobCode: 'J06', experiences: sales, driverLicense: '普通小型車駕照' }), 'J06', rules.jobs.J06);
    assert.equal(j.status, 'pass');
  });
  it('J06 個人保險業務不列計為 B2B 年資', () => {
    const ins = [exp({ start: '2018-01', months: 60, company: '某保險', title: '業務員', duties: '經營企業客戶與個人保險' })];
    const j = judge(view({ jobCode: 'J06', experiences: ins, driverLicense: '普通小型車駕照' }), 'J06', rules.jobs.J06);
    assert.equal(mustOf(j, 'b2b-years').status, 'fail');
    assert.match(mustOf(j, 'b2b-years').evidence.join(''), /含「個人保險」，依規則不列計/);
    assert.ok(j.allFulltimeMonths >= 60, '仍計入全部正職年資');
  });
});

describe('J04 出差依 A1 一律待確認；J05 排班改用 C 平台篩選題答案判定（暫定）', () => {
  it('J04 即使履歷寫可配合出差，仍待確認，只把原文當參考', () => {
    const cs = [exp({ start: '2020-01', months: 48, company: '客服公司', title: '客服專員', duties: '客服中心接聽，可配合出差' })];
    const j = judge(view({ jobCode: 'J04', experiences: cs }), 'J04', rules.jobs.J04);
    assert.equal(mustOf(j, 'travel').status, 'pending');
    assert.match(mustOf(j, 'travel').evidence.join(''), /仍需電話確認/);
    assert.equal(j.status, 'pending');
  });
  it('J05：可排班每週 ≥ 24 小時且每次 ≥ 4 小時 → 符合，並引用篩選題回答', () => {
    const j = judge(view({ jobCode: 'J05', screening: '週三、五、六 10:00-19:00' }), 'J05', rules.jobs.J05);
    assert.equal(j.status, 'pass');
    assert.match(mustOf(j, 'schedule').reason, /每週最多 27 小時/);
    assert.match(mustOf(j, 'schedule').evidence.join(''), /篩選題「固定可排班的星期與時段區間？」回答：週三、五、六 10:00-19:00/);
  });
  it('J05：寫了但不足 → 未達（保留理由）；沒寫或看不懂 → 待確認', () => {
    const night = judge(view({ jobCode: 'J05', screening: '平日晚上 18:00-22:00' }), 'J05', rules.jobs.J05);
    assert.equal(night.status, 'fail');
    assert.match(mustOf(night, 'schedule').reason, /每週最多 20 小時，未達 24 小時/);
    assert.equal(judge(view({ jobCode: 'J05', screening: '' }), 'J05', rules.jobs.J05).status, 'pending');
    assert.equal(judge(view({ jobCode: 'J05', screening: '看狀況再說' }), 'J05', rules.jobs.J05).status, 'pending');
  });
  it('排班解析：平日晚上 4 小時 × 5 天 = 20 小時；平日／週末詞不會把「日」誤當週日', () => {
    assert.equal(parseSchedule('平日晚上 18:00-22:00')?.weekly, 20);
    assert.deepEqual(parseSchedule('週一到週五 09:00-13:00')?.days, [0, 1, 2, 3, 4]);
    assert.equal(parseSchedule('週末 10:00-18:00')?.weekly, 16);
    assert.equal(parseSchedule('看狀況'), null);
  });
  it('平日白天可排班是加分條件', () => {
    const day = judge(view({ jobCode: 'J05', screening: '週一到週五 09:00-13:00' }), 'J05', rules.jobs.J05);
    const night = judge(view({ jobCode: 'J05', screening: '平日晚上 18:00-22:00' }), 'J05', rules.jobs.J05);
    assert.ok(day.bonus.some((b) => b.id === 'weekday-day'));
    assert.ok(!night.bonus.some((b) => b.id === 'weekday-day'));
  });
});

describe('加分與排序（B4–B6）', () => {
  const base = [exp({ start: '2018-01', months: 60 })];
  const rows = [
    { v: view({ key: 'a', name: '無加分先到', experiences: base, skills: 'SQL', firstReceivedAt: '2026-09-28T09:00:00+08:00' }), job: 'J01' },
    { v: view({ key: 'b', name: '兩分後到', experiences: base, skills: 'SQL、Docker、Spring Boot', firstReceivedAt: '2026-10-03T09:00:00+08:00' }), job: 'J01' },
    { v: view({ key: 'c', name: '兩分先到', experiences: base, skills: 'SQL、Azure、金融', firstReceivedAt: '2026-10-01T09:00:00+08:00' }), job: 'J01' },
    { v: view({ key: 'd', name: '未達', experiences: [exp({ start: '2025-01', months: 6 })], skills: 'SQL、Docker、Spring Boot、Azure、金融', firstReceivedAt: '2026-09-28T08:00:00+08:00' }), job: 'J01' },
  ];
  const out = judgeAll(rows.map((r) => r.v), rules);
  const list = out.applied.filter((a) => a.jobCode === 'J01');
  it('符合者依分數高→低，同分依投遞時間先到先排；名次只給符合者', () => {
    const names = list.map((a) => rows.find((r) => r.v.key === a.candidateKey)!.v.name);
    assert.deepEqual(names, ['兩分先到', '兩分後到', '無加分先到', '未達']);
    assert.deepEqual(list.map((a) => a.rank), [1, 2, 3, null]);
  });
  it('未達的人即使加分最高，也排在符合者之後，仍保留紀錄與理由', () => {
    const d = list[3];
    assert.equal(d.status, 'fail');
    assert.equal(d.bonus.length, 4); // 加分條件全中，但仍排在符合者之後
    assert.match(d.rankReason, /未達/);
  });
  it('排序理由寫出分數、相關與全部正職年資', () => {
    assert.match(list[0].rankReason, /加分 2\/4 分.*相關正職年資 5 年.*全部正職年資 5 年/);
  });
});

describe('同義詞表（config/synonyms.json，暫定）', () => {
  const sa = [exp({ start: '2020-01', months: 48, title: '系統分析師', duties: '需求訪談、撰寫規格書' })];
  it('規則只寫「流程圖」時，履歷寫 BPMN 也算命中；理由註明依同義詞表比對', () => {
    const r = { must: [{ id: 'flow', label: '流程圖', type: 'keyword' as const, groups: [['流程圖']] }], bonus: [] };
    const j = judge(view({ jobCode: 'J03', skills: 'BPMN' }), 'J03', r);
    assert.equal(j.status, 'pass');
    assert.match(j.must[0].reason, /BPMN（履歷寫「BPMN」，依同義詞表「流程圖」視同「流程圖」）/);
  });
  it('規則只寫 SRS 時，履歷寫「規格書」也算命中（同義詞組）', () => {
    const r = { must: [{ id: 'srs', label: 'SRS', type: 'keyword' as const, groups: [['SRS']] }], bonus: [] };
    const j = judge(view({ jobCode: 'J03', skills: '規格書撰寫' }), 'J03', r);
    assert.equal(j.status, 'pass');
    assert.match(j.must[0].reason, /規格書.*視同「SRS」/);
  });
  it('只寫「規格書」、沒有任何流程圖字眼 → 仍是待確認（同義詞不會把規格書當成流程圖）', () => {
    const j = judge(view({ jobCode: 'J03', experiences: sa }), 'J03', rules.jobs.J03);
    assert.equal(mustOf(j, 'srs-flow').status, 'pending');
    assert.match(mustOf(j, 'srs-flow').reason, /流程圖 或 BPMN.*（含同義詞）/);
  });
});

describe('年資：判定與履歷資料表共用 tenure()', () => {
  it('在職至今計到基準日 2026-10；未註明工作性質照期間計入並標正職待確認；兼職不計', async () => {
    const { monthsBetween, tenure, tenureText } = await import('../src/lib/exp.ts');
    assert.equal(monthsBetween('2020-09', null), 74); // 2020-09 ～ 2026-10（含頭尾）
    const xs = [exp({ start: '2020-09', months: 74, typeBasis: 'assumed' }), exp({ start: '2019-01', months: 12, employmentType: '兼職' })];
    const t = tenure(xs);
    assert.deepEqual([t.months, t.confirmedMonths, t.tentativeCount], [74, 0, 1]);
    assert.match(tenureText(t), /^6年2個月（含 1 段工作性質未註明，正職待確認）$/);
    assert.equal(judge(view({ experiences: xs }), 'J01', rules.jobs.J01).allFulltimeMonths, t.months);
  });
});

describe('跨職缺推薦', () => {
  it('投 J01、但系統分析經歷符合 J03 年資、只缺流程圖 → J03「可能適合」，理由附經歷原文', () => {
    const v = view({
      key: 'w', name: '吳', jobCode: 'J01', appliedJobs: ['J01'], skills: '需求訪談、規格書、UAT、SQL、Java',
      experiences: [exp({ start: '2021-02', months: 69, company: '祥億系統', title: '系統分析師', duties: '負責客服派工系統需求訪談與規格書撰寫、帶領 UAT' })],
    });
    const out = judgeAll([v], rules);
    const r = out.recommended.find((x) => x.jobCode === 'J03')!;
    assert.equal(r.tier, 'possible');
    const sa = r.j.must.find((m) => m.id === 'sa-years')!;
    assert.equal(sa.status, 'pass');
    assert.match(sa.evidence.join(''), /計入：2021-02 祥億系統 系統分析師.*原文：.*<mark>系統分析<\/mark>師/);
    assert.ok(!r.j.must.some((m) => m.status === 'fail'));
  });
  it('只因「需電話確認」而待確認、沒有任何一條已符合 → 不列入可能適合', () => {
    const out = judgeAll([view({ key: 'z', jobCode: 'J01', appliedJobs: ['J01'] })], rules);
    assert.ok(!out.recommended.some((x) => x.jobCode === 'J05'), 'J05 沒有篩選題答案、沒有任何條件符合，不應列入');
  });
  it('必要條件全過、且沒投過的職缺才推薦；不計入該職缺人數', () => {
    const v = view({
      key: 'x', jobCode: 'J02', appliedJobs: ['J02'], skills: 'MySQL、HTML、CSS、JavaScript',
      experiences: [exp({ start: '2019-01', months: 40, title: 'Java 後端工程師' }), exp({ start: '2023-01', months: 6, title: '前端工程師', duties: 'Vue' })],
    });
    const out = judgeAll([v], rules);
    assert.ok(out.recommended.some((r) => r.jobCode === 'J01' && r.tier === 'recommend'), '應「建議推薦」J01');
    assert.ok(!out.recommended.some((r) => r.jobCode === 'J02'), '已投的職缺不重複推薦');
    assert.equal(out.applied.filter((a) => a.jobCode === 'J01').length, 0, '不算進 J01 的候選人');
  });
  it('同一人投兩個職缺、兩份都可推薦到同一職缺 → 只列一筆（以人為單位），也不算進該職缺的應徵人數', () => {
    const base = {
      personKey: 'P', skills: 'MySQL、HTML、CSS、JavaScript',
      experiences: [exp({ start: '2019-01', months: 40, title: 'Java 後端工程師' }), exp({ start: '2023-01', months: 6, title: '前端工程師', duties: 'Vue' })],
    };
    // 第二份的 appliedJobs 故意只寫自己的職缺：「已投過的職缺不推薦」也要以人為單位
    const a = view({ ...base, key: 'p1', jobCode: 'J02', appliedJobs: ['J02', 'J07'], firstReceivedAt: '2026-10-02T10:00:00+08:00' });
    const b = view({ ...base, key: 'p2', jobCode: 'J07', appliedJobs: ['J07'], firstReceivedAt: '2026-10-01T10:00:00+08:00' });
    const out = judgeAll([a, b], rules);
    const j01 = out.recommended.filter((r) => r.jobCode === 'J01');
    assert.equal(j01.length, 1, 'J01 只推薦一次');
    assert.equal(j01[0].candidateKey, 'p2', '同等級、同加分時取較早投遞的那份');
    assert.ok(!out.recommended.some((r) => r.jobCode === 'J02' || r.jobCode === 'J07'), '本人投過的職缺（任一份）都不推薦');
    assert.equal(out.applied.filter((x) => x.jobCode === 'J01').length, 0);
    // 沒有 personKey（不同人）則各自推薦
    const out2 = judgeAll([{ ...a, personKey: undefined, appliedJobs: ['J02'] }, { ...b, personKey: undefined, key: 'q2', appliedJobs: ['J07'] }], rules);
    assert.equal(out2.recommended.filter((r) => r.jobCode === 'J01').length, 2);
  });
});

// ---------- 從信件匯入到資料庫、API
const mail = (subject: string, addr: string, phone: string, body: string, date = 'Sat, 03 Oct 2026 14:48:00 +0800'): string =>
  `From: ${addr} <${addr}>\r\nTo: hr@example.com\r\nSubject: ${subject}\r\nDate: ${date}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某大學 資訊系 學士\n工作經歷：\n${body}\n專長：SQL、Docker\n手機：${phone}\nEmail：${addr}\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;
const put = (name: string, content: string): void => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), content);
};

describe('匯入後自動判定，網頁 API 可查', () => {
  let base = '';
  let server: ReturnType<typeof createReviewServer>;
  before(async () => {
    put('a.eml', mail('應徵Java 後端工程師－甲', 'a@example.com', '0911000001', '・2020/01～2023/12　某公司　Java 工程師（全職）\n   1. 開發 API'));
    put('b.eml', mail('應徵Java 後端工程師－乙', 'b@example.com', '0911000002', '・2024/01～2024/12　某公司　Java 工程師（全職）\n   1. 開發 API'));
    put('c.eml', mail('應徵前端工程師－丙', 'c@example.com', '0911000003', '・2019/01～2022/12　某公司　Java 工程師（全職）\n   1. 開發後端\n\n・2023/01～2023/12　某公司　前端工程師（全職）\n   1. Vue'));
    importInbox(dbPath);
    server = createReviewServer(dbPath);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => { await new Promise((r) => server.close(r)); });

  it('判定寫進資料庫：甲符合、乙未達（只有 12 個月）', () => {
    const db = openDb(dbPath);
    const st = (n: string) => (db.prepare("SELECT e.status s FROM evaluations e JOIN candidates c USING(candidate_key) WHERE e.kind='applied' AND c.name=?").get(n) as { s: string }).s;
    assert.equal(st('甲'), 'pass');
    assert.equal(st('乙'), 'fail');
    db.close();
  });
  it('丙投前端，但 Java 經驗夠 → 被推薦到 J01，且不在 J01 的候選人名單', () => {
    const db = openDb(dbPath);
    const j = listJudgements(db);
    db.close();
    assert.ok(j.recommended.some((r) => r.name === '丙' && r.targetJob === 'J01'));
    assert.ok(!j.jobs.find((x) => x.code === 'J01')!.rows.some((r) => r.name === '丙'));
  });
  it('API：/api/judgements 與分頁程式可取得；不允許讀其他檔案', async () => {
    const j = (await (await fetch(`${base}/api/judgements`)).json()) as { jobs: unknown[]; recommended: unknown[] };
    assert.equal(j.jobs.length, 7);
    assert.equal((await fetch(`${base}/web/judge.js`)).status, 200);
    assert.equal((await fetch(`${base}/web/..%2Fserver.ts`)).status, 404);
    assert.equal((await fetch(`${base}/web/secret.js`)).status, 404);
  });
  it('重跑匯入不會洗掉人工覆核，且判定會重算', async () => {
    const db = openDb(dbPath);
    const key = (db.prepare("SELECT candidate_key k FROM candidates WHERE name='甲'").get() as { k: string }).k;
    db.prepare("INSERT INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES (?, '進面試', '手打理由', '', '2026-10-05T09:00:00+08:00')").run(key);
    db.close();
    importInbox(dbPath);
    const db2 = openDb(dbPath);
    const j = listJudgements(db2);
    db2.close();
    const row = j.jobs.find((x) => x.code === 'J01')!.rows.find((r) => r.name === '甲')!;
    assert.deepEqual([row.decision, row.reason, row.status], ['進面試', '手打理由', 'pass']);
  });
  it('檢視資料庫用的 loadJudgeViews 不含自傳與敏感欄位', () => {
    const db = openDb(dbPath);
    const v = loadJudgeViews(db)[0] as unknown as Record<string, unknown>;
    db.close();
    assert.ok(!('autobiography' in v) && !('gender' in v));
  });
});
