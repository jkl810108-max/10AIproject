// 網頁按鈕（操作中心）驗收：動作、下載白名單、防跨站、履歷資料表。全部使用暫存資料夾，不動正式的 config/rules.json。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT } from '../src/pipeline.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'a.db') };
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const run = (action: string, dir?: string, batch?: string) => fetch(`${base}/api/run`, { method: 'POST', headers: H, body: JSON.stringify({ action, dir, batch }) });
const BATCH = '20261005090000';
const upload = (name: string, body: Buffer | string, batch = BATCH) => fetch(`${base}/api/mail-upload?batch=${batch}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'X-Requested-By': 'recruit-ui' }, body: typeof body === 'string' ? body : new Uint8Array(body) });

before(async () => {
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(tmp, { recursive: true, force: true });
});

describe('操作中心按鈕', () => {
  it('首頁含操作按鈕；尚未匯入時狀態為 0 位候選人', async () => {
    const html = await (await fetch(base)).text();
    for (const k of ['id="doImport">匯入資料', 'data-p="p1">履歷資料表', 'data-p="p2">履歷覆核', 'data-p="p3">無法判斷郵件']) assert.ok(html.includes(k), k);
    assert.equal(((await (await fetch(`${base}/api/status`)).json()) as { candidates: number }).candidates, 0);
  });
  it('選擇信件後複製進專案並匯入 100 位候選人', { skip: SKIP }, async () => {
    const src = SAMPLE_DIR as string;
    const emls = readdirSync(src).filter((f) => f.endsWith('.eml'));
    for (const f of emls) assert.equal((await upload(f, readFileSync(join(src, f)))).status, 200, f);
    assert.equal(readdirSync(join(tmp, 'inbox', BATCH)).length, emls.length, '信件應被複製進專案內');
    const r = await run('import', undefined, BATCH);
    const j = (await r.json()) as { ok: boolean; message: string };
    assert.equal(r.status, 200, j.message);
    assert.match(j.message, /合併後候選人 100 位/);
    assert.equal(((await (await fetch(`${base}/api/status`)).json()) as { candidates: number }).candidates, 100);
  });
  it('已移除的功能：匯出、週報、成果檔下載', async () => {
    assert.equal((await run('export')).status, 400);
    assert.equal((await run('report')).status, 400);
    assert.equal((await fetch(`${base}/files/a.xlsx`)).status, 404);
    const html = await (await fetch(base)).text();
    assert.ok(!/匯出整理表|產生週報|一鍵全部|data-a="all"/.test(html));
  });
  it('信件資料夾不存在時回報錯誤，不會崩潰', async () => {
    const r = await run('import', 'no-such-dir');
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { message: string }).message, /找不到資料夾/);
    assert.equal((await run('bogus')).status, 400);
  });
  it('缺少自訂標頭或來源不符的寫入請求被擋（防跨站）', async () => {
    const noHeader = await fetch(`${base}/api/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"import"}' });
    assert.equal(noHeader.status, 403);
    const evil = await fetch(`${base}/api/run`, { method: 'POST', headers: { ...H, Origin: 'http://evil.example' }, body: '{"action":"import"}' });
    assert.equal(evil.status, 403);
  });
});

describe('匯入檔案：外部資料夾 → 複製進專案', () => {
  it('拒絕非 .eml、錯誤批次代碼、路徑穿越檔名；不寫出 inbox 之外', async () => {
    assert.equal((await upload('a.exe', 'x')).status, 400);
    assert.equal((await upload('a.eml', 'x', '../../x')).status, 400);
    assert.equal((await upload('../../evil.eml', 'x')).status, 200);
    assert.ok(existsSync(join(tmp, 'inbox', BATCH, 'evil.eml')), '檔名只取最後一段，存進批次資料夾內');
    assert.ok(!existsSync(join(tmp, 'evil.eml')));
    assert.equal((await fetch(`${base}/api/mail-upload?batch=${BATCH}&name=a.eml`, { method: 'POST', body: 'x' })).status, 403);
    assert.equal((await run('import', undefined, 'bad')).status, 400);
  });
});

describe('履歷資料表', { skip: SKIP }, () => {
  it('匯入後 /api/resumes 列出每位候選人從履歷抓出的欄位與工作經歷', async () => {
    const rows = (await (await fetch(`${base}/api/resumes`)).json()) as Array<Record<string, unknown>>;
    assert.equal(rows.reduce((a, r) => a + (r.jobs as unknown[]).length, 0), 100, '各列職缺數加總應等於候選人數');
    for (const k of ['name', 'phone', 'email', 'education', 'skills', 'fulltime', 'experiences', 'channels']) assert.ok(k in rows[0], k);
    assert.ok(rows.some((r) => (r.experiences as unknown[]).length > 0));
  });
  it('履歷資料表不含性別、年齡、生日等敏感欄位，也不含自傳全文', async () => {
    const text = await (await fetch(`${base}/api/resumes`)).text();
    assert.ok(!/(男|女)性|\d+\s*歲|出生日期|已婚|未婚|公斤/.test(text));
    assert.ok(!('autobiography' in (JSON.parse(text) as Array<Record<string, unknown>>)[0]));
  });
  it('首頁已移除評分與規則相關按鈕', async () => {
    const html = await (await fetch(base)).text();
    assert.ok(!/重新評分|規則填寫表|rules-import|data-a="score"/.test(html));
  });
});
