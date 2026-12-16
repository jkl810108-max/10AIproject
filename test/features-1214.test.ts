// 2026-12-14：匯入 PDF／Word、履歷信看原信的遮蔽、含蓄的「還不會」、系統操作紀錄。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { logSystem, openDb } from '../src/db.ts';
import { ingestFile, isSystemSender } from '../src/ingest.ts';
import { hasPositive, onlyNegated } from '../src/lib/match.ts';
import { parseEml } from '../src/lib/mime.ts';
import { UPLOAD_FROM, isResumeFile, wrapResumeFile } from '../src/lib/resume-file.ts';
import { maskSensitive } from '../src/lib/sensitive.ts';
import { defaultCtx } from '../src/actions.ts';
import { ROOT } from '../src/pipeline.ts';
import { allRecords } from '../src/records.ts';
import { createReviewServer } from '../src/server.ts';

describe('匯入 PDF／Word 履歷檔', () => {
  it('包成信件後列為無法判別，附件與中文檔名讀得回來；同一檔案內容相同', () => {
    const pdf = readFileSync(new URL('./fixtures/resume-zh.pdf', import.meta.url));
    const eml = wrapResumeFile('王小明 履歷.pdf', pdf, 1760000000000);
    assert.deepEqual(eml, wrapResumeFile('王小明 履歷.pdf', pdf, 1760000000000));
    const mail = parseEml(eml);
    assert.equal(mail.attachments[0].filename, '王小明 履歷.pdf');
    assert.ok(mail.attachments[0].data.equals(pdf));
    const dir = mkdtempSync(join(tmpdir(), 'rf-'));
    try {
      writeFileSync(join(dir, 'a.eml'), eml);
      const r = ingestFile(join(dir, 'a.eml'));
      assert.equal(r.kind, 'unknown');
      assert.match(r.notice?.summary ?? '', /王小明 履歷\.pdf.*轉成履歷/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    assert.ok(isResumeFile('a.DOCX'));
    assert.ok(!isResumeFile('a.txt'));
    assert.ok(isSystemSender(UPLOAD_FROM), '不可把匯入用的假地址當成應徵者 Email');
  });
});

describe('看原信的遮蔽', () => {
  it('單獨成格的性別與婚姻也遮掉', () => {
    const t = maskSensitive('男性 | 28歲 | 待業中 |');
    assert.ok(!/男|28/.test(t), t);
    assert.match(t, /待業中/);
    assert.ok(!maskSensitive('已婚 | 台北').includes('已婚'));
    assert.equal(maskSensitive('公司 | 男裝事業部'), '公司 | 男裝事業部');
  });
});

describe('含蓄的「還不會」', () => {
  it('不當成會', () => {
    for (const [t, k] of [['Docker 尚在學習', 'docker'], ['Docker：僅上過課', 'docker'], ['只看過 Kubernetes 文件', 'kubernetes'], ['SQL（經驗有限）', 'sql']]) assert.ok(onlyNegated(t, k), t);
    for (const [t, k] of [['熟悉 Docker', 'docker'], ['使用 SQL 三年', 'sql']]) assert.ok(hasPositive(t, k), t);
  });
});

describe('版面和範例不同的 A 信', () => {
  it('全英文版面依欄位名稱讀出姓名、聯絡方式與經歷；寫不會的項目不納入', () => {
    const rows = (a: string[][]) => a.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
    const html = `<table>${rows([['Name', 'Jane Demo'], ['Mobile', '0912-000-999'], ['E-mail', 'jane@example.com'], ['Position applied for', 'Java Backend Engineer'],
      ['■ Work experience'], ['Demo Soft | Backend Engineer'], ['March 2022 to September 2026'], ['Employment type', 'Full-time'], ['■ Skills not held'], ['Docker']])}</table>`;
    const dir = mkdtempSync(join(tmpdir(), 'la-'));
    try {
      writeFileSync(join(dir, 'a.eml'), ['From: <jobbank@bank-a.example.com>', 'Subject: application', 'Date: Mon, 28 Sep 2026 10:00:00 +0800', 'Content-Type: text/html; charset=utf-8', '', html].join('\r\n'));
      const s = ingestFile(join(dir, 'a.eml')).submission!;
      assert.equal(s.name, 'Jane Demo');
      assert.equal(s.email, 'jane@example.com');
      assert.equal(s.experiences.length, 1);
      assert.ok(!s.skills.includes('Docker'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('系統操作紀錄', () => {
  it('依種類列在「系統」類別', () => {
    const dir = mkdtempSync(join(tmpdir(), 'log-'));
    const db = openDb(join(dir, 'a.db'));
    try {
      logSystem(db, '基準日', '2026-10-05 → 2026-10-06');
      logSystem(db, '刪除全部資料', '刪除前備份：backup-x.db');
      const sys = allRecords(db, dir, dir).find((c) => c.id === 'system');
      assert.deepEqual(sys?.tables.map((t) => [t.title, t.rows.length]), [['匯入資料', 0], ['基準日', 1], ['寄件網域', 0], ['AI 設定', 0], ['信箱', 0], ['登入', 0], ['備份與刪除', 1]]);
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('網頁上傳 PDF（端到端）', () => {
  it('上傳 → 匯入 → 列在無法判別、轉成履歷的 Email 不預填假地址、操作紀錄有一筆匯入', async () => {
    mkdirSync(join(ROOT, 'data'), { recursive: true });
    const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
    const server = createReviewServer({ ...defaultCtx(), dbPath: join(tmp, 'm.db') });
    server.keepAliveTimeout = 60_000;
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const H = { 'X-Requested-By': 'recruit-ui' };
    const json = async (path: string, init?: RequestInit): Promise<any> => (await fetch(base + path, init)).json();
    try {
      const pdf = readFileSync(new URL('./fixtures/resume-zh.pdf', import.meta.url));
      const up = await json(`/api/mail-upload?batch=20261214000000&name=${encodeURIComponent('履歷.pdf')}&modified=1760000000000`, { method: 'POST', headers: H, body: pdf });
      assert.equal(up.ok, true, up.message);
      const bad = await json('/api/mail-upload?batch=20261214000000&name=a.txt', { method: 'POST', headers: H, body: 'x' });
      assert.equal(bad.ok, false);
      assert.equal((await json('/api/run', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import', batch: '20261214000000' }) })).ok, true);
      const m = (await json('/api/mails')).inbox[0];
      assert.match(m.summary ?? m.subject, /履歷\.pdf/);
      const c = await json(`/api/mail-content?sha=${m.sha256}`);
      assert.equal(c.attachments[0].name, '履歷.pdf');
      assert.equal(c.guess.email.includes('upload.invalid'), false);
      const sys = (await json('/api/records')).categories.find((x: { id: string }) => x.id === 'system');
      assert.equal(sys.tables[0].rows.length, 1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
