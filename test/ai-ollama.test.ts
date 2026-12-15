// Ollama 串接（2026-12-14）：用本機的假 Ollama 伺服器驗證請求格式、錯誤訊息、測試連線；不連任何外部主機。
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { centerBase } from '../src/lib/ai-center.ts';
import { listModels } from '../src/ai-ollama.ts';
import { ROOT } from '../src/pipeline.ts';
import { pairAi, aiStatus, loadModels, runAiTask, saveAiConfig, setAiConfigPath, testAi } from '../src/ai.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
setAiConfigPath(join(tmp, 'ai.json'));
let port = 0;
let sent: any = null;
let chat: (res: ServerResponse) => void;
const lines = (res: ServerResponse, ...l: unknown[]) => res.end(l.map((x) => JSON.stringify(x)).join('\n') + '\n');
const good = (res: ServerResponse) => lines(res, { message: { content: '{"conditions":["Ja' } }, { message: { content: 'va"],"note":""}' } }, { done: true, done_reason: 'stop' });
const srv = createServer(async (req: IncomingMessage, res) => {
  if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'm1:latest' }, { name: 'm2:7b' }] }));
  let b = ''; for await (const c of req) b += c;
  assert.equal(req.url, '/api/chat');
  sent = JSON.parse(b); chat(res);
});
/** 剛關掉、沒有人在聽的連接埠。 */
const closedPort = async () => { const s = createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); const p = (s.address() as AddressInfo).port; await new Promise<void>((r) => s.close(() => r())); return p; };
const save = (o: object = {}) => assert.equal(saveAiConfig({ enabled: true, port, model: 'm1', timeoutMs: 3000, features: {}, ...o }).ok, true);

before(async () => { await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r())); port = (srv.address() as AddressInfo).port; });
after(async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); setAiConfigPath(null); rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { chat = good; sent = null; save(); });

describe('Ollama 串接', () => {
  it('舊 SSH 設定改用本機共用中心，保留模型；內網不得退回 HTTP', async () => {
    const path = join(tmp,'ai.json');
    writeFileSync(path,JSON.stringify({ssh:'ssh u@h',host:'192.168.1.2',port:2222,model:'m1',enabled:true}));
    setAiConfigPath(path);
    const s = aiStatus();
    assert.deepEqual([s.center,s.host,s.port,s.model,s.enabled],[true,'127.0.0.1',11435,'m1',true]);
    const host = '192.168.53.62';
    assert.equal((await loadModels({host,center:false})).ok,false);
    assert.equal(saveAiConfig({enabled:true,center:false,host}).ok,false);
    save({host});
    assert.equal(aiStatus().host,host);
    assert.equal(aiStatus().center,true);
  });
  it('Gemini 只允許指定正式版，舊選擇自動更新，本地模型不變', async t=>{
    const model='gemini/gemini-3.1-flash-lite';
    const other=model+'-preview';
    t.mock.method(globalThis,'fetch',async()=>Response.json({models:['m1',other,model].map(name=>({name}))}));
    assert.deepEqual(await loadModels(),{ok:true,models:['m1',model]});
    assert.equal(saveAiConfig({enabled:true,model:other}).ok,false);
    const path=join(tmp,'ai.json');
    writeFileSync(path,JSON.stringify({enabled:true,model:other}));
    setAiConfigPath(path);
    assert.equal(aiStatus().model,model);
    save({model});
  });
  it('DEMO 使用 Cloudflare HTTPS 預設連接埠，未配對時不發出請求', async () => {
    const host = 'demo-link.trycloudflare.com';
    save({host,port:11435});
    assert.equal(aiStatus().host,host);
    assert.equal(centerBase(host,11435),'https://'+host);
    assert.equal(centerBase('192.168.1.2',11435),'https://192.168.1.2:11435');
    const r=await loadModels();
    assert.ok(!r.ok && r.error.includes('DEMO'));
    for(const bad of [host+'.example.org','a.b.trycloudflare.com','fake@'+host,host+':11435'])
      assert.equal(saveAiConfig({enabled:true,host:bad}).ok,false);
  });
  it('拒絕網址、非內網 IP 和不合法的 IPv4', async () => {
    for (const host of ['', '192.168.1.256', 'http://10.0.0.2', '10.0.0.1:11435', '172.32.0.1', '8.8.8.8']) {
      assert.equal(saveAiConfig({ enabled: true, host }).ok, false);
      assert.equal((await loadModels({ host })).ok, false);
    }
  });
  it('共用中心本機免配對，配對碼不存入 AI 設定，拒絕直接 SSH', async () => {
    save({center:true,code:'secret'});
    assert.equal(aiStatus().center,true);
    assert.ok(!readFileSync(join(tmp,'ai.json'),'utf8').includes('secret'));
    assert.equal((await loadModels()).ok,true);
    assert.equal((await testAi()).ok,true);
    assert.equal((await pairAi({host:'127.0.0.1',port,code:'bad'})).ok,false);
    assert.equal((await pairAi({host:'10.0.0.1',port,code:'bad'})).ok,false);
    assert.equal(saveAiConfig({enabled:true,ssh:'ssh test@host'}).ok,false);
    assert.equal((await loadModels({ssh:'ssh test@host'})).ok,false);
  });
  it('選了模型才算串接', () => {
    assert.equal(aiStatus().connected, true);
    save({ model: '' }); assert.equal(aiStatus().connected, false);
  });
  it('分段回應接得起來；送出的內容已遮蔽', async () => {
    const r = await runAiTask('search-query', { text: '找 Java 0912345678' });
    assert.deepEqual(r.ok && r.result, { conditions: ['Java'], note: '' });
    assert.equal(sent.model, 'm1'); assert.equal(sent.format, 'json');
    assert.ok(!JSON.stringify(sent).includes('0912345678'));
    assert.match(sent.messages[0].content, /"conditions"/);
  });
  it('輸入很長時加大 num_ctx；回答被截斷不採用', async () => {
    await runAiTask('search-query', { text: '字'.repeat(20000) });
    assert.ok(sent.options.num_ctx >= 26000);
    chat = (res) => lines(res, { message: { content: '{"conditions":["A"]}' } }, { done: true, done_reason: 'length' });
    const r = await runAiTask('search-query', { text: 'x' });
    assert.ok(!r.ok && r.code === 'bad_output');
  });
  it('中途斷線、服務錯誤、逾時、連不到都有清楚訊息', async () => {
    const run = async () => { const r = await runAiTask('search-query', { text: 'x' }); assert.equal(r.ok, false); return r as { code: string; error: string }; };
    chat = (res) => lines(res, { message: { content: '{"conditions":["A"]}' } });
    assert.match((await run()).error, /中斷/);
    chat = (res) => { res.statusCode = 404; res.end('{"error":"model not found"}'); };
    assert.match((await run()).error, /404.*model not found/);
    chat = () => {}; save({ timeoutMs: 1000 });
    assert.equal((await run()).code, 'timeout');
    save({ port: await closedPort() });
    assert.match((await run()).error, /SSH 通道/);
  });
  it('連接埠只收 1024～65535 的整數；預設 11435；舊設定的位址不再使用、舊的 SSH 設定不採用', () => {
    for (const p of [0, 80, 65536, 11435.5, '11435', null]) assert.equal(saveAiConfig({ enabled: true, port: p, model: 'm1' }).ok, false, String(p));
    const f = join(tmp, 'ai.json');
    writeFileSync(f, JSON.stringify({ enabled: false, endpoint: 'http://10.0.0.5:1', ssh: 'ssh -o ProxyCommand=calc u@h', model: 'm1' }));
    setAiConfigPath(f);
    assert.equal(aiStatus().host, '127.0.0.1'); assert.equal(aiStatus().port, 11435); assert.ok(!('ssh' in aiStatus()));
    save();
    const j = JSON.parse(readFileSync(f, 'utf8'));
    assert.ok(!('endpoint' in j));
  });
  it('載入模型清單：用還沒儲存的連接埠也能試；連不到與連接埠不對有清楚訊息', async () => {
    const off = await closedPort();
    save({ port: off });
    assert.deepEqual(await loadModels({ port }), { ok: true, models: ['m1:latest', 'm2:7b'] });
    const r = await loadModels();
    assert.ok(!r.ok && r.error.includes('127.0.0.1:' + off) && /SSH 通道/.test(r.error));
    assert.equal((await loadModels({ port: 80 })).ok, false);
  });
  it('直接填 SSH 一律拒絕', async () => {
    assert.equal(saveAiConfig({ enabled: true, ssh: 'ssh -o ProxyCommand=calc root@h', model: 'm1' }).ok, false);
    assert.equal((await loadModels({ ssh: 'root@h; calc' })).ok, false);
  });
  it('圖片送 images；PDF 不送出並說明', async () => {
    chat = (res) => lines(res, { message: { content: '{"text":"王小明"}' } }, { done: true });
    assert.equal((await runAiTask('ocr', { name: 'a.png' }, {}, [{ name: 'a.png', mime: 'image/png', data: 'QUJD' }])).ok, true);
    assert.deepEqual(sent.messages[1].images, ['QUJD']);
    sent = null;
    const r = await runAiTask('ocr', { name: 'a.pdf' }, {}, [{ name: 'a.pdf', mime: 'application/pdf', data: 'QUJD' }]);
    assert.ok(!r.ok && r.code === 'unsupported'); assert.equal(sent, null);
  });
  it('測試連線：成功；模型不存在時列出可用模型', async () => {
    assert.match((await testAi()).message, /連線成功/);
    save({ model: 'nope' });
    const r = await testAi();
    assert.equal(r.ok, false); assert.match(r.message, /m1:latest、m2:7b/);
  });
});
