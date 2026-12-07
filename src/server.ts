// 本機覆核介面。只綁定 127.0.0.1，不連外網；寫入類請求需帶自訂標頭並通過 Host／Origin 檢查，避免被其他網站偷送資料。
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listJudgements } from './judgements.ts';
import { getRulesForEdit, previewRules, restoreRules, saveRules } from './rules-edit.ts';
import type { RulesEditInput } from './rules-edit.ts';
import { SCOPE_OPTIONS, comparePeople, conditionsFromRules, getPresets, quickSearch, savePreset, searchPeople } from './search.ts';
import type { SearchParams } from './search.ts';
import { DEFAULT_SEARCH_SCOPES } from './lib/match.ts';
import { JOBS } from './lib/jobs.ts';
import { METRIC_LABEL, buildReport, renderMailDraft, renderManagerHtml } from './report.ts';
import { buildDashboard } from './dashboard.ts';
import type { ChannelMetric } from './settings.ts';
import { REPORT_CONFIG, isDate, saveAsOf } from './settings.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { rescore } from './judge.ts';
import { loadRules } from './rules.ts';
import { defaultCtx, getStatus, listBackups, runClear, runImport, runImportInbox, runRestore } from './actions.ts';
import { importInbox, inboxDirOf } from './pipeline.ts';
import { candidateKeysOf, carryReview, correctionLog, listDecisions, listFixTargets, recordDecision, saveCorrection, suggestions, undoDecision } from './dupes.ts';
import type { DecisionInput, FixInput } from './dupes.ts';
import type { ActionResult, Ctx } from './actions.ts';
import { openDb } from './db.ts';
import { listCandidates, managerList, rejectionDraft, rejectionDrafts, saveReview } from './review.ts';
import { listResumes } from './resumes.ts';
import { listMails, mailContent, moveMail } from './mails.ts';
import type { MailAction } from './mails.ts';
import { CHANNELS, listManualResumes, saveManualResume, undoManualResume } from './manual-resume.ts';
import type { ManualResume } from './manual-resume.ts';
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
      if (req.method === 'GET' && url.pathname === '/api/system') return send(res, 200, { db: resolve(ctx.dbPath), inbox: resolve(inboxDir(ctx)), backup: resolve(dirname(ctx.dbPath)), rulesHistory: resolve(rulesHistoryDir(ctx)), asOf: REPORT_CONFIG.asOf, today: dateToIsoTaipei(new Date()).slice(0, 10), backups: listBackups(ctx) });
      // 基準日（「今天」）：年資、逾期、可到職日旗標、週報預設截止日都以它計算。改了要用信件副本重新匯入（年資在匯入時計算）
      if (req.method === 'POST' && url.pathname === '/api/as-of') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { asOf?: unknown };
        if (!isDate(body.asOf)) return send(res, 400, { ok: false, error: '日期格式不正確（YYYY-MM-DD）' });
        const old = REPORT_CONFIG.asOf;
        saveAsOf(body.asOf);
        try {
          if (existsSync(inboxDir(ctx)) && readdirSync(inboxDir(ctx)).length) importInbox(ctx.dbPath); else rescore(db, loadRules());
        } catch (e) { saveAsOf(old); throw e; }
        return send(res, 200, { ok: true, asOf: body.asOf, message: `基準日已改為 ${body.asOf}，年資、逾期與旗標已重新計算（您的覆核決定不受影響）。` });
      }
      // 從備份還原（需輸入 restore 確認；還原前自動再備份一次）
      if (req.method === 'POST' && url.pathname === '/api/restore') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { file?: unknown; confirm?: unknown };
        if (body.confirm !== 'restore') return send(res, 400, { ok: false, message: '需輸入 restore 確認' });
        const r = runRestore(ctx, db, String(body.file ?? ''));
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/mails') return send(res, 200, { ...listMails(db), converted: listManualResumes(db), jobs: JOBS.map((j) => ({ code: j.code, title: j.title })), channels: CHANNELS });
      if (req.method === 'POST' && url.pathname === '/api/mail-to-resume') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Partial<ManualResume> & { action?: string };
        const r = body.action === 'undo' ? undoManualResume(db, String(body.sha256 ?? ''), String(body.reason ?? '')) : saveManualResume(db, body);
        if (!r.ok) return send(res, 400, r);
        // 人工判定在「匯入時」套用：記下後立刻用專案內的信件副本重新計算（覆核決定不會被動到）
        const root = inboxDirOf(ctx.dbPath);
        if (!existsSync(root) || !readdirSync(root).length) return send(res, 200, { ok: true, rebuilt: false, message: '已記錄；因為資料不是從網頁匯入的，下次匯入時才會套用。' });
        importInbox(ctx.dbPath);
        return send(res, 200, { ok: true, rebuilt: true, message: body.action === 'undo' ? '已改回無法判斷郵件，履歷資料已重新計算。' : '已轉成履歷，可到「履歷資料表」「履歷覆核」「判定結果」查看。' });
      }
      if (req.method === 'GET' && url.pathname === '/api/mail-content') {
        const r = mailContent(db, url.searchParams.get('sha') ?? '', inboxDir(ctx));
        return send(res, r.ok ? 200 : 400, r);
      }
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
      if (req.method === 'GET' && url.pathname === '/api/dashboard') {
        const scope = url.searchParams.get('scope') ?? 'all';
        if (scope !== 'all' && scope !== 'week') return send(res, 400, { error: '期間只能是 all 或 week' });
        return send(res, 200, buildDashboard(db, scope));
      }
      if (req.method === 'GET' && (url.pathname === '/api/report' || url.pathname === '/report-manager.html')) {
        const metric = url.searchParams.get('metric') ?? undefined;
        const n = (k: string, max: number): number | undefined => { const v = url.searchParams.get(k); return v !== null && /^\d+$/.test(v) && +v <= max ? +v : undefined; };
        if (metric !== undefined && !(metric in METRIC_LABEL)) return send(res, 400, { error: '指標不正確' });
        // 統計截止日：YYYY-MM-DD 且是真的日期；沒給就用設定的基準日
        const asOf = url.searchParams.get('asOf') || undefined;
        if (asOf !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(asOf) && !Number.isNaN(Date.parse(`${asOf}T00:00:00Z`)) && new Date(`${asOf}T00:00:00Z`).toISOString().slice(0, 10) === asOf)) return send(res, 400, { error: '統計截止日格式不正確（YYYY-MM-DD）' });
        const rep = buildReport(db, { metric: metric as ChannelMetric | undefined, minSample: n('minSample', 1000), overdueDays: n('overdueDays', 60), asOf });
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
      // 不把內部錯誤（SQL 等）原文給畫面；細節只印在啟動系統的視窗裡
      if (err instanceof SyntaxError) return send(res, 400, { error: '送出的資料格式不正確，請重新整理頁面再試' });
      console.error(err);
      return send(res, 500, { error: '系統發生錯誤，請重新整理頁面再試；若一直發生，請把啟動視窗裡的訊息提供給維護人員' });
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
.od{color:#b00020;font-weight:bold}.warn{color:#a15c00;cursor:pointer}.nbadge{margin-left:6px;padding:0 7px;border-radius:9px;background:#475569;color:#fff;font-size:11px;font-weight:bold;line-height:18px;display:inline-block}.nbadge.hot{background:#dc2626}.wact{color:#b00020;font-weight:bold;cursor:pointer}.winfo{color:#8a94a3;cursor:pointer}.tipbtn{border-radius:4px;padding:0 2px}.tipbtn:hover,.tipbtn.on{background:#fff1d6}.pop{position:fixed;z-index:50;max-width:480px;max-height:60vh;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.18);padding:10px 14px;font-size:14.5px;line-height:1.65}.pop b{font-size:15px}.pop ul{margin:6px 0 0;padding-left:20px}.pop li{margin-bottom:4px;white-space:pre-wrap;overflow-wrap:anywhere}.cellpop{display:block;cursor:pointer}.cellpop .pv{max-width:100%}.pvw{text-decoration:underline dotted #94a3b8;text-underline-offset:3px}.sec{color:#b00020;cursor:pointer}.msg{min-height:1.2em;font-size:13px}.ok{color:#1b7a2b}.err{color:#b00020}
.danger{border-top:1px dashed #b00020;padding-top:8px;color:#b00020}.clr{border:1px solid #b00020;color:#b00020;background:#fff}.syscard{border:1px solid #e2e8f0;border-radius:12px;padding:16px 20px;margin:14px 0}.syscard h2{margin:0 0 10px;font-size:17px}.syscard h2.dz{color:#b00020}.paths{display:grid;grid-template-columns:140px 1fr;gap:10px 16px;margin:0}.paths dt{color:#64748b}.paths dd{margin:0;font-family:Consolas,monospace;overflow-wrap:anywhere}#syslog:empty{display:none}.ops{border:1px solid #2f5d8a;border-radius:6px;margin-bottom:16px}.ops legend{font-weight:bold;color:#2f5d8a}.primary{background:#2f5d8a;color:#fff}.log{white-space:pre-wrap;font-size:13px;background:#f7f7f7;border:1px solid #ddd;padding:8px;min-height:1.5em}.log:empty{display:none}button:disabled{opacity:.5}
.filters{background:#f4f7fb;border:1px solid #d6e0ee;border-radius:6px;padding:8px}.tabs{display:flex;gap:8px;margin-bottom:14px}.tab{padding:8px 14px;border:1px solid #2f5d8a;background:#fff;color:#2f5d8a;cursor:pointer}.tab.on{background:#2f5d8a;color:#fff}.page[hidden]{display:none}
h2{font-size:16px;margin:14px 0 6px}.wrap{max-height:70vh;overflow-x:hidden;overflow-y:auto;margin-bottom:16px;border:1px solid #ccc}#rtable{table-layout:fixed;width:100%}#rtable td{white-space:normal;overflow-wrap:anywhere;word-break:break-word;min-width:0}
table.fx{table-layout:fixed;width:100%}.fx thead th{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fx td{overflow-wrap:anywhere;word-break:break-word}.fx td input:not([type=checkbox]),.fx td select{width:100%;box-sizing:border-box}#rtable td.jobs{white-space:pre-line}#rtable td .sub{color:#555;font-size:12px}.pv{display:inline-block;max-width:calc(100% - 16px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}.more .body{white-space:normal;padding:4px 0}.more .body div{margin-bottom:3px}.dim{color:#999}#rtable details summary{cursor:pointer;color:#2f5d8a}.reason{width:200px}.undonote{margin-top:4px;padding:3px 6px;border-radius:6px;background:#fff7e6;color:#8a5a00;font-size:12.5px}.prevrv{margin-top:4px;padding:3px 6px;border-radius:6px;background:#eef3f9;color:#2f4a6d;font-size:12.5px}.convform{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:flex-end;margin:4px 0}.convform label{display:flex;flex-direction:column;gap:2px;font-size:13px}.convform input,.convform select{min-width:150px}.mailhead{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:2px 16px;margin-bottom:6px}.mailtext{white-space:pre-wrap;max-height:420px;overflow:auto;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;margin:6px 0;font:13px/1.6 Consolas,"Microsoft JhengHei",monospace}.draft{white-space:pre-wrap;background:#f7f7f7;border:1px solid #ccc;padding:10px;margin-top:10px}
/* ---- 版面：左側深色側邊欄＋白色卡片（寬度不足 1280 時側邊欄改為頂端列，保住 1024 寬的 14 欄表格） ---- */
body{margin:0;background:#f1f5f9;color:#1e293b}
.side{position:fixed;top:0;left:0;bottom:0;width:236px;background:#1b2330;color:#fff;padding:18px 10px;box-sizing:border-box;overflow-y:auto}
.brand{display:flex;gap:10px;align-items:center;padding:0 8px 16px;border-bottom:1px solid #334155;margin-bottom:16px}.brand b{display:block;font-size:17px}.brand small{display:block;color:#94a3b8;font-size:12px;margin-top:2px}
.logo{width:40px;height:40px;border-radius:10px;background:#3b5bdb;display:flex;align-items:center;justify-content:center;flex:none}.logo::before{content:'';width:20px;height:20px;background:#fff;-webkit-mask:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'/><path d='M14 2v6h6M16 13H8M16 17H8M10 9H8'/></svg>") no-repeat center/contain;mask:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'/><path d='M14 2v6h6M16 13H8M16 17H8M10 9H8'/></svg>") no-repeat center/contain}
.tabs{display:flex;flex-direction:column;gap:4px;margin:0}
.grp{color:#7c8aa0;font-size:13px;letter-spacing:.12em;padding:14px 14px 6px}.grp:first-child{padding-top:2px}
.tab{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:10px 14px;border:0;border-radius:8px;background:transparent;color:#e2e8f0;font-size:15px;font-weight:500;cursor:pointer}
.tab::before{content:'';width:18px;height:18px;flex:none;background:currentColor;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;-webkit-mask-size:contain;mask-size:contain}
.tab[data-p="p1"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='18' height='18' rx='2'/><path d='M3 9h18M3 15h18M9 3v18'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='18' height='18' rx='2'/><path d='M3 9h18M3 15h18M9 3v18'/></svg>")}
.tab[data-p="p3"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='2' y='4' width='20' height='16' rx='2'/><path d='m22 7-10 6L2 7'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='2' y='4' width='20' height='16' rx='2'/><path d='m22 7-10 6L2 7'/></svg>")}
.tab[data-p="p6"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='8' y='8' width='14' height='14' rx='2'/><path d='M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='8' y='8' width='14' height='14' rx='2'/><path d='M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'/></svg>")}
.tab[data-p="p4"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='10'/><circle cx='12' cy='12' r='6'/><circle cx='12' cy='12' r='2'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='10'/><circle cx='12' cy='12' r='6'/><circle cx='12' cy='12' r='2'/></svg>")}
.tab[data-p="p2"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='m9 11 3 3L22 4'/><path d='M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='m9 11 3 3L22 4'/><path d='M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'/></svg>")}
.tab[data-p="p10"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='7' height='9' rx='1'/><rect x='14' y='3' width='7' height='5' rx='1'/><rect x='14' y='12' width='7' height='9' rx='1'/><rect x='3' y='16' width='7' height='5' rx='1'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='7' height='9' rx='1'/><rect x='14' y='3' width='7' height='5' rx='1'/><rect x='14' y='12' width='7' height='9' rx='1'/><rect x='3' y='16' width='7' height='5' rx='1'/></svg>")}
.tab[data-p="p5"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 3v18h18'/><path d='M7 16v-4M12 16V8M17 16v-7'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 3v18h18'/><path d='M7 16v-4M12 16V8M17 16v-7'/></svg>")}
.tab[data-p="p7"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='11' cy='11' r='8'/><path d='m21 21-4.3-4.3'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='11' cy='11' r='8'/><path d='m21 21-4.3-4.3'/></svg>")}
.tab[data-p="p8"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'/></svg>")}
.tab[data-p="p9"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><ellipse cx='12' cy='5' rx='9' ry='3'/><path d='M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5'/><path d='M3 12c0 1.7 4 3 9 3s9-1.3 9-3'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><ellipse cx='12' cy='5' rx='9' ry='3'/><path d='M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5'/><path d='M3 12c0 1.7 4 3 9 3s9-1.3 9-3'/></svg>")}.tab:hover{background:#273244}
.tab.on{background:#2b3b5c;color:#fff;box-shadow:inset 3px 0 0 #5b8cff}
.main{margin-left:236px;padding:18px 28px 28px}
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
@media (max-width:1279px){.grp{display:none}.tab::before{display:none}.side{position:static;width:auto;padding:10px 12px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}.brand{border:0;margin:0;padding:0}.tabs{flex-direction:row;flex-wrap:wrap}.tab{width:auto;padding:7px 12px}.tab.on{box-shadow:inset 0 -3px 0 #3b82f6}.main{margin-left:0;padding:10px 10px 20px}.card{padding:14px 12px}}
</style></head><body>
<aside class="side"><div class="brand"><span class="logo"></span><span><b>履歷篩選系統</b><small>Recruiting Console・本機</small></span></div>
<!-- 左側選單（2026-12-04 依使用者提供的圖改版）：工作／分析／維護三組；儀表板＝p10；容器 id p1–p9 不變，按鈕順序與容器順序無關。 --><nav class="tabs"><div class="grp">工作</div><button class="tab" data-p="p1">履歷資料表</button><button class="tab" data-p="p3">無法判斷郵件<span class="nbadge" id="nb3" hidden></span></button><button class="tab" data-p="p6">重複與修正</button><div class="grp">分析</div><button class="tab" data-p="p4">判定結果</button><button class="tab" data-p="p2">履歷覆核<span class="nbadge hot" id="nb2" hidden></span></button><button class="tab" data-p="p10">儀表板</button><button class="tab" data-p="p5">週報</button><div class="grp">維護</div><button class="tab" data-p="p7">進階搜尋</button><button class="tab" data-p="p8">評分條件設定</button><button class="tab" data-p="p9">系統</button></nav></aside>
<main class="main"><div class="crumb">履歷篩選系統<span>/</span><b id="crumb"></b></div>
<div class="card">
<div id="p1" class="page">
<fieldset class="ops"><legend>匯入資料</legend>
<div id="status" class="msg"></div>
<input type="file" id="pick" multiple accept=".eml" hidden>
<div class="bar"><label>匯入來源 <select id="mode"><option value="dir">整個資料夾</option><option value="files">單封或多封信件（.eml，可多選）</option></select></label>
<button class="primary" id="doImport">匯入資料</button></div>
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
<label>提醒 <select id="rwarn"><option value="">全部</option><option value="any">有提醒（紅色或灰色）</option><option value="act">有紅色 ⚠（需要處理）</option><option value="info">只有灰色 ⓘ（僅供參考）</option><option value="none">沒有提醒</option></select></label>
<button id="rreset">重設條件</button>
</div>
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
<div class="bar"><button id="rdreload">重新整理清單</button><button id="rdcopyall" title="預設只複製尚未勾「已回覆」的人，避免重複寄信">複製全部草稿（尚未回覆）</button><label><input type="checkbox" id="rdinclrep"> 含已回覆</label><span class="msg" id="rdmsg"></span></div>
<div id="rdlist"></div>
</div>
<div id="p3" class="page" hidden>
<h1>無法判斷郵件（職缺到期提醒、應徵者詢問、無法判斷類型的信）</h1>
<p class="msg">系統沒有當成履歷的信都在這裡；按「看原信」可在該列下方看信件內容（性別、年齡等敏感欄位已遮蔽）。移到垃圾桶不會刪檔，可隨時還原；要永久刪除須先放進垃圾桶。</p>
<span class="msg" id="mmsg"></span>
<h2>郵件匣</h2>
<div class="wrap"><table class="fx"><colgroup><col style="width:9%"><col style="width:18%"><col style="width:20%"><col style="width:11%"><col style="width:27%"><col style="width:15%"></colgroup><thead><tr><th>類型</th><th>寄件者</th><th>主旨</th><th>日期</th><th>摘要</th><th></th></tr></thead><tbody id="mrows"></tbody></table></div>
<h2>垃圾桶</h2>
<div class="wrap"><table class="fx"><colgroup><col style="width:9%"><col style="width:18%"><col style="width:20%"><col style="width:11%"><col style="width:27%"><col style="width:15%"></colgroup><thead><tr><th>類型</th><th>寄件者</th><th>主旨</th><th>日期</th><th>丟棄時間</th><th></th></tr></thead><tbody id="trows"></tbody></table></div>
<h2>已人工轉成履歷的信</h2>
<p class="msg">在郵件匣按「轉成履歷」並確認後，信件會移到這裡，人選出現在履歷資料表、履歷覆核與判定結果；重新匯入也會保留。按「改回」需填理由。</p>
<div class="wrap"><table class="fx"><colgroup><col style="width:11%"><col style="width:15%"><col style="width:10%"><col style="width:24%"><col style="width:17%"><col style="width:10%"><col style="width:13%"></colgroup><thead><tr><th>姓名</th><th>職缺</th><th>管道</th><th>主旨</th><th>理由</th><th>轉入時間</th><th></th></tr></thead><tbody id="crows"></tbody></table></div>
</div>
<div id="p4" class="page" hidden></div>
<div id="p5" class="page" hidden></div>
<div id="p6" class="page" hidden></div>
<div id="p7" class="page" hidden></div>
<div id="p8" class="page" hidden></div>
<div id="p10" class="page" hidden></div>
<div id="p9" class="page" hidden>
<h1>系統</h1>
<p class="msg">資料存放位置與資料維護。所有資料都只存在這台電腦。</p>
<div class="syscard"><h2>資料位置</h2><dl class="paths" id="syspaths"></dl></div>
<div class="syscard"><h2 class="dz">刪除全部資料</h2>
<p class="msg">刪除候選人、投遞、經歷、專員的勾選／理由／備註、疑似重複的判定、欄位修正紀錄，以及專案內複製的信件副本（您電腦上的原始信件不受影響）。各職缺儲存的搜尋條件與評分條件設定不會刪除。刪除前會自動備份資料庫到 data 資料夾；需輸入「del」確認。</p>
<button class="clr">刪除全部資料</button>
<div id="syslog" class="log" style="margin-top:10px"></div></div>
</div>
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
<script src="/web/system.js"></script>
<script src="/web/dashboard.js"></script>
<script>
const $=(s)=>document.querySelector(s);let data=[];
const el=(t,p={},...k)=>{const e=document.createElement(t);for(const[a,v]of Object.entries(p))e[a]=v;e.append(...k);return e};
// 提醒彈出視窗：點 ⚠／🛡 顯示內容，再點一次（或點別處、捲動、按 Esc）關閉
let popAt=null;const popEl=el('div',{className:'pop',hidden:true,onclick:(e)=>e.stopPropagation()});document.body.append(popEl);
function closePop(){popEl.hidden=true;if(popAt)popAt.classList.remove('on');popAt=null}
function warnBtn(d,short){const n=d.warnings.length,a=d.warnAction||0,i=n-a;if(!n)return '';const lines=d.warnings.map((w,k)=>(k<a?'【需要處理】':'【僅供參考】')+w);const head='提醒：需要處理 '+a+' 項、僅供參考 '+i+' 項';return a?tipBtn(short?'⚠':'⚠ '+a+' 項','wact',head,lines):tipBtn(short?'ⓘ':'ⓘ '+i+' 項','winfo',head,lines)}
function tipBtn(txt,cls,head,lines){const b=el('span',{className:cls+' tipbtn',textContent:txt,title:'點一下看內容，再點一下關閉',tabIndex:0});b.onclick=(e)=>{e.stopPropagation();if(popAt===b){closePop();return}closePop();popAt=b;b.classList.add('on');popEl.replaceChildren(el('b',{textContent:head}),el('ul',{},...lines.map(x=>el('li',{textContent:x}))));popEl.hidden=false;const r=b.getBoundingClientRect(),w=popEl.offsetWidth,h=popEl.offsetHeight;let x=Math.max(8,Math.min(r.right-w,window.innerWidth-w-8));let y=r.bottom+6;if(y+h>window.innerHeight-8)y=Math.max(8,r.top-h-6);popEl.style.left=x+'px';popEl.style.top=y+'px'};b.onkeydown=(e)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();b.click()}};return b}
document.addEventListener('click',closePop);window.addEventListener('scroll',closePop,true);document.addEventListener('keydown',(e)=>{if(e.key==='Escape')closePop()});
function say(t,ok){const m=$('#msg');m.textContent=t;m.className='msg '+(ok?'ok':'err')}
async function load(){const j=await (await fetch('/api/candidates')).json();data=Array.isArray(j)?j:[];const js=[...new Set(data.map(d=>d.jobCode+' '+d.jobTitle))];const sel=$('#job');const cv=sel.value;sel.replaceChildren(new Option('全部',''));js.sort().forEach(j=>sel.add(new Option(j,j.split(' ')[0])));sel.value=cv;render()}
function render(){const job=$('#job').value,f=$('#flt').value;const tb=$('#rows');tb.replaceChildren();
for(const d of data){if(job&&d.jobCode!==job)continue;if(f==='todo'&&d.decision)continue;if(f==='od'&&!d.overdue)continue;if(['進面試','備取','不適合'].includes(f)&&d.decision!==f)continue;
const dec=el('select',{},...['','進面試','備取','不適合'].map(v=>new Option(v||'（未決定）',v)));dec.value=d.decision||'';
const rs=el('input',{className:'reason',value:d.reason,placeholder:'一句理由'});const nt=el('input',{value:d.note,placeholder:'備註'});const rp=el('input',{type:'checkbox',checked:!!d.repliedAt,title:d.repliedAt||''});
const save=el('button',{textContent:'儲存',onclick:async()=>{const r=await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-By':'recruit-ui'},body:JSON.stringify({key:d.key,decision:dec.value||null,reason:rs.value,note:nt.value,replied:rp.checked})});const j=await r.json();if(j.ok){say('已儲存：'+d.name,true);if(window.refreshBadges)window.refreshBadges();await load();loadDrafts()}else say(j.error,false)}});
const letter=d.decision==='不適合'?el('button',{textContent:'婉拒信草稿',title:'在這一列下方顯示草稿；再按一次收起',onclick:async()=>{const nx=row.nextElementSibling;if(nx&&nx.classList.contains('draftrow')){nx.remove();letter.textContent='婉拒信草稿';return}
const j=await (await fetch('/api/rejection-draft?key='+encodeURIComponent(d.key))).json();const txt=j.ok?'收件人：'+j.to+'\\n主旨：'+j.subject+'\\n\\n'+j.body:'';
const cp=el('button',{textContent:'複製這封',onclick:async()=>{const ok=await copyText(txt);say(ok?'已複製：'+d.name+'（請到信箱貼上並自行寄出）':'無法自動複製，請手動選取文字複製',ok)}});
row.after(el('tr',{className:'draftrow'},el('td',{colSpan:10},j.ok?el('div',{},el('div',{className:'bar'},el('b',{textContent:'婉拒信草稿｜'+d.name+'（系統不會寄信，請確認後自行寄出）'}),cp),el('div',{className:'draft',textContent:txt})):el('div',{className:'err',textContent:j.error}))));letter.textContent='收起草稿'}}):'';
const prev=(d.previousReviews||[]).map(p=>el('div',{className:'prevrv',textContent:'↪ 原職缺 '+p.jobCode+' '+p.jobTitle+' 的覆核紀錄（已改派，僅供查閱）：'+(p.decision||'未決定')+(p.reason?'｜'+p.reason:'')+(p.note?'｜備註：'+p.note:'')+(p.updatedAt?'｜'+p.updatedAt.slice(0,16).replace('T',' '):'')}));
const row=el('tr',{},el('td',{textContent:d.jobCode+' '+d.jobTitle}),el('td',{},d.name,el('br'),el('small',{textContent:d.phone+' '+d.email}),...prev),el('td',{textContent:d.channels.join('、')+(d.submissions>1?'（'+d.submissions+'次投遞）':'')}),el('td',{textContent:d.firstReceivedAt.slice(0,16).replace('T',' ')}),
el('td',{},d.overdue?el('span',{className:'od',textContent:'逾期 '+d.daysElapsed+' 天 '}):'',warnBtn(d,true),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):''),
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
$('#rdcopyall').onclick=async()=>{const all=$('#rdinclrep').checked;const list=all?rdData:rdData.filter(x=>!x.repliedAt);const skip=rdData.length-list.length;if(!list.length){$('#rdmsg').className='msg err';$('#rdmsg').textContent=rdData.length?'全部 '+rdData.length+' 位都已勾「已回覆」，沒有要複製的草稿（要重寄請勾「含已回覆」）':'沒有草稿';return}const ok=await copyText(list.map(draftText).join('\\n\\n==========\\n\\n'));$('#rdmsg').className='msg '+(ok?'ok':'err');$('#rdmsg').textContent=ok?'已複製 '+list.length+' 封草稿'+(skip?'（略過已回覆 '+skip+' 封）':'')+'（系統不會寄信，請自行寄出）':'無法自動複製，請逐封展開後手動複製'};
loadDrafts();
function more(preview,lines,cls){return el('details',{className:'more'},el('summary',{},el('span',{className:'pv '+(cls||''),textContent:preview,title:preview})),el('div',{className:'body'},...lines.map(t=>el('div',{textContent:t}))))}
// 表格儲存格：顯示摘要，點一下跳出視窗看完整內容，再點一下關閉（與「提醒」相同）
function splitList(s){const a=String(s).split(/[、，,；;\\n]+/).map(x=>x.trim()).filter(Boolean);return a.length?a:[String(s)]}
function cellPop(preview,head,lines,wrap){const b=tipBtn('','cellpop',head,lines);b.title='點一下看完整內容，再點一下關閉';b.replaceChildren(wrap?el('span',{className:'pvw',textContent:preview}):el('span',{className:'pv',textContent:'▸ '+preview}));return b}
const none=()=>el('span',{className:'dim',textContent:'—'});
let rdata=[],rtok=0;
async function loadResumes(){const j=await (await fetch('/api/resumes')).json();rdata=Array.isArray(j)?j:[];const sel=$('#rjob');const cur=sel.value;sel.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.jobs.map(j=>j.code+' '+j.title)))].sort().forEach(x=>sel.add(new Option(x,x.split(' ')[0])));sel.value=cur;const cc=$('#rch'),cv=cc.value;cc.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.channels))].sort().forEach(x=>cc.add(new Option(x,x)));cc.value=cv;renderResumes()}
async function renderResumes(){const tok=++rtok;const qk=await window.quickKeys($('#rq').value);if(tok!==rtok)return;const job=$('#rjob').value;const tb=$('#rrows');tb.replaceChildren();let n=0;
const f={qKeys:qk,q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked,cs:$('#rcs').value,ck:$('#rcert').value,lk:$('#rlang').value,st:$('#rsal').value,lo:$('#rsmin').value,hi:$('#rsmax').value};
const wf=$('#rwarn').value;
for(const d of rdata){if(job&&!d.jobs.some(j=>j.code===job))continue;
if(wf==='any'&&!d.warnings.length)continue;if(wf==='act'&&!d.warnAction)continue;if(wf==='info'&&(d.warnAction||!d.warnings.length))continue;if(wf==='none'&&d.warnings.length)continue;
if(!window.matchResume(d,f))continue;n++;
const expLines=d.experiences.map(x=>x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'+(x.duties?'：'+x.duties:''));
const scrLines=d.screeningAnswer?['排班（篩選題「固定可排班的星期與時段區間？」）：'+d.screeningAnswer]:[];
const noteLines=d.otherExperienceNotes.length?['非正職備註：'+d.otherExperienceNotes.join('；')]:[];
const exPrev=d.experiences.length?d.experiences.length+' 段：'+d.experiences[0].company:(d.freeTextExperience?'敘述文字':(d.screeningAnswer?'排班：'+d.screeningAnswer:''));
const exBody=[...(d.experiences.length?expLines:(d.freeTextExperience?[d.freeTextExperience]:[])),...scrLines,...noteLines];
const ex=exPrev?cellPop(exPrev,'工作經歷'+(d.experiences.length?'（'+d.experiences.length+' 段）':''),exBody):none();
if(d.otherExperienceNotes.length)ex.append(el('div',{className:'n',textContent:'有非正職備註'}));
const ftLines=[...d.experiences.map(x=>(x.type==='正職'?'計入':(/待確認/.test(x.type)?'暫計入（正職待確認）':'不計'))+'｜'+x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'),...(d.experiences.length?[]:[d.freeTextExperience?'經歷為敘述文字，無法逐段計算，年資需人工確認':'沒有工作經歷資料']),...noteLines,'規則：只計正職；重疊月份只算一次；在職至今算到基準日。'];
const nameCell=el('td',{},d.name);if(d.sameNameHints.length)nameCell.append(el('div',{className:'warn'},more('👥 同名不同人',d.sameNameHints)));
const ship=cellPop(d.firstReceivedAt.slice(5,10)+' · '+d.channels.join('、')+(d.submissions>1?' · '+d.submissions+'次':''),'投遞紀錄（'+d.submissions+' 次）',d.submissionDetails.map(x=>x.receivedAt.slice(0,16).replace('T',' ')+'｜'+x.channel+'｜'+x.jobCode+' '+x.jobTitle+(x.forwardedBy?'｜'+x.forwardedBy:'')+(x.receivedAtSource&&x.receivedAtSource!=='mail'?'｜時間來源：'+x.receivedAtSource:'')));
tb.append(el('tr',{},el('td',{className:'jobs',textContent:d.jobs.map(j=>j.code+' '+j.title).join('\\n')}),nameCell,el('td',{},el('div',{textContent:d.phone+(d.residence?' · '+d.residence:'')}),el('div',{className:'sub',textContent:d.email})),el('td',{},ship),
el('td',{},d.education.length?cellPop(d.education[0]+(d.education.length>1?' 等'+d.education.length+'項':''),'學歷',d.education):none()),el('td',{},cellPop(d.fulltime||'—','正職年資：'+(d.fulltime||'—'),ftLines,true)),
el('td',{},d.skills?cellPop(d.skills,'技能',splitList(d.skills)):none()),el('td',{},d.certs?cellPop(d.certs,'證照',splitList(d.certs)):none()),el('td',{},d.languages?cellPop(d.languages,'語言',splitList(d.languages)):none()),
el('td',{textContent:d.desiredSalary}),el('td',{textContent:d.availableDate}),el('td',{},d.portfolioUrls.length?more(d.portfolioUrls[0],d.portfolioUrls):none()),el('td',{},ex),
el('td',{},warnBtn(d,false),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):'')))}
$('#rcount').textContent='符合 '+n+' / 共 '+rdata.length+' 位（同一人投多個職缺或多個管道已合併為一列；點紅色 ⚠（需要處理）或灰色 ⓘ（僅供參考）可看提醒內容，再點一次關閉）'}
const below=(row,c)=>{let n=row.nextElementSibling;while(n&&(n.classList.contains('mailrow')||n.classList.contains('convrow'))){if(n.classList.contains(c))return n;n=n.nextElementSibling}return null};
async function loadMails(){const j=await (await fetch('/api/mails')).json();if(window.refreshBadges)window.refreshBadges();const MJ=Array.isArray(j.jobs)?j.jobs:[],MC=Array.isArray(j.channels)?j.channels:[],cv=Array.isArray(j.converted)?j.converted:[];const say3=(x)=>{$('#mmsg').className='msg '+(x.ok?'ok':'err');$('#mmsg').textContent=x.ok?x.message:x.error};const box=Array.isArray(j.inbox)?j.inbox:[],tr=Array.isArray(j.trash)?j.trash:[];
const act=(m,a,t)=>el('button',{textContent:t,onclick:async()=>{if(a==='delete'&&!confirm('永久刪除這封信？專案內的信件副本也會刪除，無法復原。'))return;const r=await fetch('/api/mail-move',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({sha256:m.sha256,action:a})});const x=await r.json();$('#mmsg').className='msg '+(x.ok?'ok':'err');$('#mmsg').textContent=x.ok?x.message:x.error;await loadMails();await status()}});
const NL=String.fromCharCode(10);const view=(m)=>{const b=el('button',{textContent:'看原信',title:'在這一列下方顯示信件內容；再按一次收起'});b.onclick=async()=>{const row=b.closest('tr');const nx=below(row,'mailrow');if(nx){nx.remove();b.textContent='看原信';return}const j=await (await fetch('/api/mail-content?sha='+m.sha256)).json();const pre=(ls)=>el('pre',{className:'mailtext',textContent:ls.join(NL)});const box=!j.ok?el('div',{className:'msg err',textContent:j.error}):el('div',{},el('div',{className:'mailhead'},...[['寄件者',j.from],['收件者',j.to],['日期',(j.date||'').slice(0,16).replace('T',' ')],['主旨',j.subject],['檔案',j.file]].map(([k,v])=>el('div',{},el('b',{textContent:k+'：'}),v||'（無）'))),pre(j.body.length?j.body:['（信件沒有內文）']),...j.attachments.map(a=>el('details',{},el('summary',{textContent:'附件：'+a.name+'（'+a.kind+'，'+Math.max(1,Math.round(a.size/1024))+' KB）'+(a.status==='ok'?'':'— '+a.message)}),a.text.length?pre(a.text):el('div',{className:'dim',textContent:'沒有可顯示的文字'}))),el('div',{className:'dim',textContent:'只顯示文字內容，不載入圖片與外部連結；性別、年齡等敏感欄位已遮蔽。'}));row.after(el('tr',{className:'mailrow'},el('td',{colSpan:row.children.length},box)));b.textContent='收起原信'};return b};
const conv=(m)=>{if(m.kind==='job_expiry_reminder')return '';const b=el('button',{textContent:'轉成履歷',title:'人工判斷這封是履歷：確認欄位後轉入履歷資料表'});b.onclick=async()=>{const row=b.closest('tr');const nx=below(row,'convrow');if(nx){nx.remove();b.textContent='轉成履歷';return}const j=await (await fetch('/api/mail-content?sha='+m.sha256)).json();const g=j.ok?j.guess:{name:'',phone:'',email:'',jobCode:'',channel:'自薦'};const inp=(v,ph)=>el('input',{value:v||'',placeholder:ph||''});const nm=inp(g.name),ph=inp(g.phone,'沒有可留空'),em=inp(g.email,'沒有可留空');const jb=el('select',{},new Option('（請選擇）',''),...MJ.map(x=>new Option(x.code+' '+x.title,x.code)));jb.value=g.jobCode||'';const ch=el('select',{},...MC.map(x=>new Option(x,x)));ch.value=g.channel||'自薦';const rs=el('input',{placeholder:'例：A人力銀行新版面，內容是完整履歷',style:'min-width:320px'});const msg=el('span',{className:'msg'});const ok=el('button',{className:'primary',textContent:'確認轉成履歷',onclick:async()=>{ok.disabled=true;const r=await fetch('/api/mail-to-resume',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({sha256:m.sha256,name:nm.value,phone:ph.value,email:em.value,jobCode:jb.value,channel:ch.value,reason:rs.value})});const x=await r.json();ok.disabled=false;if(!x.ok){msg.className='msg err';msg.textContent=x.error;return}say3(x);if(window.refreshAfterRules)await window.refreshAfterRules();else await loadMails()}});const lab=(t,e)=>el('label',{},t,e);row.after(el('tr',{className:'convrow'},el('td',{colSpan:6},el('div',{},el('b',{textContent:'轉成履歷｜欄位已依信件內容預填，請確認'}),el('div',{className:'convform'},lab('姓名 *',nm),lab('電話',ph),lab('Email',em),lab('應徵職缺 *',jb),lab('管道 *',ch),lab('理由 *（為什麼判斷是履歷）',rs),ok,el('button',{textContent:'取消',onclick:()=>b.click()}),msg),el('div',{className:'dim',textContent:'電話與 Email 至少填一個。版面無法自動辨識，工作經歷不會逐段整理，年資需人工確認（工作經歷只取信中「工作經歷」段落；技能、學歷等放各自欄位；應徵者自述不會／沒用過的句子不納入比對）。轉入後可在下方「已人工轉成履歷的信」改回。'})))));b.textContent='收起表單'};return b};
const base=(m)=>[el('td',{textContent:m.kindLabel}),el('td',{textContent:m.from}),el('td',{textContent:m.subject}),el('td',{textContent:m.date.slice(0,16).replace('T',' ')})];
const undoTag=(m)=>m.undoNote?el('div',{className:'undonote',textContent:'↩ '+m.undoNote}):'';
$('#mrows').replaceChildren(...(box.length?box.map(m=>el('tr',{},...base(m),el('td',{},m.summary,undoTag(m)),el('td',{},view(m),conv(m),act(m,'trash','移到垃圾桶')))):[el('tr',{},el('td',{colSpan:6,textContent:'目前沒有無法判斷郵件'}))]));
$('#trows').replaceChildren(...(tr.length?tr.map(m=>el('tr',{},...base(m),el('td',{},m.trashedAt.slice(0,16).replace('T',' '),undoTag(m)),el('td',{},view(m),conv(m),act(m,'restore','還原'),act(m,'delete','永久刪除')))):[el('tr',{},el('td',{colSpan:6,textContent:'垃圾桶是空的'}))]));
const undo=(c)=>el('button',{textContent:'改回',title:'改回無法判斷郵件（需填理由）',onclick:async()=>{const why=prompt('改回「無法判斷郵件」的理由（必填）：');if(why===null)return;const r=await fetch('/api/mail-to-resume',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({action:'undo',sha256:c.sha256,reason:why})});const x=await r.json();say3(x);if(x.ok){if(window.refreshAfterRules)await window.refreshAfterRules();else await loadMails()}}});$('#crows').replaceChildren(...(cv.length?cv.map(c=>el('tr',{},el('td',{textContent:c.name}),el('td',{textContent:c.jobCode+' '+c.jobTitle}),el('td',{textContent:c.channel}),el('td',{textContent:c.subject||'（信件副本不在專案內）'}),el('td',{textContent:c.reason}),el('td',{textContent:c.decidedAt.slice(0,16).replace('T',' ')}),el('td',{},c.file?view(c):'',undo(c)))):[el('tr',{},el('td',{colSpan:7,textContent:'目前沒有'}))]))}
function salaryUi(){const on=['月薪','時薪'].includes($('#rsal').value);$('#rsmin').disabled=!on;$('#rsmax').disabled=!on;if(!on){$('#rsmin').value='';$('#rsmax').value=''}}
for(const id of ['rjob','rch','rcs','rsal','ryu','rwarn'])$('#'+id).onchange=()=>{salaryUi();renderResumes()};
for(const id of ['ryr','rcert','rlang','rsmin','rsmax'])$('#'+id).oninput=renderResumes;
let rqT;$('#rq').oninput=()=>{clearTimeout(rqT);rqT=setTimeout(renderResumes,250)};
$('#radv').onclick=(e)=>{e.preventDefault();showPage('p7');window.openAdvancedSearch({q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked})};
$('#rreset').onclick=()=>{for(const id of ['rjob','rch','rcs','rsal','rq','ryr','rcert','rlang','rsmin','rsmax','rwarn'])$('#'+id).value='';$('#ryu').checked=false;salaryUi();renderResumes()};
loadResumes();
window.refreshAfterRules=async()=>{await status();await load();await loadResumes();await loadMails();if(window.markSearchStale)window.markSearchStale();if(window.refreshBadges)window.refreshBadges()};
const H={'X-Requested-By':'recruit-ui'};
function logIt(r,sel){const l=$(sel||'#log');l.className='log '+(r.ok?'ok':'err');l.textContent=(r.ok?'成功：':'未完成：')+r.message+(r.errors&&r.errors.length?'\\n- '+r.errors.join('\\n- '):'')}
async function status(){const s=await (await fetch('/api/status')).json();
$('#status').textContent='候選人 '+s.candidates+' 位｜投遞 '+s.submissions+' 筆';
}
async function busy(on){document.querySelectorAll('button').forEach(b=>b.disabled=on)}
async function runAct(action,batch){busy(true);$('#log').className='log';$('#log').textContent='執行中…';
try{const r=await fetch('/api/run',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({action:action,batch:batch})});logIt(await r.json())}catch(e){logIt({ok:false,message:String(e)})}
busy(false);await status();await load();await loadResumes();await loadMails()}
$('#doImport').onclick=()=>{const p=$('#pick');p.value='';p.webkitdirectory=$('#mode').value==='dir';p.click()};
function showPage(id){document.querySelectorAll('.page').forEach(x=>x.hidden=x.id!==id);document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('on',t.dataset.p===id));const ct=document.querySelector('.tab[data-p="'+id+'"]');if(ct)$('#crumb').textContent=ct.firstChild.textContent;history.replaceState(null,'','#'+id);if(window.pageHooks&&window.pageHooks[id])window.pageHooks[id]()}
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>showPage(t.dataset.p));
async function loadSys(){const j=await (await fetch('/api/system')).json();$('#syspaths').replaceChildren(...[['資料庫',j.db],['信件副本',j.inbox],['刪除前備份',j.backup],['規則修改紀錄',j.rulesHistory]].flatMap(([k,v])=>[el('dt',{textContent:k}),el('dd',{textContent:v||'—'})]));if(window.sysExtra)window.sysExtra(j)}
window.pageHooks=window.pageHooks||{};window.pageHooks.p9=loadSys;
showPage(/^#p([1-9]|10)$/.test(location.hash)?location.hash.slice(1):'p1');
$('#pick').onchange=async()=>{const fs=[...$('#pick').files].filter(f=>f.name.toLowerCase().endsWith('.eml'));
if(!fs.length){logIt({ok:false,message:'選的內容裡沒有 .eml 信件，沒有匯入。'});return}
const d=new Date(),p=(n)=>String(n).padStart(2,'0');const batch=''+d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds());
busy(true);let n=0;
try{for(const f of fs){const r=await fetch('/api/mail-upload?batch='+batch+'&name='+encodeURIComponent(f.name),{method:'POST',headers:H,body:f});const j=await r.json();if(!j.ok)throw new Error(f.name+'：'+j.message);n++;$('#log').className='log';$('#log').textContent='複製進專案中… '+n+'/'+fs.length}}
catch(e){busy(false);logIt({ok:false,message:'複製失敗，未匯入：'+String(e)});return}
busy(false);await runAct('import',batch)};
document.querySelectorAll('.clr').forEach(b=>b.onclick=async()=>{
const c=prompt('將刪除全部資料：候選人、投遞、經歷、專員的勾選／理由／備註、重複判定、欄位修正紀錄，以及專案內複製的信件副本（你電腦上的原始信件不受影響；搜尋條件與評分條件設定保留）。\\n刪除前會自動備份資料庫。\\n確定請輸入：del');
if(c!=='del'){logIt({ok:false,message:'已取消，沒有刪除任何資料。'},'#syslog');return}
busy(true);try{const r=await fetch('/api/clear',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({confirm:c})});logIt(await r.json(),'#syslog')}catch(e){logIt({ok:false,message:String(e)},'#syslog')}
busy(false);await status();await load();await loadResumes();await loadMails()});
loadMails();status();
</script></body></html>`;
