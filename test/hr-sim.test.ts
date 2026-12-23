// 2026-12-04 人資模擬測試報告（HR-01～HR-14）與補充測試 1–6 的回歸測試。自製虛構信件，不依賴範例信件。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { recordDecision, saveCorrection } from '../src/dupes.ts';
import { setJobsPath } from '../src/lib/jobs.ts';
import { listJudgements } from '../src/judgements.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { buildReport } from '../src/report.ts';
import { listCandidates, saveReview } from '../src/review.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmps: string[] = [];
after(() => { setJobsPath(null); for (const t of tmps) rmSync(t, { recursive: true, force: true }); });

/** 一個獨立的暫存資料庫＋收件匣。 */
function sandbox() {
  const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
  tmps.push(tmp);
  const dbPath = join(tmp, 'h.db');
  const dir = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(dir, { recursive: true });
  const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
  return {
    tmp, dbPath, withDb, dir,
    put: (file: string, subject: string, body: string, date = 'Fri, 02 Oct 2026 10:00:00 +0800', from = 'x@example.com') =>
      writeFileSync(join(dir, file), `From: ${from} <${from}>\r\nTo: hr@example.com\r\nSubject: ${subject}\r\nDate: ${date}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${body}\r\n`),
    imp: () => importInbox(dbPath),
    sha: (file: string) => withDb((db) => (db.prepare('SELECT sha256 s FROM emails WHERE file LIKE ?').get(`%/${file}`) as { s: string }).s),
  };
}
const resume = (o: { phone?: string; email: string; extra?: string; skills?: string; title?: string }) =>
  `您好。\n學歷：某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2020/01～2023/12　某公司　${o.title ?? 'Java 工程師'}（全職）\n   1. 開發 API\n專長：${o.skills ?? 'SQL'}\n${o.phone ? `手機：${o.phone}\n` : ''}Email：${o.email}\n居住地：臺北市，隨時可上班。\n期望待遇：面議${o.extra ? `\n${o.extra}` : ''}`;

describe('補充 1：共用手機、已人工拆分的兩人，覆核紀錄互不外流（改派職缺前後）', () => {
  const s = sandbox();
  // 甲的主旨含「跨部門」：之後改設定讓「跨部門」對應到兼職客服（J05），模擬職缺對應改變；信件本身不變
  // 共用電話的兩人，信件指紋較小者的鍵沒有後綴。要重現外流，被改派的甲必須是「沒有後綴」的那位：調整甲信件的一行備註直到甲的指紋較小
  s.put('b.eml', '應徵Java 後端工程師－乙', resume({ phone: '0911222333', email: 'b@example.com' }), 'Fri, 02 Oct 2026 09:00:00 +0800', 'b@example.com');
  const shaFile = (f: string) => createHash('sha256').update(readFileSync(join(s.dir, f))).digest('hex');
  for (let i = 0; ; i++) {
    s.put('a.eml', '應徵Java 後端工程師（跨部門）－甲', resume({ phone: '0911222333', email: 'a@example.com', extra: `備註：${i}` }), 'Thu, 01 Oct 2026 09:00:00 +0800', 'a@example.com');
    if (shaFile('a.eml') < shaFile('b.eml')) break;
  }
  const who = () => s.withDb((db) => Object.fromEntries(listCandidates(db).map((c) => [c.name, c])));
  it('拆分後兩人各自覆核；甲改派職缺後，乙的決定、理由、已回覆不變，也看不到甲的理由', () => {
    s.imp();
    s.withDb((db) => assert.equal(recordDecision(db, { action: 'different', shaA: s.sha('a.eml'), shaB: s.sha('b.eml'), note: '不同人' }).ok, true));
    s.imp();
    const c0 = who();
    assert.ok(c0['甲'] && c0['乙'] && c0['甲'].key !== c0['乙'].key, '拆成兩位');
    assert.ok(!c0['甲'].key.includes('#') && c0['乙'].key.includes('#'), '甲沒有後綴、乙有');
    s.withDb((db) => {
      assert.equal(saveReview(db, { key: c0['甲'].key, decision: '面試', reason: '甲的理由：Java 完整' }).ok, true);
      assert.equal(saveReview(db, { key: c0['乙'].key, decision: '不適合', reason: '乙的理由：年資不足', replied: true }).ok, true);
    });
    // 改設定：「跨部門」→ 兼職客服；甲改派到 J05，乙單獨留在 J01（候選人鍵少了後綴，正好是甲原本的鍵）
    const jobs = JSON.parse(readFileSync(join(ROOT, 'config', 'jobs.json'), 'utf8'));
    jobs.jobs.find((j: { code: string }) => j.code === 'J05').keywords.push('跨部門');
    const jp = join(s.tmp, 'jobs.json');
    writeFileSync(jp, JSON.stringify(jobs));
    setJobsPath(jp);
    try {
      s.imp();
      const c1 = who();
      assert.equal(c1['甲'].jobCode, 'J05');
      assert.equal(c1['乙'].key, c0['甲'].key, '乙接手了甲原本的候選人鍵（這正是外流的情境）');
      assert.deepEqual([c1['乙'].decision, c1['乙'].reason, !!c1['乙'].repliedAt], ['不適合', '乙的理由：年資不足', true], '乙仍是自己的紀錄');
      assert.deepEqual(c1['乙'].previousReviews, [], '乙看不到甲的紀錄');
      assert.equal(c1['甲'].decision, null, '改派後新職缺待覆核');
      assert.deepEqual(c1['甲'].previousReviews.map((p) => [p.jobCode, p.reason]), [['J01', '甲的理由：Java 完整']], '甲在原職缺的紀錄只給甲看');
      const j = s.withDb((db) => listJudgements(db));
      const row = j.jobs.find((x) => x.code === 'J01')!.rows.find((r) => r.name === '乙')!;
      assert.deepEqual([row.decision, row.reason], ['不適合', '乙的理由：年資不足'], '判定結果頁也是乙自己的');
    } finally { setJobsPath(null); }
    // 改回設定：兩人都回到 J01，各自的紀錄回到各自身上
    s.imp();
    const c2 = who();
    assert.deepEqual([c2['甲'].decision, c2['甲'].reason], ['面試', '甲的理由：Java 完整']);
    assert.deepEqual([c2['乙'].decision, c2['乙'].reason, !!c2['乙'].repliedAt], ['不適合', '乙的理由：年資不足', true]);
  });
});

describe('補充 2：同職缺補上手機後，覆核決定與「已回覆」不消失', () => {
  const s = sandbox();
  s.put('c.eml', '應徵Java 後端工程師－丙', resume({ email: 'c@example.com' }), undefined, 'c@example.com');
  it('只有 Email 時覆核＋已回覆；人工修正補上手機（候選人鍵由 Email 改成電話）→ 紀錄仍在', () => {
    s.imp();
    const k0 = s.withDb((db) => listCandidates(db).find((c) => c.name === '丙')!.key);
    assert.match(k0, /c@example\.com/);
    s.withDb((db) => assert.equal(saveReview(db, { key: k0, decision: '備取', reason: '丙的理由', replied: true }).ok, true));
    s.withDb((db) => assert.equal(saveCorrection(db, { sha: s.sha('c.eml'), field: 'phone', value: '0922333444', reason: '電話確認後補上' }).ok, true));
    s.imp();
    const c = s.withDb((db) => listCandidates(db).find((x) => x.name === '丙')!);
    assert.match(c.key, /0922333444/, '鍵已改成電話');
    assert.deepEqual([c.decision, c.reason, !!c.repliedAt], ['備取', '丙的理由', true]);
    const log = s.withDb((db) => db.prepare('SELECT note FROM review_log WHERE candidate_key = ? ORDER BY id DESC').get(c.key) as { note: string });
    assert.match(log.note, /識別資料變更/, '搬動有記錄');
  });
});

describe('補充 6：同一人上週、本週投不同職缺，週報也列出判定頁的推薦', () => {
  const s = sandbox();
  // 丁：上週（9/24）投 J02（同時符合 J01 → 推薦到 J01），本週（10/2）投 J03
  const body = (title: string) => resume({ phone: '0933444555', email: 'd@example.com', title, skills: 'SQL、HTML、CSS、JavaScript' });
  s.put('d1.eml', '應徵前端工程師－丁', body('Java 工程師'), 'Thu, 24 Sep 2026 09:00:00 +0800', 'd@example.com');
  s.put('d2.eml', '應徵系統分析師－丁', body('Java 工程師'), 'Fri, 02 Oct 2026 09:00:00 +0800', 'd@example.com');
  it('判定頁的建議推薦，週報該職缺也算 1 筆（不重複）', () => {
    s.imp();
    const recs = s.withDb((db) => listJudgements(db).recommended.filter((r) => r.name === '丁' && r.tier === 'recommend'));
    assert.equal(recs.filter((r) => r.targetJob === 'J01').length, 1, '判定頁：推薦到 J01 一筆');
    const r = s.withDb((db) => buildReport(db));
    const j01 = r.jobs.find((j) => j.code === 'J01')!;
    assert.equal(j01.recommendedIn, 1);
    assert.deepEqual(j01.recommendedList.map((x) => x.name), ['丁']);
  });
  it('這個人在統計期間沒有任何投遞 → 不列入該週（不把期間外的推薦算進來）', () => {
    const r = s.withDb((db) => buildReport(db, { asOf: '2026-09-21' }));
    assert.equal(r.jobs.find((j) => j.code === 'J01')!.recommendedIn, 0);
  });
});

// ---------------------------------------------------------------- 判定（手工履歷）
import { judge } from '../src/judge.ts';
import type { JudgeExp, JudgeView } from '../src/judge.ts';
import { loadRules } from '../src/rules.ts';
import { computeFlags } from '../src/flags.ts';
import { JOBS } from '../src/lib/jobs.ts';
import { makeExperience } from '../src/parsers/common.ts';
import { tenure, tenureKind } from '../src/lib/exp.ts';
import { ingestFile } from '../src/ingest.ts';
import { listBackups, runClear, runRestore } from '../src/actions.ts';
import { createReviewServer } from '../src/server.ts';
import type { AddressInfo } from 'node:net';

const rules = loadRules();
const jexp = (o: Partial<JudgeExp> = {}): JudgeExp => ({ company: '某公司', title: 'Java 工程師', duties: '', industry: '', start: '2020-01', months: 48, employmentType: '正職', typeBasis: 'declared', precision: 'month', notes: [], ...o });
const view = (o: Partial<JudgeView> = {}): JudgeView => ({
  key: 'k', jobCode: 'J01', name: '甲', channels: ['自薦'], firstReceivedAt: '2026-10-01T10:00:00+08:00', appliedJobs: ['J01'], experiences: [jexp()], hasStructuredExp: true,
  skills: '', certs: '', languages: '', education: [], selfIntro: '', screening: '', links: [], freeText: '', jobTitleRaw: '', residence: '臺北市', desiredLocation: '',
  driverLicense: '', availableDate: '隨時', desiredSalary: '', ...o,
});
const must = (v: JudgeView, job: string, id: string) => judge(v, job, rules.jobs[job]).must.find((m) => m.id === id)!;

describe('補充 3／HR-01：否定句不算技能，正反矛盾列待確認', () => {
  it('「不會 SQL」→ 不是符合；理由寫明是否定句，引用標示「不採計」', () => {
    const m = must(view({ skills: '不會 SQL，正在自學' }), 'J01', 'sql');
    assert.equal(m.status, 'pending');
    assert.match(m.reason, /不會／沒有：「SQL」/);
    assert.ok(m.evidence.some((e) => /否定句，不採計/.test(e)));
    assert.equal(judge(view({ skills: '不會 SQL' }), 'J01', rules.jobs.J01).status, 'pending', '總狀態也不是符合');
  });
  it('「不會 SQL」與「熟悉 MySQL」並存 → 待確認，指出矛盾的兩段', () => {
    const m = must(view({ skills: '不會 SQL、熟悉 MySQL' }), 'J01', 'sql');
    assert.equal(m.status, 'pending');
    assert.match(m.reason, /互相矛盾.*MySQL.*SQL/);
    assert.ok(m.evidence.some((e) => e.includes('<mark>MySQL</mark>')) && m.evidence.some((e) => /否定句/.test(e)));
  });
  it('J02「不會 JavaScript，僅使用 TypeScript」→ HTML／CSS／JavaScript 不是符合（HR-01 的鄭小豪）', () => {
    const v = view({ jobCode: 'J02', skills: 'HTML、CSS、不會 JavaScript，僅使用 TypeScript', experiences: [jexp({ title: '前端工程師', duties: 'Vue 3 開發' })] });
    const j = judge(v, 'J02', rules.jobs.J02);
    assert.equal(j.must.find((m) => m.id === 'html-css-js')!.status, 'pending');
    assert.notEqual(j.status, 'pass');
  });
  it('正面寫法照常符合：「熟悉 SQL」「SQL、Java」', () => {
    for (const s of ['熟悉 SQL', 'SQL、Java', '會使用 MySQL']) assert.equal(must(view({ skills: s }), 'J01', 'sql').status, 'pass', s);
  });
  it('加分也不採計否定句：「沒用過 Docker」不加分', () => {
    const j = judge(view({ skills: 'SQL；沒用過 Docker' }), 'J01', rules.jobs.J01);
    assert.ok(!j.bonus.some((b) => b.id === 'docker-k8s'));
  });
});

describe('HR-02：J04 出差維持「一律電話確認」（人資規定），但證據方向正確、理由寫明', () => {
  const v = (s: string) => view({ jobCode: 'J04', selfIntro: s, experiences: [jexp({ title: '客服系統導入顧問', duties: 'CRM 導入' })] });
  it('「無法配合出差」→ 仍是待確認（政策不變），引用標成「寫明不行」，沒有把「配合出差」當成可以', () => {
    const m = must(v('目前無法配合出差'), 'J04', 'travel');
    assert.equal(m.status, 'pending');
    assert.match(m.reason, /依人資規定一律電話確認；履歷寫明不行/);
    assert.ok(m.evidence.every((e) => !e.startsWith('履歷提到')), '不可標成正面引用');
    assert.ok(m.evidence.some((e) => /寫明不行/.test(e)));
  });
  it('「可配合全臺出差」→ 仍是待確認，理由註明履歷寫可以', () => {
    const m = must(v('可配合全臺出差'), 'J04', 'travel');
    assert.equal(m.status, 'pending');
    assert.match(m.reason, /履歷寫可以/);
  });
});

describe('HR-03：只能週六日排班 → 未達（營業日週一到週五，暫定）', () => {
  const j5 = (s: string) => must(view({ jobCode: 'J05', screening: s, experiences: [] }), 'J05', 'schedule');
  it('週六、日 08:00-20:00（每週 24 小時）→ 未達，寫明不是營業日', () => {
    const m = j5('週六、日 08:00-20:00');
    assert.equal(m.status, 'fail');
    assert.match(m.reason, /不是營業日/);
  });
  it('平日照常；平日＋週末者照原算法，只加提醒（週末時數是否扣除待人資確認）', () => {
    assert.equal(j5('週一到週五 09:00-14:00').status, 'pass');
    const m = j5('週三、五、六 10:00-19:00');
    assert.equal(m.status, 'pass');
    assert.ok(m.evidence.some((e) => /含非營業日（週六）/.test(e)));
  });
});

describe('補充 4／5：A 人力銀行的「持有駕照」與「工作技能」', () => {
  const s = sandbox();
  const html = `<html><body><table><tr><td>應徵職務：</td><td>『業務專員』</td></tr></table>
<table><tr><td><a>戊業務</a>　30歲　男<br>應徵快照：2026/10/02 09:05　代碼：1</td><td></td></tr>
<tr><td>聯絡電話</td><td>0944555666</td></tr><tr><td>E-mail</td><td>e@example.com</td></tr><tr><td>居住地</td><td>臺北市</td></tr>
<tr><td>■ 個人資料</td></tr><tr><td>持有駕照</td><td>普通小型車駕照</td></tr>
<tr><td>■ 工作經歷</td></tr><tr><td>甲科技股份有限公司 企業業務 2021/01～2024/12</td></tr>
<tr><td>工作性質</td><td>全職</td></tr><tr><td>工作技能</td><td>流程圖、Visio</td></tr><tr><td>工作內容</td><td>B2B 企業客戶業務開發</td></tr></table></body></html>`;
  const file = join(s.dir, 'a.eml');
  writeFileSync(file, `From: A <noreply@bank-a.example.com>\r\nTo: hr@company.example.com\r\nSubject: =?UTF-8?B?${Buffer.from('A人力銀行應徵履歷【『業務專員』】戊業務').toString('base64')}?=\r\nDate: Fri, 02 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(html).toString('base64')}\r\n`);
  it('駕照讀進來（J06 不再是「沒有寫駕照」）；工作技能與工作內容兩者都保留', () => {
    const sub = ingestFile(file).submission!;
    assert.equal(sub.driverLicense, '普通小型車駕照');
    assert.match(sub.experiences[0].duties, /B2B 企業客戶業務開發/);
    assert.match(sub.experiences[0].duties, /\[技能\] 流程圖、Visio/);
    s.imp();
    const row = s.withDb((db) => listJudgements(db).jobs.find((j) => j.code === 'J06')!.rows[0]);
    const lic = row.must.find((m) => m.id === 'license')!;
    assert.equal(lic.status, 'pass');
    assert.ok(lic.evidence.some((e) => e.includes('普通小型車駕照')), '附上履歷原文');
  });
});

describe('HR-04：同事轉寄的 A 人力銀行履歷，姓名不遺失', () => {
  it('轉寄前言（寄件者／寄件日期）緊接在姓名列前面 → 姓名仍讀得到，投遞時間還原', () => {
    const s = sandbox();
    const body = `<html><body><p>寄件者: A人力銀行 &lt;noreply@bank-a.example.com&gt;<br>寄件日期: 2026年9月30日 上午10:30</p><table><tr><td><a>簡小廷</a>　27歲　男<br>應徵快照：2026/09/30 10:30　代碼：9</td><td></td></tr><tr><td>聯絡電話</td><td>0955111222</td></tr></table></body></html>`;
    const file = join(s.dir, 'fw.eml');
    writeFileSync(file, `From: amy.lin@company.example.com\r\nTo: hr@company.example.com\r\nSubject: =?UTF-8?B?${Buffer.from('轉寄: A人力銀行應徵履歷【Java 後端工程師】簡小廷').toString('base64')}?=\r\nDate: Sun, 04 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body).toString('base64')}\r\n`);
    const sub = ingestFile(file).submission!;
    assert.equal(sub.name, '簡小廷');
    assert.equal(sub.receivedAt, '2026-09-30T10:30:00+08:00');
    assert.equal(sub.phone, '0955111222');
  });
});

describe('HR-05：還沒匯入任何信時，各分頁與試算不是 500', () => {
  it('全新資料庫：各 API 回 200 與空資料', async () => {
    const s = sandbox();
    const server = createReviewServer(s.dbPath);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      for (const p of ['/api/resumes', '/api/judgements', '/api/candidates', '/api/mails', '/api/dups', '/api/report', '/api/quick-search?q=Java', '/api/rejection-drafts', '/report-manager.html', '/api/rules', '/api/system']) {
        const r = await fetch(base + p);
        assert.equal(r.status, 200, p);
        await r.arrayBuffer();
      }
      const rules = (await (await fetch(base + '/api/rules')).json()) as { rules: unknown };
      const t = await fetch(base + '/api/rules-preview', { method: 'POST', headers: { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' }, body: JSON.stringify({ jobs: rules.rules }) });
      assert.notEqual(t.status, 500, '試算');
      await t.arrayBuffer();
      const sr = await fetch(base + '/api/search', { method: 'POST', headers: { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' }, body: JSON.stringify({ conditions: 'Java' }) });
      assert.equal(sr.status, 200, '進階搜尋');
      await sr.arrayBuffer();
      // HR-13：/api/fix 缺欄位回 400 中文提示，不洩漏內部錯誤
      const f = await fetch(base + '/api/fix', { method: 'POST', headers: { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(f.status, 400);
      assert.doesNotMatch(JSON.stringify(await f.json()), /SQL|sqlite|bound/i);
    } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  });
});

describe('HR-06：期望年薪也要有薪資提醒', () => {
  const sal = (s: string, job = 'J01') => computeFlags(view({ desiredSalary: s }), JOBS.find((j) => j.code === job)!, '2026-10-05').filter((f) => f.kind === 'salary');
  it('年薪 1,200,000（約月薪 10 萬）投 J01（上限 8 萬）→ 提醒並註明以 12 個月概算', () => {
    const f = sal('年薪 1,200,000 元');
    assert.equal(f.length, 1);
    assert.equal(f[0].level, 'warn');
    assert.match(f[0].text, /12 個月概算約月薪 100,000/);
  });
  it('年薪在範圍內 → 只提醒計薪方式不同；日薪 → 提醒計薪方式不同（不靜默）', () => {
    assert.equal(sal('年薪 600,000 元')[0]?.level, 'info');
    assert.equal(sal('日薪 2,000 元')[0]?.level, 'info');
  });
});

describe('HR-07：重複投遞時，代表份以外的加分證據要提醒', () => {
  it('另一份投遞寫了 Spring Boot、Docker → 判定附提醒（不計分，依代表份規則）', () => {
    const other = view({ skills: 'SQL、Spring Boot、Docker', channels: ['自薦'], firstReceivedAt: '2026-09-30T10:00:00+08:00' });
    const j = judge(view({ skills: 'SQL', channels: ['A人力銀行'], others: [other] }), 'J01', rules.jobs.J01);
    assert.equal(j.bonus.length, 0, '分數仍依代表份');
    assert.match((j.notes ?? []).join(), /Spring Boot.*Docker.*未計入加分/);
  });
});

describe('HR-08：「刪除全部資料」也清掉人工修正與重複判定', () => {
  it('刪除後重新匯入，舊的修正與「不是同一人」不會自動套回', () => {
    const s = sandbox();
    s.put('x.eml', '應徵Java 後端工程師－庚', resume({ phone: '0966777888', email: 'x@example.com' }));
    s.imp();
    s.withDb((db) => {
      assert.equal(saveCorrection(db, { sha: s.sha('x.eml'), field: 'name', value: '庚改', reason: '更正' }).ok, true);
      assert.equal(saveReview(db, { key: listCandidates(db)[0].key, decision: '備取', reason: 'r' }).ok, true);
    });
    assert.equal(runClear({ dbPath: s.dbPath }, true).ok, true);
    const left = s.withDb((db) => ['corrections', 'correction_log', 'dup_decisions', 'dup_log', 'manual_review', 'review_log'].map((t) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n));
    assert.deepEqual(left, [0, 0, 0, 0, 0, 0]);
  });
});

describe('HR-09：J07 只寫 Excel → 待確認（要 Excel 函數或樞紐分析）', () => {
  const ex = (s: string) => must(view({ jobCode: 'J07', skills: s, experiences: [jexp({ title: '行政專員', duties: '行政庶務' })] }), 'J07', 'excel');
  it('「Excel 報表整理」→ 待確認；「Excel 函數、樞紐分析」→ 符合', () => {
    assert.equal(ex('Excel 報表整理').status, 'pending');
    assert.match(ex('Excel 報表整理').reason, /函數 或 樞紐/);
    assert.equal(ex('Excel 函數、樞紐分析').status, 'pass');
    assert.equal(ex('Excel（VLOOKUP）').status, 'pass');
  });
});

describe('HR-10：未來日期的經歷標「日期異常」，不是「只寫年份」', () => {
  it('2027/01～至今 → 日期異常、不計入；年資文字不出現「僅標示年份」', () => {
    const e = makeExperience({ company: '甲', title: 'Java 工程師', start: '2027/01', end: null, ongoing: true, declaredType: '全職', industry: null, duties: '', evidence: '' });
    assert.equal(e.precision, 'invalid');
    assert.ok(e.notes.some((n) => /日期異常.*起始晚於基準日/.test(n)));
    assert.ok(!e.notes.some((n) => /僅標示年份/.test(n)));
    assert.equal(tenureKind(e).kind, 'invalidDate');
    assert.deepEqual([tenure([e]).unknownCount, tenure([e]).invalidCount], [0, 1]);
  });
  it('判定：只有這段 → 待確認，理由寫日期異常', () => {
    const m = must(view({ skills: 'SQL', experiences: [jexp({ start: '2027-01', months: null, precision: 'invalid' })] }), 'J01', 'java-years');
    assert.equal(m.status, 'pending');
    assert.match(m.reason, /日期異常/);
  });
});

describe('HR-13：週報列出無法判斷的信；C 打工平台不標「可到職日未提供」', () => {
  it('壞掉／看不出是什麼的信 → 週報「非履歷信件」有列', () => {
    const s = sandbox();
    s.put('u.eml', '你好', '這是一封看不出用途的信。', 'Fri, 02 Oct 2026 10:00:00 +0800');
    s.imp();
    const r = s.withDb((db) => buildReport(db));
    assert.ok(r.notices.some((n) => n.type === 'unknown' && /無法判斷/.test(n.summary)));
  });
  it('C 打工平台沒有可到職日欄位 → 不標；其他管道沒寫仍提示', () => {
    const j5 = JOBS.find((j) => j.code === 'J05')!;
    assert.ok(!computeFlags(view({ channels: ['C打工平台'], availableDate: '' }), j5, '2026-10-05').some((f) => f.kind === 'available'));
    assert.ok(computeFlags(view({ channels: ['自薦'], availableDate: '' }), j5, '2026-10-05').some((f) => f.kind === 'available'));
  });
});

describe('HR-02／HR-14：週報的最缺人說明不誤導', () => {
  it('最缺人職缺的待確認主因是「一律電話確認」的條件時，信件寫明不代表缺人，也不建議檢視刊登條件', () => {
    const s = sandbox();
    s.put('t.eml', '應徵導入顧問－辛', resume({ phone: '0977888999', email: 't@example.com', title: '客服系統導入顧問' }));
    s.imp();
    const r = s.withDb((db) => buildReport(db));
    const j04 = r.jobs.find((j) => j.code === 'J04')!;
    assert.deepEqual(j04.policyPending, ['可配合全臺出差']);
    if (r.scarcest?.code === 'J04') {
      const mail = r.email.join('\n');
      assert.match(mail, /依人資規定一律電話確認，符合人數偏低不代表應徵者不足/);
      assert.doesNotMatch(mail, /檢視刊登條件/);
    }
    assert.match(r.provisional.join(), /名額尚未設定/);
  });
});

describe('HR-11：基準日只有一個來源，可在系統頁修改', () => {
  it('改基準日 → 在職至今的年資跟著變；改回後恢復（測試用暫存設定檔）', async () => {
    const { setReportConfigPath, REPORT_CONFIG } = await import('../src/settings.ts');
    const s = sandbox();
    const cfg = join(s.tmp, 'report.json');
    writeFileSync(cfg, readFileSync(join(ROOT, 'config', 'report.json')));
    setReportConfigPath(cfg);
    const server = createReviewServer(s.dbPath);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (p: string, b: unknown) => fetch(base + p, { method: 'POST', headers: { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    try {
      s.put('n.eml', '應徵Java 後端工程師－壬', resume({ phone: '0912000111', email: 'n@example.com' }).replace('2020/01～2023/12', '2025/10～至今'));
      s.imp();
      const months = () => s.withDb((db) => (db.prepare('SELECT fulltime_months m FROM candidates').get() as { m: number }).m);
      assert.equal(months(), 13, '2025-10～2026-10');
      assert.equal((await post('/api/as-of', { asOf: '2026/13/01' })).status, 400);
      const r = await post('/api/as-of', { asOf: '2027-01-15' });
      assert.equal(r.status, 200);
      assert.equal(REPORT_CONFIG.asOf, '2027-01-15');
      assert.equal(months(), 16, '改基準日後重新計算');
      assert.equal(JSON.parse(readFileSync(cfg, 'utf8')).asOf, '2027-01-15', '寫進設定檔，其他欄位保留');
      assert.ok(JSON.parse(readFileSync(cfg, 'utf8')).overdue);
      const sys = (await (await fetch(base + '/api/system')).json()) as { asOf: string; today: string };
      assert.equal(sys.asOf, '2027-01-15');
      assert.match(sys.today, /^\d{4}-\d{2}-\d{2}$/);
    } finally {
      server.closeAllConnections(); await new Promise((r) => server.close(r));
      setReportConfigPath(null);
    }
  });
});

describe('HR-13：系統頁可從備份還原', () => {
  it('刪除全部資料後，選刪除前的備份還原 → 候選人與覆核回來；還原前另存一份；需輸入 restore', async () => {
    const s = sandbox();
    s.put('r.eml', '應徵Java 後端工程師－癸', resume({ phone: '0912333444', email: 'r@example.com' }));
    s.imp();
    s.withDb((db) => assert.equal(saveReview(db, { key: listCandidates(db)[0].key, decision: '面試', reason: '還原測試' }).ok, true));
    assert.equal(runClear({ dbPath: s.dbPath }, true).ok, true);
    const server = createReviewServer(s.dbPath);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (b: unknown) => fetch(base + '/api/restore', { method: 'POST', headers: { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    try {
      const sys = (await (await fetch(base + '/api/system')).json()) as { backups: Array<{ file: string }> };
      assert.equal(sys.backups.length, 1);
      const file = sys.backups[0].file;
      assert.equal((await post({ file, confirm: 'no' })).status, 400);
      assert.equal((await post({ file: '../recruit.db', confirm: 'restore' })).status, 400, '檔名檢查');
      const r = (await (await post({ file, confirm: 'restore' })).json()) as { ok: boolean; message: string };
      assert.equal(r.ok, true, r.message);
      const c = (await (await fetch(base + '/api/candidates')).json()) as Array<{ name: string; decision: string; reason: string }>;
      assert.deepEqual(c.map((x) => [x.name, x.decision, x.reason]), [['癸', '面試', '還原測試']]);
      const after2 = (await (await fetch(base + '/api/system')).json()) as { backups: Array<{ file: string }> };
      assert.ok(after2.backups.some((b) => b.file.startsWith('backup-before-restore-')), '還原前另存');
    } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  });

  // 2026-12-23 修正：原本「刪除全部資料」直接刪信件副本、備份只有資料庫，還原後再匯入（或改了會重新匯入的設定）只剩新匯入的人
  it('刪除全部資料 → 匯入新信 → 還原刪除前備份 → 再匯入：原本的人與覆核都在；還原前的信件副本另存', () => {
    const s = sandbox();
    s.put('r1.eml', '應徵Java 後端工程師－子', resume({ phone: '0912000111', email: 'r1@example.com' }));
    s.put('r2.eml', '應徵Java 後端工程師－丑', resume({ phone: '0912000222', email: 'r2@example.com' }));
    s.imp();
    s.withDb((db) => assert.equal(saveReview(db, { key: listCandidates(db).find((c) => c.name === '子')!.key, decision: '面試', reason: '還原後再匯入' }).ok, true));
    assert.equal(runClear({ dbPath: s.dbPath }, true).ok, true);
    const inbox = inboxDirOf(s.dbPath);
    assert.equal(existsSync(inbox), false, '刪除全部資料後專案內沒有信件副本');
    const [bk] = listBackups({ dbPath: s.dbPath });
    assert.equal(bk.hasMail, true, '刪除前備份含信件副本');
    // 刪除後又匯入一封新信
    mkdirSync(join(inbox, '20261003000000'), { recursive: true });
    writeFileSync(join(inbox, '20261003000000', 'n.eml'), readFileSync(join(s.tmp, bk.file.replace(/\.db$/, '.inbox'), '20261001000000', 'r1.eml'), 'utf8').replace(/子/g, '寅').replace('0912000111', '0912000333').replace('r1@', 'n@'));
    s.imp();
    assert.deepEqual(s.withDb((db) => listCandidates(db).map((c) => c.name)), ['寅']);
    const r = s.withDb((db) => runRestore({ dbPath: s.dbPath }, db, bk.file));
    assert.equal(r.ok, true, r.message);
    assert.match(r.message, /信件副本也一併放回/);
    s.imp(); // 還原後重新匯入：原本會只剩信件副本裡的人
    const after = s.withDb((db) => listCandidates(db));
    assert.deepEqual(after.map((c) => c.name).sort(), ['丑', '子']);
    assert.equal(after.find((c) => c.name === '子')!.decision, '面試', '覆核還在');
    assert.equal(existsSync(join(s.tmp, bk.file.replace(/\.db$/, '.inbox'))), true, '備份的信件副本留著，可以再還原一次');
    const before = listBackups({ dbPath: s.dbPath }).find((b) => b.file.startsWith('backup-before-restore-'))!;
    assert.equal(before.hasMail, true, '還原前的信件副本（寅）跟著還原前備份另存');
    assert.deepEqual(readdirSync(join(s.tmp, before.file.replace(/\.db$/, '.inbox'), '20261003000000')), ['n.eml']);
    assert.equal(existsSync(inbox + '.restoring'), false, '暫存資料夾已清掉');
  });

  it('還原當時專案內沒有信件 → 還原前備份仍標「有信件副本」（0 封）；拿它還原會清成沒有信件', () => {
    const s = sandbox();
    s.put('r1.eml', '應徵Java 後端工程師－辰', resume({ phone: '0912000555', email: 'r5@example.com' }));
    s.imp();
    assert.equal(runClear({ dbPath: s.dbPath }, true).ok, true);
    const bk = listBackups({ dbPath: s.dbPath })[0].file;
    assert.equal(s.withDb((db) => runRestore({ dbPath: s.dbPath }, db, bk)).ok, true); // 還原當時 inbox 不存在
    const before = listBackups({ dbPath: s.dbPath }).find((b) => b.file.startsWith('backup-before-restore-'))!;
    assert.equal(before.hasMail, true);
    assert.equal(s.withDb((db) => runRestore({ dbPath: s.dbPath }, db, before.file)).ok, true);
    assert.deepEqual(readdirSync(inboxDirOf(s.dbPath)), [], '回到刪除後的狀態：沒有信件副本');
    assert.equal(s.withDb((db) => listCandidates(db).length), 0);
  });

  it('舊版備份（沒有信件副本）還原時，目前的信件副本保留不動，並提醒先重新上傳原信', () => {
    const s = sandbox();
    s.put('r1.eml', '應徵Java 後端工程師－卯', resume({ phone: '0912000444', email: 'r4@example.com' }));
    s.imp();
    assert.equal(runClear({ dbPath: s.dbPath }, true).ok, true);
    const [bk] = listBackups({ dbPath: s.dbPath });
    rmSync(join(s.tmp, bk.file.replace(/\.db$/, '.inbox')), { recursive: true }); // 模擬舊版備份
    assert.equal(listBackups({ dbPath: s.dbPath })[0].hasMail, false);
    mkdirSync(join(inboxDirOf(s.dbPath), '20261003000000'), { recursive: true });
    writeFileSync(join(inboxDirOf(s.dbPath), '20261003000000', 'keep.eml'), 'x');
    const r = s.withDb((db) => runRestore({ dbPath: s.dbPath }, db, bk.file));
    assert.equal(r.ok, true, r.message);
    assert.match(r.message, /舊版備份，不含信件副本/);
    assert.deepEqual(readdirSync(join(inboxDirOf(s.dbPath), '20261003000000')), ['keep.eml']);
  });
});
