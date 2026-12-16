// 2026-12 問題清單修正的驗收：人工判定不是同一人、改派職缺的覆核紀錄、週報製表日與統計截止日、
// 詢問信不當成新履歷、「正職」與「全職」一致、婉拒草稿只複製未回覆。自製信件，不依賴範例信件。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { recordDecision, undoDecision } from '../src/dupes.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { buildReport } from '../src/report.ts';
import { listResumes } from '../src/resumes.ts';
import { listCandidates, saveReview } from '../src/review.ts';
import { createReviewServer } from '../src/server.ts';
import { stripQuoted } from '../src/ingest.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'f.db');
const dir = join(inboxDirOf(dbPath), '20261001000000');

interface M { name: string; job: string; phone: string; email: string; type?: string; date?: string; subject?: string; body?: string }
const mail = (m: M): string =>
  `From: ${m.email} <${m.email}>\r\nTo: hr@example.com\r\nSubject: ${m.subject ?? `應徵${m.job}－${m.name}`}\r\nDate: ${m.date ?? 'Fri, 02 Oct 2026 10:00:00 +0800'}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n` +
  (m.body ?? `您好。\n學歷：某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2020/01～2023/12　某公司　Java 工程師（${m.type ?? '全職'}）\n   1. 開發 API\n專長：SQL\n手機：${m.phone}\nEmail：${m.email}\n居住地：臺北市，隨時可上班。\n期望待遇：面議`) + '\r\n';
const put = (file: string, m: M): void => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, file), mail(m)); };
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const shaOf = (file: string): string => withDb((db) => (db.prepare('SELECT sha256 s FROM emails WHERE file LIKE ?').get(`%/${file}`) as { s: string }).s);
const rowsWithPhone = (phone: string) => withDb((db) => listResumes(db).filter((r) => r.phone === phone || r.jobs.some((j) => j.candidateKey.includes(phone))));
const J01 = 'Java 後端工程師', J02 = '前端工程師';

let server: ReturnType<typeof createReviewServer>;
let base = '';

before(async () => {
  // 王五、王小五：同職缺、共用電話 → 自動合併；第三封信同時連到兩人（同電話＋王小五的 Email）
  put('w1.eml', { name: '王五', job: J01, phone: '0933000001', email: 'w1@example.com' });
  put('w2.eml', { name: '王小五', job: J01, phone: '0933000001', email: 'w2@example.com', date: 'Sat, 03 Oct 2026 10:00:00 +0800' });
  put('w3.eml', { name: '王五', job: J01, phone: '0933000001', email: 'w2@example.com', date: 'Sun, 04 Oct 2026 10:00:00 +0800' });
  // 孫七、孫小七：投不同職缺、共用電話 → 履歷資料表與週報原本算同一人
  put('k1.eml', { name: '孫七', job: J01, phone: '0955000001', email: 'k1@example.com' });
  put('k2.eml', { name: '孫小七', job: J02, phone: '0955000001', email: 'k2@example.com' });
  // 正職／全職寫法
  put('t1.eml', { name: '正職甲', job: J01, phone: '0977000001', email: 't1@example.com', type: '正職' });
  put('t2.eml', { name: '全職乙', job: J01, phone: '0977000002', email: 't2@example.com', type: '全職' });
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('人工判定「不是同一人」：履歷資料表與週報都算兩人，重新匯入也不合回去', () => {
  it('判定前：共用電話的各自合併成一人', () => {
    assert.equal(rowsWithPhone('0933000001').length, 1);
    assert.equal(rowsWithPhone('0955000001').length, 1);
    assert.equal(withDb((db) => buildReport(db).overview.people), 4, '王五組 1＋孫七組 1＋正職甲＋全職乙');
  });
  it('判定後：履歷資料表兩列、週報兩人；經第三封信間接相連也不合併', () => {
    withDb((db) => {
      assert.equal(recordDecision(db, { action: 'different', shaA: shaOf('w1.eml'), shaB: shaOf('w2.eml') }).ok, true);
      assert.equal(recordDecision(db, { action: 'different', shaA: shaOf('k1.eml'), shaB: shaOf('k2.eml') }).ok, true);
    });
    importInbox(dbPath);
    const w = withDb((db) => db.prepare("SELECT candidate_key k, submission_count n FROM candidates WHERE phone = '0933000001' ORDER BY n DESC").all() as Array<{ k: string; n: number }>);
    assert.deepEqual(w.map((x) => x.n), [2, 1], '第三封信只跟其中一人合併');
    assert.equal(rowsWithPhone('0933000001').length, 2);
    assert.equal(rowsWithPhone('0955000001').length, 2, '投不同職缺的也分成兩人');
    assert.equal(withDb((db) => buildReport(db).overview.people), 6);
    const other = withDb((db) => db.prepare("SELECT other_jobs FROM candidates WHERE name = '孫七'").get() as { other_jobs: string });
    assert.equal(other.other_jobs, '[]', '不再標示「同一人亦投其他職缺」');
  });
  it('重新匯入仍是兩人；撤銷判定後恢復合併', () => {
    importInbox(dbPath);
    assert.equal(rowsWithPhone('0955000001').length, 2);
    withDb((db) => {
      const ids = db.prepare("SELECT id FROM dup_decisions WHERE active = 1 AND decision = 'different'").all() as Array<{ id: number }>;
      for (const x of ids) assert.equal(undoDecision(db, x.id).ok, true);
    });
    importInbox(dbPath);
    assert.equal(rowsWithPhone('0955000001').length, 1);
    assert.equal(rowsWithPhone('0933000001').length, 1);
  });
});

describe('「正職」與「全職」寫法結果一致', () => {
  it('兩種寫法都算明載正職，年資相同，都不標「正職待確認」', () => {
    const r = withDb((db) => db.prepare(`SELECT c.name, c.fulltime_months m, c.fulltime_tentative_count t, x.employment_type et, x.type_basis tb
      FROM candidates c JOIN experiences x ON x.submission_id = c.primary_submission_id WHERE c.name IN ('正職甲', '全職乙') ORDER BY c.name`).all() as Array<Record<string, unknown>>);
    assert.equal(r.length, 2);
    for (const x of r) assert.deepEqual([x.et, x.tb, x.t], ['正職', 'declared', 0], String(x.name));
    assert.equal(r[0].m, r[1].m);
  });
});

describe('改派職缺：保留原職缺的覆核紀錄供查閱，新職缺是待覆核', () => {
  it('職缺對應改變後，新職缺沒有決定，畫面列出原職缺的「面試」紀錄', () => {
    put('r1.eml', { name: '周八', job: J01, phone: '0966000001', email: 'r1@example.com' });
    importInbox(dbPath);
    withDb((db) => assert.equal(saveReview(db, { key: 'J01:0966000001', decision: '面試', reason: 'Java 經歷完整' }).ok, true));
    // 同一封信改成對應到前端工程師（例如評分設定改了對應關鍵字），重新匯入
    put('r1.eml', { name: '周八', job: J02, phone: '0966000001', email: 'r1@example.com' });
    importInbox(dbPath);
    const c = withDb((db) => listCandidates(db).find((x) => x.name === '周八'))!;
    assert.equal(c.jobCode, 'J02');
    assert.equal(c.decision, null, '不自動沿用原先的「面試」');
    assert.deepEqual(c.previousReviews.map((p) => [p.jobCode, p.decision, p.reason]), [['J01', '面試', 'Java 經歷完整']]);
    const old = withDb((db) => db.prepare("SELECT decision FROM manual_review WHERE candidate_key = 'J01:0966000001'").get() as { decision: string });
    assert.equal(old.decision, '面試', '人工表原紀錄保留');
  });
});

describe('詢問是否收到履歷的信不新增候選人', () => {
  const before0 = () => withDb((db) => ({ c: (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n, s: (db.prepare('SELECT COUNT(*) n FROM submissions').get() as { n: number }).n }));
  it('只留新寫的部分：引用行、「寫道：」與原始郵件之後都去掉', () => {
    assert.equal(stripQuoted('請問有收到嗎？\n\n王五 於 2026/10/1 寫道：\n> 學歷：某大學').trim(), '請問有收到嗎？');
    assert.equal(stripQuoted('請問有收到嗎？\n-----Original Message-----\n學歷：某大學').trim(), '請問有收到嗎？');
    assert.equal(stripQuoted('您好\n> 工作經歷：某公司\n謝謝').replace(/\n+/g, '|'), '您好|謝謝');
  });
  it('回信引用了原履歷（內文含學歷、經歷）、或沒有 Re: 但寫了「是否收到」→ 應徵者詢問，候選人與履歷件數不變', () => {
    const n0 = before0();
    const quoted = `您好，請問有收到我上週寄的履歷嗎？謝謝。\n\n周八 於 2026/10/02 寫道：\n> 學歷：某大學 資訊工程學系 學士（2018 畢）\n> 工作經歷：\n> ・2020/01～2023/12　某公司　Java 工程師（全職）\n> 手機：0966000001`;
    put('q1.eml', { name: '周八', job: J02, phone: '0966000001', email: 'r1@example.com', subject: `Re: 應徵${J02}－周八`, date: 'Mon, 05 Oct 2026 09:00:00 +0800', body: quoted });
    const orig = `您好，想確認是否收到我的履歷？\n\n-----Original Message-----\n學歷：某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2020/01～2023/12　某公司　Java 工程師（全職）\n手機：0966000001`;
    put('q2.eml', { name: '周八', job: J02, phone: '0966000001', email: 'r1@example.com', subject: `應徵${J02}－周八`, date: 'Mon, 05 Oct 2026 10:00:00 +0800', body: orig });
    importInbox(dbPath);
    const kinds = withDb((db) => db.prepare("SELECT kind FROM emails WHERE file LIKE '%/q_.eml' ORDER BY file").all() as Array<{ kind: string }>);
    assert.deepEqual(kinds.map((k) => k.kind), ['candidate_inquiry', 'candidate_inquiry']);
    assert.deepEqual(before0(), n0, '不新增候選人，也不增加履歷件數');
  });
  it('一般自薦信即使寫了「請問」，內文有履歷內容仍是履歷', () => {
    put('q3.eml', { name: '新人丙', job: J01, phone: '0988000003', email: 'q3@example.com', body: `您好，請問貴公司還有缺嗎？以下是我的履歷。\n學歷：某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2020/01～2023/12　某公司　Java 工程師（全職）\n手機：0988000003\nEmail：q3@example.com` });
    importInbox(dbPath);
    assert.equal(withDb((db) => (db.prepare("SELECT kind FROM emails WHERE file LIKE '%/q3.eml'").get() as { kind: string }).kind), 'resume');
  });
});

describe('週報：製表日＝實際產生日；統計期間依統計截止日', () => {
  it('製表日跟著產生日期變；預設統計截止日＝設定的基準日', () => {
    const a = withDb((db) => buildReport(db, { now: new Date('2026-12-04T03:00:00Z') }));
    const b = withDb((db) => buildReport(db, { now: new Date('2026-12-05T03:00:00Z') }));
    assert.deepEqual([a.generatedAt, b.generatedAt], ['2026-12-04', '2026-12-05']);
    assert.deepEqual([a.asOf, a.weekStart, a.weekEnd], ['2026-10-05', '2026-09-28', '2026-10-04']);
  });
  it('API 可指定統計截止日；格式不對回 400；主管版標示統計期間與製表日', async () => {
    const j = (await (await fetch(`${base}/api/report?asOf=2026-10-12`)).json()) as { asOf: string; weekStart: string; weekEnd: string; generatedAt: string };
    assert.deepEqual([j.asOf, j.weekStart, j.weekEnd], ['2026-10-12', '2026-10-05', '2026-10-11']);
    assert.match(j.generatedAt, /^\d{4}-\d{2}-\d{2}$/);
    for (const bad of ['2026-13-01', '2026-02-30', '10/12', 'x']) assert.equal((await fetch(`${base}/api/report?asOf=${bad}`)).status, 400, bad);
    const html = await (await fetch(`${base}/report-manager.html?asOf=2026-10-12`)).text();
    assert.match(html, /統計期間：2026-10-05 ～ 2026-10-11（統計截止日 2026-10-12 前 7 天）　製表日：\d{4}-\d{2}-\d{2}/);
  });
});

describe('婉拒草稿：複製全部預設只複製尚未回覆的人', () => {
  it('信件草稿按鈕下方有「已回覆」勾選，只送已回覆、不動決定', async () => {
    const { readFileSync } = await import('node:fs');
    const js = readFileSync(new URL('../src/web/judge.js', import.meta.url), 'utf8');
    assert.match(js, /\[draftBtn\(c, c\.decision\), repliedBox\(c\)\]/);
    assert.doesNotMatch(js, /function sendBtn/); // 每列寄信移除，只留草稿視窗裡的寄信（2026-12-16）
    // 寄信＝mailto 開本機郵件程式，系統不寄信（2026-12-16）
    assert.match(js, /'mailto:' \+ encodeURIComponent\(x\.to\)/);
    // 內文不放進 mailto（Windows 郵件會變亂碼），改複製到剪貼簿（2026-12-16）
    assert.doesNotMatch(js, /&body=/);
    assert.match(js, /navigator\.clipboard\.writeText/);
    // 按寄信後自動勾已回覆（2026-12-16）
    assert.match(js, /async function mailAndMark\(c, x\)[\s\S]*?JSON\.stringify\(\{ key: c\.key, replied: true \}\)/);
    assert.match(js, /JSON\.stringify\(\{ key: c\.key, replied: cb\.checked \}\)/);
  });
  it('給主管的名單「下載檔案」存成 PDF、不是 CSV（2026-12-16）', async () => {
    const js = await (await fetch(`${base}/web/judge.js`)).text();
    assert.match(js, /function tablePdf\(/);
    assert.match(js, /type: 'application\/pdf'/);
    assert.match(js, /'給主管的名單_' \+ [^\n]*'\.pdf'/);
    assert.doesNotMatch(js, /text\/csv/);
  });
  it('「複製全部…草稿」與人數已依使用者要求移除（2026-12-16）', async () => {
    const js = await (await fetch(`${base}/web/judge.js`)).text();
    assert.doesNotMatch(js, /textContent: '複製全部'/);
    assert.doesNotMatch(js, /含已回覆/);
    assert.doesNotMatch(js, /顯示 \$\{list\.length\}/);
  });
});

describe('面試信、備取信草稿（2026-12-11 依使用者要求，和婉拒信一樣只產草稿）', () => {
  it('只有標了該決定的人才有草稿；代入姓名與職缺、標示草稿、不寄信；決定改了就換成對應的信', async () => {
    const k = withDb((db) => (db.prepare('SELECT candidate_key k FROM candidates ORDER BY candidate_key LIMIT 1').get() as { k: string }).k);
    const get = async (d: string) => (await fetch(`${base}/api/decision-draft?decision=${encodeURIComponent(d)}&key=${encodeURIComponent(k)}`)).json() as Promise<{ ok: boolean; subject?: string; body?: string }>;
    withDb((db) => saveReview(db, { key: k, decision: '面試', reason: '測試' }));
    const iv = await get('面試');
    assert.ok(iv.ok);
    assert.match(iv.subject ?? '', /^面試邀約｜/);
    assert.match(iv.body ?? '', /^【草稿｜請您確認後自行寄出，系統不會自動寄送】/);
    assert.match(iv.body ?? '', /面試時間：（請填寫）/);
    assert.doesNotMatch(iv.body ?? '', /\{姓名\}|\{職缺\}/, '欄位都已代入');
    assert.equal((await get('備取')).ok, false, '標面試的人沒有備取信');
    const all = (await (await fetch(`${base}/api/decision-drafts?decision=${encodeURIComponent('面試')}`)).json()) as Array<{ key: string }>;
    assert.ok(all.some((x) => x.key === k));
    withDb((db) => saveReview(db, { key: k, decision: '備取', reason: '測試' }));
    const bk = await get('備取');
    assert.ok(bk.ok);
    assert.match(bk.subject ?? '', /^應徵進度通知｜/);
    assert.match(bk.body ?? '', /備取人選/);
    assert.equal((await get('面試')).ok, false);
    assert.equal((await get('亂寫')).ok, false);
    withDb((db) => saveReview(db, { key: k, decision: null, reason: '' }));
  });
});
