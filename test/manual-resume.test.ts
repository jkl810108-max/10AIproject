// 人工轉成履歷驗收：系統無法判斷的信，由專員確認後轉入履歷資料表；重新匯入保留、可改回、敏感欄位不存。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx, runImportInbox } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { MASK } from '../src/lib/sensitive.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'mr.db') };
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
let server: Server;
let base: string;

const row = (k: string, v: string): string => `<tr><td>${k}</td><td>${v}</td></tr>`;
const html = `<html><head><title>奇怪平台 金融版通知</title></head><body><table><tr><td>奇怪平台 ｜ 銀行合作通知</td><td>系統信件請勿直接回覆</td></tr>${row('我不會的項目', 'Kubernetes：沒有使用過。AWS：未曾部署。')}${row('應徵職務', 'Java後端工程師')}${row('姓名', '測小試')}${row('性別', '男')}${row('E-mail', 'shi@example.test')}${row('居住地', '新北板橋')}${row('擅長工具', 'Java、MySQL')}<tr><td colspan="2">■ 工作經歷</td></tr><tr><td colspan="2">某某科技 ｜ 後端工程師<br>2023/01–2026/09</td></tr>${row('總年資', '3 年')}${row('工作內容', '以 Java 開發訂單 API，重送時不會重複寫入。')}<tr><td colspan="2">■ 求職條件</td></tr>${row('希望待遇', '月薪 6 萬')}</table></body></html>`;
const eml = `From: =?utf-8?B?${Buffer.from('奇怪平台').toString('base64')}?= <noreply@odd.example>\r\nTo: hr@example.com\r\nSubject: =?utf-8?B?${Buffer.from('新版通知 測小試').toString('base64')}?=\r\nDate: Mon, 28 Sep 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(html).toString('base64')}\r\n`;

type Mails = { inbox: Array<{ sha256: string; kind: string; undoNote: string | null }>; converted: Array<{ sha256: string; name: string; jobCode: string; applied: boolean }> };
const mails = async (): Promise<Mails> => (await (await fetch(`${base}/api/mails`)).json()) as Mails;
const post = (body: unknown, headers: Record<string, string> = H) => fetch(`${base}/api/mail-to-resume`, { method: 'POST', headers, body: JSON.stringify(body) });
let sha = '';

before(async () => {
  const d = join(inboxDirOf(ctx.dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'odd.eml'), eml);
  assert.equal(runImportInbox(ctx).ok, true);
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('人工轉成履歷', () => {
  it('系統認不出的信列在無法判斷郵件，看原信附預填值（姓名、Email、職缺）', async () => {
    const m = await mails();
    assert.equal(m.inbox.length, 1);
    assert.equal(m.inbox[0].kind, 'unknown');
    sha = m.inbox[0].sha256;
    const c = (await (await fetch(`${base}/api/mail-content?sha=${sha}`)).json()) as { guess: { name: string; email: string; jobCode: string }; body: string[] };
    assert.deepEqual([c.guess.name, c.guess.email, c.guess.jobCode], ['測小試', 'shi@example.test', 'J01']);
    assert.ok(c.body.includes(`性別 | ${MASK}`));
  });
  it('缺理由、缺聯絡方式、職缺不對、缺標頭都被擋', async () => {
    const ok = { sha256: sha, name: '測小試', phone: '', email: 'shi@example.test', jobCode: 'J01', channel: '自薦', reason: '新平台的履歷' };
    assert.equal((await post({ ...ok, reason: ' ' })).status, 400);
    assert.equal((await post({ ...ok, email: '' })).status, 400);
    assert.equal((await post({ ...ok, jobCode: 'J99' })).status, 400);
    assert.equal((await post({ ...ok, channel: '亂填' })).status, 400);
    assert.equal((await post(ok, { 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await mails()).converted.length, 0);
  });
  it('確認後轉成履歷：離開郵件匣、出現在履歷資料表，敏感欄位不存', async () => {
    const r = await post({ sha256: sha, name: '測小試', phone: '0912-345-678', email: 'shi@example.test', jobCode: 'J01', channel: '自薦', reason: '新平台的履歷' });
    assert.equal(r.status, 200);
    const m = await mails();
    assert.equal(m.inbox.length, 0);
    assert.deepEqual(m.converted.map((c) => [c.name, c.jobCode, c.applied]), [['測小試', 'J01', true]]);
    const resumes = (await (await fetch(`${base}/api/resumes`)).json()) as Array<{ name: string }>;
    assert.deepEqual(resumes.map((x) => x.name), ['測小試']);
    const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
    const s = db.prepare('SELECT phone, residence, skills, free_text_experience f, warnings, sensitive_removed FROM submissions').get() as Record<string, string>;
    const whole = JSON.stringify(db.prepare('SELECT * FROM submissions').all());
    db.close();
    assert.equal(s.phone, '0912-345-678');
    assert.equal(s.residence, '新北板橋');
    assert.equal(s.skills, 'Java、MySQL');
    assert.ok(!/性別|男/.test(whole), '原信的性別不可存進資料庫（任何欄位）');
    assert.match(s.sensitive_removed, /原信中的敏感欄位（已遮蔽）/);
    assert.match(s.warnings, /人工轉為履歷（理由：新平台的履歷）/);
    assert.ok(!/Kubernetes|AWS/.test(s.f), '自述不會的技能不可納入比對');
    assert.match(s.warnings, /自述不會／沒用過（未納入條件比對）：Kubernetes：沒有使用過。 AWS：未曾部署。/);
    assert.ok(!/奇怪平台|金融|銀行/.test(s.f), '平台抬頭與主旨不可納入比對');
    // 「公司 ｜ 職稱＋起訖年月」整理成逐段經歷（2026-12-08）：不再當敘述文字；學歷、居住地、待遇等其他欄位不放進經歷
    assert.equal(s.f, '');
    const db2 = new DatabaseSync(ctx.dbPath, { readOnly: true });
    const ex = db2.prepare('SELECT company, title, start, end, declared_type, employment_type, months, duties FROM experiences').all() as Array<Record<string, unknown>>;
    db2.close();
    assert.equal(ex.length, 1);
    assert.deepEqual([ex[0].company, ex[0].title, ex[0].start, ex[0].end, ex[0].declared_type, ex[0].months], ['某某科技', '後端工程師', '2023-01', '2026-09', null, 45]);
    assert.equal(ex[0].duties, '以 Java 開發訂單 API，重送時不會重複寫入。', '工作內容只放這段經歷；「不會重複寫入」不是自述不會');
    assert.ok(!/新北|月薪|Kubernetes|AWS/.test(String(ex[0].duties)));
    assert.match(s.warnings, /整理出 1 段，請核對/);
  });
  it('重新匯入後仍是履歷（人工判定不被洗掉）', async () => {
    importInbox(ctx.dbPath);
    const m = await mails();
    assert.equal(m.inbox.length, 0);
    assert.equal(m.converted[0].applied, true);
  });
  it('改回需理由；改回後回到無法判斷郵件、履歷資料表清空', async () => {
    assert.equal((await post({ action: 'undo', sha256: sha, reason: '' })).status, 400);
    assert.equal((await post({ action: 'undo', sha256: sha, reason: '其實是廣告' })).status, 200);
    const m = await mails();
    assert.equal(m.inbox.length, 1);
    assert.match(m.inbox[0].undoNote ?? '', /^曾轉成履歷，於 \d{4}-\d{2}-\d{2} \d{2}:\d{2} 改回（理由：其實是廣告）$/, '郵件匣標註改回的時間與理由');
    assert.equal(m.converted.length, 0);
    assert.equal(((await (await fetch(`${base}/api/resumes`)).json()) as unknown[]).length, 0);
    const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
    const log = db.prepare('SELECT action, reason FROM mail_as_resume_log ORDER BY id').all() as Array<{ action: string; reason: string }>;
    db.close();
    assert.deepEqual(log.map((x) => [x.action, x.reason]), [['convert', '新平台的履歷'], ['undo', '其實是廣告']]);
  });
});
