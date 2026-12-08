// #43 修正項目加「應徵職缺」「學歷」與經歷的公司／職稱／起訖；#44 履歷退回無法判斷郵件（2026-12-08）
// 都在「匯入時」套用（人工表以信件 sha256 為鍵），重新匯入不會消失；修正與退回都要理由、可還原、有紀錄。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { correctionLog, listFixTargets, saveCorrections } from '../src/dupes.ts';
import { listMails } from '../src/mails.ts';
import { saveManualResume } from '../src/manual-resume.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');

interface M { name: string; job: string; phone: string; email: string; company: string; start?: string }
const mail = (m: M): string =>
  `From: ${m.email} <${m.email}>\r\nTo: hr@example.com\r\nSubject: 應徵${m.job}－${m.name}\r\nDate: Fri, 02 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・${m.start ?? '2020/01'}～2023/12　${m.company}　Java 工程師（全職）\n   1. 開發 API\n專長：SQL\n手機：${m.phone}\nEmail：${m.email}\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;
const put = (file: string, m: M): void => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, file), mail(m));
};

let server: ReturnType<typeof createReviewServer>;
let base = '';
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const shaOf = (phone: string): string => withDb((db) => (db.prepare(`SELECT e.sha256 s FROM emails e WHERE e.file LIKE ?`).get(`%${phone}.eml`) as { s: string }).s);
const subOf = (phone: string) => withDb((db) => db.prepare('SELECT s.* FROM submissions s WHERE s.phone = ?').get(phone) as Record<string, unknown> | undefined);
const expsOf = (phone: string) => withDb((db) => db.prepare('SELECT x.* FROM experiences x JOIN submissions s ON s.id = x.submission_id WHERE s.phone = ? ORDER BY x.id').all(phone) as Array<Record<string, unknown>>);
const candOf = (phone: string) => withDb((db) => db.prepare('SELECT * FROM candidates WHERE phone = ?').all(phone) as Array<Record<string, unknown>>);
const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-By': 'recruit-ui' }, body: JSON.stringify(body) });

before(async () => {
  put('0955000001.eml', { name: '甲一', job: 'Java 後端工程師', phone: '0955000001', email: 'a1@example.com', company: '甲公司' });
  put('0955000002.eml', { name: '乙二', job: '行銷企劃', phone: '0955000002', email: 'b2@example.com', company: '乙公司' }); // 對應不到職缺
  put('0955000003.eml', { name: '丙三', job: 'Java 後端工程師', phone: '0955000003', email: 'c3@example.com', company: '丙公司', start: '2022/01' });
  put('0955000004.eml', { name: '丁四', job: 'Java 後端工程師', phone: '0955000004', email: 'd4@example.com', company: '丁公司' }); // 會被退回
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

describe('#43 修正應徵職缺、學歷、經歷', () => {
  it('應徵職缺：改成其他職缺後，新職缺是尚未覆核；紀錄顯示職缺名稱', async () => {
    const before = candOf('0955000001');
    assert.equal(before[0].job_code, 'J01');
    assert.equal((await post('/api/review', { key: before[0].candidate_key, decision: '進面試', reason: '條件符合' })).status, 200);
    const r = await post('/api/fix', { sha: shaOf('0955000001'), field: 'jobCode', value: 'J02', reason: '信件主旨寫錯，實際應徵前端' });
    assert.equal(r.status, 200, await r.clone().text());
    const now = candOf('0955000001');
    assert.equal(now.length, 1);
    assert.equal(now[0].job_code, 'J02');
    assert.equal(withDb((db) => db.prepare('SELECT decision FROM manual_review WHERE candidate_key = ?').get(now[0].candidate_key as string)), undefined, '新職缺不沿用原決定');
    const c = ((await (await fetch(`${base}/api/candidates`)).json()) as Array<{ key: string; previousReviews: Array<{ decision: string }> }>).find((x) => x.key === now[0].candidate_key)!;
    assert.equal(c.previousReviews[0]?.decision, '進面試', '原職缺的覆核紀錄列為僅供查閱');
    const log = withDb(correctionLog).find((l) => l.field === '應徵職缺')!;
    assert.equal(log.oldValue, 'Java 後端工程師');
    assert.equal(log.newValue, '前端工程師');
    assert.equal((await post('/api/fix', { sha: shaOf('0955000001'), field: 'jobCode', value: 'J99', reason: '測' })).status, 400, '不存在的職缺');
  });
  it('對應不到職缺的履歷改成正確職缺：提醒「無法對應職缺」消失、有判定', async () => {
    assert.equal(subOf('0955000002')!.job_code, null);
    assert.match(String(subOf('0955000002')!.warnings), /無法對應職缺/);
    assert.equal((await post('/api/fix', { sha: shaOf('0955000002'), field: 'jobCode', value: 'J07', reason: '其實是應徵行政' })).status, 200);
    assert.equal(subOf('0955000002')!.job_code, 'J07');
    assert.doesNotMatch(String(subOf('0955000002')!.warnings), /無法對應職缺/);
    assert.equal(candOf('0955000002')[0].job_code, 'J07');
  });
  it('學歷：每行一筆，第一行為最高學歷；可還原', async () => {
    const sha = shaOf('0955000003');
    assert.equal((await post('/api/fix', { sha, field: 'education', value: '甲大學 資工所 碩士\n 乙大學 資工系 學士 \n', reason: '附件履歷有碩士' })).status, 200);
    assert.deepEqual(JSON.parse(String(subOf('0955000003')!.education)), ['甲大學 資工所 碩士', '乙大學 資工系 學士']);
    const f = withDb((db) => listFixTargets(db, '丙三'))[0].fields.find((x) => x.field === 'education')!;
    assert.equal(f.kind, 'lines');
    assert.equal(f.original, '某某大學 資訊工程學系 學士（2018 畢）');
    assert.equal((await post('/api/fix', { sha, field: 'education', value: '', reason: '' })).status, 200);
    assert.deepEqual(JSON.parse(String(subOf('0955000003')!.education)), ['某某大學 資訊工程學系 學士（2018 畢）']);
  });
  it('經歷的公司／職稱／起訖一次儲存：重算月數；格式錯、沒原因都擋下；重新匯入仍保留；可整段還原', async () => {
    const sha = shaOf('0955000003');
    const x0 = expsOf('0955000003')[0];
    assert.equal(x0.start, '2022-01');
    const origMonths = x0.months;
    // 格式錯
    let r = await post('/api/fix', { sha, changes: [{ field: 'exp:0:start', value: '去年' }], reason: '測' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /起始年月/);
    // 沒原因
    r = await post('/api/fix', { sha, changes: [{ field: 'exp:0:company', value: '丙科技股份有限公司' }] });
    assert.equal(r.status, 400);
    // 一次改公司、起始、結束（仍在職）
    r = await post('/api/fix', { sha, changes: [{ field: 'exp:0:company', value: '丙科技股份有限公司' }, { field: 'exp:0:start', value: '2019年3月' }, { field: 'exp:0:end', value: '至今' }], reason: '電話確認後更正' });
    assert.equal(r.status, 200, await r.clone().text());
    let x = expsOf('0955000003')[0];
    assert.equal(x.company, '丙科技股份有限公司');
    assert.equal(x.start, '2019-03');
    assert.equal(x.ongoing, 1);
    assert.ok((x.months as number) > (origMonths as number), '起訖改了，月數重算');
    assert.match(String(x.notes), /人工修正公司、起始年月、結束年月/);
    const t = withDb((db) => listFixTargets(db, '丙三'))[0].experiences[0];
    assert.equal(t.end, '仍在職');
    assert.equal(t.originals.start, '2022-01');
    assert.equal(t.originals.title, null);
    assert.equal(withDb(correctionLog).filter((l) => l.field.startsWith('第 1 段經歷的')).length, 3);
    // 重新匯入不會消失
    importInbox(dbPath);
    assert.equal(expsOf('0955000003')[0].start, '2019-03');
    // 跟目前一樣：沒有要修改的內容
    assert.equal(withDb((db) => saveCorrections(db, { sha, changes: [{ field: 'exp:0:start', value: '2019-03' }], reason: '測' })).ok, true, '已修正過的欄位再存一次同樣的值可以（更新原因）');
    assert.equal(withDb((db) => saveCorrections(db, { sha, changes: [{ field: 'exp:0:title', value: x.title as string }], reason: '測' })).ok, false);
    // 整段還原
    r = await post('/api/fix', { sha, changes: ['company', 'start', 'end'].map((p) => ({ field: `exp:0:${p}`, value: '' })), reason: '' });
    assert.equal(r.status, 200);
    x = expsOf('0955000003')[0];
    assert.equal(x.company, '丙公司');
    assert.equal(x.start, '2022-01');
    assert.equal(x.months, origMonths);
  });
});

describe('#44 履歷退回無法判斷郵件', () => {
  it('理由必填；退回後不是履歷、列在郵件匣；重新匯入仍是退回；覆核紀錄保留；改回後再對上', async () => {
    const sha = shaOf('0955000004');
    const key = candOf('0955000004')[0].candidate_key as string;
    assert.equal((await post('/api/review', { key, decision: '備取', reason: '先保留' })).status, 200);
    assert.equal((await post('/api/resume-return', { sha256: sha, reason: '  ' })).status, 400);
    const r = await post('/api/resume-return', { sha256: sha, reason: '是廣告信，不是履歷' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).rebuilt, true);
    assert.equal(candOf('0955000004').length, 0, '不再是候選人');
    const m = withDb(listMails).inbox.find((x) => x.sha256 === sha)!;
    assert.ok(m, '列在無法判斷郵件');
    assert.match(m.returnedNote!, /從履歷退回（理由：是廣告信，不是履歷）/);
    assert.equal(withDb((db) => (db.prepare('SELECT decision FROM manual_review WHERE candidate_key = ?').get(key) as { decision: string }).decision), '備取', '覆核紀錄不刪');
    importInbox(dbPath);
    assert.equal(candOf('0955000004').length, 0, '重新匯入仍是退回');
    // 退回的信不能再用「轉成履歷」，要用「改回履歷」
    assert.equal(withDb((db) => saveManualResume(db, { sha256: sha, name: '丁四', phone: '0955000004', jobCode: 'J01', channel: '自薦', reason: '測' })).ok, false);
    assert.equal((await post('/api/resume-return', { action: 'undo', sha256: sha, reason: '' })).status, 400);
    assert.equal((await post('/api/resume-return', { action: 'undo', sha256: sha, reason: '再看一次，是履歷' })).status, 200);
    const back = candOf('0955000004');
    assert.equal(back.length, 1);
    assert.equal(back[0].candidate_key, key);
    assert.equal(withDb((db) => (db.prepare('SELECT decision FROM manual_review WHERE candidate_key = ?').get(key) as { decision: string }).decision), '備取');
    const log = withDb((db) => db.prepare('SELECT action, reason FROM resume_as_mail_log ORDER BY id').all() as Array<{ action: string; reason: string }>);
    assert.deepEqual(log.map((l) => l.action), ['return', 'undo']);
  });
  it('人工轉入的履歷不從這裡退回；不是履歷的信不能退回；要有 recruit-ui 標頭', async () => {
    const sha = shaOf('0955000001');
    withDb((db) => db.prepare(`INSERT INTO mail_as_resume (sha256, name, job_code, channel, reason, decided_at) VALUES (?, '甲一', 'J02', '自薦', '測', '2026-12-08T00:00:00+08:00')`).run(sha));
    const r = await post('/api/resume-return', { sha256: sha, reason: '測' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /人工轉入/);
    withDb((db) => db.prepare('DELETE FROM mail_as_resume WHERE sha256 = ?').run(sha));
    assert.equal((await post('/api/resume-return', { sha256: 'f'.repeat(64), reason: '測' })).status, 400);
    const f = await fetch(`${base}/api/resume-return`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sha256: sha, reason: '測' }) });
    assert.equal(f.status, 403);
  });
  it('畫面：修正表單有應徵職缺、學歷、經歷各欄與退回按鈕；郵件匣有「改回履歷」', async () => {
    const js = await (await fetch(`${base}/web/dupes.js`)).text();
    assert.match(js, /退回無法判斷郵件/);
    assert.match(js, /const base = x\.base \|\| \('exp:' \+ x\.index\);/);
    assert.match(js, /field: base \+ ':' \+ k/);
    assert.match(js, /＋ 新增一段經歷/); // F1：可新增經歷
    assert.match(js, /f\.kind === 'job'/);
    const mj = await (await fetch(`${base}/web/mails.js`)).text();
    assert.match(mj, /改回履歷/);
    assert.match(mj, /if\(m\.returnedNote\)return backBtn\(m\);/);
  });
});
