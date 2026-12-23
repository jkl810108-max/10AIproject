// 本機覆核介面。只綁定 127.0.0.1，不連外網；寫入類請求需帶自訂標頭並通過 Host／Origin 檢查，避免被其他網站偷送資料。
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listJudgements } from './judgements.ts';
import { createTransfer, createTransfers, inquiryDraft, listTransfers, undoTransfer } from './transfer.ts';
import { getRulesForEdit, previewRules, deletedJobs, restoreDeletedJob, restoreRules, saveRules } from './rules-edit.ts';
import type { RulesEditInput } from './rules-edit.ts';
import { SCOPE_OPTIONS, comparePeople, conditionsFromRules, quickSearch, searchPeople } from './search.ts';
import type { SearchParams } from './search.ts';
import { DEFAULT_SEARCH_SCOPES } from './lib/match.ts';
import { JOBS } from './lib/jobs.ts';
import { CHART_CSS, METRIC_LABEL, buildReport, renderMailDraft, renderManagerHtml, reportCharts } from './report.ts';
import { buildDashboard } from './dashboard.ts';
import type { ChannelMetric } from './settings.ts';
import { REPORT_CONFIG, isDate, saveAsOf } from './settings.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { rescore } from './judge.ts';
import { allRecords } from './records.ts';
import { SENDERS, SENDER_LABELS, saveSenders } from './senders.ts';
import { checkInput, connectMailbox, credsOk, loadMailbox, mailboxStatus, resetMailboxState, saveMailbox, startMailboxTimer, syncMailbox } from './mailbox.ts';
import { loadRules } from './rules.ts';
import { defaultCtx, getStatus, listBackups, runClear, runImport, runImportInbox, runRestore } from './actions.ts';
import { importInbox, inboxDirOf } from './pipeline.ts';
import { candidateKeysOf, carryReview, correctionLog, listDecisions, listFixTargets, recordDecision, saveCorrection, saveCorrections, suggestions, undoDecision } from './dupes.ts';
import type { DecisionInput, FixBatch, FixInput } from './dupes.ts';
import type { ActionResult, Ctx } from './actions.ts';
import { logSystem, openDb } from './db.ts';
import { decisionDraft, decisionDrafts, listCandidates, rejectionDraft, rejectionDrafts, saveReview, saveReviews } from './review.ts';
import { listResumes } from './resumes.ts';
import { listMails, mailContent, moveMail } from './mails.ts';
import type { MailAction } from './mails.ts';
import { getPolicyForEdit, restorePolicy, savePolicy } from './policy-edit.ts';
import { POLICY } from './policy.ts';
import { retentionDue } from './retention.ts';
import { pairAi, aiStatus, loadModels, saveAiConfig, testAi } from './ai.ts';
import { aiRun } from './ai-tasks.ts';
import { isResumeFile, wrapResumeFile } from './lib/resume-file.ts';
import { CHANNELS, listManualResumes, returnResume, saveManualResume, undoManualResume, undoReturnResume } from './manual-resume.ts';
import type { ManualResume } from './manual-resume.ts';
import type { ReviewInput } from './review.ts';
import { changePassword, clearCookie, endSession, loadAuth, loginOff, newSession, setLoginOn, sessionCookie, setupAuth, tokenOf, touchSession, verifyLogin } from './auth.ts';
import { LOGIN_PAGE } from './login-page.ts';


/** 本系統的識別字（/api/ping）；cli.ts 與使用說明.html 用來分辨連接埠上是不是本系統。 */
export const APP_ID = 'recruit-screening-local';
/** 預設連接埠與 3000 被占用時依序改用的範圍（cli.ts、使用說明.html 的檢查範圍要一致）。 */
export const PORT_FALLBACK = 10;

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
/** 規則設定的舊版備份與修改紀錄（位於 data/，不會上傳）。 */
const policyHistoryDir = (ctx: Ctx): string => join(dirname(ctx.dbPath), 'policy-history');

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

      // 辨識用：啟動程式與使用說明.html 用它確認某個連接埠上跑的是不是本系統（3000 被別的程式占用時會改用 3001～3010）。
      // 只回系統名稱、不含任何資料，所以允許使用說明（file:// 開啟）跨來源讀取（2026-12-10）
      if (req.method === 'GET' && url.pathname === '/api/ping') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ app: APP_ID }));
      }

      // ── 登入（2026-12-16 依使用者要求；src/auth.ts） ──
      // 沒登入：網頁一律轉到 /login，API 回 401（前端收到就轉去登入）。auth.json 寫 disabled＝不需登入（只給自動測試用）。
      const auth = loadAuth();
      const token = tokenOf(req.headers.cookie);
      const loggedIn = loginOff(auth) || (!!auth && touchSession(token));
      const login = (): void => { res.setHeader('Set-Cookie', sessionCookie(newSession())); };
      if (req.method === 'GET' && url.pathname === '/login') {
        if (loggedIn) { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
        res.setHeader('X-Frame-Options', 'DENY');
        return send(res, 200, LOGIN_PAGE, 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/api/auth-state') return send(res, 200, { setup: !auth, loggedIn, off: loginOff(auth), account: auth && !auth.disabled ? auth.user : '', user: loggedIn && auth && !loginOff(auth) ? auth.user : '' });
      if (req.method === 'POST' && url.pathname === '/api/auth-setup') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const b = JSON.parse(await readBody(req)) as Record<string, unknown>;
        const r = setupAuth(b.user, b.password, b.password2);
        if (!r.ok) return send(res, 400, r);
        logSystem(db, '登入設定', '建立帳號 ' + String(b.user).trim());
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/login') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const b = JSON.parse(await readBody(req)) as Record<string, unknown>;
        const r = verifyLogin(b.user, b.password);
        if (!r.ok) { if (/秒後再試/.test(r.error)) logSystem(db, '登入設定', '連續輸錯密碼，暫停登入'); return send(res, 401, r); }
        endSession(token);
        login();
        return send(res, 200, { ok: true });
      }
      if (!loggedIn) {
        if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { res.writeHead(302, { Location: '/login', 'Cache-Control': 'no-store' }); return res.end(); }
        return send(res, 401, { ok: false, error: auth ? '請先登入（閒置太久或系統重新開啟後要重新登入）' : '請先建立帳號', login: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/logout') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        endSession(token);
        res.setHeader('Set-Cookie', clearCookie);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/auth-toggle') {
        // 打開或關閉登入（系統頁「登入帳號」）；打開時給目前這個視窗一個工作階段，不會馬上被踢到登入畫面
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const b = JSON.parse(await readBody(req)) as { on?: unknown };
        const on = b.on === true;
        const r = setLoginOn(on);
        if (!r.ok) return send(res, 400, r);
        logSystem(db, '登入設定', on ? '打開登入' : '關閉登入（帳號保留）');
        if (on) login();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/password-change') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const b = JSON.parse(await readBody(req)) as Record<string, unknown>;
        const r = changePassword(b.oldPassword, b.user, b.password, b.password2);
        if (!r.ok) return send(res, 400, r);
        logSystem(db, '登入設定', '修改帳號密碼（帳號：' + String(b.user).trim() + '）');
        login(); // 改完其他工作階段全部登出，這個視窗重新給一個
        return send(res, 200, { ok: true, message: '已更新帳號密碼；其他開著的視窗要重新登入。' });
      }
      if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, getStatus(ctx));
      if (req.method === 'POST' && url.pathname === '/api/mail-upload') {
        // 把使用者在網頁選的外部資料夾裡的 .eml 逐封複製進專案（data/inbox/<批次>/），之後從專案內的副本匯入
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const batch = url.searchParams.get('batch') ?? '';
        const name = basename(url.searchParams.get('name') ?? '');
        if (!/^\d{14}$/.test(batch)) return send(res, 400, { ok: false, message: '批次代碼不正確', files: [] });
        const isDoc = isResumeFile(name); // PDF／Word 履歷檔：包成一封信存起來，之後在「無法判別」按「轉成履歷」
        if (!(name.toLowerCase().endsWith('.eml') || isDoc) || name.startsWith('.')) return send(res, 400, { ok: false, message: '只接受 .eml、.pdf、.docx 檔案', files: [] });
        const raw = await readBuffer(req, 25 * 1024 * 1024);
        const buf = isDoc ? wrapResumeFile(name, raw, Number(url.searchParams.get('modified')) || 0) : raw;
        const dir = join(inboxDir(ctx), batch);
        mkdirSync(dir, { recursive: true });
        const stem = isDoc ? name : name.slice(0, -4);
        let target = join(dir, `${stem}.eml`);
        for (let i = 2; existsSync(target); i++) target = join(dir, `${stem}_${i}.eml`);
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
        if (r.ok) logSystem(db, '匯入資料', r.message);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'POST' && url.pathname === '/api/clear') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const { confirm } = JSON.parse(await readBody(req)) as { confirm?: string };
        if (confirm !== 'del') return send(res, 400, { ok: false, message: '未確認：請輸入「del」才會執行。', files: [] });
        const r = runClear(ctx, true); // 全部刪除（含人工覆核紀錄與信件副本）
        if (r.ok) resetMailboxState(ctx.dbPath); // 信件副本都刪了，信箱拉取進度也一併重設（設定與密碼保留）
        return send(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/boot') return send(res, 200, { boot: BOOT_ID }); // 網頁用來發現系統已重開（程式已更新）
      if (req.method === 'GET' && url.pathname === '/api/system') return send(res, 200, { db: resolve(ctx.dbPath), inbox: resolve(inboxDir(ctx)), backup: resolve(dirname(ctx.dbPath)), rulesHistory: resolve(rulesHistoryDir(ctx)), asOf: REPORT_CONFIG.asOf, today: dateToIsoTaipei(new Date()).slice(0, 10), backups: listBackups(ctx), retention: { months: POLICY.retention.months, list: retentionDue(db) } });
      // 規則設定（第 9 題）：打開系統時要不要提醒無法判別郵件、職缺到期提醒信（預設都不提醒）
      if (req.method === 'GET' && url.pathname === '/api/notify') {
        const unknown = POLICY.notify.unknownMail ? listMails(db).inbox.length : 0;
        const renewal = POLICY.notify.renewal ? (db.prepare("SELECT summary FROM notices WHERE type = 'job_expiry_reminder'").all() as Array<{ summary: string }>).map((r) => r.summary) : [];
        return send(res, 200, { unknown, renewal });
      }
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
        logSystem(db, '基準日', `${old} → ${body.asOf}`);
        return send(res, 200, { ok: true, asOf: body.asOf, message: `基準日已改為 ${body.asOf}，年資、逾期與旗標已重新計算（您的覆核決定不受影響）。` });
      }
      // AI 輔助（2026-12-14）：系統頁的開關與設定；各功能 POST /api/ai/<功能>，只回建議，不寫入任何資料
      if (req.method === 'GET' && url.pathname === '/api/ai') return send(res, 200, aiStatus());
      if (req.method === 'POST' && url.pathname === '/api/ai-pair') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        return send(res, 200, await pairAi(JSON.parse(await readBody(req))));
      }
      if (req.method === 'POST' && url.pathname === '/api/ai-config') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const r = saveAiConfig(JSON.parse(await readBody(req)));
        if (r.ok) { const a = aiStatus(); logSystem(db, 'AI 設定', a.enabled ? '使用 AI 輔助' : '不使用 AI 輔助'); }
        return send(res, r.ok ? 200 : 400, r.ok ? { ok: true, status: aiStatus() } : r);
      }
      if (req.method === 'POST' && url.pathname === '/api/ai-models') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        return send(res, 200, await loadModels(JSON.parse(await readBody(req) || '{}') as { center?: unknown; ssh?: unknown; host?: unknown; port?: unknown }));
      }
      if (req.method === 'POST' && url.pathname === '/api/ai-test') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        return send(res, 200, await testAi());
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/ai/')) {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const r = await aiRun(db, inboxDir(ctx), url.pathname.slice('/api/ai/'.length), JSON.parse(await readBody(req) || '{}') as Record<string, unknown>);
        return send(res, r.ok ? 200 : r.code === 'unknown_task' ? 404 : r.code === 'bad_request' ? 400 : 200, r);
      }
      // 寄件網域（2026-12-14）：系統頁設定；存檔後從專案內的信件副本重新匯入（人工覆核與修正不動）
      if (req.method === 'GET' && url.pathname === '/api/senders') return send(res, 200, { senders: SENDERS, labels: SENDER_LABELS });
      if (req.method === 'POST' && url.pathname === '/api/senders') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const r = saveSenders(JSON.parse(await readBody(req)));
        if (!r.ok) return send(res, 400, r);
        logSystem(db, '寄件網域', Object.entries(r.senders).filter(([, v]) => (v as string[]).length).map(([k, v]) => `${(SENDER_LABELS as Record<string, string>)[k] ?? k}：${(v as string[]).join('、')}`).join('；') || '沒有自訂網域');
        const root = inboxDirOf(ctx.dbPath);
        const rebuilt = existsSync(root) && readdirSync(root).length > 0;
        if (rebuilt) importInbox(ctx.dbPath);
        return send(res, 200, { ok: true, rebuilt, senders: r.senders, message: rebuilt ? '寄件網域已儲存，並依新設定重新整理已匯入的信（您的覆核與修正不受影響）。' : '寄件網域已儲存，下次匯入時套用。' });
      }
      // 信箱串聯（2026-12-15 依使用者要求；src/mailbox.ts）：只讀指定資料夾的信、存成 .eml 後走原本的匯入。密碼不會回傳給網頁。
      if (req.method === 'GET' && url.pathname === '/api/mailbox') return send(res, 200, mailboxStatus(ctx.dbPath));
      if (req.method === 'POST' && url.pathname === '/api/mailbox-config') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const r = saveMailbox(JSON.parse(await readBody(req)));
        if (!r.ok) return send(res, 400, { ok: false, message: r.error });
        const c = r.config;
        logSystem(db, '信箱設定', c.enabled ? `啟用：${c.host}:${c.port}（${c.security}）、資料夾 ${c.folder}、自動間隔 ${c.autoEveryMin} 分鐘` : '未啟用');
        return send(res, 200, { ok: true, message: c.enabled ? '信箱設定已儲存。' : '信箱串聯已關閉（設定仍保留）。', ...mailboxStatus(ctx.dbPath) });
      }
      if (req.method === 'POST' && url.pathname === '/api/mailbox-test') {
        // 用畫面上目前填的值試連（還沒儲存也可以）；只登入並列出資料夾，不抓信
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const c = checkInput({ ...(JSON.parse(await readBody(req)) as Record<string, unknown>), enabled: false }, loadMailbox());
        if (!c.ok) return send(res, 400, { ok: false, message: c.error });
        if (!c.value.host || !credsOk(c.value)) return send(res, 400, { ok: false, message: '請先填好主機、帳號與密碼（只有連到這台電腦的測試信箱可以留白）' });
        const t = await connectMailbox(c.value).test();
        return send(res, t.ok ? 200 : 400, t.ok ? { ok: true, message: `連線成功，找到 ${t.folders.length} 個資料夾。`, folders: t.folders } : { ok: false, message: t.error });
      }
      if (req.method === 'POST' && url.pathname === '/api/mailbox-sync') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const r = await syncMailbox(ctx.dbPath, inboxDir(ctx), () => runImportInbox(ctx));
        logSystem(db, '信箱匯入', r.message);
        return send(res, r.ok ? 200 : 400, { ...r, ...mailboxStatus(ctx.dbPath) });
      }
      if (req.method === 'POST' && url.pathname === '/api/mailbox-reset') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        resetMailboxState(ctx.dbPath);
        logSystem(db, '信箱設定', '重設拉取進度（下次從最近幾天重新抓，已匯入的信不會重複）');
        return send(res, 200, { ok: true, message: '已重設進度。', ...mailboxStatus(ctx.dbPath) });
      }
      // 從備份還原（需輸入 restore 確認；還原前自動再備份一次）
      if (req.method === 'POST' && url.pathname === '/api/restore') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { file?: unknown; confirm?: unknown };
        if (body.confirm !== 'restore') return send(res, 400, { ok: false, message: '需輸入 restore 確認' });
        const r = runRestore(ctx, db, String(body.file ?? ''));
        if (r.ok) resetMailboxState(ctx.dbPath); // 信件副本換過了：信箱從最近幾天重抓（同內容的信靠 sha256 不重複）
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/mails') return send(res, 200, { ...listMails(db), converted: listManualResumes(db), jobs: JOBS.map((j) => ({ code: j.code, title: j.title })), channels: CHANNELS });
      // 人才庫轉介（2026-12-10）：詢問意願草稿（系統不寄信）、建立／取消應徵紀錄（匯入時套用，記下後立刻重新計算）
      if (req.method === 'GET' && url.pathname === '/api/transfers') return send(res, 200, { transfers: listTransfers(db) });
      if (req.method === 'GET' && url.pathname === '/api/inquiry-draft') {
        const r = inquiryDraft(db, url.searchParams.get('key') ?? '', url.searchParams.get('job') ?? '');
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'POST' && url.pathname === '/api/transfer') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        const r = body.action === 'undo' ? undoTransfer(db, body) : createTransfer(db, body);
        if (!r.ok) return send(res, 400, r);
        const root = inboxDirOf(ctx.dbPath);
        if (!existsSync(root) || !readdirSync(root).length) return send(res, 200, { ok: true, rebuilt: false, message: '已記錄；因為資料不是從網頁匯入的，下次匯入時才會套用。' });
        importInbox(ctx.dbPath);
        return send(res, 200, { ok: true, rebuilt: true, message: body.action === 'undo' ? '已取消這筆轉介，應徵紀錄已移除（原覆核紀錄保留在資料庫）。' : '已建立應徵紀錄，可到「履歷覆核」該職缺查看（管道：人才庫轉介）。' });
      }
      // 跨職缺推薦勾選後「面試」（2026-12-11 依使用者要求）：替每位建立該職缺的應徵紀錄（同人才庫轉介），重新匯入後把新的應徵標為面試
      if (req.method === 'POST' && url.pathname === '/api/transfer-interview') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const root = inboxDirOf(ctx.dbPath);
        if (!existsSync(root) || !readdirSync(root).length) return send(res, 400, { ok: false, error: '資料不是從網頁匯入的，系統裡沒有信件副本，無法立即建立應徵紀錄。' });
        const body = JSON.parse(await readBody(req)) as { items?: Array<{ key?: unknown; jobCode?: unknown }>; reason?: unknown; decision?: unknown };
        const decision = body.decision === undefined ? '面試' : String(body.decision);
        if (!['面試', '備取', '不適合'].includes(decision)) return send(res, 400, { ok: false, error: '決定只能是：面試、備取、不適合' });
        const r = createTransfers(db, body.items ?? [], body.reason);
        if (!r.ok) return send(res, 400, r);
        importInbox(ctx.dbPath);
        const keys: string[] = [];
        const missing: string[] = [];
        for (const c of r.created) {
          const k = db.prepare('SELECT candidate_key k FROM submissions WHERE file = ?').get(c.file) as { k: string } | undefined;
          if (k) keys.push(k.k); else missing.push(c.name);
        }
        const sv = saveReviews(db, [...new Set(keys)].map((key) => ({ key, decision, reason: '跨職缺推薦轉入' + decision + '：' + String(body.reason ?? '').trim() })));
        if (!sv.ok) return send(res, 200, { ok: false, rebuilt: true, error: '已建立應徵紀錄，但標「' + decision + '」失敗：' + sv.error + '。請到「履歷覆核」手動標。' });
        return send(res, 200, { ok: true, rebuilt: true, count: keys.length, message: `已為 ${keys.length} 位建立應徵紀錄並標為「${decision}」` + (missing.length ? `；${missing.join('、')} 的應徵紀錄沒有產生（原履歷可能已不在），請到「履歷覆核」確認` : '') });
      }
      if (req.method === 'POST' && url.pathname === '/api/mail-to-resume') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Partial<ManualResume> & { action?: string };
        const r = body.action === 'undo' ? undoManualResume(db, String(body.sha256 ?? ''), String(body.reason ?? '')) : saveManualResume(db, body);
        if (!r.ok) return send(res, 400, r);
        // 人工判定在「匯入時」套用：記下後立刻用專案內的信件副本重新計算（覆核決定不會被動到）
        const root = inboxDirOf(ctx.dbPath);
        if (!existsSync(root) || !readdirSync(root).length) return send(res, 200, { ok: true, rebuilt: false, message: '已記錄；因為資料不是從網頁匯入的，下次匯入時才會套用。' });
        importInbox(ctx.dbPath);
        return send(res, 200, { ok: true, rebuilt: true, message: body.action === 'undo' ? '已改回無法判別，履歷資料已重新計算。' : '已轉成履歷，可到「履歷資料庫」「履歷覆核」查看。' });
      }
      // #44 履歷退回無法判別／改回履歷：同樣在「匯入時」套用，記下後立刻重新計算
      if (req.method === 'POST' && url.pathname === '/api/resume-return') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { sha256?: string; reason?: string; action?: string };
        const r = body.action === 'undo' ? undoReturnResume(db, String(body.sha256 ?? ''), String(body.reason ?? '')) : returnResume(db, String(body.sha256 ?? ''), String(body.reason ?? ''));
        if (!r.ok) return send(res, 400, r);
        const root = inboxDirOf(ctx.dbPath);
        if (!existsSync(root) || !readdirSync(root).length) return send(res, 200, { ok: true, rebuilt: false, message: '已記錄；因為資料不是從網頁匯入的，下次匯入時才會套用。' });
        importInbox(ctx.dbPath);
        return send(res, 200, { ok: true, rebuilt: true, message: body.action === 'undo' ? '已改回履歷，履歷資料已重新計算。' : '已退回「無法判別」，履歷資料已重新計算（可在郵件匣按「改回履歷」）。' });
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
        if (r.ok && action === 'restore') logSystem(db, '垃圾桶救回', sha256 ?? '');
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/resumes') return send(res, 200, listResumes(db));
      if (req.method === 'GET' && url.pathname === '/api/judgements') return send(res, 200, listJudgements(db));
      if (req.method === 'GET' && url.pathname === '/api/search-presets') return send(res, 200, { scopes: SCOPE_OPTIONS, defaultScopes: DEFAULT_SEARCH_SCOPES, jobs: JOBS.map((j) => ({ code: j.code, title: j.title })) });
      if (req.method === 'GET' && url.pathname === '/api/quick-search') return send(res, 200, quickSearch(db, url.searchParams.get('q') ?? ''));
      if (req.method === 'GET' && url.pathname === '/api/search-fill') return send(res, 200, { conditions: conditionsFromRules(url.searchParams.get('job') ?? '') });
      if (req.method === 'POST' && (url.pathname === '/api/search' || url.pathname === '/api/compare')) {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        if (url.pathname === '/api/search') return send(res, 200, searchPeople(db, body as unknown as SearchParams));
        const r = comparePeople(db, Array.isArray(body.keys) ? (body.keys as unknown[]).map(String) : [], String(body.conditions ?? ''));
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/records') return send(res, 200, { categories: allRecords(db, rulesHistoryDir(ctx), policyHistoryDir(ctx)) });
      if (req.method === 'GET' && url.pathname === '/api/dups') return send(res, 200, { suggestions: suggestions(db), ...listDecisions(db), fixLog: correctionLog(db) });
      if (req.method === 'GET' && url.pathname === '/api/fix') return send(res, 200, listFixTargets(db, url.searchParams.get('q') ?? ''));
      if (req.method === 'POST' && (url.pathname === '/api/dup-action' || url.pathname === '/api/fix')) {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        let r: { ok: true } | { ok: false; error: string };
        let carry: { old: string[]; shas: string[] } | null = null;
        if (url.pathname === '/api/fix') r = Array.isArray(body.changes) ? saveCorrections(db, body as unknown as FixBatch) : saveCorrection(db, body as unknown as FixInput);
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
        if (scope !== 'all' && scope !== 'week' && scope !== 'range') return send(res, 400, { error: '期間只能是 all、week 或 range' });
        const q = (k: string): string | undefined => url.searchParams.get(k)?.trim() || undefined;
        const ymd = /^\d{4}-\d{2}-\d{2}$/;
        const from = q('from'); const to = q('to');
        if (scope === 'range' && ((from && !ymd.test(from)) || (to && !ymd.test(to)))) return send(res, 400, { error: '日期格式要是 YYYY-MM-DD' });
        if (scope === 'range' && from && to && from > to) return send(res, 400, { error: '起始日不能晚於結束日' });
        const job = q('job'); const county = q('county'); const channel = q('channel'); const progress = q('progress');
        if (job && !JOBS.some((j) => j.code === job)) return send(res, 400, { error: '沒有這個職缺' });
        if (progress && !['todo', '面試', '備取', '不適合'].includes(progress)) return send(res, 400, { error: '進度不正確' });
        if ((county && county.length > 20) || (channel && channel.length > 40)) return send(res, 400, { error: '篩選條件太長' });
        return send(res, 200, buildDashboard(db, scope, { from, to, filter: { job, county, channel, progress: progress as 'todo' | undefined } }));
      }
      if (req.method === 'GET' && (url.pathname === '/api/report' || url.pathname === '/report-manager.html')) {
        const metric = url.searchParams.get('metric') ?? undefined;
        const n = (k: string, max: number): number | undefined => { const v = url.searchParams.get(k); return v !== null && /^\d+$/.test(v) && +v <= max ? +v : undefined; };
        if (metric !== undefined && !(metric in METRIC_LABEL)) return send(res, 400, { error: '指標不正確' });
        // 統計截止日：YYYY-MM-DD 且是真的日期；沒給就用設定的基準日
        const asOf = url.searchParams.get('asOf') || undefined;
        if (asOf !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(asOf) && !Number.isNaN(Date.parse(`${asOf}T00:00:00Z`)) && new Date(`${asOf}T00:00:00Z`).toISOString().slice(0, 10) === asOf)) return send(res, 400, { error: '統計截止日格式不正確（YYYY-MM-DD）' });
        const rep = buildReport(db, { metric: metric as ChannelMetric | undefined, minSample: n('minSample', 1000), overdueDays: n('overdueDays', 60), asOf });
        if (url.pathname === '/api/report') return send(res, 200, { ...rep, mailDraft: renderMailDraft(rep), charts: reportCharts(rep), chartCss: CHART_CSS }); // 圖與主管版 HTML 同一份（2026-12-16）
        // 主管版：只有彙總數字，沒有姓名與聯絡資料
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(renderManagerHtml(rep));
      }
      if (req.method === 'GET' && /^\/web\/[a-z-]+\.js$/.test(url.pathname)) {
        // 各分頁的前端程式（白名單檔名，只讀 src/web 內的檔案）
        const f = join(WEB_DIR, basename(url.pathname));
        return existsSync(f) ? send(res, 200, readFileSync(f, 'utf8'), 'text/javascript; charset=utf-8') : send(res, 404, { error: 'not found' });
      }
      if (req.method === 'GET' && url.pathname === '/api/rules-deleted-jobs') return send(res, 200, { jobs: deletedJobs(rulesHistoryDir(ctx)) });
      if (req.method === 'GET' && url.pathname === '/api/rules') return send(res, 200, getRulesForEdit(rulesHistoryDir(ctx)));
      if (req.method === 'POST' && (url.pathname === '/api/rules-preview' || url.pathname === '/api/rules-save' || url.pathname === '/api/rules-restore' || url.pathname === '/api/rules-restore-job')) {
        // 評分設定：試算不寫檔；儲存與還原必填原因、先備份舊版，再立即重算判定（人工覆核不受影響）
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as RulesEditInput & { backup?: unknown; code?: unknown };
        const r = url.pathname === '/api/rules-preview' ? previewRules(db, body)
          : url.pathname === '/api/rules-save' ? saveRules(db, body, rulesHistoryDir(ctx), ctx.dbPath)
            : url.pathname === '/api/rules-restore-job' ? restoreDeletedJob(db, body.code, body.reason, rulesHistoryDir(ctx), ctx.dbPath)
            : restoreRules(db, body.backup, body.reason, rulesHistoryDir(ctx), ctx.dbPath);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/policy') return send(res, 200, getPolicyForEdit(policyHistoryDir(ctx)));
      if (req.method === 'POST' && (url.pathname === '/api/policy-save' || url.pathname === '/api/policy-restore')) {
        // 規則設定：儲存與還原必填原因、先備份，判定類選項會立即重算判定（人工覆核不受影響）
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { backup?: unknown; reason?: unknown };
        const r = url.pathname === '/api/policy-save' ? savePolicy(db, body, policyHistoryDir(ctx), ctx.dbPath)
            : restorePolicy(db, body.backup, body.reason, policyHistoryDir(ctx), ctx.dbPath);
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/candidates') return send(res, 200, listCandidates(db));
      if (req.method === 'GET' && url.pathname === '/api/rejection-drafts') return send(res, 200, rejectionDrafts(db)); // 只產草稿，系統不寄信
      // 面試信／備取信／婉拒信草稿（decision＝面試／備取／不適合；2026-12-11）。只產草稿，系統不寄信
      if (req.method === 'GET' && url.pathname === '/api/decision-drafts') return send(res, 200, decisionDrafts(db, url.searchParams.get('decision') ?? ''));
      if (req.method === 'GET' && url.pathname === '/api/decision-draft') {
        const r = decisionDraft(db, url.searchParams.get('key') ?? '', url.searchParams.get('decision') ?? '');
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'GET' && url.pathname === '/api/rejection-draft') {
        const r = rejectionDraft(db, url.searchParams.get('key') ?? '');
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'POST' && url.pathname === '/api/review-batch') {
        if (!guard()) return send(res, 403, { error: '請求來源不允許' });
        const body = JSON.parse(await readBody(req)) as { items?: ReviewInput[] };
        const r = saveReviews(db, Array.isArray(body.items) ? body.items : []);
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
  // 自動拉取信箱（設定了間隔才會動；沒有設定檔＝什麼都不做）
  const stopMailbox = startMailboxTimer(ctx.dbPath, inboxDir(ctx), () => runImportInbox(ctx), (r) => { try { logSystem(db, '信箱匯入', r.message); } catch { /* 資料庫已關閉 */ } });
  server.on('close', () => { stopMailbox(); db.close(); });
  // 匯入、重算等同步工作會卡住事件迴圈；伺服器端的閒置連線逾時若比瀏覽器／fetch 短，
  // 對方剛好重用那條連線時會收到 ECONNRESET（測試偶發）。伺服器端放長，讓用戶端先收掉閒置連線。
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  return server;
}

export function startServer(opts: string | Ctx, port = 3000): Promise<Server> {
  // 啟動時依目前的程式與規則重算判定、旗標（只動機器表 evaluations，人工表不動）：程式更新後（例如居住地辨識改了）不必等下次匯入（2026-12-08）
  try {
    const ctx: Ctx = typeof opts === 'string' ? { ...defaultCtx(), dbPath: opts } : opts;
    if (existsSync(ctx.dbPath)) { const db = openDb(ctx.dbPath); try { rescore(db, loadRules()); } finally { db.close(); } }
  } catch (e) { console.log('啟動時重算判定失敗（不影響使用，下次匯入或儲存規則時會再算）：' + (e as Error).message); }
  const s = createReviewServer(opts);
  return new Promise((resolve, reject) => {
    s.once('error', reject); // 例如連接埠已被占用（EADDRINUSE），交給呼叫端處理，不要讓程式直接崩潰
    s.listen(port, '127.0.0.1', () => { s.off('error', reject); resolve(s); });
  });
}

/** 每次啟動不同；網頁定時比對，發現系統重開（程式更新）就提示重新整理，不會自動重載、不打斷正在操作的畫面。 */
const BOOT_ID = Date.now().toString(36);
const PAGE = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>履歷篩選系統</title>
<style>
body{font-family:"Microsoft JhengHei",sans-serif;margin:16px;color:#222}h1{font-size:20px;margin:0 0 8px}
.bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:8px 0 12px}select,input,button,textarea{font:inherit;padding:4px 6px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;font-size:13px;vertical-align:top;text-align:left}th{background:#2f5d8a;color:#fff;position:sticky;top:0}
.od{color:#b00020;font-weight:bold}.pendc{font-size:11px;color:#a15c00;margin-top:3px;line-height:1.35}.warn{color:#a15c00;cursor:pointer}.nbadge{margin-left:6px;padding:0 7px;border-radius:9px;background:#475569;color:#fff;font-size:11px;font-weight:bold;line-height:18px;display:inline-block}.nbadge.hot{background:#dc2626}.nbadge[hidden]{display:none}.wact{color:#b00020;font-weight:bold;cursor:pointer}.winfo{color:#8a94a3;cursor:pointer}.tipbtn{border-radius:4px;padding:0 2px}.tipbtn:hover,.tipbtn.on{background:#fff1d6}.pop{position:fixed;z-index:50;max-width:480px;max-height:60vh;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.18);padding:10px 14px;font-size:14.5px;line-height:1.65}.pop b{font-size:15px}.pop.wide{max-width:min(760px,calc(100vw - 32px));max-height:70vh}.pop .mailtext,.pop .draft{max-height:none}.poplink{color:#2f5d8a;cursor:pointer;border-radius:4px;padding:0 2px}.poplink:hover,.poplink.on{background:#fff1d6}.pop ul{margin:6px 0 0;padding-left:20px}.pop li{margin-bottom:4px;white-space:pre-wrap;overflow-wrap:anywhere}.cellpop{display:block;cursor:pointer}.cellpop .pv{max-width:100%}.pvw{text-decoration:underline dotted #94a3b8;text-underline-offset:3px}.sec{color:#b00020;cursor:pointer}.msg{min-height:1.2em;font-size:13px}.ok{color:#1b7a2b}.err{color:#b00020}
.danger{border-top:1px dashed #b00020;padding-top:8px;color:#b00020}.clr{border:1px solid #b00020;color:#b00020;background:#fff}.syscard{border:1px solid #e2e8f0;border-radius:12px;padding:16px 20px;margin:14px 0}.syscard h2{margin:0 0 10px;font-size:17px}.syscard h2.dz{color:#b00020}.paths{display:grid;grid-template-columns:140px 1fr;gap:10px 16px;margin:0}.paths dt{color:#64748b}.paths dd{margin:0;font-family:Consolas,monospace;overflow-wrap:anywhere}#syslog:empty{display:none}.ops{border:1px solid #2f5d8a;border-radius:6px;margin-bottom:16px}.ops legend{font-weight:bold;color:#2f5d8a}.primary{background:#2f5d8a;color:#fff}.log{white-space:pre-wrap;font-size:13px;background:#f7f7f7;border:1px solid #ddd;padding:8px;min-height:1.5em}.log:empty{display:none}button:disabled{opacity:.5}
.filters{background:#f4f7fb;border:1px solid #d6e0ee;border-radius:6px;padding:8px}.tabs{display:flex;gap:8px;margin-bottom:14px}.tab{padding:8px 14px;border:1px solid #2f5d8a;background:#fff;color:#2f5d8a;cursor:pointer}.tab.on{background:#2f5d8a;color:#fff}.page[hidden]{display:none}
h2{font-size:16px;margin:14px 0 6px}.wrap{max-height:70vh;overflow-x:hidden;overflow-y:auto;margin-bottom:16px;border:1px solid #ccc}#rtable{table-layout:fixed;width:100%}#rtable td{white-space:normal;overflow-wrap:anywhere;word-break:break-word;min-width:0}
table.fx{table-layout:fixed;width:100%}.fx thead th{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fx td{overflow-wrap:anywhere;word-break:break-word}.fx td input:not([type=checkbox]),.fx td select{width:100%;box-sizing:border-box}#rtable td.jobs{white-space:pre-line}#rtable td .sub{color:#555;font-size:12px}.pv{display:inline-block;max-width:calc(100% - 16px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}.more .body{white-space:normal;padding:4px 0}.more .body div{margin-bottom:3px}.dim{color:#999}#rtable details summary{cursor:pointer;color:#2f5d8a}.reason{width:200px}.undonote{margin-top:4px;padding:3px 6px;border-radius:6px;background:#fff7e6;color:#8a5a00;font-size:12.5px}.pfields{margin-top:4px;padding:3px 6px;border-radius:6px;background:var(--soft,#e6f2e9);font-size:12.5px;line-height:1.5}.pfields b{font-weight:600;color:#1b563d}.prevrv{margin-top:4px;padding:3px 6px;border-radius:6px;background:#eef3f9;color:#2f4a6d;font-size:12.5px}.convform{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:flex-end;margin:4px 0}.convform label{display:flex;flex-direction:column;gap:2px;font-size:13px}.convform input,.convform select{min-width:150px}.mailhead{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:2px 16px;margin-bottom:6px}.mailtext{white-space:pre-wrap;max-height:420px;overflow:auto;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;margin:6px 0;font:13px/1.6 Consolas,"Microsoft JhengHei",monospace}.draft{white-space:pre-wrap;background:#f7f7f7;border:1px solid #ccc;padding:10px;margin-top:10px}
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
.tab[data-p="p12"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6'/></svg>")}
.tab[data-p="p4"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='m9 11 3 3L22 4'/><path d='M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='m9 11 3 3L22 4'/><path d='M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'/></svg>")}
.tab[data-p="p10"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='7' height='9' rx='1'/><rect x='14' y='3' width='7' height='5' rx='1'/><rect x='14' y='12' width='7' height='9' rx='1'/><rect x='3' y='16' width='7' height='5' rx='1'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect x='3' y='3' width='7' height='9' rx='1'/><rect x='14' y='3' width='7' height='5' rx='1'/><rect x='14' y='12' width='7' height='9' rx='1'/><rect x='3' y='16' width='7' height='5' rx='1'/></svg>")}
.tab[data-p="p5"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 3v18h18'/><path d='M7 16v-4M12 16V8M17 16v-7'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M3 3v18h18'/><path d='M7 16v-4M12 16V8M17 16v-7'/></svg>")}
.tab[data-p="p8"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'/></svg>")}
.tab[data-p="p13"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M12 3v18M5 21h14M6 7h12M6 7l-3 7a3 3 0 0 0 6 0zM18 7l-3 7a3 3 0 0 0 6 0z'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M12 3v18M5 21h14M6 7h12M6 7l-3 7a3 3 0 0 0 6 0zM18 7l-3 7a3 3 0 0 0 6 0z'/></svg>")}
.tab[data-p="p20"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='9'/><path d='M12 7v5l3 2'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='9'/><path d='M12 7v5l3 2'/></svg>")}
.homebtn{display:flex;gap:10px;align-items:center;background:transparent;border:0;border-radius:8px;padding:2px;color:inherit;text-align:left;cursor:pointer}.homebtn:hover{background:#21503f}
.bar[hidden]{display:none}
.pcard{border:1px solid var(--line);border-radius:12px;background:#fff;padding:4px 18px 12px;margin:0 0 14px}.pcard h2{font-size:16px;color:var(--accent);margin:12px 0 4px}
.prow{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:6px 18px;align-items:center;padding:9px 0;border-top:1px solid var(--line)}.prow select{max-width:100%}.ptag:not(:empty){display:inline-block;margin-left:6px;padding:0 8px;border-radius:999px;background:#fff1d6;color:#8a5a00;font-size:12px;line-height:20px}
@media (max-width:760px){.prow{grid-template-columns:minmax(0,1fr)}}
/* 第二層分頁：底線樣式，和主按鈕（方框）區分 */
.jhead{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:14px 0 6px}.jhead h2,.jhead h3{margin:0;min-width:58%}.jhead .bar{margin:0}
.bar.subtabs{gap:2px;margin:0 0 10px;border-bottom:1px solid var(--line)}.bar.subtabs button,.bar.subtabs button:hover{background:none;border:0;border-bottom:3px solid transparent;border-radius:0;box-shadow:none;margin:0 0 -1px;padding:5px 14px;font-size:14px;color:#4C6658}.bar.subtabs button:hover{color:var(--accent)}.bar.subtabs button.primary,.bar.subtabs button.primary:hover{background:none;border-bottom-color:var(--accent);color:var(--accent);font-weight:bold}
/* 第二層子分頁：膠囊樣式，與第一層的底線分頁區別（2026-12-15 操作紀錄） */
.subpills{gap:6px;margin:0 0 10px;padding:0;border:0;background:none}
.subpills button,.bar.subpills button:hover{background:#fff;border:1px solid var(--line);border-radius:999px;box-shadow:none;margin:0;padding:3px 14px;font-size:13px;color:#4C6658}
.subpills button:hover{border-color:var(--accent);color:var(--accent)}
.subpills button.primary,.bar.subpills button.primary:hover{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:normal}
.aimark{margin-left:-6px;color:#9fe0b8}.subtabs .aimark{margin-left:4px;color:var(--accent)}details.rsq>summary{cursor:pointer;font-weight:bold;color:var(--accent);list-style-position:inside}details.rsq[open]>summary{margin-bottom:10px}
.howto{list-style:none;margin:0;padding:0;max-width:520px;counter-reset:how}.howto li{counter-increment:how;margin:0 0 8px}.howto button{display:flex;align-items:center;gap:12px;width:100%;text-align:left;font-size:16px;padding:10px 14px;border:1px solid var(--line);border-radius:10px;background:#fff;color:var(--ink);cursor:pointer}.howto button::before{content:counter(how);flex:none;width:26px;height:26px;line-height:26px;text-align:center;border-radius:50%;background:var(--accent);color:#fff;font-size:13px;font-weight:700}.howto button::after{content:'ⓘ';margin-left:auto;color:var(--accent)}.howto button:hover{background:var(--soft)}
.tab[data-p="p9"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><ellipse cx='12' cy='5' rx='9' ry='3'/><path d='M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5'/><path d='M3 12c0 1.7 4 3 9 3s9-1.3 9-3'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><ellipse cx='12' cy='5' rx='9' ry='3'/><path d='M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5'/><path d='M3 12c0 1.7 4 3 9 3s9-1.3 9-3'/></svg>")}.tab[data-p="p17"]::before{-webkit-mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='9'/><path d='M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h.01'/></svg>");mask-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='9'/><path d='M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h.01'/></svg>")}.qa{margin:8px 0 10px;line-height:1.6}.qa b{color:var(--accent)}.tab:hover{background:#273244}.boottip{position:fixed;right:16px;bottom:16px;z-index:60;background:#1e293b;color:#fff;padding:10px 14px;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.3);display:flex;gap:10px;align-items:center;font-size:14px}.boottip[hidden]{display:none}.boottip button{padding:3px 10px}.acts{white-space:nowrap}.acts button{padding:4px 9px;margin-right:4px}.clamp3{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.nowrap{white-space:nowrap}#rtable th,#rtable td{padding-left:5px;padding-right:5px}#rtable th{font-size:12.5px}.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:70;padding:10px 18px;border-radius:10px;color:#fff;font-size:14px;box-shadow:0 8px 24px rgba(15,23,42,.3)}.toast.ok{background:#15803d}.toast.err{background:#b91c1c}.toast[hidden]{display:none}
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
/* ---- 森林綠主題（2026-12-09 依使用者要求；參考 recruitment-ui-10-styles.html 的 .theme-forest，只換配色，不改版面結構） ---- */
:root{--nav:#173c2f;--accent:#236c4d;--accent-d:#1b563d;--surface:#ecf4ed;--paper:#fbfdf9;--hero:#dbeee0;--line:#cbded2;--ink:#213d33;--muted:#4c6658;--soft:#e6f2e9}
body{background:var(--surface);color:var(--ink)}
.side{background:var(--nav)}.brand{border-bottom-color:#2d5a49}.brand small{color:#a9c9b7}.logo{background:var(--accent)}.grp{color:#93b8a5}
.tab{color:#e3f3ea}.tab:hover{background:#21503f}.tab.on{background:#2f6d53;color:#fff;font-weight:700;box-shadow:inset 4px 0 0 #a6e3c2}
.crumb{color:var(--muted)}.crumb b{color:var(--ink)}
.card{background:var(--paper);border-color:var(--line);border-radius:15px;box-shadow:0 2px 6px #1a5c3012}
.card h1{color:var(--ink);background:var(--hero);border-radius:10px;padding:10px 16px;margin:0 0 14px}.card h2{color:var(--ink)}
th{background:#1f5a41;border-color:#2d6b50}td{border-color:var(--line)}tbody tr:nth-child(even){background:#f3f8f4}
select,input,textarea,button{border-color:var(--line);color:var(--ink)}button:hover{background:var(--soft)}
.primary,button.primary{background:var(--accent);border-color:var(--accent);color:#fff}.primary:hover,button.primary:hover{background:var(--accent-d)}
.bar label{color:var(--ink)}.wrap{border-color:var(--line)}.filters{background:#f2f8f3;border-color:var(--line)}.ops{border-color:var(--line)}.ops legend{color:var(--accent)}
.poplink{color:var(--accent)}a{color:var(--accent)}.syscard{border-color:var(--line)}.msg{color:var(--muted)}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
/* 履歷資料庫＝候選人工作台：上方統計、左側搜尋／篩選／清單、右側所選候選人。右欄只在 1600 以上才並排，1024～1599 放在清單下方，保住 14 欄表格標題全部可見 */
.rkpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 12px}
.rsq{border:1px solid var(--line);border-radius:10px;background:var(--paper,#fbfdf9);padding:12px 14px;margin:0 0 10px}
.rsqtop{display:flex;gap:8px;align-items:stretch}.rsq textarea{flex:1;min-width:0;font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;resize:vertical}
.rsqbtns{display:flex;flex-direction:column;gap:6px;justify-content:center}.rsqbtns button{min-width:76px}.rsqopt{margin:10px 0 8px}
.rsqgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px 12px;border-bottom:1px solid var(--line);padding-bottom:10px}
.rsqgrid label{display:flex;flex-direction:column;gap:3px;font-size:13px;min-width:0}.rsqgrid input:not([type=checkbox]),.rsqgrid select{width:100%;box-sizing:border-box;min-width:0}
.rsqgrid .rsqwide{grid-column:span 2}.rsqpair{display:flex;gap:6px;align-items:center}.rsqpair>*{flex:1;min-width:0}.rsqsub{font-size:12px}
.rsqlist{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin:0 0 6px}.rsqlist #rcount{flex:1;margin:0;color:#666}
@media(max-width:520px){.rsqgrid .rsqwide{grid-column:auto}.rsqtop{flex-direction:column}.rsqbtns{flex-direction:row}}
.rkpi{background:var(--paper);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:12px;padding:9px 14px;min-width:0}
.rkpi span{display:block;color:var(--muted);font-size:13px}.rkpi strong{display:block;font-size:24px;line-height:1.25;color:var(--ink)}.rkpi small{display:block;color:var(--muted);font-size:11.5px;overflow-wrap:anywhere}
.wb{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:start}.wbmain,.wbside{min-width:0}
dialog.rddlg{width:min(760px,94vw);max-height:90vh;padding:0;border:0;border-radius:14px;background:transparent;overflow:auto}dialog.rddlg::backdrop{background:rgba(15,23,42,.35)}dialog.rddlg .rdcard{border:0;padding:18px 22px}dialog.rddlg .rdx{position:sticky;top:8px;float:right;margin:8px 10px -40px 0;z-index:2;border-radius:50%;width:32px;height:32px;padding:0;font-size:15px}
.rdcard{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 16px;font-size:13.5px}
.rdcard h3{margin:0 0 2px;font-size:18px;color:var(--ink)}.rdcard .dim{color:var(--muted)}
.rdsec{border-top:1px solid var(--line);margin-top:10px;padding-top:8px}.rdsec h4{margin:0 0 6px;font-size:14px;color:var(--accent)}
.rdkv{display:grid;grid-template-columns:5.5em minmax(0,1fr);gap:3px 8px;margin:0}.rdkv dt{color:var(--muted)}.rdkv dd{margin:0;overflow-wrap:anywhere}
.rdjob{margin:8px 0;padding:8px 10px;background:#f4f9f5;border:1px solid var(--line);border-radius:8px}.rdjob b{color:var(--ink)}
.mustl{margin:6px 0 0}.mustl .ev{color:var(--muted);font-size:12px;margin:2px 0 0 4px;border-left:2px solid var(--line);padding-left:6px;overflow-wrap:anywhere}.mustl .ev mark{background:#fff1a8}
.stp{display:inline-block;padding:0 8px;border-radius:999px;font-size:12px;line-height:20px;font-weight:700;white-space:nowrap}
.st-pass{background:#d5efdd;color:#17603d}.st-pending{background:#fff1d6;color:#8a5a00}.st-fail{background:#fde4e4;color:#a01818}.st-none{background:#e6ece8;color:#4c6658}
.rdacts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
#rtable tbody tr{cursor:pointer}#rtable tbody tr:hover{background:var(--soft)}#rtable tbody tr.sel{background:#d6ecdd;box-shadow:inset 4px 0 0 var(--accent)}
@media (max-width:1279px){.tab.on{box-shadow:inset 0 -3px 0 #a6e3c2}}
/* 手機：單欄；導覽改成可橫向滑動的一排；表格的橫向捲動只在表格自己的框內 */
@media (max-width:760px){.side{flex-direction:column;align-items:stretch;gap:8px;padding:10px;overflow:hidden}.tabs{width:100%;min-width:0;box-sizing:border-box;flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;padding-bottom:4px}.tab{flex:none;white-space:nowrap}
.main{padding:8px 8px 20px}.card{padding:12px 10px}.card h1{font-size:20px;padding:8px 12px}.rkpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.rkpi strong{font-size:20px}
.bar label{display:flex;flex-wrap:wrap;align-items:center;gap:4px;max-width:100%}.bar input,.bar select{max-width:100%}
.wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}.wrap > table.fx{min-width:720px}#rtable{min-width:980px}}
/* 釘選上方選單（2026-12-10 依使用者要求）：只在選單改成上方一排（寬度小於 1280）時出現；釘選後選單固定在頂端。層級低於彈出視窗（.pop 50），不會蓋住提示 */
.pinbtn{display:none}
.authbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:18px 6px 0;padding-top:12px;border-top:1px solid #2d5a49;font-size:13px;color:#cfe3d7}.authbar .who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.authbar .logout{background:transparent;color:#e3f3ea;border:1px solid #3d6e5a;border-radius:8px;padding:3px 12px;cursor:pointer;flex:none}.authbar .logout:hover{background:#21503f}
@media (max-width:1279px){.authbar{margin:0 0 0 auto;padding:0;border:0}}
@media (max-width:1279px){.brand{flex:none}.pinbtn{display:inline-flex;align-items:center;gap:4px;margin-left:10px;background:transparent;color:#e3f3ea;border:1px solid #3d6e5a;border-radius:8px;padding:4px 10px;font-size:13px;white-space:nowrap;cursor:pointer}.pinbtn:hover{background:#21503f}.pinbtn[aria-pressed="true"]{background:#2f6d53;color:#fff;border-color:#a6e3c2}
body.pinned .side{position:sticky;top:0;z-index:40;box-shadow:0 2px 8px #0003}html:has(body.pinned){scroll-padding-top:130px}}
.aibtn{display:none;border:1px dashed var(--accent);color:var(--accent);background:#f3faf5;white-space:nowrap}body.ai-on .aibtn{display:inline-block}body.ai-off-resume-fields .aibtn-resume-fields,body.ai-off-ocr .aibtn-ocr,body.ai-off-mail-class .aibtn-mail-class,body.ai-off-evidence .aibtn-evidence,body.ai-off-employment-type .aibtn-employment-type,body.ai-off-summary .aibtn-summary,body.ai-off-mail-polish .aibtn-mail-polish,body.ai-off-template-draft .aibtn-template-draft,body.ai-off-search-query .aibtn-search-query,body.ai-off-talent-similar .aibtn-talent-similar,body.ai-off-rules-draft .aibtn-rules-draft,body.ai-off-synonyms .aibtn-synonyms{display:none!important}.ainote{color:#5b4a9e;font-size:12px;margin:4px 0}.aibox{border:1px dashed #b9a7e6;border-radius:8px;padding:6px 10px;margin:6px 0;background:#faf8ff}details.sfold>summary{cursor:pointer;font-weight:bold;color:var(--ink,#213D33);padding:4px 0}details.sfold[open]>summary{margin-bottom:6px;border-bottom:1px solid var(--line,#CBDED2)}</style></head><body>
<aside class="side"><div class="brand"><button type="button" class="homebtn" data-go="p19" title="回首頁"><span class="logo"></span><span><b>履歷篩選系統</b><small>Recruiting Console・本機</small></span></button><button type="button" class="pinbtn" id="pinbtn" aria-pressed="false" title="選單在上方時，讓選單固定在畫面頂端，往下捲也看得到">📌 釘選選單</button></div>
<!-- 左側選單（2026-12-07 依使用者指定改版）：儀表板／信件（郵件匣＝上方切換匯入資料／無法判別／人工履歷／履歷修正／垃圾桶；處理與修正紀錄在「系統」組的操作紀錄）／履歷（履歷資料庫、履歷覆核＝判定結果與覆核整合、週報）／維護。以下為舊註記：儀表板＝p10；容器 id p1–p9 不變；2026-12-07 進階搜尋（#p7）併入履歷資料庫頁下方、匯入資料併入 p3「信件匯入」，按鈕順序與容器順序無關。 --><nav class="tabs"><div class="grp">信件</div><button class="tab" data-p="p3">郵件匣<span class="nbadge hot" id="nb3" hidden></span></button><div class="grp">履歷</div><button class="tab" data-p="p4">履歷覆核<span class="nbadge hot" id="nb2" hidden></span></button><button class="tab" data-p="p5">週報</button><button class="tab" data-p="p10">儀表板</button><button class="tab" data-p="p1">履歷資料庫</button><div class="grp">設定</div><button class="tab" data-p="p8">評分設定</button><button class="tab" data-p="p13">規則設定</button><button class="tab" data-p="p9">系統</button><button class="tab" data-p="p20">操作紀錄</button><button class="tab" data-p="p17">Q&amp;A</button></nav><div class="authbar" id="authbar" hidden></div></aside>
<main class="main"><div class="crumb">履歷篩選系統<span>/</span><b id="crumb"></b></div>
<div class="card">
<div id="p19" class="page">
<h1>首頁</h1>
<ol class="howto">
<li><button type="button" data-help="點左側「系統」|找到基準日欄位|改好日期後儲存">設定基準日期</button></li>
<li><button type="button" data-help="點左側「郵件匣」|選擇匯入來源|按「匯入資料」">匯入履歷信件</button></li>
<li><button type="button" data-help="打開無法判別郵件|按「看原信」確認|轉履歷或丟垃圾桶">處理無法判別郵件</button></li>
<li><button type="button" data-help="打開「疑似重複」|比對兩份資料|選合併或不同人">確認疑似重複</button></li>
<li><button type="button" data-help="點「評分設定」|選職缺查看條件|修改要填原因">檢查評分設定</button></li>
<li><button type="button" data-help="點左側「履歷覆核」|先選擇職缺|勾人後標記決定">覆核並標記履歷</button></li>
<li><button type="button" data-help="履歷覆核選「面試」|填寫階段備註|比較面試人選">安排面試人選</button></li>
<li><button type="button" data-help="複製信件草稿|用自己信箱寄出|系統不會寄信">自行寄出通知信</button></li>
<li><button type="button" data-help="點左側「週報」|確認統計截止日|複製草稿後寄出">查看並轉寄週報</button></li>
</ol>
</div>
<div id="p1" class="page" hidden>
<h1>履歷資料庫</h1>
<div class="rkpis" id="rkpis" aria-label="統計"></div>
<div class="wb"><div class="wbmain">
<!-- 2026-12-11 依使用者要求：原本的搜尋框與下方「進階搜尋」合併成一個多行關鍵字框，結果就在這張表（多一欄「命中」，點開看原文）。id 仍叫 p7，舊的 showPage('p7') 會捲到這裡 -->
<details id="p7" class="rsq"><summary>搜尋與篩選</summary>
<div class="rsqgrid">
<label>職缺<select id="rjob"><option value="">全部</option></select></label>
<label>管道<select id="rch"><option value="">全部</option></select></label>
<label>居住縣市<select id="rcounty"><option value="">全部</option></select></label>
<label>正職年資至少（年）<input id="ryr" type="number" min="0" step="0.5"><span class="rsqsub"><input type="checkbox" id="ryu"> 含年資不明者</span></label>
<label class="rsqwide">證照<span class="rsqpair"><select id="rcs"><option value="">不限</option><option value="has">有證照</option><option value="none">無證照</option></select><input id="rcert" placeholder="關鍵字，如 TOC-QA" aria-label="證照關鍵字"></span></label>
<label>語言<input id="rlang" placeholder="如 英文、日文"></label>
<label class="rsqwide">期望薪資<span class="rsqpair"><select id="rsal"><option value="">全部</option><option value="月薪">月薪</option><option value="時薪">時薪</option><option value="面議">面議</option><option value="未填">未填</option></select><input id="rsmin" type="number" min="0" placeholder="最低" aria-label="期望薪資最低" disabled>～<input id="rsmax" type="number" min="0" placeholder="最高" aria-label="期望薪資最高" disabled></span></label>
<label title="沒有逐段工作經歷：解析不出公司／職稱／期間（例如 C 打工平台沒有經歷欄位、自薦信是敘述文字），年資需人工確認">工作經歷<select id="rexp"><option value="">全部</option><option value="none">沒有逐段經歷（需人工確認）</option><option value="has">有逐段經歷</option></select></label>
<label>提醒<select id="rwarn"><option value="">全部</option><option value="any">有提醒（紅色或灰色）</option><option value="act">有紅色 ⚠（需要處理）</option><option value="info">只有灰色 ⓘ（僅供參考）</option><option value="none">沒有提醒</option></select></label>
</div>
<div class="bar rsqopt"><select id="rmode" aria-label="多行條件的比對方式" title="有多行條件時"><option value="all">全部條件都要命中</option><option value="any">命中任一條件</option></select>
<button id="rfill" type="button" title="把上方所選職缺「評分設定」裡的必要條件與加分條件抄進搜尋框（會取代搜尋框原本的內容）">帶入職缺判定條件</button>
<details id="rscope"><summary>搜尋範圍（預設不含自我推薦、連結）</summary><div id="rscopes"></div></details>
<label title="有條件沒命中的人也列出來，在「命中」欄看每個人命中哪些"><input type="checkbox" id="rall"> 也列出沒有全部命中的人</label><span class="msg" id="rsmsg"></span></div>
<div class="rsqtop"><textarea id="rq" rows="2" aria-label="關鍵字" placeholder="搜尋姓名、技能、經歷內容…　每行一個條件；同義詞用「|」或「或」隔開，例如 SQL | MySQL"></textarea>
<div class="rsqbtns"><button id="rgo" class="primary" type="button" title="用目前的條件搜尋（Ctrl+Enter 也可以）">搜尋</button><button id="rreset" type="button" title="清掉關鍵字與所有篩選條件">清除</button></div></div></details>
<div class="rsqlist"><span class="msg" id="rcount"></span><button id="rcols" type="button" title="選擇要顯示的欄位、調整順序">欄位檢視</button></div>
<div class="wrap fit8" id="rwrap"><table id="rtable" class="fx"><colgroup><col style="width:8%"><col style="width:5.5%"><col style="width:16%"><col style="width:8.5%"><col style="width:6%"><col style="width:6.5%"><col style="width:5.5%"><col style="width:5%"><col style="width:5%"><col style="width:7%"><col style="width:7%"><col style="width:5%"><col style="width:6.5%"><col style="width:5.5%"></colgroup><thead><tr><th>職缺</th><th>姓名</th><th>聯絡資料</th><th>投遞</th><th>學歷</th><th>正職年資</th><th>技能</th><th>證照</th><th>語言</th><th>期望薪資</th><th>可到職日</th><th>作品集</th><th>工作經歷</th><th>提醒</th></tr></thead><tbody id="rrows"></tbody></table></div>
</div><aside class="wbside" id="rdetail" aria-live="polite" aria-label="所選候選人"></aside></div>
</div>
<div id="p3" class="page" hidden>
<h1>郵件匣</h1>
<!-- 2026-12-07 依使用者要求：郵件匣＝匯入資料＋無法判別郵件＋履歷修正（容器 p3，履歷修正仍是 #p6） -->
<div class="bar subtabs" id="mailsw"><button type="button" data-mail="imp">匯入資料</button><button type="button" data-mail="unk" data-ai="mail-class,resume-fields,ocr">無法判別<span class="nbadge hot" id="nbunk" hidden></span></button><button type="button" data-mail="conv">人工履歷</button><button type="button" data-mail="fix">履歷修正<span class="nbadge hot" id="nbfix" hidden></span></button><button type="button" data-mail="trash">垃圾桶</button></div>
<div class="mailpane" data-mail="imp">
<div id="status" class="msg"></div>
<input type="file" id="pick" multiple accept=".eml,.pdf,.docx" hidden>
<div class="bar"><label>匯入來源 <select id="mode"><option value="dir">整個資料夾</option><option value="files">單封或多個檔案（.eml、PDF、Word，可多選）</option></select></label>
<button class="primary" id="doImport">匯入資料</button></div>
<div id="log" class="log"></div>
<details id="mbox" class="sfold"></details>
</div>
<div class="mailpane" data-mail="unk" hidden>
<span class="msg mmsg" id="mmsg"></span>
<div class="wrap fit8"><table class="fx"><colgroup><col style="width:10%"><col style="width:14%"><col style="width:17%"><col style="width:11%"><col style="width:20%"><col style="width:28%"></colgroup><thead><tr><th>類型</th><th>寄件者</th><th>主旨</th><th>日期</th><th>摘要</th><th></th></tr></thead><tbody id="mrows"></tbody></table></div>
</div>
<div id="p11" class="mailpane" data-mail="conv" hidden>
<div class="wrap fit8"><table class="fx"><colgroup><col style="width:9%"><col style="width:14%"><col style="width:10%"><col style="width:25%"><col style="width:19%"><col style="width:9%"><col style="width:14%"></colgroup><thead><tr><th>姓名</th><th>職缺</th><th>管道</th><th>主旨</th><th>理由</th><th>轉入時間</th><th></th></tr></thead><tbody id="crows"></tbody></table></div>
<span class="msg mmsg"></span>
</div>
<div id="p6" class="mailpane" data-mail="fix" hidden></div>
<div id="p12" class="mailpane" data-mail="trash" hidden>
<div class="wrap fit8"><table class="fx"><colgroup><col style="width:10%"><col style="width:14%"><col style="width:17%"><col style="width:11%"><col style="width:10%"><col style="width:38%"></colgroup><thead><tr><th>類型</th><th>寄件者</th><th>主旨</th><th>日期</th><th>丟棄時間</th><th></th></tr></thead><tbody id="trows"></tbody></table></div>
<span class="msg mmsg"></span>
</div>
</div>
<div id="p4" class="page" hidden><div id="p4main"></div>

</div>
<div id="p14" class="page" hidden></div>
<div id="p15" class="page" hidden></div>
<div id="p16" class="page" hidden></div>
<div id="p21" class="page" hidden></div>
<div id="p17" class="page" hidden></div>
<div id="p20" class="page" hidden></div>
<div id="p5" class="page" hidden></div>
<div id="p8" class="page" hidden></div>
<div id="p13" class="page" hidden></div>
<div id="p10" class="page" hidden></div>
<div id="p9" class="page" hidden>
<h1>系統</h1>
<div class="syscard"><h2>資料位置</h2><dl class="paths" id="syspaths"></dl></div>
<div class="syscard"><h2 class="dz">刪除全部資料</h2>
<button class="clr">刪除全部資料</button>
<div id="syslog" class="log" style="margin-top:10px"></div></div>
</div>
</div></main>
<script src="/web/common.js"></script>
<script src="/web/transfer.js"></script>
<script src="/web/judge.js"></script>
<script src="/web/report.js"></script>
<script src="/web/dupes.js"></script>
<script src="/web/rules.js"></script>
<script src="/web/policy.js"></script>
<script src="/web/system.js"></script>
<script src="/web/dashboard.js"></script>
<script src="/web/resumes.js"></script>
<script src="/web/mails.js"></script>
<script src="/web/mailbox.js"></script>
<script src="/web/qa.js"></script>
<script src="/web/records.js"></script>
<script>startApp()</script></body></html>`;
