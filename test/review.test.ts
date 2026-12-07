// 人工覆核驗收：理由必填、重跑不覆蓋、歷史留存、婉拒信只產草稿、主管名單不含個資、本機介面的來源檢查。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ROOT, importDir } from '../src/pipeline.ts';
import { openDb } from '../src/db.ts';
import { createReviewServer } from '../src/server.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

const MAIL = SAMPLE_DIR as string;
mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'v.db');
let server: Server;
let base = '';
let people: Array<{ key: string; name: string; phone: string; email: string; decision: string | null; overdue: boolean }>;

const post = (body: unknown, headers: Record<string, string> = { 'X-Requested-By': 'recruit-ui' }) =>
  fetch(`${base}/api/review`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const list = async () => (await (await fetch(`${base}/api/candidates`)).json()) as typeof people;

before(async () => {
  if (SKIP) return; // 沒有範例信：整組略過（不要在 hook 裡崩潰）
  importDir(MAIL, dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  people = await list();
});
after(async () => { if (server) await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

describe('覆核介面', { skip: SKIP }, () => {
  it('列出全部 100 位候選人', () => assert.equal(people.length, 100));
  it('首頁可開啟', async () => assert.match(await (await fetch(base)).text(), /履歷覆核/));
  it('勾選決定但沒寫理由 → 拒絕', async () => {
    const r = await post({ key: people[0].key, decision: '進面試', reason: '  ' });
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { error: string }).error, /理由/);
    assert.equal((await list())[0].decision, null);
  });
  it('決定只能是進面試／備取／不適合', async () => {
    assert.equal((await post({ key: people[0].key, decision: '錄取', reason: 'x' })).status, 400);
  });
  it('寫理由後可儲存，且重新匯入（重跑）不會被洗掉', async () => {
    const [a, b, c] = people;
    assert.equal((await post({ key: a.key, decision: '進面試', reason: '年資符合、技能相符', note: '週三可約' })).status, 200);
    assert.equal((await post({ key: b.key, decision: '備取', reason: '年資略少' })).status, 200);
    assert.equal((await post({ key: c.key, decision: '不適合', reason: '無相關經驗' })).status, 200);
    importDir(MAIL, dbPath);
    const after2 = await list();
    const get = (k: string) => after2.find((x) => x.key === k) as unknown as Record<string, unknown>;
    assert.deepEqual([get(a.key).decision, get(a.key).reason, get(a.key).note], ['進面試', '年資符合、技能相符', '週三可約']);
    assert.equal(get(b.key).decision, '備取');
    assert.equal(get(c.key).decision, '不適合');
  });
  it('只改備註不會清掉先前的決定與理由', async () => {
    const a = people[0];
    await post({ key: a.key, note: '改備註' });
    const x = (await list()).find((p) => p.key === a.key) as unknown as Record<string, unknown>;
    assert.deepEqual([x.decision, x.reason, x.note], ['進面試', '年資符合、技能相符', '改備註']);
  });
  it('每次異動都留歷史紀錄', () => {
    const db = openDb(dbPath);
    const n = (db.prepare('SELECT COUNT(*) n FROM review_log WHERE candidate_key = ?').get(people[0].key) as { n: number }).n;
    db.close();
    assert.ok(n >= 2);
  });
  it('登記已回覆後，逾期標記消失', async () => {
    const t = (await list()).find((p) => p.overdue && p.decision === null) as (typeof people)[number];
    assert.ok(t);
    await post({ key: t.key, replied: true });
    assert.equal((await list()).find((p) => p.key === t.key)?.overdue, false);
  });
});

describe('婉拒信：只產草稿，不寄送', { skip: SKIP }, () => {
  it('未標「不適合」不能產生', async () => {
    const r = await fetch(`${base}/api/rejection-draft?key=${encodeURIComponent(people[0].key)}`);
    assert.equal(r.status, 400);
  });
  it('已標「不適合」可產生草稿：含姓名與職缺、註明草稿，且不洩漏內部理由', async () => {
    const c = people[2];
    const j = (await (await fetch(`${base}/api/rejection-draft?key=${encodeURIComponent(c.key)}`)).json()) as { ok: boolean; body: string; to: string };
    assert.ok(j.ok);
    assert.ok(j.body.includes(c.name));
    assert.match(j.body, /草稿/);
    assert.ok(!j.body.includes('無相關經驗'));
    assert.equal(j.to, c.email);
  });
});

describe('主管名單', { skip: SKIP }, () => {
  it('只含「進面試」者，不含電話、Email、備取與不適合者', async () => {
    const html = await (await fetch(`${base}/manager-list`)).text();
    assert.ok(html.includes(people[0].name));
    assert.ok(!html.includes(people[1].name) || people[1].name === people[0].name);
    for (const p of people.slice(0, 3)) {
      assert.ok(!p.phone || !html.includes(p.phone));
      assert.ok(!p.email || !html.toLowerCase().includes(p.email.toLowerCase()));
    }
    assert.ok(!/(男|女)性|\d+\s*歲|出生|婚/.test(html));
  });
});

describe('本機介面安全', { skip: SKIP }, () => {
  it('缺少自訂標頭的寫入請求被拒（防跨站）', async () => assert.equal((await post({ key: people[0].key, note: 'x' }, {})).status, 403));
  it('來自其他網站的 Origin 被拒', async () => assert.equal((await post({ key: people[0].key, note: 'x' }, { 'X-Requested-By': 'recruit-ui', Origin: 'http://evil.example.com' })).status, 403));
  it('Host 不是本機位址被拒（防 DNS rebinding）', async () => {
    const r = await new Promise<number>((resolve) => {
      import('node:http').then(({ request }) => {
        const port = (server.address() as AddressInfo).port;
        const q = request({ host: '127.0.0.1', port, path: '/api/candidates', headers: { Host: 'evil.example.com' } }, (res) => resolve(res.statusCode ?? 0));
        q.end();
      });
    });
    assert.equal(r, 403);
  });
  it('只綁定 127.0.0.1', () => assert.equal((server.address() as AddressInfo).address, '127.0.0.1'));
});
