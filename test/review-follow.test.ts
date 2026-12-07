// #39 覆核決定跟著人：在「重複與修正」改電話／Email、合併、取消合併後，進面試等決定不可變成「未決定」，也不可跑到別人身上。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { listDecisions } from '../src/dupes.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { listCandidates, saveReview } from '../src/review.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');

interface M { name: string; phone: string; email: string; company: string; start: string; edu: string }
const mail = (m: M): string =>
  `From: ${m.email} <${m.email}>\r\nTo: hr@example.com\r\nSubject: 應徵Java 後端工程師－${m.name}\r\nDate: Fri, 02 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：${m.edu}\n工作經歷：\n・${m.start}～2023/12　${m.company}　Java 工程師（全職）\n   1. 開發 API\n專長：SQL\n手機：${m.phone}\nEmail：${m.email}\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;
const put = (file: string, m: M): void => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, file), mail(m));
};
const EDU = '某某大學 資訊工程學系 學士（2018 畢）';

let server: ReturnType<typeof createReviewServer>;
let base = '';
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-By': 'recruit-ui' }, body: JSON.stringify(body) });
const shaOf = (email: string): string => withDb((db) => (db.prepare('SELECT e.sha256 s FROM emails e JOIN submissions x ON x.file = e.file WHERE x.email = ?').get(email) as { s: string }).s);
const rowsOf = (name: string) => withDb(listCandidates).filter((c) => c.name === name);
const review = (key: string, decision: string, reason: string, replied = false) => withDb((db) => assert.ok(saveReview(db, { key, decision, reason, replied }).ok));

before(async () => {
  // 陳一：只有 Email（之後在「重複與修正」補上電話 → 候選人鍵由 Email 改成電話）
  put('c1.eml', { name: '陳一', phone: '', email: 'c1@example.com', company: '甲公司', start: '2019/01', edu: EDU });
  // 林二：兩封履歷電話、Email 都不同 → 人工合併後才標決定，再取消合併
  put('n1.eml', { name: '林二', phone: '0955000001', email: 'n1@example.com', company: '乙公司', start: '2019/04', edu: EDU });
  put('n2.eml', { name: '林二', phone: '0955000002', email: 'n2@example.com', company: '乙公司', start: '2019/04', edu: EDU });
  // 周三／周小三：共用電話被自動合併 → 標決定後判定「不是同一人」拆開
  put('s1.eml', { name: '周三', phone: '0966000001', email: 's1@example.com', company: '丙公司', start: '2018/01', edu: '丁大學 資管系 學士（2017 畢）' });
  put('s2.eml', { name: '周小三', phone: '0966000001', email: 's2@example.com', company: '丁公司', start: '2017/05', edu: '戊大學 外文系 學士（2016 畢）' });
  // 吳四／吳四B：各自有覆核；把吳四B 的電話改成吳四的 → 合併到已有決定的人
  put('w1.eml', { name: '吳四', phone: '0977000001', email: 'w1@example.com', company: '戊公司', start: '2018/06', edu: EDU });
  put('w2.eml', { name: '吳四', phone: '0977000002', email: 'w2@example.com', company: '己公司', start: '2016/02', edu: '庚大學 企管系 學士（2014 畢）' });
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('#39 修正電話／Email 後，覆核決定跟著人', () => {
  it('補上電話：候選人鍵改變，進面試、理由、已回覆都還在，並記入覆核歷史', async () => {
    const [c] = rowsOf('陳一');
    assert.match(c.key, /c1@example\.com/);
    review(c.key, '進面試', '經歷符合', true);
    const r = await post('/api/fix', { sha: shaOf('c1@example.com'), field: 'phone', value: '0988000001', reason: '履歷內文漏抓電話' });
    assert.equal(r.status, 200);
    const [n] = rowsOf('陳一');
    assert.match(n.key, /0988000001/);
    assert.deepEqual([n.decision, n.reason, !!n.repliedAt], ['進面試', '經歷符合', true]);
    const log = withDb((db) => db.prepare('SELECT note FROM review_log WHERE candidate_key = ?').all(n.key) as Array<{ note: string }>);
    assert.ok(log.some((l) => /識別資料變更/.test(l.note)));
  });
  it('還原修正（電話改回空白）：決定再跟回 Email 鍵', async () => {
    await post('/api/fix', { sha: shaOf('c1@example.com'), field: 'phone', value: '', reason: '' });
    const [n] = rowsOf('陳一');
    assert.match(n.key, /c1@example\.com/);
    assert.equal(n.decision, '進面試');
  });
  it('改電話後和另一位已有決定的人合併：不蓋掉對方的決定，只在備註註明一次；重新匯入不重複寫', async () => {
    const [a, b] = rowsOf('吳四').sort((x, y) => x.key.localeCompare(y.key));
    review(a.key, '進面試', '年資足');
    review(b.key, '不適合', '技能不符');
    const r = await post('/api/fix', { sha: shaOf('w2@example.com'), field: 'phone', value: '0977000001', reason: '同一人，電話打錯' });
    assert.equal(r.status, 200);
    const rows = rowsOf('吳四');
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].decision, rows[0].reason], ['進面試', '年資足']);
    assert.match(rows[0].note, /合併前另一份履歷標示：不適合，理由：技能不符/);
    importInbox(dbPath);
    const again = rowsOf('吳四')[0].note;
    assert.equal(again.split('合併前另一份履歷標示').length - 1, 1, '重新匯入不會再寫一次');
  });
});

describe('#39 取消合併：合併期間的決定複製到拆開後的每一筆', () => {
  it('合併後標「備取」→ 取消合併 → 兩筆都是備取，備註寫明複製來源', async () => {
    const r = await post('/api/dup-action', { action: 'same', shaA: shaOf('n1@example.com'), shaB: shaOf('n2@example.com') });
    assert.equal(r.status, 200);
    const merged = rowsOf('林二');
    assert.equal(merged.length, 1);
    review(merged[0].key, '備取', '待主管看');
    const id = withDb(listDecisions).decisions.find((d) => d.decision === 'same' && d.a.startsWith('林二'))!.id;
    assert.equal((await post('/api/dup-action', { action: 'undo', id })).status, 200);
    const split = rowsOf('林二');
    assert.equal(split.length, 2);
    assert.deepEqual(split.map((x) => x.decision), ['備取', '備取']);
    assert.ok(split.some((x) => /取消合併：複製自/.test(x.note)));
    importInbox(dbPath);
    assert.equal(withDb((db) => db.prepare("SELECT COUNT(*) n FROM review_log WHERE note LIKE '取消合併：複製%'").get() as { n: number }).n, 1, '重新匯入不重複複製');
  });
  it('判定「不是同一人」拆開：決定只留給原本那位，不複製給另一人', async () => {
    const [m] = rowsOf('周三').length ? rowsOf('周三') : rowsOf('周小三');
    review(m.key, '進面試', '經歷符合');
    const r = await post('/api/dup-action', { action: 'different', shaA: shaOf('s1@example.com'), shaB: shaOf('s2@example.com'), note: '家人共用電話' });
    assert.equal(r.status, 200);
    const all = withDb(listCandidates).filter((c) => c.phone === '0966000001');
    assert.equal(all.length, 2);
    assert.equal(all.filter((c) => c.decision === '進面試').length, 1);
  });
});
