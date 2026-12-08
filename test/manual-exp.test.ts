// 驗收任務一、二（2026-12-08）：人工「轉成履歷」時，經歷寫成「公司 ｜ 職稱＋起訖年月」的逐段整理、照一般規則算年資；
// 不改寄件者辨識（不認得的寄件者仍是無法判斷郵件）；通勤時間只顯示；郵件匣人數寫清楚「應徵（人＋職缺）」「不重複人數」。
// 全部用虛構信件（仿驗收的 T01–T04 版面，自己寫），不碰正式資料庫。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { parseRange, saveManualResume, structureExps } from '../src/manual-resume.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');

const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
const mail = (n: number, from: string, subject: string, body: string) =>
  `From: =?utf-8?b?${Buffer.from(from).toString('base64')}?= <notifications@example.test>\r\nTo: hr@example.com\r\nSubject: =?utf-8?b?${Buffer.from(subject).toString('base64')}?=\r\nDate: 0${n} Oct 2026 09:15:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(`<html><head><title>${subject}</title></head><body><table>${body}</table></body></html>`).toString('base64')}\r\n`;
const exp = (head: string, range: string, rows: string) => `<tr><td colspan="2">${head}<br>${range}</td></tr>${rows}`;
const MAILS: Array<[string, string]> = [
  ['t1.eml', mail(1, 'A人力銀行', 'A人力銀行應徵履歷【『Java後端工程師』研發部｜台北】林測一',
    row('應徵職務', '『Java後端工程師』研發部｜台北') + row('E-mail', 't1@example.test') + row('居住地', '新北板橋') +
    '<tr><td colspan="2">■ 求職者希望條件</td></tr>' + row('工作性質', '全職') + row('通勤', '捷運約 35 分鐘') +
    '<tr><td colspan="2">■ 工作經歷</td></tr>' + exp('星橋零售系統 ｜ 後端工程師', '2023/07–2026/09', row('總年資', '3 年 3 個月') + row('工作技能', 'Java 17、Spring Boot、MySQL、Docker') + row('工作內容', '以 Java 17 開發訂單服務，用 MySQL 儲存訂單。')) +
    '<tr><td colspan="2">■ 教育背景</td></tr>' + row('最高學歷', '資訊工程學士'))],
  ['t2.eml', mail(2, 'A人力銀行', 'A人力銀行應徵履歷【『Java後端工程師』研發部｜台北】周測二',
    row('應徵職務', '『Java後端工程師』研發部｜台北') + row('E-mail', 't2@example.test') + row('居住地', '新北新店') +
    '<tr><td colspan="2">■ 工作經歷</td></tr>' + exp('松丘資訊 ｜ 初級後端工程師', '2024/02–2026/09', row('工作技能', 'Java 17、Spring Boot、PostgreSQL') + row('工作內容', '開發客服工單 API。')) +
    '<tr><td colspan="2">■ 技能專長</td></tr>' + row('我不會的項目', 'Kubernetes：完全沒有實作經驗。AWS：未曾部署任何服務。'))],
  ['t3.eml', mail(3, 'A Job Bank', 'A Job Bank Application [Java Backend Engineer, R&D | Taipei] Morgan Test',
    row('Position applied for', 'Java Backend Engineer') + row('Email', 't3@example.test') + row('Residence', 'Zhonghe, New Taipei') + row('Commute', 'About 30 minutes by MRT') +
    '<tr><td colspan="2">■ Work experience</td></tr>' + exp('Pine Harbor Systems ｜ Backend Engineer', 'March 2022 to September 2026', row('Work skills', 'Java 21, Spring Boot, PostgreSQL, Docker') + row('Responsibilities', 'Built order APIs in Java.')))],
  ['t4.eml', mail(4, 'A人力銀行', 'A人力銀行應徵履歷【『Java Backend Engineer』研發部｜Taipei】許測四',
    row('應徵職務 / Position', '『Java Backend Engineer』研發部｜Taipei') + row('Email', 't4@example.test') + row('居住地', '新北三重') +
    '<tr><td colspan="2">■ 工作經歷 / Experience</td></tr>' + exp('映岸物流 ｜ Backend Developer', '2023/04–2026/09', row('工作技能 / Skills', 'Java 17, Spring Boot, PostgreSQL, Docker Compose') + row('Responsibilities / 工作內容', '用 Java 17 維護 API，並以 JUnit 5 驗證重送時不會重複寫入。')))],
];

let server: ReturnType<typeof createReviewServer>;
let base = '';
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const shaOf = (file: string) => withDb((db) => (db.prepare('SELECT sha256 s FROM emails WHERE file LIKE ?').get(`%${file}`) as { s: string }).s);

before(async () => {
  const d = join(inboxDirOf(dbPath), '20261005000000');
  mkdirSync(d, { recursive: true });
  for (const [f, t] of MAILS) writeFileSync(join(d, f), t);
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

describe('任務一：轉成履歷時逐段整理經歷', () => {
  it('起訖年月的各種寫法', () => {
    assert.deepEqual(parseRange('2023/07–2026/09'), { start: '2023/07', end: '2026/09', ongoing: false, text: '2023/07–2026/09', before: '' });
    assert.equal(parseRange('March 2022 to September 2026')?.start, '2022/03');
    assert.equal(parseRange('March 2022 to September 2026')?.end, '2026/09');
    assert.deepEqual([parseRange('Jan 2024 – Present')?.start, parseRange('Jan 2024 – Present')?.ongoing], ['2024/01', true]);
    assert.equal(parseRange('2021-3 ～ 仍在職')?.ongoing, true);
    assert.equal(parseRange('甲公司 工程師 2020/01～2021/12')?.before, '甲公司 工程師');
    assert.equal(parseRange('2024 年初加入松丘資訊'), null, '只有年份不算起訖');
    assert.equal(parseRange('2023/13–2024/01'), null, '月份不合理不算');
  });
  it('一段經歷的工作性質、技能、內容；兩段經歷分開；希望條件的「工作性質」不算經歷的', () => {
    const e = structureExps(['甲公司 ｜ 工程師', '2020/01–2021/12', '工作性質 | 全職', '工作技能 | Java', '工作內容 | 開發 API', '乙公司 ｜ 資深工程師', '2022/01–仍在職', 'Responsibilities | Lead team']);
    assert.equal(e.length, 2);
    assert.deepEqual([e[0].company, e[0].title, e[0].start, e[0].end, e[0].declaredType, e[0].duties], ['甲公司', '工程師', '2020/01', '2021/12', '全職', '開發 API\n[技能] Java']);
    assert.deepEqual([e[1].company, e[1].ongoing, e[1].declaredType, e[1].duties], ['乙公司', true, null, 'Lead team']);
  });
  it('寄件者辨識不變：不認得的寄件網域仍列在無法判斷郵件，不會自動當成人力銀行履歷', () => {
    const kinds = withDb((db) => db.prepare('SELECT kind FROM emails').all() as Array<{ kind: string }>);
    assert.equal(kinds.length, 4);
    assert.ok(kinds.every((k) => k.kind === 'unknown'), JSON.stringify(kinds));
    assert.equal(withDb((db) => (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n), 0);
  });
  it('人工轉成履歷後：逐段經歷、年資照算、沒寫工作性質＝正職待確認、自述不會的不加分', async () => {
    const names = ['林測一', '周測二', 'Morgan Test', '許測四'];
    MAILS.forEach(([f], i) => {
      const r = withDb((db) => saveManualResume(db, { sha256: shaOf(f), name: names[i], phone: '', email: `t${i + 1}@example.test`, jobCode: 'J01', channel: 'A人力銀行', reason: '測試：轉成履歷' }));
      assert.ok(r.ok, JSON.stringify(r));
    });
    importInbox(dbPath);
    const got = withDb((db) => db.prepare(`SELECT s.name, x.company, x.start, x.end, x.declared_type d, x.employment_type t, x.months m, s.free_text_experience f, s.commute c, ev.status, ev.bonus_count b, ev.detail
      FROM submissions s JOIN experiences x ON x.submission_id = s.id JOIN evaluations ev ON ev.candidate_key = s.candidate_key AND ev.job_code = 'J01' ORDER BY s.received_at`).all() as Array<Record<string, any>>);
    assert.deepEqual(got.map((g) => [g.name, g.company, g.start, g.end, g.m]), [
      ['林測一', '星橋零售系統', '2023-07', '2026-09', 39], ['周測二', '松丘資訊', '2024-02', '2026-09', 32],
      ['Morgan Test', 'Pine Harbor Systems', '2022-03', '2026-09', 55], ['許測四', '映岸物流', '2023-04', '2026-09', 42],
    ]);
    assert.ok(got.every((g) => g.d === null && g.f === ''), '經歷沒寫工作性質（希望條件的「全職」不算）；不再當敘述文字');
    // 依現行規則：工作性質沒寫＝正職待確認 → Java 年資條件「條件待確認」（人資決定前不改）
    assert.deepEqual(got.map((g) => g.status), ['pending', 'pending', 'pending', 'pending']);
    assert.ok(got.every((g) => /正職待確認/.test(g.detail)), '理由寫明正職待確認');
    assert.deepEqual(got.map((g) => g.b), [2, 1, 2, 2], 'Spring Boot＋Docker；周測二的 K8s、AWS 是自述不會，不加分');
    assert.deepEqual(got.map((g) => g.c), ['捷運約 35 分鐘', '', 'About 30 minutes by MRT', '']);
  });
  it('重新匯入後仍保留（人工轉入在匯入時套用）', () => {
    importInbox(dbPath);
    assert.equal(withDb((db) => (db.prepare('SELECT COUNT(*) n FROM experiences').get() as { n: number }).n), 4);
  });
});

describe('任務二：通勤顯示、人數說明', () => {
  it('履歷資料表與並排比較都帶出通勤（只顯示）', async () => {
    const rs = (await (await fetch(`${base}/api/resumes`)).json()) as Array<{ key: string; name: string; commute: string }>;
    assert.equal(rs.find((r) => r.name === '林測一')?.commute, '捷運約 35 分鐘');
    const keys = rs.filter((r) => r.name === '林測一' || r.name === '周測二').map((r) => r.key);
    const cmp = await (await fetch(`${base}/api/compare`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-By': 'recruit-ui' }, body: JSON.stringify({ keys }) })).json() as { rows: Array<[string, string]>; cols: Array<{ name: string; commute: string }> };
    assert.ok(cmp.rows.some(([f, l]) => f === 'commute' && l.startsWith('通勤')));
    assert.deepEqual(cmp.cols.map((c) => c.commute).sort(), ['捷運約 35 分鐘', '未提供']);
    const js = await (await fetch(`${base}/web/resumes.js`)).text();
    assert.ok(js.includes("'通勤：'+d.commute"));
    // 正職年資：表格只顯示括弧前的內容，括弧內說明點開才看（列不被撐高）
    assert.ok(js.includes('ftCell(d.fulltime') && js.includes("ft.indexOf('（')"));
  });
  it('郵件匣：應徵（人＋職缺）、不重複人數、履歷信封數分開寫', async () => {
    const s = await (await fetch(`${base}/api/status`)).json() as { candidates: number; people: number; submissions: number };
    assert.deepEqual(s, { candidates: 4, people: 4, submissions: 4 });
    const js = await (await fetch(`${base}/web/mails.js`)).text();
    assert.ok(js.includes("'應徵 '+s.candidates+' 筆（同一人投兩個職缺算 2 筆）｜不重複 '+s.people+' 人｜履歷信 '+s.submissions+' 封'"));
  });
  it('舊資料庫的投遞表沒有通勤欄位：開啟時自動補上，不會壞', () => {
    const p = join(tmp, 'old.db');
    const db = new DatabaseSync(p);
    db.exec('CREATE TABLE candidates (candidate_key TEXT PRIMARY KEY, job_code TEXT NOT NULL, person_key TEXT NOT NULL DEFAULT \'\'); CREATE TABLE submissions (id INTEGER PRIMARY KEY, name TEXT)');
    db.close();
    const d2 = openDb(p);
    try { assert.ok((d2.prepare("SELECT name FROM pragma_table_info('submissions')").all() as Array<{ name: string }>).some((c) => c.name === 'commute')); } finally { d2.close(); }
  });
});
