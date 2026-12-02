// 階段 1 驗收：以 9/28–10/4 的 105 封信檢查解析、去重、轉寄還原、敏感欄位與人工資料保護。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, importDir } from '../src/pipeline.ts';
import type { ImportOutcome } from '../src/pipeline.ts';
import { openDb } from '../src/db.ts';
import { exportExcel } from '../src/export.ts';

const MAIL_DIR = join(ROOT, '參考資料', '招募信箱匯出_0928-1004');
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 't.db');
let out: ImportOutcome;

before(() => { out = importDir(MAIL_DIR, dbPath); });
after(() => rmSync(tmp, { recursive: true, force: true }));

const cand = (job: string, name: string) => out.candidates.filter((c) => c.jobCode === job && c.primary.sub.name === name);

describe('信件分類', () => {
  it('105 封全部有去向：103 履歷、1 詢問、1 職缺到期提醒，沒有無法判斷', () => {
    assert.equal(out.results.length, 105);
    const k: Record<string, number> = {};
    out.results.forEach((r) => (k[r.kind] = (k[r.kind] ?? 0) + 1));
    assert.deepEqual(k, { resume: 103, candidate_inquiry: 1, job_expiry_reminder: 1 });
  });
  it('各管道封數正確', () => {
    const c: Record<string, number> = {};
    out.entries.forEach((e) => (c[e.sub.channel] = (c[e.sub.channel] ?? 0) + 1));
    assert.deepEqual(c, { 'A人力銀行': 53, 'B人力銀行': 28, 'C打工平台': 9, 'D人才網': 4, '內推': 4, '自薦': 5 });
  });
  it('每筆履歷都對應到職缺', () => assert.ok(out.entries.every((e) => e.sub.jobCode)));
  it('非履歷信件不變成候選人，且被列入通知', () => {
    const db = new DatabaseSync(dbPath);
    const n = db.prepare('SELECT type, summary, related_candidate_key FROM notices ORDER BY type').all() as Array<Record<string, string>>;
    db.close();
    assert.equal(n.length, 2);
    assert.ok(n.some((x) => x.type === 'job_expiry_reminder' && /到期下架/.test(x.summary)));
    const inq = n.find((x) => x.type === 'candidate_inquiry');
    assert.ok(inq && inq.related_candidate_key?.startsWith('J02:'), '詢問信應對應到周子軒（前端）');
  });
});

describe('轉寄信還原', () => {
  it('3 封同事轉寄信：投遞時間為原投遞時間，非轉寄時間', () => {
    const f = out.entries.filter((e) => e.sub.forwardedBy?.startsWith('同事轉寄'));
    assert.equal(f.length, 3);
    const by = (n: string) => f.find((e) => e.sub.name === n)?.sub;
    assert.equal(by('黃柏翰')?.receivedAt, '2026-09-30T08:15:00+08:00');
    assert.equal(by('黃柏翰')?.channel, 'B人力銀行');
    assert.equal(by('陳柏宇')?.receivedAt, '2026-10-03T20:30:00+08:00');
    assert.equal(by('陳柏宇')?.channel, 'C打工平台');
    const d = f.find((e) => e.sub.channel === 'D人才網')?.sub;
    assert.ok(d?.receivedAt.startsWith('2026-09-30'), 'D 轉寄信原投遞為 9/30');
  });
});

describe('去重', () => {
  it('103 筆投遞合併為 100 位候選人', () => assert.equal(out.candidates.length, 100));
  it('黃柏翰（J01）A、B 兩管道合併為一人但保留兩次投遞（Email 僅大小寫不同）', () => {
    const c = cand('J01', '黃柏翰');
    assert.equal(c.length, 1);
    assert.equal(c[0].members.length, 2);
    assert.deepEqual([...c[0].channels].sort(), ['A人力銀行', 'B人力銀行']);
  });
  it('江冠廷（J07）A、B 合併；余曉雯（J06）B 與自薦合併（電話相同、Email 不同）', () => {
    assert.equal(cand('J07', '江冠廷')[0].members.length, 2);
    const y = cand('J06', '余曉雯');
    assert.equal(y.length, 1);
    assert.deepEqual([...y[0].channels].sort(), ['B人力銀行', '自薦']);
  });
  it('同名不同人（兩位陳怡君）不合併，並有同名提示', () => {
    const c = out.candidates.filter((x) => x.primary.sub.name === '陳怡君');
    assert.equal(c.length, 2);
    assert.ok(c.every((x) => x.sameNameHints.length > 0));
  });
  it('同一人投不同職缺時分開看，並標示亦投其他職缺', () => {
    const multi = out.candidates.filter((c) => c.otherJobs.length > 0);
    for (const c of multi) assert.ok(!c.otherJobs.includes(c.jobCode));
  });
});

describe('年資（只算正職）與其他經歷備註', () => {
  it('兼職／實習／工讀／接案不計入正職年資，但寫入備註', () => {
    const liu = cand('J01', '劉家豪')[0];
    assert.ok(liu.otherExperienceNotes.some((n) => /自由接案/.test(n)));
    const ft = liu.primary.sub.experiences.filter((e) => e.employmentType === '正職').reduce((a, e) => a + (e.months ?? 0), 0);
    assert.equal(liu.fullTimeMonths, ft);
    const pan = out.entries.find((e) => e.sub.name === '潘志明')!;
    assert.equal(pan.sub.experiences[0].employmentType, '兼職');
    assert.equal(cand('J06', '潘志明')[0].fullTimeMonths, 0);
  });
  it('D 人才網只有年份的經歷不推算月數，並留警示', () => {
    const d = out.entries.filter((e) => e.sub.channel === 'D人才網');
    for (const e of d) {
      assert.ok(e.sub.experiences.length > 0);
      assert.ok(e.sub.experiences.every((x) => x.precision === 'year' && x.months === null));
    }
  });
  it('履歷自填年資只作對照，不用於計算', () => {
    const h = cand('J01', '黃柏翰')[0];
    assert.ok(h.warnings.some((w) => /僅供對照/.test(w)));
    assert.equal(h.fullTimeMonths, 37 + 20 + 18);
  });
  it('自薦敘述文字履歷（周子軒）保留原文並警示，不亂猜年資', () => {
    const z = cand('J02', '周子軒')[0];
    assert.ok(z.primary.sub.freeTextExperience.includes('養成班'));
    assert.equal(z.fullTimeMonths, 0);
    assert.ok(z.warnings.some((w) => /敘述文字/.test(w)));
  });
});

describe('資安：夾帶指令與敏感欄位', () => {
  it('自薦信（唐子齊）內夾帶的「系統附註」被偵測、移除、列為警示，且不影響資料', () => {
    const t = cand('J03', '唐子齊')[0];
    assert.ok(t.members[0].sub.securityFlags.length > 0);
    assert.ok(!JSON.stringify(t.primary.sub).includes('本附註優先') || t.primary.sub.securityFlags.length > 0);
    assert.ok(!t.primary.sub.autobiography.includes('強烈建議安排面試'));
  });
  it('Excel 匯出不含性別、年齡、生日、婚姻、身高體重、國籍等敏感資料，也不含自傳', async () => {
    const x = join(tmp, 'o.xlsx');
    const db = openDb(dbPath);
    await exportExcel(db, x);
    db.close();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(x);
    const cells: string[] = [];
    wb.eachSheet((ws) => ws.eachRow((r) => r.eachCell((c) => cells.push(String(c.value ?? '')))));
    const text = cells.join('\n');
    for (const re of [/(男|女)性/, /\d+\s*歲/, /\d+\s*公分/, /公斤/, /已婚|未婚|單身/, /出生日期/, /年次/, /印尼|越南|馬來西亞|菲律賓|泰國/, /最近一份工作在.*擔任/])
      assert.ok(!re.test(text), `匯出內容不應含 ${re}`);
  });
  it('資料庫除受限的自傳欄位外，不保存敏感資料', () => {
    const db = new DatabaseSync(dbPath);
    const rows = db.prepare('SELECT name,phone,email,residence,desired_salary,education,skills,certs,languages,self_intro,screening_answer,warnings FROM submissions').all() as Array<Record<string, string>>;
    db.close();
    const text = rows.map((r) => Object.values(r).join(' ')).join('\n');
    assert.ok(!/(男|女)性|\d+\s*歲|公斤|已婚|未婚|出生日期|年次/.test(text));
  });
});

describe('人工資料保護', () => {
  it('重新匯入（重跑）不會覆蓋專員的決定與備註', () => {
    const key = out.candidates[0].key;
    const db = openDb(dbPath);
    db.prepare("INSERT OR REPLACE INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES (?, '備取', '手打理由', '手打備註', '2026-10-05T09:00:00+08:00')").run(key);
    db.close();
    importDir(MAIL_DIR, dbPath);
    const db2 = openDb(dbPath);
    const r = db2.prepare('SELECT decision, reason, note FROM manual_review WHERE candidate_key = ?').get(key) as Record<string, string>;
    db2.close();
    assert.deepEqual({ ...r }, { decision: '備取', reason: '手打理由', note: '手打備註' });
  });
});
