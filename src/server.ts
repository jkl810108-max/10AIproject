// 本機覆核介面。只綁定 127.0.0.1，不連外網；寫入類請求需帶自訂標頭並通過 Host／Origin 檢查，避免被其他網站偷送資料。
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listJudgements } from './judgements.ts';
import { getRulesForEdit, previewRules, restoreRules, saveRules } from './rules-edit.ts';
import type { RulesEditInput } from './rules-edit.ts';
import { SCOPE_OPTIONS, comparePeople, conditionsFromRules, getPresets, quickSearch, savePreset, searchPeople } from './search.ts';
import type { SearchParams } from './search.ts';
import { DEFAULT_SEARCH_SCOPES } from './lib/match.ts';
import { JOBS } from './lib/jobs.ts';
import { METRIC_LABEL, buildReport, renderMailDraft, renderManagerHtml } from './report.ts';
import type { ChannelMetric } from './settings.ts';
import { defaultCtx, getStatus, runClear, runImport, runImportInbox } from './actions.ts';
import { importInbox, inboxDirOf } from './pipeline.ts';
import { candidateKeysOf, carryReview, correctionLog, listDecisions, listFixTargets, recordDecision, saveCorrection, suggestions, undoDecision } from './dupes.ts';
import type { DecisionInput, FixInput } from './dupes.ts';
import type { ActionResult, Ctx } from './actions.ts';
import { openDb } from './db.ts';
import { listCandidates, managerList, rejectionDraft, rejectionDrafts, saveReview } from './review.ts';
import { listResumes } from './resumes.ts';
import { listMails, moveMail } from './mails.ts';
import type { MailAction } from './mails.ts';
import type { ReviewInput } from './review.ts';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function send(res: ServerResponse, code: number, body: unknown, type = 'application/json; charset=utf-8'): void {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > 64 * 1024) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readBuffer(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) { reject(new Error('檔案太大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const WEB_DIR = fileURLToPath(new URL('./web/', import.meta.url));

/** 匯入檔案在專案內的存放處（位於 data/，已列入 .gitignore，不會上傳）。 */
const inboxDir = (ctx: Ctx): string => inboxDirOf(ctx.dbPath);
/** 規則檔的舊版備份與修改紀錄（位於 data/，不會上傳）。 */
const rulesHistoryDir = (ctx: Ctx): string => join(dirname(ctx.dbPath), 'rules-history');

export function createReviewServer(opts: string | Ctx): Server {
  const ctx: Ctx = typeof opts === 'string' ? { ...defaultCtx(), dbPath: opts } : opts;
  const db = openDb(ctx.dbPath);
  const server = createServer(async (req, res) => {
    try {
      const port = (server.address() as AddressInfo).port;
      const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!okHosts.includes(req.headers.host ?? '')) return send(res, 403, { error: 'Host 不允許' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const guard = (): boolean => {
        const origin = req.headers.origin;
        return req.headers['x-requested-by'] === 'recruit-ui' && !(origin && !okHosts.some((h) => origin === `http://${h}`));
      };

      if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, getStatus(ctx));
      if (req.method === 'POST' && url.pathname === '/api/mail-upload') {
        // 把使用者在網頁選的外部資料夾裡的 .eml 逐封複製進專案（data/inbox/<批次>/），之後從專案內的副本匯入
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const batch = url.searchParams.get('batch') ?? '';
        const name = basename(url.searchParams.get('name') ?? '');
        if (!/^\d{14}$/.test(batch)) return send(res, 400, { ok: false, message: '批次代碼不正確', files: [] });
        if (!name.toLowerCase().endsWith('.eml') || name.startsWith('.')) return send(res, 400, { ok: false, message: '只接受 .eml 檔案', files: [] });
        const buf = await readBuffer(req, 25 * 1024 * 1024);
        const dir = join(inboxDir(ctx), batch);
        mkdirSync(dir, { recursive: true });
        let target = join(dir, name);
        for (let i = 2; existsSync(target); i++) target = join(dir, `${name.slice(0, -4)}_${i}.eml`);
        writeFileSync(target, buf);
        return send(res, 200, { ok: true, message: '已複製', files: [] });
      }
      if (req.method === 'POST' && url.pathname === '/api/run') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { action?: string; dir?: string; batch?: string };
        const { action } = body;
        if (body.batch !== undefined && !/^\d{14}$/.test(body.batch)) return send(res, 400, { ok: false, message: '批次代碼不正確', files: [] });
        // 網頁匯入：把新批次複製進專案後，累加處理所有批次；只重建機器產生的資料表，人工覆核資料表不會被動到
        let r: ActionResult;
        switch (action) {
          case 'import': r = body.batch !== undefined ? runImportInbox(ctx) : runImport(ctx, body.dir); break;
          default: return send(res, 400, { ok: false, message: '未知的動作', files: [] });
        }
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'POST' && url.pathname === '/api/clear') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const { confirm } = JSON.parse(await readBody(req)) as { confirm?: string };
        if (confirm !== 'del') return send(res, 400, { ok: false, message: '未確認：請輸入「del」才會執行。', files: [] });
        const r = runClear(ctx, true); // 全部刪除（含人工覆核紀錄與信件副本）
        return send(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/mails') return send(res, 200, listMails(db));
      if (req.method === 'POST' && url.pathname === '/api/mail-move') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const { sha256, action } = JSON.parse(await readBody(req)) as { sha256?: string; action?: string };
        if (!['trash', 'restore', 'delete'].includes(action ?? '')) return send(res, 400, { ok: false, error: '未知的動作' });
        const r = moveMail(db, sha256 ?? '', action as MailAction, inboxDir(ctx));
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/resumes') return send(res, 200, listResumes(db));
      if (req.method === 'GET' && url.pathname === '/api/judgements') return send(res, 200, listJudgements(db));
      if (req.method === 'GET' && url.pathname === '/api/search-presets') return send(res, 200, { presets: getPresets(db), scopes: SCOPE_OPTIONS, defaultScopes: DEFAULT_SEARCH_SCOPES, jobs: JOBS.map((j) => ({ code: j.code, title: j.title })) });
      if (req.method === 'GET' && url.pathname === '/api/quick-search') return send(res, 200, quickSearch(db, url.searchParams.get('q') ?? ''));
      if (req.method === 'GET' && url.pathname === '/api/search-fill') return send(res, 200, { conditions: conditionsFromRules(url.searchParams.get('job') ?? '') });
      if (req.method === 'POST' && (url.pathname === '/api/search' || url.pathname === '/api/compare' || url.pathname === '/api/search-presets')) {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        if (url.pathname === '/api/search') return send(res, 200, searchPeople(db, body as unknown as SearchParams));
        if (url.pathname === '/api/compare') { const r = comparePeople(db, Array.isArray(body.keys) ? (body.keys as unknown[]).map(String) : [], String(body.conditions ?? '')); return send(res, r.ok ? 200 : 400, r); }
        const r = savePreset(db, String(body.jobCode ?? ''), String(body.conditions ?? ''), Array.isArray(body.scopes) ? (body.scopes as unknown[]).map(String) : []);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/dups') return send(res, 200, { suggestions: suggestions(db), ...listDecisions(db), fixLog: correctionLog(db) });
      if (req.method === 'GET' && url.pathname === '/api/fix') return send(res, 200, listFixTargets(db, url.searchParams.get('q') ?? ''));
      if (req.method === 'POST' && (url.pathname === '/api/dup-action' || url.pathname === '/api/fix')) {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        let r: { ok: true } | { ok: false; error: string };
        let carry: { old: string[]; shas: string[] } | null = null;
        if (url.pathname === '/api/fix') r = saveCorrection(db, body as unknown as FixInput);
        else if (body.action === 'undo') r = undoDecision(db, Number(body.id));
        else {
          const inp = body as unknown as DecisionInput;
          carry = inp.action === 'same' ? { old: candidateKeysOf(db, [inp.shaA, inp.shaB]), shas: [inp.shaA, inp.shaB] } : null;
          r = recordDecision(db, inp);
        }
        if (!r.ok) return send(res, 400, r);
        // 人工判定與修正都在「匯入時」套用：記下後立刻用專案內的信件副本重新計算（您的覆核決定不會被動到）
        const root = inboxDirOf(ctx.dbPath);
        if (!existsSync(root) || !readdirSync(root).length) return send(res, 200, { ok: true, rebuilt: false, message: '已記錄；因為資料不是從網頁匯入的，下次匯入時才會套用。' });
        importInbox(ctx.dbPath);
        if (carry) { const now = candidateKeysOf(db, carry.shas); if (now.length === 1) carryReview(db, carry.old, now[0]); }
        return send(res, 200, { ok: true, rebuilt: true, message: '已套用，候選人與判定已重新計算。' });
      }
      if (req.method === 'GET' && (url.pathname === '/api/report' || url.pathname === '/report-manager.html')) {
        const metric = url.searchParams.get('metric') ?? undefined;
        const n = (k: string, max: number): number | undefined => { const v = url.searchParams.get(k); return v !== null && /^\d+$/.test(v) && +v <= max ? +v : undefined; };
        if (metric !== undefined && !(metric in METRIC_LABEL)) return send(res, 400, { error: '指標不正確' });
        const rep = buildReport(db, { metric: metric as ChannelMetric | undefined, minSample: n('minSample', 1000), overdueDays: n('overdueDays', 60) });
        if (url.pathname === '/api/report') return send(res, 200, { ...rep, mailDraft: renderMailDraft(rep) });
        // 主管版：只有彙總數字，沒有姓名與聯絡資料
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(renderManagerHtml(rep));
      }
      if (req.method === 'GET' && /^\/web\/[a-z-]+\.js$/.test(url.pathname)) {
        // 各分頁的前端程式（白名單檔名，只讀 src/web 內的檔案）
        const f = join(WEB_DIR, basename(url.pathname));
        return existsSync(f) ? send(res, 200, readFileSync(f, 'utf8'), 'text/javascript; charset=utf-8') : send(res, 404, { error: 'not found' });
      }
      if (req.method === 'GET' && url.pathname === '/api/rules') return send(res, 200, getRulesForEdit(rulesHistoryDir(ctx)));
      if (req.method === 'POST' && (url.pathname === '/api/rules-preview' || url.pathname === '/api/rules-save' || url.pathname === '/api/rules-restore')) {
        // 評分條件設定：試算不寫檔；儲存與還原必填原因、先備份舊版，再立即重算判定（人工覆核不受影響）
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as RulesEditInput & { backup?: unknown };
        const r = url.pathname === '/api/rules-preview' ? previewRules(db, body)
          : url.pathname === '/api/rules-save' ? saveRules(db, body, rulesHistoryDir(ctx), ctx.dbPath)
            : restoreRules(db, body.backup, body.reason, rulesHistoryDir(ctx), ctx.dbPath);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/candidates') return send(res, 200, listCandidates(db));
      if (req.method === 'GET' && url.pathname === '/manager-list') return send(res, 200, renderManagerList(), 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/rejection-drafts') return send(res, 200, rejectionDrafts(db)); // 只產草稿，系統不寄信
      if (req.method === 'GET' && url.pathname === '/api/rejection-draft') {
        const r = rejectionDraft(db, url.searchParams.get('key') ?? '');
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'POST' && url.pathname === '/api/review') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const input = JSON.parse(await readBody(req)) as ReviewInput;
        const r = saveReview(db, input);
        return send(res, r.ok ? 200 : 400, r);
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 500, { error: err instanceof Error ? err.message : '錯誤' });
    }
  });
  server.on('close', () => db.close());

  function renderManagerList(): string {
    const rows = managerList(db);
    const cell = (s: string) => `<td>${esc(s)}</td>`;
    return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>面試名單（給用人主管）</title>
<style>body{font-family:"Microsoft JhengHei",sans-serif;margin:24px;color:#222}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 10px;font-size:14px;text-align:left;vertical-align:top}th{background:#2f5d8a;color:#fff}.n{color:#666;font-size:13px}</style></head><body>
<h1>面試名單（給用人主管）</h1><p class="n">只列招募專員已勾選「進面試」者；不含聯絡方式，也不含任何受保護的個人屬性（系統依規定不保存）。</p>
<table><tr><th>職缺</th><th>姓名</th><th>學歷</th><th>正職年資</th><th>專員理由</th><th>作品集／連結</th></tr>
${rows.map((r) => `<tr>${cell(`${r.jobCode} ${r.job}`)}${cell(r.name)}${cell(r.education)}${cell(r.fulltime)}${cell(r.reason)}${cell(r.links.join('\n'))}</tr>`).join('') || '<tr><td colspan="6">目前沒有勾選進面試的人</td></tr>'}</table></body></html>`;
  }
  return server;
}

export function startServer(opts: string | Ctx, port = 3000): Promise<Server> {
  const s = createReviewServer(opts);
  return new Promise((resolve, reject) => {
    s.once('error', reject); // 例如連接埠已被占用（EADDRINUSE），交給呼叫端處理，不要讓程式直接崩潰
    s.listen(port, '127.0.0.1', () => { s.off('error', reject); resolve(s); });
  });
}

const PAGE = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>履歷篩選系統</title>
<style>
body{font-family:"Microsoft JhengHei",sans-serif;margin:16px;color:#222}h1{font-size:20px;margin:0 0 8px}
.bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:8px 0 12px}select,input,button,textarea{font:inherit;padding:4px 6px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;font-size:13px;vertical-align:top;text-align:left}th{background:#2f5d8a;color:#fff;position:sticky;top:0}
.od{color:#b00020;font-weight:bold}.warn{color:#a15c00;cursor:help}.sec{color:#b00020;cursor:help}.msg{min-height:1.2em;font-size:13px}.ok{color:#1b7a2b}.err{color:#b00020}
.danger{border-top:1px dashed #b00020;padding-top:8px;color:#b00020}.clr{border:1px solid #b00020;color:#b00020;background:#fff}.ops{border:1px solid #2f5d8a;border-radius:6px;margin-bottom:16px}.ops legend{font-weight:bold;color:#2f5d8a}.primary{background:#2f5d8a;color:#fff}.log{white-space:pre-wrap;font-size:13px;background:#f7f7f7;border:1px solid #ddd;padding:8px;min-height:1.5em}button:disabled{opacity:.5}
.filters{background:#f4f7fb;border:1px solid #d6e0ee;border-radius:6px;padding:8px}.tabs{display:flex;gap:8px;margin-bottom:14px}.tab{padding:8px 14px;border:1px solid #2f5d8a;background:#fff;color:#2f5d8a;cursor:pointer}.tab.on{background:#2f5d8a;color:#fff}.page[hidden]{display:none}
h2{font-size:16px;margin:14px 0 6px}.wrap{max-height:70vh;overflow-x:hidden;overflow-y:auto;margin-bottom:16px;border:1px solid #ccc}#rtable{table-layout:fixed;width:100%}#rtable td{white-space:normal;overflow-wrap:anywhere;word-break:break-word;min-width:0}
table.fx{table-layout:fixed;width:100%}.fx thead th{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fx td{overflow-wrap:anywhere;word-break:break-word}.fx td input:not([type=checkbox]),.fx td select{width:100%;box-sizing:border-box}#rtable td.jobs{white-space:pre-line}#rtable td .sub{color:#555;font-size:12px}.pv{display:inline-block;max-width:calc(100% - 16px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}.more .body{white-space:normal;padding:4px 0}.more .body div{margin-bottom:3px}.dim{color:#999}#rtable details summary{cursor:pointer;color:#2f5d8a}.reason{width:200px}.draft{white-space:pre-wrap;background:#f7f7f7;border:1px solid #ccc;padding:10px;margin-top:10px}
/* ---- 版面：左側深色側邊欄＋白色卡片（寬度不足 1280 時側邊欄改為頂端列，保住 1024 寬的 14 欄表格） ---- */
body{margin:0;background:#f1f5f9;color:#1e293b}
.side{position:fixed;top:0;left:0;bottom:0;width:220px;background:#1b2330;color:#fff;padding:18px 10px;box-sizing:border-box;overflow-y:auto}
.brand{display:flex;gap:10px;align-items:center;padding:0 8px 16px;border-bottom:1px solid #334155;margin-bottom:16px}.brand b{display:block;font-size:17px}.brand small{display:block;color:#94a3b8;font-size:12px;margin-top:2px}
.logo{width:36px;height:36px;border-radius:8px;background:#334155;border:1px solid #64748b;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:18px;flex:none}
.tabs{display:flex;flex-direction:column;gap:4px;margin:0}
.tab{display:block;width:100%;text-align:left;padding:11px 14px;border:0;border-radius:8px;background:transparent;color:#e2e8f0;font-weight:bold;cursor:pointer}.tab:hover{background:#273244}
.tab.on{background:#fff;color:#1e293b;box-shadow:inset 4px 0 0 #3b82f6}
.main{margin-left:220px;padding:18px 28px 28px}
.crumb{color:#64748b;font-size:14px;margin:4px 0 14px}.crumb span{margin:0 10px}.crumb b{color:#1e293b}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:22px 24px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.card h1{font-size:24px;color:#1e293b;margin:0 0 12px}.card h2{color:#1e293b}
select,input,textarea{border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;background:#fff}input[type=checkbox]{padding:0}
button{border:1px solid #cbd5e1;border-radius:6px;background:#fff;padding:6px 12px;cursor:pointer}button:hover{background:#f8fafc}
.primary,button.primary{background:#3b6fd4;border-color:#3b6fd4;color:#fff}.primary:hover{background:#2f5db8}
.bar label{color:#334155;font-weight:600;font-size:14px}
th{background:#1e293b;color:#fff;border-color:#334155}td{border-color:#e2e8f0}tbody tr:nth-child(even){background:#f8fafc}
.wrap{border:1px solid #e2e8f0;border-radius:8px}
.filters{background:#f8fafc;border-color:#e2e8f0;border-radius:8px}
.ops{border-color:#cbd5e1;border-radius:8px}.ops legend{color:#1e293b}
@media (max-width:1279px){.side{position:static;width:auto;padding:10px 12px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}.brand{border:0;margin:0;padding:0}.tabs{flex-direction:row;flex-wrap:wrap}.tab{width:auto;padding:7px 12px}.tab.on{box-shadow:inset 0 -3px 0 #3b82f6}.main{margin-left:0;padding:10px 10px 20px}.card{padding:14px 12px}}
</style></head><body>
<aside class="side"><div class="brand"><span class="logo">履</span><span><b>履歷篩選系統</b><small>本機・招募專員使用</small></span></div>
<nav class="tabs"><button class="tab" data-p="p1">履歷資料表</button><button class="tab" data-p="p2">履歷覆核</button><button class="tab" data-p="p3">非履歷郵件</button><button class="tab" data-p="p4">判定結果</button><button class="tab" data-p="p5">週報</button><button class="tab" data-p="p6">重複與修正</button><button class="tab" data-p="p7">進階搜尋</button><button class="tab" data-p="p8">評分條件設定</button></nav></aside>
<main class="main"><div class="crumb">履歷篩選系統<span>/</span><b id="crumb"></b></div>
<div class="card">
<div id="p1" class="page">
<fieldset class="ops"><legend>匯入資料</legend>
<div id="status" class="msg"></div>
<input type="file" id="pick" multiple accept=".eml" hidden>
<div class="bar"><label>匯入來源 <select id="mode"><option value="dir">整個資料夾</option><option value="files">單封或多封信件（.eml，可多選）</option></select></label>
<button class="primary" id="doImport">匯入資料</button></div>
<div class="bar danger">
<span>危險區：</span>
<button class="clr">刪除全部資料</button>
<small>刪除前會自動備份資料庫到 data 資料夾；需輸入「del」確認。</small>
</div>
<div id="log" class="log"></div>
</fieldset>
<h1>履歷資料表（所有已匯入的履歷）</h1>
<div class="bar"><label>職缺 <select id="rjob"><option value="">全部</option></select></label>
<label>搜尋 <input id="rq" placeholder="姓名、技能或經歷內容" style="width:200px"></label> <a href="#p7" id="radv" title="帶著目前的搜尋詞、管道、年資到「進階搜尋」：可用多個條件並看到命中的原文">進階搜尋 →</a><span class="msg" id="rcount"></span></div>
<div class="msg" style="margin:-6px 0 6px;color:#666">搜尋框與「進階搜尋」用同一套比對：含工作內容；英文以完整單字比對（Java 不會找到 JavaScript，只寫 MySQL 的人要另外搜 MySQL）；可用「|」表示「或」，例如 SQL | MySQL。</div>
<div class="bar filters">
<label>管道 <select id="rch"><option value="">全部</option></select></label>
<label>正職年資至少 <input id="ryr" type="number" min="0" step="0.5" style="width:64px"> 年</label>
<label><input type="checkbox" id="ryu"> 含年資不明者</label>
<label>證照 <select id="rcs"><option value="">不限</option><option value="has">有證照</option><option value="none">無證照</option></select><input id="rcert" placeholder="關鍵字，如 TOC-QA" style="width:130px"></label>
<label>語言 <input id="rlang" placeholder="如 英文、日文" style="width:110px"></label>
<label>期望薪資 <select id="rsal"><option value="">全部</option><option value="月薪">月薪</option><option value="時薪">時薪</option><option value="面議">面議</option><option value="未填">未填</option></select>
<input id="rsmin" type="number" min="0" placeholder="最低" style="width:80px" disabled> ～ <input id="rsmax" type="number" min="0" placeholder="最高" style="width:80px" disabled></label>
<button id="rreset">重設條件</button>
</div>
<div id="rcmpout"></div>
<div class="bar" id="rcmpbar"><span class="msg" id="rpicked">勾選姓名旁的方框（2–4 位）可並排比較</span><button id="rcmp">並排比較已勾選的</button><button id="rclear">清除勾選</button></div>
<div class="wrap"><table id="rtable" class="fx"><colgroup><col style="width:8%"><col style="width:5.5%"><col style="width:11%"><col style="width:10.5%"><col style="width:6.5%"><col style="width:7.5%"><col style="width:6%"><col style="width:5%"><col style="width:5%"><col style="width:7.5%"><col style="width:7.5%"><col style="width:6%"><col style="width:7.5%"><col style="width:6%"></colgroup><thead><tr><th>職缺</th><th>姓名</th><th>聯絡資料</th><th>投遞</th><th>學歷</th><th>正職年資</th><th>技能</th><th>證照</th><th>語言</th><th>期望薪資</th><th>可到職日</th><th>作品集</th><th>工作經歷</th><th>提醒</th></tr></thead><tbody id="rrows"></tbody></table></div>
</div>
<div id="p2" class="page" hidden>
<h1>履歷覆核</h1>
<div class="bar"><label>職缺 <select id="job"><option value="">全部</option></select></label>
<label>狀態 <select id="flt"><option value="">全部</option><option value="todo">尚未決定</option><option value="od">逾期未回覆</option><option value="進面試">進面試</option><option value="備取">備取</option><option value="不適合">不適合</option></select></label>
<a href="/manager-list" target="_blank">開啟給主管的面試名單</a><span class="msg" id="msg"></span></div>
<div class="wrap" id="rvwrap" style="max-height:440px"><table class="fx"><colgroup><col style="width:11%"><col style="width:17%"><col style="width:8%"><col style="width:9.5%"><col style="width:7%"><col style="width:10.5%"><col style="width:13%"><col style="width:10.5%"><col style="width:6%"><col style="width:7.5%"></colgroup><thead><tr><th>職缺</th><th>姓名／聯絡</th><th>管道</th><th>首次投遞</th><th>提醒</th><th>決定</th><th>理由（必填）</th><th>備註</th><th>已回覆</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
<h2>婉拒信草稿清單（已標「不適合」的人）</h2>
<p class="msg">系統不會寄出任何信件。請逐封確認內容後，複製到您的信箱自行寄出；寄出後可在上表勾「已回覆」。草稿不含內部判斷理由。</p>
<div class="bar"><button id="rdreload">重新整理清單</button><button id="rdcopyall">複製全部草稿</button><span class="msg" id="rdmsg"></span></div>
<div id="rdlist"></div>
</div>
<div id="p3" class="page" hidden>
<h1>非履歷郵件（職缺到期提醒、應徵者詢問、無法判斷）</h1>
<p class="msg">履歷信不會出現在這裡。移到垃圾桶不會刪檔，可隨時還原；要永久刪除須先放進垃圾桶。</p>
<span class="msg" id="mmsg"></span>
<h2>郵件匣</h2>
<div class="wrap"><table class="fx"><colgroup><col style="width:9%"><col style="width:18%"><col style="width:22%"><col style="width:11%"><col style="width:30%"><col style="width:10%"></colgroup><thead><tr><th>類型</th><th>寄件者</th><th>主旨</th><th>日期</th><th>摘要</th><th></th></tr></thead><tbody id="mrows"></tbody></table></div>
<h2>垃圾桶</h2>
<div class="wrap"><table class="fx"><colgroup><col style="width:9%"><col style="width:18%"><col style="width:22%"><col style="width:11%"><col style="width:30%"><col style="width:10%"></colgroup><thead><tr><th>類型</th><th>寄件者</th><th>主旨</th><th>日期</th><th>丟棄時間</th><th></th></tr></thead><tbody id="trows"></tbody></table></div>
</div>
<div id="p4" class="page" hidden></div>
<div id="p5" class="page" hidden></div>
<div id="p6" class="page" hidden></div>
<div id="p7" class="page" hidden></div>
<div id="p8" class="page" hidden></div>
</div></main>
<script>
window.matchResume=(d,f)=>{if(f.ch&&!d.channels.includes(f.ch))return false;
const yr=parseFloat(f.yr);if(yr>0){const ok=d.fulltimeMonths>=yr*12||(f.yu&&d.fulltimeUnknown>0&&d.fulltimeMonths<yr*12);if(!ok)return false}
if(f.cs==='has'&&!d.certs.trim())return false;if(f.cs==='none'&&d.certs.trim())return false;
const ck=(f.ck||'').trim().toLowerCase();if(ck&&!d.certs.toLowerCase().includes(ck))return false;
const lk=(f.lk||'').trim().toLowerCase();if(lk&&!d.languages.toLowerCase().includes(lk))return false;
if(f.st&&d.salaryType!==f.st)return false;
if(f.st==='月薪'||f.st==='時薪'){const lo=parseFloat(f.lo),hi=parseFloat(f.hi);if(lo>=0&&!(d.salaryAmount>=lo))return false;if(hi>=0&&!(d.salaryAmount<=hi))return false}
const q=(f.q||'').trim();if(q){if(!f.qKeys||!d.jobs.some(j=>f.qKeys.has(j.candidateKey)))return false}
return true};
window.quickKeys=async(q)=>{q=(q||'').trim();if(!q)return null;const j=await (await fetch('/api/quick-search?q='+encodeURIComponent(q))).json();return new Set(j.keys||[])};
window.fxTable=(widths,...kids)=>{const t=document.createElement('table');t.className='fx';const g=document.createElement('colgroup');for(const w of widths){const c=document.createElement('col');c.style.width=w+'%';g.append(c)}t.append(g,...kids);return t};
</script>
<script src="/web/judge.js"></script>
<script src="/web/report.js"></script>
<script src="/web/dupes.js"></script>
<script src="/web/search.js"></script>
<script src="/web/rules.js"></script>
<script>
const $=(s)=>document.querySelector(s);let data=[];
const el=(t,p={},...k)=>{const e=document.createElement(t);for(const[a,v]of Object.entries(p))e[a]=v;e.append(...k);return e};
function say(t,ok){const m=$('#msg');m.textContent=t;m.className='msg '+(ok?'ok':'err')}
async function load(){const j=await (await fetch('/api/candidates')).json();data=Array.isArray(j)?j:[];const js=[...new Set(data.map(d=>d.jobCode+' '+d.jobTitle))];const sel=$('#job');const cv=sel.value;sel.replaceChildren(new Option('全部',''));js.sort().forEach(j=>sel.add(new Option(j,j.split(' ')[0])));sel.value=cv;render()}
function render(){const job=$('#job').value,f=$('#flt').value;const tb=$('#rows');tb.replaceChildren();
for(const d of data){if(job&&d.jobCode!==job)continue;if(f==='todo'&&d.decision)continue;if(f==='od'&&!d.overdue)continue;if(['進面試','備取','不適合'].includes(f)&&d.decision!==f)continue;
const dec=el('select',{},...['','進面試','備取','不適合'].map(v=>new Option(v||'（未決定）',v)));dec.value=d.decision||'';
const rs=el('input',{className:'reason',value:d.reason,placeholder:'一句理由'});const nt=el('input',{value:d.note,placeholder:'備註'});const rp=el('input',{type:'checkbox',checked:!!d.repliedAt,title:d.repliedAt||''});
const tip=[...d.warnings].join('\\n');const stip=d.securityFlags.join('\\n');
const save=el('button',{textContent:'儲存',onclick:async()=>{const r=await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-By':'recruit-ui'},body:JSON.stringify({key:d.key,decision:dec.value||null,reason:rs.value,note:nt.value,replied:rp.checked})});const j=await r.json();if(j.ok){say('已儲存：'+d.name,true);await load();loadDrafts()}else say(j.error,false)}});
const letter=d.decision==='不適合'?el('button',{textContent:'婉拒信草稿',title:'在這一列下方顯示草稿；再按一次收起',onclick:async()=>{const nx=row.nextElementSibling;if(nx&&nx.classList.contains('draftrow')){nx.remove();letter.textContent='婉拒信草稿';return}
const j=await (await fetch('/api/rejection-draft?key='+encodeURIComponent(d.key))).json();const txt=j.ok?'收件人：'+j.to+'\\n主旨：'+j.subject+'\\n\\n'+j.body:'';
const cp=el('button',{textContent:'複製這封',onclick:async()=>{const ok=await copyText(txt);say(ok?'已複製：'+d.name+'（請到信箱貼上並自行寄出）':'無法自動複製，請手動選取文字複製',ok)}});
row.after(el('tr',{className:'draftrow'},el('td',{colSpan:10},j.ok?el('div',{},el('div',{className:'bar'},el('b',{textContent:'婉拒信草稿｜'+d.name+'（系統不會寄信，請確認後自行寄出）'}),cp),el('div',{className:'draft',textContent:txt})):el('div',{className:'err',textContent:j.error}))));letter.textContent='收起草稿'}}):'';
const row=el('tr',{},el('td',{textContent:d.jobCode+' '+d.jobTitle}),el('td',{},d.name,el('br'),el('small',{textContent:d.phone+' '+d.email})),el('td',{textContent:d.channels.join('、')+(d.submissions>1?'（'+d.submissions+'次投遞）':'')}),el('td',{textContent:d.firstReceivedAt.slice(0,16).replace('T',' ')}),
el('td',{},d.overdue?el('span',{className:'od',textContent:'逾期 '+d.daysElapsed+' 天 '}):'',tip?el('span',{className:'warn',textContent:'⚠',title:tip}):'',stip?el('span',{className:'sec',textContent:' 🛡夾帶指令',title:stip}):''),
el('td',{},dec),el('td',{},rs),el('td',{},nt),el('td',{},rp),el('td',{},save,letter));tb.append(row)}}
$('#job').onchange=render;$('#flt').onchange=render;load();
let rdData=[];const draftText=(x)=>'收件人：'+x.to+'\\n主旨：'+x.subject+'\\n\\n'+x.body;
async function copyText(t){try{await navigator.clipboard.writeText(t);return true}catch{return false}}
async function loadDrafts(){const j=await (await fetch('/api/rejection-drafts')).json();rdData=Array.isArray(j)?j:[];
$('#rdmsg').className='msg';$('#rdmsg').textContent='共 '+rdData.length+' 封草稿';
$('#rdlist').replaceChildren(...(rdData.length?rdData.map(x=>{const pre=el('div',{className:'draft',textContent:draftText(x)});
const cp=el('button',{textContent:'複製這封',onclick:async()=>{const ok=await copyText(draftText(x));$('#rdmsg').className='msg '+(ok?'ok':'err');$('#rdmsg').textContent=ok?'已複製：'+x.name+'（請到信箱貼上並自行寄出）':'無法自動複製，請手動選取文字複製'}});
return el('details',{className:'filters',style:'margin-bottom:6px'},el('summary',{textContent:x.jobCode+' '+x.job+'｜'+x.name+'｜'+x.to+(x.repliedAt?'｜已回覆':'｜尚未回覆')}),cp,pre)}):[el('p',{className:'dim',textContent:'目前沒有標示「不適合」的人。'})]))}
$('#rdreload').onclick=loadDrafts;
$('#rdcopyall').onclick=async()=>{if(!rdData.length)return;const ok=await copyText(rdData.map(draftText).join('\\n\\n==========\\n\\n'));$('#rdmsg').className='msg '+(ok?'ok':'err');$('#rdmsg').textContent=ok?'已複製 '+rdData.length+' 封草稿（系統不會寄信，請自行寄出）':'無法自動複製，請逐封展開後手動複製'};
loadDrafts();
function more(preview,lines,cls){return el('details',{className:'more'},el('summary',{},el('span',{className:'pv '+(cls||''),textContent:preview,title:preview})),el('div',{className:'body'},...lines.map(t=>el('div',{textContent:t}))))}
const none=()=>el('span',{className:'dim',textContent:'—'});
let rdata=[],rtok=0;const rpick=new Map();
function pickMsg(t,ok){const m=$('#rpicked');if(t){m.className='msg '+(ok?'ok':'err');m.textContent=t;return}m.className='msg';m.textContent=rpick.size?'已勾選 '+rpick.size+' 位：'+[...rpick.values()].join('、'):'勾選姓名旁的方框（2–4 位）可並排比較'}
async function loadResumes(){const j=await (await fetch('/api/resumes')).json();rdata=Array.isArray(j)?j:[];rpick.clear();pickMsg();const sel=$('#rjob');const cur=sel.value;sel.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.jobs.map(j=>j.code+' '+j.title)))].sort().forEach(x=>sel.add(new Option(x,x.split(' ')[0])));sel.value=cur;const cc=$('#rch'),cv=cc.value;cc.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.channels))].sort().forEach(x=>cc.add(new Option(x,x)));cc.value=cv;renderResumes()}
async function renderResumes(){const tok=++rtok;const qk=await window.quickKeys($('#rq').value);if(tok!==rtok)return;const job=$('#rjob').value;const tb=$('#rrows');tb.replaceChildren();let n=0;
const f={qKeys:qk,q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked,cs:$('#rcs').value,ck:$('#rcert').value,lk:$('#rlang').value,st:$('#rsal').value,lo:$('#rsmin').value,hi:$('#rsmax').value};
for(const d of rdata){if(job&&!d.jobs.some(j=>j.code===job))continue;
if(!window.matchResume(d,f))continue;n++;
const expLines=d.experiences.map(x=>x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'+(x.duties?'：'+x.duties:''));
const scr=d.screeningAnswer?more('排班：'+d.screeningAnswer,['篩選題「固定可排班的星期與時段區間？」','回答：'+d.screeningAnswer]):null;
const ex=d.experiences.length?more(d.experiences.length+' 段：'+d.experiences[0].company,expLines):(d.freeTextExperience?more('敘述文字（點開看原文）',[d.freeTextExperience]):(scr||none()));
if(scr&&ex!==scr)ex.append(scr);
if(d.otherExperienceNotes.length)ex.append(el('div',{className:'n',textContent:'非正職備註：'+d.otherExperienceNotes.join('；')}));
const tip=[...d.warnings].join('\\n');const stip=d.securityFlags.join('\\n');
const pk=d.jobs[0].candidateKey;const cb=el('input',{type:'checkbox',title:'勾選後可並排比較',checked:rpick.has(pk),style:'margin:0 3px 0 0;vertical-align:-2px'});
cb.onchange=()=>{if(cb.checked){if(rpick.size>=4){cb.checked=false;pickMsg('最多勾選 4 位',false);return}rpick.set(pk,d.name)}else rpick.delete(pk);pickMsg()};
const nameCell=el('td',{},cb,d.name);if(d.sameNameHints.length)nameCell.append(el('div',{className:'warn'},more('👥 同名不同人',d.sameNameHints)));
const ship=more(d.firstReceivedAt.slice(5,10)+' · '+d.channels.join('、')+(d.submissions>1?' · '+d.submissions+'次':''),d.submissionDetails.map(x=>x.receivedAt.slice(0,16).replace('T',' ')+'｜'+x.channel+'｜'+x.jobCode+' '+x.jobTitle+(x.forwardedBy?'｜'+x.forwardedBy:'')+(x.receivedAtSource&&x.receivedAtSource!=='mail'?'｜時間來源：'+x.receivedAtSource:'')),'wide');
tb.append(el('tr',{},el('td',{className:'jobs',textContent:d.jobs.map(j=>j.code+' '+j.title).join('\\n')}),nameCell,el('td',{},el('div',{textContent:d.phone+(d.residence?' · '+d.residence:'')}),el('div',{className:'sub',textContent:d.email})),el('td',{},ship),
el('td',{},d.education.length?more(d.education[0]+(d.education.length>1?' 等'+d.education.length+'項':''),d.education):none()),el('td',{textContent:d.fulltime}),
el('td',{},d.skills?more(d.skills,[d.skills]):none()),el('td',{},d.certs?more(d.certs,[d.certs]):none()),el('td',{},d.languages?more(d.languages,[d.languages]):none()),
el('td',{textContent:d.desiredSalary}),el('td',{textContent:d.availableDate}),el('td',{},d.portfolioUrls.length?more(d.portfolioUrls[0],d.portfolioUrls):none()),el('td',{},ex),
el('td',{},tip?el('span',{className:'warn',textContent:'⚠ '+d.warnings.length+' 項',title:tip}):'',stip?el('span',{className:'sec',textContent:' 🛡夾帶指令',title:stip}):'')))}
$('#rcount').textContent='符合 '+n+' / 共 '+rdata.length+' 位（同一人投多個職缺或多個管道已合併為一列；滑鼠移到 ⚠ 可看提醒內容）'}
async function loadMails(){const j=await (await fetch('/api/mails')).json();const box=Array.isArray(j.inbox)?j.inbox:[],tr=Array.isArray(j.trash)?j.trash:[];
const act=(m,a,t)=>el('button',{textContent:t,onclick:async()=>{if(a==='delete'&&!confirm('永久刪除這封信？專案內的信件副本也會刪除，無法復原。'))return;const r=await fetch('/api/mail-move',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({sha256:m.sha256,action:a})});const x=await r.json();$('#mmsg').className='msg '+(x.ok?'ok':'err');$('#mmsg').textContent=x.ok?x.message:x.error;await loadMails();await status()}});
const base=(m)=>[el('td',{textContent:m.kindLabel}),el('td',{textContent:m.from}),el('td',{textContent:m.subject}),el('td',{textContent:m.date.slice(0,16).replace('T',' ')})];
$('#mrows').replaceChildren(...(box.length?box.map(m=>el('tr',{},...base(m),el('td',{textContent:m.summary}),el('td',{},act(m,'trash','移到垃圾桶')))):[el('tr',{},el('td',{colSpan:6,textContent:'目前沒有非履歷郵件'}))]));
$('#trows').replaceChildren(...(tr.length?tr.map(m=>el('tr',{},...base(m),el('td',{textContent:m.trashedAt.slice(0,16).replace('T',' ')}),el('td',{},act(m,'restore','還原'),act(m,'delete','永久刪除')))):[el('tr',{},el('td',{colSpan:6,textContent:'垃圾桶是空的'}))]))}
function salaryUi(){const on=['月薪','時薪'].includes($('#rsal').value);$('#rsmin').disabled=!on;$('#rsmax').disabled=!on;if(!on){$('#rsmin').value='';$('#rsmax').value=''}}
for(const id of ['rjob','rch','rcs','rsal','ryu'])$('#'+id).onchange=()=>{salaryUi();renderResumes()};
for(const id of ['ryr','rcert','rlang','rsmin','rsmax'])$('#'+id).oninput=renderResumes;
let rqT;$('#rq').oninput=()=>{clearTimeout(rqT);rqT=setTimeout(renderResumes,250)};
function keepBar(f){const b=$('#rcmpbar'),y=b.getBoundingClientRect().top;return Promise.resolve(f()).then(()=>window.scrollBy(0,b.getBoundingClientRect().top-y))}
$('#rcmp').onclick=()=>{if(rpick.size<2){pickMsg('請勾選 2 到 4 位',false);return}keepBar(()=>window.renderCompare($('#rcmpout'),[...rpick.keys()],$('#rq').value,false))};
$('#rclear').onclick=()=>{keepBar(()=>{rpick.clear();pickMsg();$('#rcmpout').replaceChildren();return renderResumes()})};
$('#radv').onclick=(e)=>{e.preventDefault();showPage('p7');window.openAdvancedSearch({q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked})};
$('#rreset').onclick=()=>{for(const id of ['rjob','rch','rcs','rsal','rq','ryr','rcert','rlang','rsmin','rsmax'])$('#'+id).value='';$('#ryu').checked=false;salaryUi();renderResumes()};
loadResumes();
window.refreshAfterRules=async()=>{await status();await load();await loadResumes();await loadMails()};
const H={'X-Requested-By':'recruit-ui'};
function logIt(r){const l=$('#log');l.className='log '+(r.ok?'ok':'err');l.textContent=(r.ok?'成功：':'未完成：')+r.message+(r.errors&&r.errors.length?'\\n- '+r.errors.join('\\n- '):'')}
async function status(){const s=await (await fetch('/api/status')).json();
$('#status').textContent='候選人 '+s.candidates+' 位｜投遞 '+s.submissions+' 筆';
}
async function busy(on){document.querySelectorAll('button').forEach(b=>b.disabled=on)}
async function runAct(action,batch){busy(true);$('#log').className='log';$('#log').textContent='執行中…';
try{const r=await fetch('/api/run',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({action:action,batch:batch})});logIt(await r.json())}catch(e){logIt({ok:false,message:String(e)})}
busy(false);await status();await load();await loadResumes();await loadMails()}
$('#doImport').onclick=()=>{const p=$('#pick');p.value='';p.webkitdirectory=$('#mode').value==='dir';p.click()};
function showPage(id){document.querySelectorAll('.page').forEach(x=>x.hidden=x.id!==id);document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('on',t.dataset.p===id));const ct=document.querySelector('.tab[data-p="'+id+'"]');if(ct)$('#crumb').textContent=ct.textContent;history.replaceState(null,'','#'+id);if(window.pageHooks&&window.pageHooks[id])window.pageHooks[id]()}
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>showPage(t.dataset.p));
showPage(/^#p[1-9]$/.test(location.hash)?location.hash.slice(1):'p1');
$('#pick').onchange=async()=>{const fs=[...$('#pick').files].filter(f=>f.name.toLowerCase().endsWith('.eml'));
if(!fs.length){logIt({ok:false,message:'選的內容裡沒有 .eml 信件，沒有匯入。'});return}
const d=new Date(),p=(n)=>String(n).padStart(2,'0');const batch=''+d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds());
busy(true);let n=0;
try{for(const f of fs){const r=await fetch('/api/mail-upload?batch='+batch+'&name='+encodeURIComponent(f.name),{method:'POST',headers:H,body:f});const j=await r.json();if(!j.ok)throw new Error(f.name+'：'+j.message);n++;$('#log').className='log';$('#log').textContent='複製進專案中… '+n+'/'+fs.length}}
catch(e){busy(false);logIt({ok:false,message:'複製失敗，未匯入：'+String(e)});return}
busy(false);await runAct('import',batch)};
document.querySelectorAll('.clr').forEach(b=>b.onclick=async()=>{
const c=prompt('將刪除全部資料：候選人、投遞、經歷、專員的勾選／理由／備註，以及專案內複製的信件副本（你電腦上的原始信件不受影響）。\\n刪除前會自動備份資料庫。\\n確定請輸入：del');
if(c!=='del'){logIt({ok:false,message:'已取消，沒有刪除任何資料。'});return}
busy(true);try{const r=await fetch('/api/clear',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({confirm:c})});logIt(await r.json())}catch(e){logIt({ok:false,message:String(e)})}
busy(false);await status();await load();await loadResumes();await loadMails()});
loadMails();status();
</script></body></html>`;
