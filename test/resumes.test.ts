// 履歷資料表的薪資拆解：月薪與時薪分開，不互相換算；面議與未填不當成數字。
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseSalary } from '../src/resumes.ts';

describe('期望薪資拆解', () => {
  it('月薪、時薪取出金額並保留類型', () => {
    assert.deepEqual(parseSalary('月薪 78,000 元'), { type: '月薪', amount: 78000 });
    assert.deepEqual(parseSalary('月薪 36,000 元'), { type: '月薪', amount: 36000 });
    assert.deepEqual(parseSalary('時薪 200 元'), { type: '時薪', amount: 200 });
  });
  it('面議、未填、無法辨識都沒有金額', () => {
    assert.deepEqual(parseSalary('面議'), { type: '面議', amount: null });
    assert.deepEqual(parseSalary(''), { type: '未填', amount: null });
    assert.deepEqual(parseSalary('依公司規定'), { type: '其他', amount: null });
  });
});

// ---- 同一人合併、投遞明細、同名提示（自製自薦信，不需要範例信件）
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after } from 'node:test';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { listResumes } from '../src/resumes.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'r.db');
after(() => rmSync(tmp, { recursive: true, force: true }));

const mail = (subject: string, fromName64: string, addr: string, phone: string): string =>
  `From: =?utf-8?b?${fromName64}?= <${addr}>\r\nTo: hr@example.com\r\nSubject: ${subject}\r\nDate: Sat, 03 Oct 2026 14:48:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好，我是應徵者，電話 ${phone}。\n學歷：某某大學 資訊系 學士\n工作經歷：\n・2022/01～2024/01　某公司　前端工程師\n   1. 開發網站\r\n`;
const put = (batch: string, name: string, content: string): void => {
  const d = join(inboxDirOf(dbPath), batch);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), content);
};
const NAME_A = Buffer.from('測試甲').toString('base64');

describe('履歷資料表：同一人合併成一列', () => {
  it('同一人投不同職缺、不同批次：合併為一列，列出每個職缺與每次投遞的時間與管道', () => {
    put('20261001000000', 'a.eml', mail('應徵前端工程師－測試甲', NAME_A, 'same@example.com', '0911-222-333'));
    put('20261002000000', 'b.eml', mail('應徵業務專員－測試甲', NAME_A, 'same@example.com', '0911-222-333'));
    importInbox(dbPath);
    const db = openDb(dbPath);
    const rows = listResumes(db);
    db.close();
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].jobs.map((j) => j.code), ['J02', 'J06']);
    assert.equal(rows[0].submissions, 2);
    assert.deepEqual(rows[0].submissionDetails.map((s) => s.jobCode), ['J02', 'J06']);
    for (const s of rows[0].submissionDetails) assert.ok(s.receivedAt && s.channel);
    assert.equal(rows[0].sameNameHints.length, 0);
  });
  it('同名但電話與 Email 都不同：分成兩列，並互相標示同名不同人', () => {
    put('20261003000000', 'c.eml', mail('應徵前端工程師－測試甲', NAME_A, 'other@example.com', '0988-777-666'));
    importInbox(dbPath);
    const db = openDb(dbPath);
    const rows = listResumes(db);
    db.close();
    assert.equal(rows.length, 2);
    for (const r of rows) {
      assert.equal(r.sameNameHints.length, 1);
      assert.match(r.sameNameHints[0], /同名者.*視為不同人/);
    }
  });
  it('每一筆投遞都對得上：各列職缺數加總 = 候選人數、投遞數加總 = 信件數', () => {
    const db = openDb(dbPath);
    const rows = listResumes(db);
    const cands = (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n;
    const subs = (db.prepare('SELECT COUNT(*) n FROM submissions').get() as { n: number }).n;
    db.close();
    assert.equal(rows.reduce((a, r) => a + r.jobs.length, 0), cands);
    assert.equal(rows.reduce((a, r) => a + r.submissions, 0), subs);
  });
});
