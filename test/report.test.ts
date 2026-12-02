// 週報驗收：數字由程式外的獨立算法重算核對；主管版不得含個資；人工回覆登記會影響逾期數。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ROOT, importDir } from '../src/pipeline.ts';
import type { ImportOutcome } from '../src/pipeline.ts';
import { openDb } from '../src/db.ts';
import { computeReport, mailLines, renderHtml, renderMailDraft } from '../src/report.ts';
import type { ReportData } from '../src/report.ts';

const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'r.db');
let out: ImportOutcome;
let rep: ReportData;

before(() => {
  out = importDir(join(ROOT, '參考資料', '招募信箱匯出_0928-1004'), dbPath);
  const db = openDb(dbPath);
  rep = computeReport(db);
  db.close();
});
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('數字正確（獨立重算）', () => {
  it('收信 105、履歷 103、候選人 100、非履歷 2', () => {
    assert.deepEqual([rep.mails.total, rep.submissions, rep.candidates, rep.mails.nonResume], [105, 103, 100, 2]);
  });
  it('管道收信量照實計算（不去重），加總等於履歷封數', () => {
    assert.equal(rep.channels.reduce((a, c) => a + c.mails, 0), 103);
    const direct: Record<string, number> = {};
    out.entries.forEach((e) => (direct[e.sub.channel] = (direct[e.sub.channel] ?? 0) + 1));
    for (const c of rep.channels) assert.equal(c.mails, direct[c.channel]);
  });
  it('候選人數去重：各職缺人數加總 = 100，各職缺封數加總 = 103', () => {
    assert.equal(rep.jobs.reduce((a, j) => a + j.people, 0), 100);
    assert.equal(rep.jobs.reduce((a, j) => a + j.mails, 0), 103);
    assert.equal(rep.mergedPeople, 3);
    assert.equal(rep.mergedExtraSubmissions, 3);
  });
  it('逾 3 天未回覆：與獨立算法一致（最早投遞日在 10/1 或更早）', () => {
    const expected = out.candidates.filter((c) => c.firstReceivedAt.slice(0, 10) <= '2026-10-01').length;
    assert.equal(rep.overdue.length, expected);
    assert.ok(rep.overdue.every((o) => o.daysElapsed > 3));
  });
  it('所有投遞都落在統計期間內，沒有窗外信件', () => assert.equal(rep.outOfWindow, 0));
  it('同事轉寄 3 封', () => assert.equal(rep.forwarded, 3));
});

describe('主管版與信件', () => {
  it('信件 3–5 行，且每行都含數字', () => {
    const l = mailLines(rep);
    assert.ok(l.length >= 3 && l.length <= 5);
    for (const x of l) assert.match(x, /\d/);
  });
  it('主管版 HTML 與信件草稿不含任何候選人姓名、電話、Email', () => {
    const text = renderHtml(rep) + renderMailDraft(rep);
    for (const c of out.candidates) {
      const s = c.primary.sub;
      assert.ok(!s.phone || !text.includes(s.phone), `不應含電話 ${s.phone}`);
      assert.ok(!s.email || !text.toLowerCase().includes(s.email.toLowerCase()), `不應含 Email ${s.email}`);
      if (s.name.length >= 3) assert.ok(!text.includes(s.name), `不應含姓名 ${s.name}`);
    }
    assert.ok(!/(男|女)性|\d+\s*歲/.test(text));
  });
  it('依賴必要條件的欄位標示「待規則確認」，不編造數字', () => {
    const h = renderHtml(rep);
    assert.match(h, /待規則確認/);
    assert.match(renderMailDraft(rep), /不會自動寄送/);
  });
});

describe('人工登記回覆', () => {
  it('登記某位逾期者已回覆後，逾期人數減 1', () => {
    const target = rep.overdue[0];
    const key = out.candidates.find((c) => c.primary.sub.name === target.name && c.jobCode === target.jobCode)!.key;
    const db = openDb(dbPath);
    db.prepare("INSERT OR REPLACE INTO manual_review (candidate_key, decision, reason, note, replied_at, updated_at) VALUES (?, NULL, '', '', '2026-10-02T10:00:00+08:00', '2026-10-05T09:00:00+08:00')").run(key);
    const after1 = computeReport(db);
    db.close();
    assert.equal(after1.overdue.length, rep.overdue.length - 1);
  });
});
