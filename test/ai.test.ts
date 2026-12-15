// AI 輔助（2026-12-14）：預設關閉、系統頁設定、尚未串接時回「AI 尚未串接」、送出前遮蔽、輸出檢查（不採用捏造的原文、擋下新增的承諾與數字）、
// 候選人鍵換成代號、各頁都有 AI 按鈕的掛點。ai.json 用暫存檔，不動正式的 config；AI 接口用假的（setAiProvider）。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createReviewServer } from '../src/server.ts';
import { defaultCtx, runImport } from '../src/actions.ts';
import type { Ctx } from '../src/actions.ts';
import { ROOT } from '../src/pipeline.ts';
import { openDb } from '../src/db.ts';
import { AI_TASKS, scrubText, setAiConfigPath, setAiProvider } from '../src/ai.ts';
import type { AiRequest } from '../src/ai.ts';
import { resumeText } from '../src/ai-tasks.ts';
import { SAMPLE_DIR, SKIP } from './helpers.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const aiFile = join(tmp, 'ai.json');
setAiConfigPath(aiFile);
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'a.db') };
let server: Server;
let base: string;
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const post = async (path: string, body: unknown, headers: Record<string, string> = H) => {
  const r = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as Record<string, any> };
};
const ON = { enabled: true, port: 11435, model: '', timeoutMs: 5000, features: {} };
/** 假的 AI 接口：記下收到的請求，依任務回傳指定內容。 */
const seen: AiRequest[] = [];
const fake = (reply: (r: AiRequest) => unknown) => setAiProvider({ connected: () => true, complete: async (r) => { seen.push(r); return reply(r); } });

before(async () => {
  if (!SKIP) runImport(ctx, SAMPLE_DIR as string);
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  setAiProvider(null); setAiConfigPath(null);
  rmSync(tmp, { recursive: true, force: true });
});

describe('AI 輔助：預設關閉、系統頁設定', () => {
  it('預設不使用 AI、尚未串接；12 項功能都列出；按下 AI 功能回「AI 輔助未開啟」', async () => {
    const s = (await (await fetch(base + '/api/ai')).json()) as { enabled: boolean; connected: boolean; tasks: unknown[] };
    assert.equal(s.enabled, false);
    assert.equal(s.connected, false);
    assert.equal(s.tasks.length, 12);
    const r = await post('/api/ai/search-query', { text: 'Java' });
    assert.equal(r.j.ok, false);
    assert.equal(r.j.code, 'disabled');
  });
  it('POST 要有 X-Requested-By；沒有的功能回 404', async () => {
    assert.equal((await post('/api/ai/search-query', {}, { 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await post('/api/ai-config', ON, { 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await post('/api/ai-models', {}, { 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await post('/api/ai/hack', {})).status, 404);
  });
  it('儲存設定：連接埠要在範圍內；存到暫存的 ai.json；沒填模型＝尚未串接 → 「AI 尚未串接」', async () => {
    assert.equal((await post('/api/ai-config', { ...ON, port: 80 })).status, 400);
    assert.equal((await post('/api/ai-config', { ...ON, timeoutMs: 5 })).status, 400);
    const r = await post('/api/ai-config', { ...ON, port: 11500, model: '' });
    assert.equal(r.j.ok, true);
    assert.equal(r.j.status.enabled, true);
    assert.ok(existsSync(aiFile));
    assert.equal(JSON.parse(readFileSync(aiFile, 'utf8')).port, 11500);
    const x = await post('/api/ai/search-query', { text: 'Java' });
    assert.deepEqual([x.j.ok, x.j.code, x.j.error], [false, 'not_connected', 'AI 尚未串接']);
  });
  it('個別功能關閉 → 回「被關閉了」；其他功能不受影響', async () => {
    await post('/api/ai-config', { ...ON, features: { 'search-query': false } });
    fake(() => ({ conditions: ['Java'] }));
    assert.equal((await post('/api/ai/search-query', { text: 'Java' })).j.code, 'feature_off');
    fake(() => ({ subject: '您好', body: '{姓名} 您好' }));
    assert.equal((await post('/api/ai/mail-polish', { subject: '您好', body: '{姓名} 您好' })).j.ok, true);
    await post('/api/ai-config', ON);
  });
});

describe('AI 輔助：送出前遮蔽、輸出檢查', () => {
  it('電話、Email、敏感欄位送出前遮掉', async () => {
    seen.length = 0;
    fake(() => '說明文字 {"conditions":["Java | Java 開發","#Docker"],"note":""} 結尾');
    const r = await post('/api/ai/search-query', { text: '找 Java 工程師 0912345678 test@example.com\n性別：男' });
    assert.equal(r.j.ok, true);
    assert.deepEqual(r.j.result.conditions, ['Java | Java 開發', 'Docker']);
    const sent = seen[0].input;
    assert.ok(!sent.includes('0912345678') && !sent.includes('test@example.com'), sent);
    assert.ok(sent.includes('〔電話〕') && sent.includes('〔Email〕'));
    assert.ok(!scrubText('性別：男').includes('男'));
    assert.match(seen[0].instruction, /不可編造/);
  });
  it('回傳不是 JSON → 不採用；逾時 → 告知', async () => {
    fake(() => '這不是 JSON');
    assert.equal((await post('/api/ai/search-query', { text: 'Java' })).j.code, 'bad_output');
    await post('/api/ai-config', { ...ON, timeoutMs: 1000 });
    setAiProvider({ connected: () => true, complete: () => new Promise(() => {}) });
    assert.equal((await post('/api/ai/search-query', { text: 'Java' })).j.code, 'timeout');
    await post('/api/ai-config', ON);
  });
  it('信件潤飾：加入原文沒有的數字或承諾字眼、少了（請填寫）→ 不採用；只改措辭 → 採用', async () => {
    const body = { subject: '面試邀約｜行政專員', body: '您好：\n邀請您參加面試。\n面試時間：（請填寫）' };
    fake(() => ({ subject: '面試邀約｜行政專員', body: '您好：\n恭喜您，保證錄取。\n面試時間：（請填寫）' }));
    assert.equal((await post('/api/ai/mail-polish', body)).j.code, 'unsafe');
    fake(() => ({ subject: '面試邀約｜行政專員', body: '您好：\n面試時間：10 月 8 日' }));
    assert.equal((await post('/api/ai/mail-polish', body)).j.code, 'unsafe');
    fake(() => ({ subject: '面試邀約｜行政專員', body: '您好：\n誠摯邀請您參加面試。\n面試時間：（請填寫）' }));
    const ok = await post('/api/ai/mail-polish', body);
    assert.equal(ok.j.ok, true);
    assert.match(ok.j.result.body, /誠摯邀請/);
  });
  it('信件範本草稿：只能用 {姓名}{職缺}、不可有數字與承諾字眼、面試信要留（請填寫）', async () => {
    const ask = { kind: 'interview', note: '語氣親切', subject: '面試邀約｜{職缺}', body: '{姓名} 您好' };
    fake(() => ({ subject: '面試邀約｜{職缺}', body: '{姓名} 您好：\n誠摯邀請您面試。\n時間：（請填寫）' }));
    const ok = await post('/api/ai/template-draft', ask);
    assert.equal(ok.j.ok, true);
    assert.match(ok.j.result.body, /誠摯邀請/);
    for (const [body, why] of [['{姓名} 您好，{公司} 邀請您。（請填寫）', '不認得的欄位'], ['{姓名} 您好，10 月 8 日面試。（請填寫）', '數字'], ['{姓名} 您好，保證錄取。（請填寫）', '承諾'], ['{姓名} 您好，誠摯邀請您面試。', '面試信沒有待填處'], ['您好，誠摯邀請您面試。（請填寫）', '沒有 {姓名}']] as const) {
      fake(() => ({ subject: '面試邀約｜{職缺}', body }));
      assert.equal((await post('/api/ai/template-draft', ask)).j.code, 'unsafe', why);
    }
    assert.equal((await post('/api/ai/template-draft', { ...ask, kind: 'other' })).j.ok, false);
  });
  it('職缺說明產生條件草稿：只留有名稱與關鍵字的條件', async () => {
    fake(() => ({ must: [{ label: '會 SQL', groups: [['SQL', 'MySQL']] }, { label: '', groups: [['x']] }], bonus: [{ label: '雲端', groups: [] }] }));
    const r = await post('/api/ai/rules-draft', { title: '測試', text: '需要會 SQL' });
    assert.deepEqual(r.j.result, { must: [{ label: '會 SQL', groups: [['SQL', 'MySQL']] }], bonus: [] });
  });
  it('沒有輸入的功能回 400（不呼叫 AI）', async () => {
    seen.length = 0;
    fake(() => ({}));
    assert.equal((await post('/api/ai/search-query', { text: '  ' })).status, 400);
    assert.equal((await post('/api/ai/resume-fields', { sha: 'x' })).status, 400);
    assert.equal(seen.length, 0);
  });
});

describe('AI 輔助：用到履歷資料的功能（需要範例信）', { skip: SKIP }, () => {
  const pendingMust = () => {
    const db = openDb(ctx.dbPath);
    try {
      for (const r of db.prepare("SELECT candidate_key k, detail FROM evaluations WHERE status = 'pending' AND kind = 'applied'").all() as Array<{ k: string; detail: string }>) {
        const m = (JSON.parse(r.detail).must as Array<{ id: string; status: string }>).find((x) => x.status === 'pending');
        if (m) return { key: r.k, mustId: m.id, text: resumeText(db, r.k) };
      }
    } finally { db.close(); }
    throw new Error('沒有條件待確認的人');
  };
  it('找相關原文：只保留真的出現在履歷裡的引用（AI 捏造的丟掉）；履歷文字不含姓名、電話、Email', async () => {
    const p = pendingMust();
    const real = p.text.split('\n')[0].slice(0, 12);
    fake(() => ({ quotes: [{ text: real, why: '相關' }, { text: '完全不存在的一句話 XYZ', why: '捏造' }] }));
    seen.length = 0;
    const r = await post('/api/ai/evidence', { key: p.key, mustId: p.mustId });
    assert.equal(r.j.ok, true);
    assert.deepEqual(r.j.result.quotes.map((q: any) => q.text), [real]);
    assert.ok(!seen[0].input.includes(p.key.split(':')[1] ?? '###'), '不可送出含電話的候選人鍵');
  });
  it('面試重點摘要：候選人鍵換成代號送出，結果換回原本的鍵與姓名；引用不在原文的重點丟掉', async () => {
    const p = pendingMust();
    seen.length = 0;
    fake((req) => {
      const people = JSON.parse(req.input).people as Array<{ key: string; resume: string }>;
      return { people: people.map((x) => ({ key: x.key, points: [{ text: '有相關經歷', quote: x.resume.split('\n')[0].slice(0, 10) }, { text: '亂寫', quote: '沒有這句' }] })) };
    });
    const r = await post('/api/ai/summary', { keys: [p.key] });
    assert.equal(r.j.ok, true);
    assert.equal(r.j.result.people[0].key, p.key);
    assert.ok(r.j.result.people[0].name);
    assert.equal(r.j.result.people[0].points.length, 1);
    assert.ok(!seen[0].input.includes(p.key), '送出的是代號，不是候選人鍵');
  });
  it('人才庫相近人選：只接受清單裡的代號', async () => {
    fake(() => ({ items: [{ key: 'p1', reason: '背景相近' }, { key: 'p999', reason: '不存在' }] }));
    const r = await post('/api/ai/talent-similar', { job: 'J01' });
    assert.equal(r.j.ok, true);
    assert.equal(r.j.result.items.length, 1);
    assert.ok(r.j.result.items[0].name && r.j.result.items[0].from);
  });
  it('同義詞建議：只能用履歷裡出現的詞，每組至少 2 個', async () => {
    fake((req) => {
      const terms = JSON.parse(req.input).terms as string[];
      return { groups: [{ name: '甲', words: terms.slice(0, 2) }, { name: '乙', words: [terms[0], '不存在的詞'] }] };
    });
    const r = await post('/api/ai/synonyms', {});
    assert.equal(r.j.ok, true);
    assert.equal(r.j.result.groups.length, 1);
  });
});

describe('AI 輔助：畫面掛點（AI 關閉時都隱藏，不影響原本功能）', () => {
  it('系統頁有「AI 輔助」設定；AI 按鈕預設隱藏、開啟後才顯示', async () => {
    const sys = await (await fetch(base + '/web/system.js')).text();
    assert.match(sys, /el\('h2', \{ textContent: 'AI 輔助' \}\)/);
    assert.match(sys, /\/api\/ai-config/);
    const page = await (await fetch(base + '/')).text();
    assert.match(page, /\.aibtn\{display:none/);
    assert.match(page, /body\.ai-on \.aibtn\{display:inline-block\}/);
    const common = await (await fetch(base + '/web/common.js')).text();
    assert.match(common, /window\.aiBtn=/);
    assert.match(common, /window\.loadAiStatus\(\)/);
  });
  it('12 項功能在各頁都有按鈕', async () => {
    const where: Record<string, string> = {
      'resume-fields': 'mails', ocr: 'common', 'mail-class': 'mails', evidence: 'judge', summary: 'judge',
      'mail-polish': 'judge', 'talent-similar': 'judge', 'search-query': 'resumes', 'employment-type': 'resumes', 'rules-draft': 'rules', synonyms: 'rules', 'template-draft': 'policy',
    };
    assert.deepEqual(Object.keys(where).sort(), AI_TASKS.map((t) => t.id).sort());
    for (const [task, file] of Object.entries(where)) {
      const js = await (await fetch(`${base}/web/${file}.js`)).text();
      assert.ok(js.includes(`aiBtn('${task}'`), `${file}.js 要有 ${task} 的按鈕`);
    }
  });
});
