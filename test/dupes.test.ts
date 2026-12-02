// 疑似重複與人工修正：系統只建議；合併、不是同一人、修正都由人決定，重新匯入不會消失，可取消、可還原。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb, writeAll } from '../src/db.ts';
import type { IngestResult } from '../src/ingest.ts';
import { carryReview, listDecisions, listFixTargets, recordDecision, saveCorrection, suggestions, undoDecision, correctionLog } from '../src/dupes.ts';
import { listJudgements } from '../src/judgements.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { buildReport } from '../src/report.ts';
import { listResumes } from '../src/resumes.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');

interface M { name: string; job: string; phone: string; email: string; edu: string; company: string; start?: string; type?: string; date?: string }
const mail = (m: M): string =>
  `From: ${m.email} <${m.email}>\r\nTo: hr@example.com\r\nSubject: 應徵${m.job}－${m.name}\r\nDate: ${m.date ?? 'Fri, 02 Oct 2026 10:00:00 +0800'}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：${m.edu}\n工作經歷：\n・${m.start ?? '2020/01'}～2023/12　${m.company}　Java 工程師（${m.type ?? '全職'}）\n   1. 開發 API\n專長：SQL\n手機：${m.phone}\nEmail：${m.email}\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;
const put = (file: string, m: M): void => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, file), mail(m));
};
const EDU = '某某大學 資訊工程學系 學士（2018 畢）';

let server: ReturnType<typeof createReviewServer>;
let base = '';
const sha = (name: string, job: string): string => {
  const db = openDb(dbPath);
  const r = db.prepare('SELECT e.sha256 s FROM emails e JOIN submissions x ON x.file = e.file WHERE x.name = ? AND x.job_code = ?').get(name, job) as { s: string };
  db.close();
  return r.s;
};
const shaByPhone = (phone: string): string => withDb((db) => (db.prepare('SELECT e.sha256 s FROM emails e JOIN submissions x ON x.file = e.file WHERE x.phone = ?').get(phone) as { s: string }).s);
const post = (path: string, body: unknown, headers: Record<string, string> = { 'X-Requested-By': 'recruit-ui' }) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const byPhone = (phone: string) => withDb((db) => db.prepare('SELECT * FROM candidates WHERE phone = ?').all(phone) as Array<Record<string, unknown>>);
const candidates = (name: string) => withDb((db) => db.prepare('SELECT * FROM candidates WHERE name = ? ORDER BY job_code').all(name) as Array<Record<string, unknown>>);

before(async () => {
  // 張三：同名＋同學歷＋同公司同起始年月，但電話與 Email 不同、投不同職缺 → 疑似同一人（中度）
  put('z1.eml', { name: '張三', job: 'Java 後端工程師', phone: '0911000001', email: 'z1@example.com', edu: EDU, company: '甲公司' });
  put('z2.eml', { name: '張三', job: '前端工程師', phone: '0911000002', email: 'z2@example.com', edu: EDU, company: '甲公司' });
  // 李四：只有姓名相同
  put('l1.eml', { name: '李四', job: 'Java 後端工程師', phone: '0922000001', email: 'l1@example.com', edu: '甲大學 機械系 學士（2015 畢）', company: '乙公司', start: '2016/03' });
  put('l2.eml', { name: '李四', job: '系統分析師', phone: '0922000002', email: 'l2@example.com', edu: '乙大學 企管系 學士（2019 畢）', company: '丙公司', start: '2019/08' });
  // 王五：同電話（共用）→ 自動合併；之後會被人工判定「不是同一人」
  put('w1.eml', { name: '王五', job: 'Java 後端工程師', phone: '0933000001', email: 'w1@example.com', edu: '丁大學 資管系 學士（2017 畢）', company: '丁公司', start: '2018/01' });
  put('w2.eml', { name: '王小五', job: 'Java 後端工程師', phone: '0933000001', email: 'w2@example.com', edu: '戊大學 外文系 學士（2016 畢）', company: '戊公司', start: '2017/05' });
  // 趙六：同職缺、電話與 Email 都不同，但同名同學歷同公司同起始年月 → 疑似（同職缺）
  put('t1.eml', { name: '趙六', job: 'Java 後端工程師', phone: '0944000001', email: 't1@example.com', edu: EDU, company: '己公司', start: '2019/04' });
  put('t2.eml', { name: '趙六', job: 'Java 後端工程師', phone: '0944000009', email: 't2@example.com', edu: EDU, company: '己公司', start: '2019/04' });
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
// 先關伺服器（它握著資料庫檔案），再刪暫存資料夾
after(async () => { await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

describe('疑似重複建議', () => {
  it('電話相同的人已自動合併，不會出現在建議裡', () => {
    assert.equal(byPhone('0933000001').length, 1, '王五與王小五共用電話，自動併入同一位候選人');
    assert.equal(byPhone('0933000001')[0].submission_count, 2);
    const s = withDb(suggestions);
    assert.ok(!s.some((x) => x.a.name === '王五' || x.b.name === '王五'));
  });
  it('張三（姓名＋學歷＋經歷相同、聯絡方式不同、不同職缺）→ 疑似；趙六（同職缺）→ 疑似', () => {
    const s = withDb(suggestions);
    const z = s.find((x) => x.a.name === '張三')!;
    assert.equal(z.level, 'medium');
    assert.equal(z.sameJob, false);
    assert.ok(z.basis.some((b) => b.includes('學歷相同')) && z.basis.some((b) => b.includes('相同的工作經歷')));
    assert.ok(z.conflicts.includes('電話不同') && z.conflicts.includes('Email 不同'));
    assert.equal(s.find((x) => x.a.name === '趙六')?.sameJob, true);
  });
  it('李四（只有姓名相同）→ 只列為「僅姓名相同」，不建議合併', () => {
    const l = withDb(suggestions).find((x) => x.a.name === '李四')!;
    assert.equal(l.level, 'name_only');
    assert.ok(l.conflicts.includes('學歷不同'));
  });
  it('系統不會自己合併：建議還在、候選人數不變', () => {
    assert.equal(candidates('張三').length, 2);
    assert.equal(candidates('李四').length, 2);
  });
});

describe('確認同一人（跨職缺）→ 合併成一位、可取消', () => {
  it('合併後履歷資料表只有一列、週報人數少 1、判定視為已投兩個職缺；候選人（人＋職缺）仍各自存在', async () => {
    const before = withDb((db) => ({ rows: listResumes(db).filter((r) => r.name === '張三').length, people: buildReport(db, { asOf: '2026-10-05' }).overview.people }));
    assert.equal(before.rows, 2);
    const r = await post('/api/dup-action', { action: 'same', shaA: sha('張三', 'J01'), shaB: sha('張三', 'J02'), note: '同一人換了門號', basis: ['姓名相同'] });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { rebuilt: boolean }).rebuilt, true);
    const after1 = withDb((db) => ({ rows: listResumes(db).filter((x) => x.name === '張三'), people: buildReport(db, { asOf: '2026-10-05' }).overview.people }));
    assert.equal(after1.rows.length, 1);
    assert.deepEqual(after1.rows[0].jobs.map((j) => j.code).sort(), ['J01', 'J02']);
    assert.equal(after1.people, before.people - 1);
    assert.equal(candidates('張三').length, 2, '不同職缺仍是各自的候選人，分開看');
    assert.ok(!withDb(suggestions).some((x) => x.a.name === '張三'), '合併後不再建議');
  });
  it('已投的職缺不會再被推薦（判定視為已投兩個職缺）', () => {
    const j = withDb(listJudgements);
    assert.ok(!j.recommended.some((r) => r.name === '張三' && ['J01', 'J02'].includes(r.targetJob)));
  });
  it('重新匯入不會洗掉人工判定', () => {
    importInbox(dbPath);
    assert.equal(withDb(listResumes).filter((r) => r.name === '張三').length, 1);
    assert.equal(withDb(listDecisions).decisions.filter((d) => d.decision === 'same').length >= 1, true);
  });
  it('取消合併 → 回到兩列，紀錄保留（合併、取消合併各一筆）', async () => {
    const id = withDb(listDecisions).decisions.find((d) => d.a.startsWith('張三'))!.id;
    const r = await post('/api/dup-action', { action: 'undo', id });
    assert.equal(r.status, 200);
    assert.equal(withDb(listResumes).filter((x) => x.name === '張三').length, 2);
    const labels = withDb(listDecisions).log.filter((l) => l.a.startsWith('張三')).map((l) => l.label);
    assert.ok(labels.includes('確認同一人並合併') && labels.includes('取消合併'));
  });
});

describe('判定「不是同一人」→ 阻止自動合併', () => {
  it('共用電話被自動合併的兩人，判定不是同一人後拆開；撤銷後又合併', async () => {
    assert.equal(byPhone('0933000001').length, 1);
    const r = await post('/api/dup-action', { action: 'different', shaA: sha('王五', 'J01'), shaB: sha('王小五', 'J01'), note: '家人共用電話' });
    assert.equal(r.status, 200);
    assert.equal(byPhone('0933000001').length, 2, '拆成兩位候選人');
    importInbox(dbPath);
    assert.equal(byPhone('0933000001').length, 2, '重新匯入仍然拆開');
    const id = withDb(listDecisions).decisions.find((d) => d.decision === 'different')!.id;
    await post('/api/dup-action', { action: 'undo', id });
    assert.equal(byPhone('0933000001').length, 1, '撤銷後恢復自動合併');
  });
});

describe('同職缺合併時，帶入先前的覆核決定', () => {
  it('趙六兩份履歷：先對其中一位標「備取」，合併後新候選人仍保有決定與理由，備註註明來源', async () => {
    const [a, b] = candidates('趙六');
    const keyB = (a.candidate_key as string) > (b.candidate_key as string) ? (a.candidate_key as string) : (b.candidate_key as string);
    withDb((db) => db.prepare("INSERT INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES (?, '備取', '年資略少', '', '2026-10-02T09:00:00+08:00')").run(keyB));
    const r = await post('/api/dup-action', { action: 'same', shaA: shaByPhone('0944000001'), shaB: shaByPhone('0944000009') });
    assert.equal(r.status, 200);
    const merged = candidates('趙六');
    assert.equal(merged.length, 1);
    assert.equal(merged[0].submission_count, 2);
    const m = withDb((db) => db.prepare('SELECT decision, reason, note FROM manual_review WHERE candidate_key = ?').get(merged[0].candidate_key as string)) as { decision: string; reason: string; note: string };
    assert.deepEqual([m.decision, m.reason], ['備取', '年資略少']);
    assert.match(m.note, /合併前另一份履歷標示/);
  });
  it('carryReview：新鍵已有不同決定時，不蓋掉，只在備註註明', () => {
    withDb((db) => {
      db.prepare("INSERT OR REPLACE INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES ('K-OLD', '不適合', '無經驗', '', '2026-10-02T09:00:00+08:00')").run();
      db.prepare("INSERT OR REPLACE INTO manual_review (candidate_key, decision, reason, note, updated_at) VALUES ('K-NEW', '進面試', '符合', '', '2026-10-03T09:00:00+08:00')").run();
      carryReview(db, ['K-OLD'], 'K-NEW');
      const n = db.prepare("SELECT decision, reason, note FROM manual_review WHERE candidate_key = 'K-NEW'").get() as { decision: string; reason: string; note: string };
      assert.deepEqual([n.decision, n.reason], ['進面試', '符合']);
      assert.match(n.note, /不適合.*無經驗/);
    });
  });
});

describe('人工修正', () => {
  it('修正時一定要寫原因；欄位限定；不存在的履歷被拒', () => {
    const s = sha('李四', 'J01');
    withDb((db) => {
      assert.equal(saveCorrection(db, { sha: s, field: 'phone', value: '0900000000', reason: '' }).ok, false);
      assert.equal(saveCorrection(db, { sha: s, field: 'autobiography', value: 'x', reason: '測' }).ok, false);
      assert.equal(saveCorrection(db, { sha: 'nope', field: 'phone', value: '1', reason: '測' }).ok, false);
      assert.equal(saveCorrection(db, { sha: s, field: 'exp:0:type', value: '亂寫', reason: '測' }).ok, false);
    });
  });
  it('改工作性質：兼職→正職，年資立即重算，系統原值保留；重新匯入仍套用', async () => {
    const s = sha('李四', 'J01');
    const ft = () => (candidates('李四').find((c) => c.job_code === 'J01')!.fulltime_months as number);
    const before = ft();
    assert.ok(before > 0, '原本是全職');
    let r = await post('/api/fix', { sha: s, field: 'exp:0:type', value: '兼職', reason: '履歷內文寫明是兼職' });
    assert.equal(r.status, 200);
    assert.equal(ft(), 0);
    importInbox(dbPath);
    assert.equal(ft(), 0, '重新匯入不會覆蓋人工修正');
    const t = withDb((db) => listFixTargets(db, '李四')).find((x) => x.sha === s)!;
    assert.deepEqual([t.experiences[0].type, t.experiences[0].original], ['兼職', '正職']);
    r = await post('/api/fix', { sha: s, field: 'exp:0:type', value: '', reason: '' });
    assert.equal(r.status, 200);
    assert.equal(ft(), before, '還原後回到系統值');
    assert.equal(withDb((db) => listFixTargets(db, '李四')).find((x) => x.sha === s)!.experiences[0].original, null);
  });
  it('改電話：新電話與別人相同 → 重新匯入後自動合併；修改前後的值與原因留下紀錄', async () => {
    const s = sha('李四', 'J01');
    const r = await post('/api/fix', { sha: s, field: 'phone', value: '0922000002', reason: '履歷上的電話打錯' });
    assert.equal(r.status, 200);
    const log = withDb(correctionLog).find((l) => l.field === '電話')!;
    assert.deepEqual([log.oldValue, log.newValue, log.reason], ['0922000001', '0922000002', '履歷上的電話打錯']);
    assert.equal(withDb(listResumes).filter((x) => x.name === '李四').length, 1, '兩位李四因電話相同被視為同一人（跨職缺）');
    await post('/api/fix', { sha: s, field: 'phone', value: '', reason: '' });
    assert.equal(withDb(listResumes).filter((x) => x.name === '李四').length, 2);
  });
});

describe('網頁 API 與安全', () => {
  it('GET /api/dups、/api/fix 可取得；分頁程式可載入', async () => {
    const d = (await (await fetch(`${base}/api/dups`)).json()) as { suggestions: unknown[]; decisions: unknown[]; log: unknown[] };
    assert.ok(Array.isArray(d.suggestions) && Array.isArray(d.decisions) && Array.isArray(d.log));
    assert.ok(((await (await fetch(`${base}/api/fix?q=趙六`)).json()) as unknown[]).length >= 1);
    assert.equal((await fetch(`${base}/web/dupes.js`)).status, 200);
  });
  it('寫入需要自訂標頭、且不能來自其他網站', async () => {
    const body = { action: 'different', shaA: 'a', shaB: 'b' };
    assert.equal((await post('/api/dup-action', body, {})).status, 403);
    assert.equal((await post('/api/dup-action', body, { 'X-Requested-By': 'recruit-ui', Origin: 'http://evil.example.com' })).status, 403);
    assert.equal((await post('/api/fix', { sha: 'a', field: 'phone', value: '1', reason: 'x' }, {})).status, 403);
  });
  it('錯誤輸入回 400：不存在的履歷、兩份相同、缺理由', async () => {
    assert.equal((await post('/api/dup-action', { action: 'same', shaA: 'x', shaB: 'y' })).status, 400);
    const s = sha('趙六', 'J01');
    assert.equal((await post('/api/dup-action', { action: 'same', shaA: s, shaB: s })).status, 400);
    assert.equal((await post('/api/fix', { sha: s, field: 'phone', value: '0900', reason: '' })).status, 400);
  });
  it('recordDecision / undoDecision 對不存在的資料不會出錯', () => {
    withDb((db) => {
      assert.equal(recordDecision(db, { action: 'same', shaA: 'x', shaB: 'y' }).ok, false);
      assert.equal(undoDecision(db, 99999).ok, false);
    });
  });
});

describe('匯入失敗時資料不會消失（整個交易還原）', () => {
  it('重建資料表時發生錯誤 → 原有的候選人與投遞原封不動', () => {
    const count = () => withDb((db) => (db.prepare('SELECT (SELECT COUNT(*) FROM candidates) c, (SELECT COUNT(*) FROM submissions) s, (SELECT COUNT(*) FROM evaluations) e').get() as { c: number; s: number; e: number }));
    const before = count();
    assert.ok(before.c > 0 && before.s > 0);
    const bad: IngestResult = { file: 'dup.eml', sha256: 's', subject: '', fromAddr: '', mailDate: null, kind: 'unknown' };
    assert.throws(() => withDb((db) => writeAll(db, [bad, bad], [], [])), /UNIQUE/);
    assert.deepEqual(count(), before);
  });
  it('共用同一支電話、被判定不是同一人的兩位候選人，鍵不會重複', () => {
    const keys = withDb((db) => (db.prepare("SELECT candidate_key FROM candidates WHERE phone = '0933000001'").all() as Array<{ candidate_key: string }>)).map((r) => r.candidate_key);
    assert.equal(new Set(keys).size, keys.length);
  });
});
