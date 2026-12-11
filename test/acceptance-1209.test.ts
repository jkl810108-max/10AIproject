// 2026-12-09 人資驗收 7 項：經歷起訖檢查、轉成履歷帶入寄件者 Email 與重複應徵者提醒、修正區錯誤寫在該列、
// 使用說明的匯入步驟、聯絡資料換行、正職年資不收負數、沒有信件的期間不寫招募建議。全部用虛構信件，不碰正式資料庫。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { expRangeError, listFixTargets, saveCorrections } from '../src/dupes.ts';
import { isSystemSender } from '../src/ingest.ts';
import { findExistingApplicants, guessResume, saveManualResume } from '../src/manual-resume.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { buildReport, mailLines, renderManagerHtml } from '../src/report.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');
const batch = join(inboxDirOf(dbPath), '20261005000000');

const row = (k: string, v: string) => `<tr><td>${k}</td><td>${v}</td></tr>`;
const b64 = (s: string) => Buffer.from(s).toString('base64');
const mail = (day: number, fromName: string, fromAddr: string, subject: string, html: string) =>
  `From: =?utf-8?b?${b64(fromName)}?= <${fromAddr}>\r\nTo: hr@company.example.com\r\nSubject: =?utf-8?b?${b64(subject)}?=\r\nDate: 0${day} Oct 2026 09:15:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(`<html><body><table>${html}</table></body></html>`)}\r\n`;
const MAILS: Array<[string, string]> = [
  // 不認得的平台寄件者（系統信箱）→ 無法判斷郵件，轉成履歷時不可帶入寄件者地址
  ['r1.eml', mail(1, 'A人力銀行', 'notifications@example.test', 'A人力銀行應徵履歷【『Java後端工程師』研發部｜台北】林驗一',
    row('應徵職務', '『Java後端工程師』研發部｜台北') + row('E-mail', 'lin1@example.test') + row('手機', '0912-345-678') +
    '<tr><td colspan="2">■ 工作經歷</td></tr><tr><td colspan="2">星橋系統 ｜ 後端工程師<br>2023/07–2026/09</td></tr>' + row('工作內容', '以 Java 開發訂單服務，用 SQL 查詢。'))],
  // 應徵者本人寄來的詢問信（寄件者就是應徵者）
  ['r2.eml', mail(3, '林驗一', 'lin1@example.test', 'Re: 應徵Java後端工程師－林驗一', '<tr><td>您好，想請問我 10/1 投的履歷有收到嗎？</td></tr>')],
];

const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const shaOf = (file: string) => withDb((db) => (db.prepare('SELECT sha256 s FROM emails WHERE file LIKE ?').get(`%${file}`) as { s: string }).s);
const counts = () => withDb((db) => ({
  subs: (db.prepare('SELECT COUNT(*) n FROM submissions').get() as { n: number }).n,
  cands: (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n,
  people: new Set((db.prepare('SELECT person_key p FROM candidates').all() as Array<{ p: string }>).map((r) => r.p)).size,
}));

before(() => {
  mkdirSync(batch, { recursive: true });
  for (const [f, t] of MAILS) writeFileSync(join(batch, f), t);
  importInbox(dbPath);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('第 2 項：轉成履歷帶入寄件者 Email、重複應徵者提醒', () => {
  it('系統信箱判斷：平台、公司、noreply 一類不算應徵者本人', () => {
    for (const a of ['notifications@example.test', 'noreply@x.com', 'no-reply@x.com', 'service@bank-a.example.com', 'abc@bank-b.example.com', 'hr-recruit@company.example.com', '']) assert.equal(isSystemSender(a), true, a);
    for (const a of ['zixuan.chou@example.com', 'lin1@example.test', 'kevin.wijaya.dev@example.com']) assert.equal(isSystemSender(a), false, a);
  });
  it('寄件者是應徵者本人 → 預填寄件者 Email；寄件者是系統信箱 → 不帶寄件者地址（用內文寫的 Email）', () => {
    assert.equal(guessResume(join(batch, 'r2.eml')).email, 'lin1@example.test');
    assert.equal(guessResume(join(batch, 'r1.eml')).email, 'lin1@example.test'); // 內文 E-mail 欄
    assert.notEqual(guessResume(join(batch, 'r1.eml')).email, 'notifications@example.test');
  });
  it('第一封轉入沒有重複；第二封 Email 相同 → 先回傳重複清單、不存；確認後才轉入，統計照原規則', () => {
    const r1 = withDb((db) => saveManualResume(db, { sha256: shaOf('r1.eml'), name: '林驗一', phone: '0912-345-678', email: 'lin1@example.test', jobCode: 'J01', channel: '自薦', reason: '驗收：是完整履歷' }));
    assert.equal(r1.ok, true);
    importInbox(dbPath);
    const before0 = counts();
    const g = guessResume(join(batch, 'r2.eml'));
    const ask = withDb((db) => saveManualResume(db, { sha256: shaOf('r2.eml'), name: '林驗一', phone: '', email: g.email, jobCode: 'J01', channel: '自薦', reason: '驗收' }));
    assert.equal(ask.ok, false);
    assert.ok(!ask.ok && ask.duplicates && ask.duplicates.length === 1 && ask.duplicates[0].by === 'Email' && ask.duplicates[0].name === '林驗一');
    assert.equal(withDb((db) => (db.prepare('SELECT COUNT(*) n FROM mail_as_resume WHERE sha256 = ?').get(shaOf('r2.eml')) as { n: number }).n), 0, '沒確認不可存');
    // 電話相同也算（格式不同）
    assert.equal(withDb((db) => findExistingApplicants(db, shaOf('r2.eml'), '+886 912 345 678', '')).length, 1);
    const ok = withDb((db) => saveManualResume(db, { sha256: shaOf('r2.eml'), name: '林驗一', phone: '', email: g.email, jobCode: 'J01', channel: '自薦', reason: '驗收', confirmDuplicate: true }));
    assert.equal(ok.ok, true);
    importInbox(dbPath);
    const after1 = counts();
    // 現行規則（不改）：同職缺同一人合併 → 應徵筆數與不重複人數不變，履歷信多 1 封
    assert.deepEqual(after1, { subs: before0.subs + 1, cands: before0.cands, people: before0.people });
    const log = withDb((db) => db.prepare("SELECT detail FROM mail_as_resume_log WHERE sha256 = ? AND action = 'convert'").get(shaOf('r2.eml')) as { detail: string });
    assert.match(log.detail, /duplicateConfirmed/);
  });
});

describe('第 1 項：經歷起訖檢查（後端）', () => {
  it('expRangeError：結束早於起始才擋；仍在職、同月、只寫年份同年都可以', () => {
    assert.match(expRangeError('2026-12', '2020-01') ?? '', /早於/);
    assert.match(expRangeError('2021', '2001-01') ?? '', /早於/);
    assert.match(expRangeError('2024/05', '2024-03') ?? '', /早於/);
    for (const [s, e] of [['2020-01', '仍在職'], ['2020-05', '2020-05'], ['2020', '2020-03'], ['2020-03', '2020'], ['', '2020-01'], ['2020-01', '']]) assert.equal(expRangeError(s, e), null, `${s}～${e}`);
  });
  it('新增經歷：起 2026-12、迄 2020-01 不能存；仍在職可以存；修改既有經歷的起訖也檢查', () => {
    const sha = shaOf('r1.eml');
    const bad = withDb((db) => saveCorrections(db, { sha, reason: '驗收', changes: [{ field: 'newexp:0:company', value: '驗收公司' }, { field: 'newexp:0:start', value: '2026-12' }, { field: 'newexp:0:end', value: '2020-01' }] }));
    assert.equal(bad.ok, false);
    assert.match(!bad.ok ? bad.error : '', /結束年月（2020-01）早於起始年月（2026-12）/);
    assert.equal(withDb((db) => (db.prepare("SELECT COUNT(*) n FROM corrections WHERE sha = ? AND field LIKE 'newexp:%'").get(sha) as { n: number }).n), 0);
    const good = withDb((db) => saveCorrections(db, { sha, reason: '驗收', changes: [{ field: 'newexp:0:company', value: '驗收公司' }, { field: 'newexp:0:start', value: '2025-03' }, { field: 'newexp:0:end', value: '仍在職' }] }));
    assert.equal(good.ok, true);
    // 既有經歷（2023-07～2026-09）：只改結束成 2001-01 → 擋下；只改起始成 2027-01 → 擋下
    const e1 = withDb((db) => saveCorrections(db, { sha, reason: '驗收', changes: [{ field: 'exp:0:end', value: '2001-01' }] }));
    assert.match(!e1.ok ? e1.error : '', /早於/);
    const e2 = withDb((db) => saveCorrections(db, { sha, reason: '驗收', changes: [{ field: 'exp:0:start', value: '2027-01' }] }));
    assert.match(!e2.ok ? e2.error : '', /早於/);
    // 已存的人工新增經歷，之後只改結束也要檢查
    const e3 = withDb((db) => saveCorrections(db, { sha, reason: '驗收', changes: [{ field: 'newexp:0:end', value: '2024-01' }] }));
    assert.match(!e3.ok ? e3.error : '', /早於/);
    const t = withDb((db) => listFixTargets(db, '林驗一')).find((x) => x.sha === sha);
    assert.ok(t);
  });
});

describe('第 7 項：沒有信件的期間不寫最缺人與刊登建議', () => {
  it('統計截止日 2026-09-01：本期沒有收到信件；主管版同步', () => {
    const r = withDb((db) => buildReport(db, { asOf: '2026-09-01' }));
    assert.equal(r.overview.mails, 0);
    assert.equal(r.scarcest, null);
    const lines = mailLines(r).join('\n');
    assert.match(lines, /本期沒有收到信件/);
    assert.doesNotMatch(lines, /最缺人的職缺（|加開刊登|檢視刊登|下週建議|品質最好/);
    const html = renderManagerHtml(r);
    assert.match(html, /本期沒有收到信件/);
    assert.doesNotMatch(html, /下週建議|加開刊登/);
  });
  it('有信件的期間維持原邏輯（仍有最缺人職缺）', () => {
    const r = withDb((db) => buildReport(db, { asOf: '2026-10-05' }));
    assert.ok(r.overview.mails > 0);
    assert.ok(r.scarcest);
    assert.match(mailLines(r).join('\n'), /最缺人的職缺/);
  });
});

describe('前端（靜態檢查）', () => {
  const src = (f: string) => readFileSync(join(ROOT, f), 'utf8');
  it('第 1、3 項：修正區錯誤寫在該列、游標移到欄位；起訖前端也檢查', () => {
    const d = src('src/web/dupes.js');
    assert.match(d, /function rowErr\(cell, text, focusEl\)/);
    assert.match(d, /function rangeErr\(s, e\)/);
    assert.match(d, /needReason\(w\)/);
    assert.match(d, /rowErr\(back, '請填理由/);
    assert.doesNotMatch(d, /say\('請填理由/);
  });
  it('第 2 項：轉成履歷遇到重複先確認，確認後帶 confirmDuplicate', () => {
    const m = src('src/web/mails.js');
    assert.match(m, /x\.duplicates/);
    assert.match(m, /confirmDuplicate:true/);
  });
  it('第 4 項：使用說明的匯入步驟＝按「匯入資料」直接開選擇視窗', () => {
    const h = src('使用說明.html');
    assert.doesNotMatch(h, /按 <span class="b">選擇檔案<\/span>/);
    assert.match(h, /匯入資料<\/span>，會直接跳出選擇視窗/);
  });
  it('第 5 項：聯絡資料欄可換行（不再 nowrap）', () => {
    const r = src('src/web/resumes.js');
    assert.match(r, /el\('td',\{style:'overflow-wrap:anywhere'\},el\('div',\{textContent:d\.phone/);
  });
  it('第 6 項：正職年資至少只接受 0 以上（履歷資料表、進階搜尋共用 checkYears）', () => {
    assert.match(src('src/web/common.js'), /window\.checkYears=/);
    assert.match(src('src/web/resumes.js'), /yr:window\.checkYears\(\$\('#ryr'\)\)/);
    assert.doesNotMatch(src('src/web/judge.js'), /id: 'jyr'/, '履歷覆核的灰色篩選框（含正職年資至少）已依使用者要求移除（2026-12-11）');
    assert.match(src('src/web/resumes.js'), /yr:window\.checkYears\(\$\('#ryr'\)\)/);
  });
});
