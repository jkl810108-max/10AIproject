// 驗收問題 F1–F6（2026-12-08）：年資無法計算顯示「待確認」並可人工補經歷、居住地縣市辨識、覆核儲存提示與捲動、
// 週報非履歷信件不重複、搜尋框姓名支援「|」、進階搜尋顯示職缺名稱。全部用虛構信件，不碰正式資料庫。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { listFixTargets } from '../src/dupes.ts';
import { computeFlags, countyOf } from '../src/flags.ts';
import type { JudgeView } from '../src/judge.ts';
import { TENURE_FREE_TEXT, tenureText } from '../src/lib/exp.ts';
import { JOBS } from '../src/lib/jobs.ts';
import { saveManualResume } from '../src/manual-resume.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { buildReport, mailLines } from '../src/report.ts';
import { quickSearch } from '../src/search.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');
const batch = (): string => { const d = join(inboxDirOf(dbPath), '20261001000000'); mkdirSync(d, { recursive: true }); return d; };

// 一般履歷（逐段經歷）
const resume = (name: string, phone: string, email: string, residence: string): string =>
  `From: ${email} <${email}>\r\nTo: hr@example.com\r\nSubject: 應徵Java 後端工程師－${name}\r\nDate: Fri, 02 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某某大學 資訊工程學系 學士（2018 畢）\n工作經歷：\n・2020/01～2023/12　甲公司　Java 工程師（全職）\n   1. 開發 API\n專長：SQL\n手機：${phone}\nEmail：${email}\n居住地：${residence}，隨時可上班。\n期望待遇：面議\r\n`;
// 經歷只有敘述文字（沒有「公司 ｜ 職稱＋起訖年月」可逐段整理）、系統認不出是履歷的信：人工轉成履歷後，經歷是敘述文字
const freeTextMail = `From: notifications@example.test\r\nTo: hr@example.com\r\nSubject: 平台通知 周測試\r\nDate: Fri, 02 Oct 2026 09:15:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n平台通知\n姓名 | 周測試\nEmail | zhou.test@example.com\n居住地 | 新北新店\n■ 工作經歷\n2024 年初加入松丘資訊擔任初級後端工程師至今，使用 Java 17、Spring Boot、PostgreSQL 開發客服工單 API，用 JUnit 5 撰寫單元測試。\r\n`;

let server: ReturnType<typeof createReviewServer>;
let base = '';
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-By': 'recruit-ui' }, body: JSON.stringify(body) });
const get = async (path: string) => (await fetch(`${base}${path}`)).json();
let freeSha = '';

before(async () => {
  const d = batch();
  writeFileSync(join(d, 'r1.eml'), resume('王測一', '0955100001', 'w1@example.com', '臺北市'));
  writeFileSync(join(d, 'r2.eml'), resume('李測二', '0955100002', 'l2@example.com', '高雄市'));
  writeFileSync(join(d, 'free.eml'), freeTextMail);
  importInbox(dbPath);
  freeSha = withDb((db) => (db.prepare("SELECT sha256 s FROM emails WHERE file LIKE '%free.eml'").get() as { s: string }).s);
  const r = withDb((db) => saveManualResume(db, { sha256: freeSha, name: '周測試', phone: '', email: 'zhou.test@example.com', jobCode: 'J01', channel: 'A人力銀行', reason: '測試：人工轉成履歷' }));
  assert.ok(r.ok, JSON.stringify(r));
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

describe('F1 年資無法判斷時顯示「待確認」，並可人工補經歷', () => {
  it('tenureText：敘述文字＝待確認；真的沒有正職經歷仍是 0', () => {
    assert.equal(tenureText({ months: 0, unknownCount: 0, tentativeCount: 0, freeText: true }), TENURE_FREE_TEXT);
    assert.equal(tenureText({ months: 0, unknownCount: 0, tentativeCount: 0 }), '0');
    assert.equal(tenureText({ months: 0, unknownCount: 0, tentativeCount: 0, freeText: false }), '0');
  });
  it('履歷資料表、比較表：經歷為敘述文字者顯示「待確認」，一般履歷照算', async () => {
    const res = await get('/api/resumes') as Array<{ name: string; fulltime: string; fulltimeFreeText: boolean; key: string }>;
    const z = res.find((x) => x.name === '周測試');
    assert.ok(z, '人工轉入的履歷要在履歷資料表');
    assert.equal(z.fulltime, TENURE_FREE_TEXT);
    assert.equal(z.fulltimeFreeText, true);
    const w = res.find((x) => x.name === '王測一');
    assert.ok(w && w.fulltime !== TENURE_FREE_TEXT && w.fulltime !== '0', w?.fulltime);
    const cmp = await (await post('/api/compare', { keys: [z.key, (w as { key: string }).key] })).json() as { cols: Array<{ name: string; fulltime: string }> };
    assert.equal(cmp.cols.find((c) => c.name === '周測試')?.fulltime, TENURE_FREE_TEXT);
  });
  it('面試名單（主管版）也顯示「待確認」', async () => {
    const key = withDb((db) => (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '周測試'").get() as { k: string }).k);
    assert.equal((await post('/api/review', { key, decision: '進面試', reason: '測試' })).status, 200);
    const html = await (await fetch(`${base}/manager-list`)).text();
    assert.ok(html.includes(TENURE_FREE_TEXT), '主管名單的正職年資');
    assert.ok(!html.includes('zhou.test@example.com'), '主管名單不含 Email');
  });
  it('修正履歷欄位可新增一段經歷：年資與判定重新計算；可刪除還原', async () => {
    const t = withDb((db) => listFixTargets(db, '周測試'))[0];
    assert.equal(t.experiences.length, 0);
    assert.equal(t.nextNew, 0);
    assert.ok(t.freeText.includes('松丘資訊'), '帶出經歷原文，給「工作內容」預填');
    const judgeOf = async () => {
      const j = await get('/api/judgements') as { jobs: Array<{ code: string; rows: Array<{ name: string; status: string; must: Array<{ label: string; status: string }> }> }> };
      return j.jobs.find((x) => x.code === 'J01')?.rows.find((r) => r.name === '周測試');
    };
    const yearsOf = (r: Awaited<ReturnType<typeof judgeOf>>) => r?.must.find((m) => /年/.test(m.label))?.status;
    assert.equal(yearsOf(await judgeOf()), 'pending');
    // 缺起始年月：擋下
    const bad = await (await post('/api/fix', { sha: freeSha, changes: [{ field: 'newexp:0:company', value: '松丘資訊' }], reason: '補經歷' })).json();
    assert.equal(bad.ok, false);
    const parts = { company: '松丘資訊', title: '初級後端工程師', start: '2024/02', end: '2026/09', type: '正職', duties: t.freeText };
    const ok = await (await post('/api/fix', { sha: freeSha, changes: Object.entries(parts).map(([k, v]) => ({ field: `newexp:0:${k}`, value: v })), reason: '依履歷補上逐段經歷' })).json();
    assert.ok(ok.ok, JSON.stringify(ok));
    const res = await get('/api/resumes') as Array<{ name: string; fulltime: string }>;
    assert.equal(res.find((x) => x.name === '周測試')?.fulltime, '2年8個月');
    assert.equal(yearsOf(await judgeOf()), 'pass', '2024/02–2026/09 正職、工作內容有 Java → 2 年以上 Java 符合');
    const t2 = withDb((db) => listFixTargets(db, '周測試'))[0];
    assert.equal(t2.experiences.length, 1);
    assert.equal(t2.experiences[0].added, true);
    assert.equal(t2.experiences[0].base, 'newexp:0');
    assert.equal(t2.nextNew, 1);
    // 重新匯入不會消失
    importInbox(dbPath);
    assert.equal(withDb((db) => listFixTargets(db, '周測試'))[0].experiences.length, 1);
    // 刪除這段 → 回到敘述文字、待確認
    const del = await (await post('/api/fix', { sha: freeSha, changes: Object.keys(parts).map((k) => ({ field: `newexp:0:${k}`, value: '' })), reason: '' })).json();
    assert.ok(del.ok, JSON.stringify(del));
    const res2 = await get('/api/resumes') as Array<{ name: string; fulltime: string }>;
    assert.equal(res2.find((x) => x.name === '周測試')?.fulltime, TENURE_FREE_TEXT);
  });
});

describe('F2 居住地辨識縣市', () => {
  it('新北的各種寫法都認得；範圍外、認不出來的分開', () => {
    for (const s of ['新北板橋', '新北新店', 'Zhonghe, New Taipei', '新北市板橋區', '台北縣三重']) assert.equal(countyOf(s), '新北市', s);
    assert.equal(countyOf('台北市大安區'), '臺北市');
    assert.equal(countyOf('Taipei City'), '臺北市');
    assert.equal(countyOf('高雄市前鎮區'), '高雄市');
    assert.equal(countyOf('新竹縣竹北市'), '新竹縣');
    assert.equal(countyOf('板橋'), null);
    assert.equal(countyOf('火星'), null);
  });
  it('提醒：新北不提醒、範圍外提醒「較遠」、認不出來標「待確認」', () => {
    const job = JOBS.find((j) => j.code === 'J01');
    assert.ok(job);
    const v = (residence: string) => ({ residence, selfIntro: '', desiredLocation: '', availableDate: '隨時', firstReceivedAt: '2026-10-01T10:00:00+08:00', channels: ['A人力銀行'], desiredSalary: '面議' }) as unknown as JudgeView;
    const commute = (r: string) => computeFlags(v(r), job, '2026-10-05').filter((f) => f.kind === 'commute').map((f) => f.text);
    for (const r of ['新北板橋', '新北新店', 'Zhonghe, New Taipei', '新北市板橋區']) assert.deepEqual(commute(r), [], r);
    assert.match(commute('高雄市')[0] ?? '', /較遠/);
    assert.match(commute('Kaohsiung')[0] ?? '', /較遠/);
    assert.match(commute('火星基地')[0] ?? '', /待確認/);
  });
});

describe('F3 覆核儲存：錯誤訊息看得見、儲存後停在原位置', () => {
  const judge = readFileSync(join(ROOT, 'src', 'web', 'judge.js'), 'utf8');
  const common = readFileSync(join(ROOT, 'src', 'web', 'common.js'), 'utf8');
  it('備註視窗的錯誤寫在視窗內、不關窗；成功時保留捲動位置並跳出提示（每列的「覆核」欄已依使用者要求刪除，2026-12-11）', () => {
    assert.match(judge, /if \(!j\.ok\) \{ err\.textContent = j\.error; err\.hidden = false; ta\.focus\(\); return; \}/);
    assert.match(judge, /const keep = snapScroll\(\);\s*await load\(\);\s*restoreScroll\(keep\);/);
    assert.match(judge, /window\.toast\('已儲存' \+ lb \+ '：'/);
    assert.doesNotMatch(judge, /function reviewCell/, '面試／備取／不適合的決定欄已刪除');
    assert.match(common, /window\.toast=/);
  });
  it('後端：沒寫理由時回錯誤（前端才有訊息可顯示）', async () => {
    const key = withDb((db) => (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '王測一'").get() as { k: string }).k);
    const r = await (await post('/api/review', { key, decision: '不適合', reason: '' })).json();
    assert.equal(r.ok, false);
    assert.match(r.error, /理由/);
  });
});

describe('F4 週報非履歷信件每封只列一次', () => {
  it('同一封信同時有說明與「無法判斷」時只列一次；列數＝封數＝主管信的封數', () => {
    withDb((db) => {
      db.prepare("INSERT INTO emails (file, sha256, subject, from_addr, mail_date, kind) VALUES ('x/dup.eml', 'f4f4', 'A人力銀行應徵履歷【測試】', 'notifications@example.test', '2026-10-03T09:15:00+08:00', 'unknown')").run();
      db.prepare("INSERT INTO notices (file, type, summary, sender_name) VALUES ('x/dup.eml', 'unknown', '無法判斷類型：A人力銀行應徵履歷【測試】', 'A人力銀行')").run();
      const r = buildReport(db, { asOf: '2026-10-05' });
      assert.equal(r.notices.filter((n) => n.summary.includes('A人力銀行應徵履歷【測試】')).length, 1);
      assert.equal(r.notices.length, r.overview.nonResume);
      const mail = mailLines(r).join(' ');
      assert.ok(mail.includes(`非履歷信件 ${r.overview.nonResume} 封`), mail);
      db.prepare("DELETE FROM notices WHERE file = 'x/dup.eml'").run();
      db.prepare("DELETE FROM emails WHERE file = 'x/dup.eml'").run();
    });
  });
});

describe('F5 搜尋框姓名支援「|」', () => {
  it('「王測一 | 李測二」兩人都找到；符號前後有無空格結果相同', () => {
    withDb((db) => {
      const name = (k: string) => (db.prepare('SELECT name FROM candidates WHERE candidate_key = ?').get(k) as { name: string }).name;
      const a = new Set(quickSearch(db, '王測一 | 李測二').keys.map(name));
      const b = new Set(quickSearch(db, '王測一|李測二').keys.map(name));
      assert.deepEqual([...a].sort(), ['李測二', '王測一'].sort());
      assert.deepEqual([...b].sort(), [...a].sort());
      assert.deepEqual(quickSearch(db, '王測一').keys.map(name), ['王測一']);
    });
  });
});

describe('F6 職缺顯示名稱（進階搜尋已併入履歷資料庫，2026-12-11）', () => {
  it('履歷資料庫的職缺欄用職缺名稱', () => {
    const js = readFileSync(join(ROOT, 'src', 'web', 'resumes.js'), 'utf8');
    assert.match(js, /d\.jobs\.map\(j=>j\.title\)/);
    assert.ok(!/d\.jobs\.map\(j=>j\.code\)\.join/.test(js));
  });
});
