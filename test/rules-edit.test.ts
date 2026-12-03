// 評分條件設定分頁：試算不寫檔、儲存必填原因並備份舊版、立即重算判定、人工覆核不受影響、可還原。
// 規則檔改用暫存副本（setRulesPath），不動正式的 config/rules.json。
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx, runImport } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT } from '../src/pipeline.ts';
import { getRulesPath, loadRules, setRulesPath } from '../src/rules.ts';
import type { RulesFile } from '../src/rules.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const official = getRulesPath();
const officialText = readFileSync(official, 'utf8');
const rulesFile = join(tmp, 'rules.json');
copyFileSync(official, rulesFile);
setRulesPath(rulesFile);
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'a.db') };
const histDir = join(tmp, 'rules-history');
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const post = async (path: string, body: unknown, headers: Record<string, string> = H) => {
  const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as Record<string, any> };
};
const getRules = async () => (await (await fetch(base + '/api/rules')).json()) as { version: number; rules: RulesFile['jobs']; jobs: Array<{ code: string }>; history: Array<{ backup: string; reason: string; changes: string[]; talent?: string[] }> };
const withoutDocker = (jobs: RulesFile['jobs']) => {
  const c = structuredClone(jobs);
  c.J01.bonus = c.J01.bonus.filter((b) => b.id !== 'docker-k8s');
  return c;
};

before(async () => {
  if (!SKIP) runImport(ctx, SAMPLE_DIR as string);
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  setRulesPath(null);
  rmSync(tmp, { recursive: true, force: true });
});

describe('評分條件設定（網頁調整規則）', () => {
  it('首頁有「評分條件設定」分頁；讀得到 7 個職缺的條件', async () => {
    const html = await (await fetch(base)).text();
    assert.ok(html.includes('data-p="p8">評分條件設定') && html.includes('/web/rules.js'));
    assert.equal((await fetch(base + '/web/rules.js')).status, 200);
    const r = await getRules();
    assert.equal(r.jobs.length, 7);
    assert.equal(Object.keys(r.rules).length, 7);
  });

  it('沒有自訂標頭不能寫入', async () => {
    const r = await getRules();
    const { status } = await post('/api/rules-save', { jobs: r.rules, baseVersion: r.version, reason: 'x' }, { 'Content-Type': 'application/json' });
    assert.equal(status, 403);
  });

  it('擋下：沒填原因、版本不符、沒有變更、條件不完整、增刪職缺', async () => {
    const r = await getRules();
    assert.match((await post('/api/rules-save', { jobs: withoutDocker(r.rules), baseVersion: r.version, reason: ' ' })).j.error, /原因/);
    assert.match((await post('/api/rules-save', { jobs: withoutDocker(r.rules), baseVersion: r.version - 1, reason: 'x' })).j.error, /重新整理/);
    assert.match((await post('/api/rules-save', { jobs: r.rules, baseVersion: r.version, reason: 'x' })).j.error, /沒有任何變更/);
    const bad = structuredClone(r.rules);
    bad.J01.must.push({ id: '', label: '會 Go', type: 'keyword', groups: [] });
    const e = await post('/api/rules-save', { jobs: bad, baseVersion: r.version, reason: 'x' });
    assert.equal(e.status, 400);
    assert.ok(e.j.errors.some((x: string) => x.includes('J01「會 Go」') && x.includes('關鍵字')), JSON.stringify(e.j.errors));
    const noMust = structuredClone(r.rules); noMust.J07.must = [];
    assert.ok((await post('/api/rules-save', { jobs: noMust, baseVersion: r.version, reason: 'x' })).j.errors.some((x: string) => x.includes('J07')));
    const extra = { ...structuredClone(r.rules), J99: { must: [], bonus: [] } };
    assert.match((await post('/api/rules-save', { jobs: extra, baseVersion: r.version, reason: 'x' })).j.error, /職缺/);
    assert.equal(readFileSync(rulesFile, 'utf8'), readFileSync(official, 'utf8'), '被擋下時規則檔不變');
  });

  it('試算只回傳人數變化，不寫檔', async () => {
    const r = await getRules();
    const { status, j } = await post('/api/rules-preview', { jobs: withoutDocker(r.rules) });
    assert.equal(status, 200);
    assert.deepEqual(j.changes, ['J01 刪除加分條件「Docker／Kubernetes」']);
    assert.ok(j.before.J01 && j.after.J01);
    assert.ok(Array.isArray(j.moves) && j.moves.every((x: string) => x.startsWith('J01 ')), '只有 J01 的名次可能變動');
    assert.equal(loadRules().version, r.version);
    assert.ok(!existsSync(histDir));
  });

  it('儲存：備份舊版、版本 +1、立即重算判定、人工覆核不受影響，之後可還原', { skip: SKIP }, async () => {
    const db = new DatabaseSync(ctx.dbPath);
    try {
    const key = db.prepare("SELECT candidate_key k FROM evaluations WHERE job_code = 'J01' AND kind = 'applied' LIMIT 1").get()!.k as string;
    assert.equal((await post('/api/review', { key, decision: '備取', reason: '測試理由', note: '測試備註' })).status, 200);
    const bt = () => db.prepare("SELECT DISTINCT bonus_total n FROM evaluations WHERE job_code = 'J01' AND kind = 'applied'").all().map((x) => x.n);
    assert.deepEqual(bt(), [4]);

    const r = await getRules();
    const s = await post('/api/rules-save', { jobs: withoutDocker(r.rules), baseVersion: r.version, reason: '主管表示 Docker／K8s 只是寫好看的' });
    assert.equal(s.status, 200, JSON.stringify(s.j));
    assert.equal(s.j.version, r.version + 1);
    assert.deepEqual(bt(), [3], '儲存後立即依新條件重算，不必重新匯入');
    const saved = loadRules();
    assert.equal(saved.version, r.version + 1);
    assert.equal(saved.provisional, true);
    assert.ok(!saved.jobs.J01.bonus.some((b) => b.id === 'docker-k8s'));
    assert.equal(saved.jobs.J02.must.length, r.rules.J02.must.length, '其他職缺不變');
    const files = readdirSync(histDir);
    assert.ok(files.some((f) => f.startsWith(`rules-v${r.version}-`)), '舊版已備份');
    const m = db.prepare('SELECT decision, reason, note FROM manual_review WHERE candidate_key = ?').get(key)!;
    assert.deepEqual([m.decision, m.reason, m.note], ['備取', '測試理由', '測試備註'], '人工覆核不受影響');

    const h = (await getRules()).history;
    assert.equal(h.length, 1);
    assert.equal(h[0].reason, '主管表示 Docker／K8s 只是寫好看的');
    assert.match((await post('/api/rules-restore', { backup: h[0].backup, reason: '' })).j.error, /原因/);
    assert.match((await post('/api/rules-restore', { backup: '../rules.json', reason: 'x' })).j.error, /找不到/);
    const back = await post('/api/rules-restore', { backup: h[0].backup, reason: '主管改主意' });
    assert.equal(back.status, 200, JSON.stringify(back.j));
    assert.deepEqual(back.j.changes, ['J01 新增加分條件「Docker／Kubernetes」']);
    assert.deepEqual(bt(), [4]);
    assert.equal(loadRules().version, r.version + 2);
    assert.equal((await getRules()).history.length, 2);
    } finally { db.close(); }
  });

  it('職缺標「已關閉」：不再推薦其他人過來，原本投這個職缺的人照常判定；可重新開放', { skip: SKIP }, async () => {
    const db = new DatabaseSync(ctx.dbPath);
    try {
      const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      const recJ03 = () => n("SELECT COUNT(*) n FROM evaluations WHERE kind = 'recommended' AND job_code = 'J03'");
      const appJ03 = () => n("SELECT COUNT(*) n FROM evaluations WHERE kind = 'applied' AND job_code = 'J03'");
      const recAll = () => n("SELECT COUNT(*) n FROM evaluations WHERE kind = 'recommended'");
      const [rec0, app0, all0] = [recJ03(), appJ03(), recAll()];
      assert.ok(rec0 > 0, '開放中時 J03 有跨職缺推薦（吳承恩等）');

      let r = await getRules();
      const closed = structuredClone(r.rules); closed.J03 = { ...closed.J03, closed: true };
      const pv = await post('/api/rules-preview', { jobs: closed });
      assert.deepEqual(pv.j.changes, ['J03 改為已關閉（不再接受其他職缺應徵者的推薦）']);
      assert.equal(pv.j.after.J03.recommend + pv.j.after.J03.possible, 0);
      assert.equal(pv.j.after.J03.pass, pv.j.before.J03.pass, '原本投 J03 的人照常判定');

      const s = await post('/api/rules-save', { jobs: closed, baseVersion: r.version, reason: 'J03 已招滿' });
      assert.equal(s.status, 200, JSON.stringify(s.j));
      assert.equal(loadRules().jobs.J03.closed, true);
      assert.equal(recJ03(), 0);
      assert.equal(appJ03(), app0);
      assert.equal(recAll(), all0 - rec0, '其他職缺的推薦不受影響');
      const jd = (await (await fetch(base + '/api/judgements')).json()) as { jobs: Array<{ code: string; closed: boolean }>; recommended: Array<{ targetJob: string }> };
      assert.equal(jd.jobs.find((j) => j.code === 'J03')!.closed, true);
      assert.ok(!jd.recommended.some((x) => x.targetJob === 'J03'));

      r = await getRules();
      const open = structuredClone(r.rules); delete open.J03.closed;
      const o = await post('/api/rules-save', { jobs: open, baseVersion: r.version, reason: '重新開缺' });
      assert.deepEqual(o.j.changes, ['J03 重新開放（恢復接受跨職缺推薦）']);
      assert.equal(recJ03(), rec0);
      assert.ok(!('closed' in loadRules().jobs.J03));
    } finally { db.close(); }
  });

  it('人才庫回撈：曾標不適合、符合其他開放中職缺的人列出；重新開放職缺時主動提醒；人工決定不變', { skip: SKIP }, async () => {
    const db = new DatabaseSync(ctx.dbPath);
    try {
      type J = { talent: Array<{ name: string; targetJob: string; previous: Array<{ job: string; decision: string; reason: string }> }>; talentDecisions: string[] };
      const judg = async () => (await (await fetch(base + '/api/judgements')).json()) as J;
      assert.deepEqual((await judg()).talentDecisions, ['備取', '不適合']);
      // 簡昱廷：投 J01 未達、但符合 J07 的全部必要條件（建議推薦）
      const key = (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '簡昱廷' AND job_code = 'J01'").get() as { k: string }).k;
      assert.equal((await judg()).talent.filter((t) => t.name === '簡昱廷').length, 0, '還沒標決定前不算人才庫');
      assert.equal((await post('/api/review', { key, decision: '不適合', reason: '無 Java 經驗' })).status, 200);
      const t = (await judg()).talent.find((x) => x.name === '簡昱廷');
      assert.ok(t, '標不適合後出現在人才庫');
      assert.equal(t!.targetJob, 'J07');
      assert.deepEqual(t!.previous, [{ job: 'J01', decision: '不適合', reason: '無 Java 經驗' }]);

      // 關閉 J07 → 人才庫不再列 J07
      let r = await getRules();
      const closed = structuredClone(r.rules); closed.J07 = { ...closed.J07, closed: true };
      assert.equal((await post('/api/rules-save', { jobs: closed, baseVersion: r.version, reason: 'J07 暫停' })).status, 200);
      assert.ok(!(await judg()).talent.some((x) => x.targetJob === 'J07'));

      // 重新開放 J07：試算與儲存都主動提醒
      r = await getRules();
      const open = structuredClone(r.rules); delete open.J07.closed;
      const pv = await post('/api/rules-preview', { jobs: open });
      assert.ok(pv.j.talent.some((s: string) => s.startsWith('J07') && s.includes('簡昱廷') && s.includes('J01 不適合')), JSON.stringify(pv.j.talent));
      const sv = await post('/api/rules-save', { jobs: open, baseVersion: r.version, reason: 'J07 重新開缺' });
      assert.deepEqual(sv.j.talent, pv.j.talent);
      assert.deepEqual((await getRules()).history[0].talent, pv.j.talent, '提醒也記在修改紀錄');
      assert.ok((await judg()).talent.some((x) => x.name === '簡昱廷' && x.targetJob === 'J07'));

      const m = db.prepare('SELECT decision, reason FROM manual_review WHERE candidate_key = ?').get(key) as { decision: string; reason: string };
      assert.deepEqual([m.decision, m.reason], ['不適合', '無 Java 經驗'], '只提醒，不改人工決定');
    } finally { db.close(); }
  });

  it('正式的 config/rules.json 沒有被測試改動', () => {
    assert.equal(readFileSync(official, 'utf8'), officialText);
  });
});
