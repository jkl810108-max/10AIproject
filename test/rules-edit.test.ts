// 評分條件設定分頁：試算不寫檔、儲存必填原因並備份舊版、立即重算判定、人工覆核不受影響、可還原；
// 可新增職缺（不能刪）、可改同義詞表、旗標、跨職缺推薦門檻、人才庫的決定。
// 四個設定檔都改用暫存副本（setRulesPath 等），不動正式的 config/*.json。
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx, runImport } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT, inboxDirOf } from '../src/pipeline.ts';
import { JOBS, getJobsPath, setJobsPath } from '../src/lib/jobs.ts';
import { getSynonyms, getSynonymsPath, setSynonymsPath } from '../src/lib/synonyms.ts';
import { FLAG_CONFIG, getFlagsPath, setFlagsPath } from '../src/flags.ts';
import { getRulesPath, loadRules, setRulesPath } from '../src/rules.ts';
import type { RulesFile } from '../src/rules.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const official = getRulesPath();
const officials = [getRulesPath(), getJobsPath(), getSynonymsPath(), getFlagsPath()];
const officialTexts = officials.map((p) => readFileSync(p, 'utf8'));
const rulesFile = join(tmp, 'rules.json'), jobsFile = join(tmp, 'jobs.json'), synFile = join(tmp, 'synonyms.json'), flagsFile = join(tmp, 'flags.json');
copyFileSync(official, rulesFile); copyFileSync(getJobsPath(), jobsFile); copyFileSync(getSynonymsPath(), synFile); copyFileSync(getFlagsPath(), flagsFile);
setRulesPath(rulesFile); setJobsPath(jobsFile); setSynonymsPath(synFile); setFlagsPath(flagsFile);
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'a.db') };
const histDir = join(tmp, 'rules-history');
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const post = async (path: string, body: unknown, headers: Record<string, string> = H) => {
  const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as Record<string, any> };
};
type JobDefIn = { code: string; title: string; type: string; keywords: string[]; salary: { unit: string; min: number; max: number }; location: string };
type Meta = { version: number; rules: RulesFile['jobs']; jobs: JobDefIn[]; synonyms: Array<{ name: string; words: string[] }>; flags: { commuteOk: string[]; commuteOkParttime: string[]; northPhrases: string[] }; recommend: { possible: { enabled: boolean; minPassMust: number } }; talentPool: { decisions: string[] }; history: Array<{ backup: string; reason: string; changes: string[]; talent?: string[]; reimported?: boolean }> };
const getRules = async () => (await (await fetch(base + '/api/rules')).json()) as Meta;
/** 整包送出（與網頁相同）：沒指定的部分沿用目前設定。 */
const all = (r: Meta, o: Partial<{ jobs: RulesFile['jobs']; jobDefs: JobDefIn[]; synonyms: Meta['synonyms']; flags: Meta['flags']; recommend: Meta['recommend']; talentPool: Meta['talentPool'] }> = {}) =>
  ({ jobs: r.rules, jobDefs: r.jobs, synonyms: r.synonyms, flags: r.flags, recommend: r.recommend, talentPool: r.talentPool, ...o });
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
  setRulesPath(null); setJobsPath(null); setSynonymsPath(null); setFlagsPath(null);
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
    assert.ok(e.j.errors.some((x: string) => x.includes('Java 後端工程師「會 Go」') && !/J0\d/.test(x) && x.includes('關鍵字')), JSON.stringify(e.j.errors));
    const noMust = structuredClone(r.rules); noMust.J07.must = [];
    assert.ok((await post('/api/rules-save', { jobs: noMust, baseVersion: r.version, reason: 'x' })).j.errors.some((x: string) => x.includes('行政專員')));
    const extra = { ...structuredClone(r.rules), J99: { must: [], bonus: [] } };
    assert.ok((await post('/api/rules-save', { jobs: extra, baseVersion: r.version, reason: 'x' })).j.errors.some((x: string) => x.includes('不存在的職缺')));
    assert.equal(readFileSync(rulesFile, 'utf8'), readFileSync(official, 'utf8'), '被擋下時規則檔不變');
  });

  it('試算只回傳人數變化，不寫檔', async () => {
    const r = await getRules();
    const { status, j } = await post('/api/rules-preview', { jobs: withoutDocker(r.rules) });
    assert.equal(status, 200);
    assert.deepEqual(j.changes, ['Java 後端工程師 刪除加分條件「Docker／Kubernetes」']);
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
    const snap = files.find((f) => f.startsWith(`settings-v${r.version}-`));
    assert.ok(snap, '舊版已備份');
    assert.deepEqual(readdirSync(join(histDir, snap!)).sort(), ['flags.json', 'jobs.json', 'rules.json', 'synonyms.json'], '四個設定檔一起備份');
    const m = db.prepare('SELECT decision, reason, note FROM manual_review WHERE candidate_key = ?').get(key)!;
    assert.deepEqual([m.decision, m.reason, m.note], ['備取', '測試理由', '測試備註'], '人工覆核不受影響');

    const h = (await getRules()).history;
    assert.equal(h.length, 1);
    assert.equal(h[0].reason, '主管表示 Docker／K8s 只是寫好看的');
    assert.match((await post('/api/rules-restore', { backup: h[0].backup, reason: '' })).j.error, /原因/);
    assert.match((await post('/api/rules-restore', { backup: '../rules.json', reason: 'x' })).j.error, /找不到/);
    const back = await post('/api/rules-restore', { backup: h[0].backup, reason: '主管改主意' });
    assert.equal(back.status, 200, JSON.stringify(back.j));
    assert.deepEqual(back.j.changes, ['Java 後端工程師 新增加分條件「Docker／Kubernetes」']);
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
      assert.deepEqual(pv.j.changes, ['系統分析師（SA） 改為已關閉（不再接受其他職缺應徵者的推薦）']);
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
      assert.deepEqual(o.j.changes, ['系統分析師（SA） 重新開放（恢復接受跨職缺推薦）']);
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
      assert.ok(pv.j.talent.some((s: string) => s.startsWith('行政專員') && s.includes('簡昱廷') && s.includes('Java 後端工程師 不適合')), JSON.stringify(pv.j.talent));
      const sv = await post('/api/rules-save', { jobs: open, baseVersion: r.version, reason: 'J07 重新開缺' });
      assert.deepEqual(sv.j.talent, pv.j.talent);
      assert.deepEqual((await getRules()).history[0].talent, pv.j.talent, '提醒也記在修改紀錄');
      assert.ok((await judg()).talent.some((x) => x.name === '簡昱廷' && x.targetJob === 'J07'));

      const m = db.prepare('SELECT decision, reason FROM manual_review WHERE candidate_key = ?').get(key) as { decision: string; reason: string };
      assert.deepEqual([m.decision, m.reason], ['不適合', '無 Java 經驗'], '只提醒，不改人工決定');
    } finally { db.close(); }
  });

  it('全部職缺共用的設定：同義詞表、旗標、跨職缺推薦門檻、人才庫的決定（檢查、試算、儲存後立即生效）', { skip: SKIP }, async () => {
    const db = new DatabaseSync(ctx.dbPath);
    try {
      let r = await getRules();
      const bad = await post('/api/rules-preview', all(r, { synonyms: [{ name: '只有一個', words: ['A'] }], flags: { ...r.flags, commuteOk: [] }, recommend: { possible: { enabled: true, minPassMust: 0 } }, talentPool: { decisions: ['進面試'] } }));
      assert.equal(bad.status, 400);
      const errs = bad.j.errors.join('\n');
      for (const w of ['至少要有兩個詞', '全職的通勤範圍', '可能適合', '人才庫']) assert.ok(errs.includes(w), w + '：' + errs);

      const pv = await post('/api/rules-preview', all(r, { recommend: { possible: { enabled: false, minPassMust: 1 } } }));
      assert.deepEqual(pv.j.changes, ['跨職缺推薦：不再列「可能適合」']);
      assert.ok(Object.values(pv.j.after as Record<string, { possible: number }>).every((c) => c.possible === 0));

      const far = () => (db.prepare("SELECT COUNT(*) n FROM evaluations WHERE kind = 'applied' AND detail LIKE '%離工作地點較遠%'").get() as { n: number }).n;
      const far0 = far();
      const syn = [...r.synonyms, { name: '測試用', words: ['試算表', 'Excel'] }];
      const s = await post('/api/rules-save', { ...all(r, { synonyms: syn, flags: { ...r.flags, commuteOk: ['臺北市'] } }), baseVersion: r.version, reason: '只算臺北市' });
      assert.equal(s.status, 200, JSON.stringify(s.j));
      assert.ok(s.j.changes.includes('同義詞：新增「測試用」（試算表、Excel）'), JSON.stringify(s.j.changes));
      assert.ok(s.j.changes.includes('旗標：全職通勤範圍改為 臺北市'));
      assert.ok(far() > far0, '旗標立即依新範圍重算');
      assert.ok(getSynonyms().some((x) => x.name === '測試用'), '同義詞表立即重新載入');
      assert.deepEqual(FLAG_CONFIG.commuteOk, ['臺北市']);
      assert.ok(readFileSync(synFile, 'utf8').includes('測試用') && readFileSync(flagsFile, 'utf8').includes('"commuteOk": ["臺北市"]'));

      r = await getRules();
      const back = await post('/api/rules-restore', { backup: r.history[0].backup, reason: '改回來' });
      assert.equal(back.status, 200, JSON.stringify(back.j));
      assert.equal(far(), far0);
      assert.ok(!getSynonyms().some((x) => x.name === '測試用'), '還原時四個檔一起還原');
    } finally { db.close(); }
  });

  it('新增職缺：不能刪除既有職缺、關鍵字不可重複；儲存後判定結果、週報、進階搜尋都看得到；重新匯入時人工覆核不變', { skip: SKIP }, async () => {
    const db = new DatabaseSync(ctx.dbPath);
    try {
      let r = await getRules();
      const del = await post('/api/rules-preview', all(r, { jobDefs: r.jobs.filter((j) => j.code !== 'J07') }));
      assert.ok(del.j.errors.some((x: string) => x.includes('不能刪除職缺') && x.includes('行政專員')), JSON.stringify(del.j));
      const j08: JobDefIn = { code: 'J08', title: '資料工程師', type: '全職', keywords: ['資料工程師'], salary: { unit: '月薪', min: 50000, max: 70000 }, location: '臺北市內湖區' };
      const rules08 = { ...r.rules, J08: { must: [{ id: '', label: '會 SQL', type: 'keyword' as const, groups: [['SQL', 'MySQL']] }], bonus: [{ id: '', label: 'Python', type: 'keyword' as const, groups: [['Python']] }] } };
      const dup = await post('/api/rules-preview', all(r, { jobs: rules08, jobDefs: [...r.jobs, { ...j08, keywords: ['Java後端'] }] }));
      assert.ok(dup.j.errors.some((x: string) => x.includes('與「Java 後端工程師」重複')), JSON.stringify(dup.j));
      const noRules = await post('/api/rules-preview', all(r, { jobDefs: [...r.jobs, j08] }));
      assert.ok(noRules.j.errors.some((x: string) => x.includes('J08') && x.includes('缺少條件')));

      const pv = await post('/api/rules-preview', all(r, { jobs: rules08, jobDefs: [...r.jobs, j08] }));
      assert.equal(pv.status, 200, JSON.stringify(pv.j));
      assert.equal(pv.j.changes[0], '新增職缺「資料工程師」（全職；必要條件 1 條、加分條件 1 條）');
      assert.ok(pv.j.remapNeeded && Array.isArray(pv.j.remap));
      assert.ok(pv.j.after.J08.recommend > 0, '其他職缺會 SQL 的人列為 J08 的建議推薦');
      assert.ok(!pv.j.before.J08 || pv.j.before.J08.recommend === 0);
      assert.equal(JOBS.length, 7, '試算不改職缺清單');
      // 改 J07 的對應關鍵字：試算列出哪些投遞會改對應
      const kw = await post('/api/rules-preview', all(r, { jobDefs: r.jobs.map((j) => (j.code === 'J07' ? { ...j, keywords: ['不存在的職稱'] } : j)) }));
      assert.ok(kw.j.remap.some((x: string) => x.startsWith('行政專員 → 未對應')), JSON.stringify(kw.j.remap));

      // 專案內有信件副本 → 儲存時重新匯入；人工覆核不受影響
      cpSync(SAMPLE_DIR as string, join(inboxDirOf(ctx.dbPath), 'batch1'), { recursive: true });
      const key = (db.prepare("SELECT candidate_key k FROM candidates WHERE job_code = 'J02' LIMIT 1").get() as { k: string }).k;
      assert.equal((await post('/api/review', { key, decision: '進面試', reason: '新增職缺前的決定' })).status, 200);
      const nCand = (db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n;
      const s = await post('/api/rules-save', { ...all(r, { jobs: rules08, jobDefs: [...r.jobs, j08] }), baseVersion: r.version, reason: '新開資料工程師' });
      assert.equal(s.status, 200, JSON.stringify(s.j));
      assert.equal(s.j.reimported, true);
      assert.equal((db.prepare('SELECT COUNT(*) n FROM candidates').get() as { n: number }).n, nCand);
      const m = db.prepare('SELECT decision, reason FROM manual_review WHERE candidate_key = ?').get(key) as { decision: string; reason: string };
      assert.deepEqual([m.decision, m.reason], ['進面試', '新增職缺前的決定']);
      assert.ok(JOBS.some((j) => j.code === 'J08' && j.title === '資料工程師'), '職缺清單立即重新載入');
      assert.ok(readFileSync(jobsFile, 'utf8').includes('"code": "J08"'));
      // 連動：判定結果、週報、進階搜尋
      const jd = (await (await fetch(base + '/api/judgements')).json()) as { jobs: Array<{ code: string; title: string }>; recommended: Array<{ targetJob: string }> };
      assert.ok(jd.jobs.some((j) => j.code === 'J08' && j.title === '資料工程師'));
      assert.ok(jd.recommended.some((x) => x.targetJob === 'J08'));
      const rep = (await (await fetch(base + '/api/report')).json()) as { jobs: Array<{ code: string }> };
      assert.ok(rep.jobs.some((j) => j.code === 'J08'), '週報列出新職缺');
      const sp = (await (await fetch(base + '/api/search-presets')).json()) as { jobs: Array<{ code: string }> };
      assert.ok(sp.jobs.some((j) => j.code === 'J08'), '進階搜尋的職缺選單有新職缺');
      assert.match((await (await fetch(base + '/api/search-fill?job=J08')).json()).conditions, /SQL \| MySQL/);

      // 還原到新增職缺之前的版本：會刪掉職缺，擋下
      r = await getRules();
      const back = await post('/api/rules-restore', { backup: r.history[0].backup, reason: '改回來' });
      assert.match(back.j.error, /資料工程師/);
      assert.ok(JOBS.some((j) => j.code === 'J08'));
    } finally { db.close(); }
  });

  it('正式的 config 設定檔（rules、jobs、synonyms、flags）沒有被測試改動', () => {
    officials.forEach((p, i) => assert.equal(readFileSync(p, 'utf8'), officialTexts[i], p));
  });
});
