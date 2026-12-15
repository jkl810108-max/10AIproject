// AI 輔助（2026-12-14 依使用者要求新增；預設關閉）
// - 系統頁的「AI 輔助」設定存在 config/ai.json（沒有這個檔＝預設值：關閉）。
// - AI 只給建議：每個任務的結果都要人看過、按確認，才走原本的儲存流程（理由、紀錄、可還原都照舊）。
// - AI 接口（AiProvider）：選了模型就用 Ollama（src/ai-ollama.ts；GPUtw 執行個體用 gputw-connect.bat 開好通道後連本機）；
//   沒選模型就是 notConnected，按下 AI 按鈕會回「AI 尚未串接」。換別種服務只改 connectProvider()。
// - 送出前一律遮蔽：敏感欄位（maskSensitive）、Email、電話；AI 不寄信、輸出只接受 JSON，並逐項檢查格式與內容。
import { demoHost, pairCenter } from './lib/ai-center.ts';
import { isIPv4 } from 'node:net';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { configFile } from './lib/config-dir.ts';
import { AiError, listModels, ollamaProvider } from './ai-ollama.ts';
import { maskSensitive } from './lib/sensitive.ts';

/** 導入 AI 後可用的功能（依評估結果「中」以上）。where＝在畫面的哪裡。 */
export const AI_TASKS = [
  { id: 'resume-fields', label: '轉成履歷：預填欄位', where: '郵件匣 → 無法判別郵件 → 轉成履歷' },
  { id: 'ocr', label: '掃描 PDF／圖片讀出文字', where: '郵件匣 → 看原信 → 附件' },
  { id: 'mail-class', label: '無法判別郵件：建議分類', where: '郵件匣 → 無法判別郵件' },
  { id: 'evidence', label: '「履歷沒寫到」的條件：找可能相關的原文', where: '履歷覆核 → 看逐條理由' },
  { id: 'employment-type', label: '工作性質未註明：提示可能的工作性質', where: '履歷資料庫 → 右側候選人資料' },
  { id: 'summary', label: '面試：候選人重點摘要', where: '面試 → 勾選後「AI 重點摘要」' },
  { id: 'mail-polish', label: '信件草稿：潤飾措辭', where: '面試／備取／不適合 → 信件草稿' },
  { id: 'template-draft', label: '信件範本：依需求產生草稿', where: '規則設定 → 信件範本' },
  { id: 'search-query', label: '自然語言轉成搜尋條件', where: '履歷資料庫 → 搜尋框旁' },
  { id: 'talent-similar', label: '人才庫：找意思相近的人選', where: '履歷覆核 → 人才庫回撈' },
  { id: 'rules-draft', label: '從職缺說明產生條件草稿', where: '評分設定 → 必要條件' },
  { id: 'synonyms', label: '同義詞建議', where: '評分設定 → 同義詞表' },
] as const;
export type AiTaskId = (typeof AI_TASKS)[number]['id'];
export const isAiTask = (s: string): s is AiTaskId => AI_TASKS.some((t) => t.id === s);

export interface AiConfig {
  /** 系統頁「使用 AI 輔助」：false＝所有 AI 按鈕都不顯示，系統照原本運作。 */
  enabled: boolean;
  /** 相容舊設定，履歷軟體固定透過 主機連線。 */
  center: true;
  host: string;
  port: number;
  /** 空白＝尚未串接。 */
  model: string;
  timeoutMs: number;
  /** 各功能的開關（預設全開；整體仍受 enabled 控制）。 */
  features: Record<AiTaskId, boolean>;
}
const allOn = (): Record<AiTaskId, boolean> => Object.fromEntries(AI_TASKS.map((t) => [t.id, true])) as Record<AiTaskId, boolean>;
export const DEFAULT_AI: AiConfig = { enabled: false, center: true, host: '127.0.0.1', port: 11435, model: '', timeoutMs: 60000, features: allOn() };

const GEMINI_MODEL = 'gemini/gemini-3.1-flash-lite';
const allowedModel = (name:string) => !name.startsWith('gemini/') || name === GEMINI_MODEL;
export const AI_HOST = '127.0.0.1';
const validHost = (h: unknown): h is string => typeof h === 'string' && (demoHost(h) || isIPv4(h)
  && (h === AI_HOST || /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h)));
const HOST_ERROR = '請輸入 127.0.0.1、內網 IPv4 或主機顯示的 Cloudflare DEMO 網址';
const validPort = (p: unknown): p is number => Number.isInteger(p) && (p as number) >= 1024 && (p as number) <= 65535;
const PORT_ERROR = '連接埠要是 1024～65535 的整數';
const CENTER_ERROR = '請使用「主機連線」，並在雲地模型連線工具管理 SSH。';

export async function pairAi(v: {host?:unknown;port?:unknown;code?:unknown}) {
  if (!validHost(v?.host) || v.host === AI_HOST || !validPort(v.port) || typeof v.code !== 'string') return {ok:false,error:'請確認主機位址及配對碼'};
  try { await pairCenter(v.host,v.port,v.code); return {ok:true,message:demoHost(v.host)?'已連接 DEMO，重啟履歷系統後請再次貼上完整連結。':'已驗證主機並加密保存配對資料，請載入模型。'}; }
  catch(e){ return {ok:false,error:e instanceof Error ? e.message : '配對失敗'}; }
}

const DEFAULT_PATH = configFile('ai.json');
let path = DEFAULT_PATH;
function load(): AiConfig {
  let raw: Partial<Omit<AiConfig,'center'>> & {ssh?:string;center?:boolean} = {};
  try { if (existsSync(path)) raw = JSON.parse(readFileSync(path, 'utf8')) as typeof raw; } catch { raw = {}; }
  const features = allOn();
  for (const t of AI_TASKS) if (typeof raw.features?.[t.id] === 'boolean') features[t.id] = raw.features[t.id];
  return {
    enabled: raw.enabled === true,
    center: true,
    host: !raw.ssh && validHost(raw.host) ? raw.host : AI_HOST,
    port: !raw.ssh && validPort(raw.port) ? raw.port : DEFAULT_AI.port,
    model: typeof raw.model === 'string' ? (allowedModel(raw.model) ? raw.model : GEMINI_MODEL) : '',
    timeoutMs: Number.isInteger(raw.timeoutMs) && (raw.timeoutMs as number) >= 1000 && (raw.timeoutMs as number) <= 600000 ? (raw.timeoutMs as number) : DEFAULT_AI.timeoutMs,
    features,
  };
}
/** 就地更新的同一個物件。 */
export const AI_CONFIG: AiConfig = load();
export function reloadAiConfig(): void { Object.assign(AI_CONFIG, load()); }
/** 測試用暫存檔；null 改回正式的 config/ai.json。 */
export function setAiConfigPath(p: string | null): void { path = p ?? DEFAULT_PATH; reloadAiConfig(); }

/** 系統頁儲存 AI 設定（只接受認得的欄位）。 */
export function saveAiConfig(v: unknown): { ok: true; config: AiConfig } | { ok: false; error: string } {
  const b = (v ?? {}) as Record<string, unknown>;
  if (typeof b.enabled !== 'boolean') return { ok: false, error: '「使用 AI 輔助」要選是或否' };
  if (b.ssh || b.center === false) return { ok: false, error: CENTER_ERROR };
  const host = b.host === undefined ? AI_HOST : b.host;
  if (!validHost(host)) return { ok: false, error: HOST_ERROR };
  const port = b.port === undefined ? DEFAULT_AI.port : b.port;
  if (!validPort(port)) return { ok: false, error: PORT_ERROR };
  const model = typeof b.model === 'string' ? b.model.trim().slice(0, 200) : '';
  if (!allowedModel(model)) return { ok:false, error:'Gemini 僅允許 gemini-3.1-flash-lite' };
  const timeoutMs = b.timeoutMs === undefined || b.timeoutMs === '' ? DEFAULT_AI.timeoutMs : Number(b.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) return { ok: false, error: '等候時間要是 1,000～600,000 毫秒' };
  const features = allOn();
  const fb = (b.features ?? {}) as Record<string, unknown>;
  for (const t of AI_TASKS) if (typeof fb[t.id] === 'boolean') features[t.id] = fb[t.id] as boolean;
  const cfg: AiConfig = { enabled: b.enabled, center: true, host, port, model, timeoutMs, features };
  writeFileSync(path, JSON.stringify({ _說明: 'AI 輔助設定（系統頁修改）。enabled＝false 時所有 AI 功能隱藏；AI 只給建議，要人確認才儲存。', ...cfg }, null, 2) + '\n');
  reloadAiConfig();
  return { ok: true, config: { ...AI_CONFIG } };
}

// ── AI 接口 ──
export interface AiFile { name: string; mime: string; /** base64 */ data: string }
export interface AiRequest {
  task: AiTaskId;
  /** 給模型的指示（繁體中文）。 */
  instruction: string;
  /** 已遮蔽的輸入資料（JSON 文字）。 */
  input: string;
  /** 要模型回傳的 JSON 格式說明。 */
  output: string;
  files?: AiFile[];
  model: string;
  timeoutMs: number;
}
export interface AiProvider {
  /** 已串接、可以呼叫。 */
  connected(): boolean;
  /** 回傳模型的輸出（JSON 文字或已解析的物件）。 */
  complete(req: AiRequest): Promise<unknown>;
}
/** 還沒選模型：尚未串接。 */
export const notConnected: AiProvider = { connected: () => false, complete: async () => { throw new AiError('not_connected', 'AI 尚未串接'); } };
/** 依設定建立接口：選了模型 → Ollama。 */
export function connectProvider(cfg: AiConfig): AiProvider { return cfg.model ? ollamaProvider(cfg) : notConnected; }
let override: AiProvider | null = null;
/** 測試或之後串接時直接指定接口；null＝改回依設定建立。 */
export function setAiProvider(p: AiProvider | null): void { override = p; }
const provider = (): AiProvider => override ?? connectProvider(AI_CONFIG);

export { AiError };

export interface AiStatus { enabled: boolean; connected: boolean; center: boolean; host: string; port: number; model: string; timeoutMs: number; features: Record<AiTaskId, boolean>; tasks: typeof AI_TASKS }
export function aiStatus(): AiStatus {
  return { enabled: AI_CONFIG.enabled, connected: provider().connected(), center: AI_CONFIG.center, host: AI_CONFIG.host, port: AI_CONFIG.port, model: AI_CONFIG.model, timeoutMs: AI_CONFIG.timeoutMs, features: { ...AI_CONFIG.features }, tasks: AI_TASKS };
}

/** 系統頁「載入模型」：用畫面上目前填的 主機 IP 與連接埠試連（還沒儲存也可以），沒給就用已存的設定。 */
export async function loadModels(v: { center?: unknown; ssh?: unknown; host?: unknown; port?: unknown } = {}): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  if (v.ssh || v.center === false) return { ok: false, error: CENTER_ERROR };
  const host = v.host === undefined ? AI_CONFIG.host : v.host;
  if (!validHost(host)) return { ok: false, error: HOST_ERROR };
  const p = v.port === undefined ? AI_CONFIG.port : v.port;
  if (!validPort(p)) return { ok: false, error: PORT_ERROR };
  try { return { ok: true, models: (await listModels({ host, center: true, port: p }, Math.min(AI_CONFIG.timeoutMs, 15000))).filter(allowedModel) }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

/** （系統頁已無「測試連線」按鈕，保留給測試用）用已儲存的設定查模型清單，再送一句固定文字（不含任何履歷資料）確認會回 JSON。 */
export async function testAi(): Promise<{ ok: boolean; message: string }> {
  const { model, timeoutMs } = AI_CONFIG;
  try {
    const models = (await listModels(AI_CONFIG, Math.min(timeoutMs, 15000))).filter(allowedModel);
    const has = models.some((m) => m === model || m === `${model}:latest`);
    if (!has) return { ok: false, message: `連得到 AI，但${model ? `沒有模型「${model}」` : '還沒選模型'}，請按「載入模型」選一個並儲存。可用的模型：${models.join('、') || '（沒有，請先在執行個體上 ollama pull）'}` };
    const t0 = Date.now();
    const raw = await ollamaProvider(AI_CONFIG).complete({ task: 'search-query', instruction: '這是連線測試。只回傳 JSON。', input: '{"text":"連線測試"}', output: '{"ok":true}', model, timeoutMs });
    JSON.parse(String(raw));
    return { ok: true, message: `連線成功：模型「${model}」在 ${((Date.now() - t0) / 1000).toFixed(1)} 秒內回應` };
  } catch (e) {
    return { ok: false, message: e instanceof AiError ? e.message : 'AI 有回應，但格式不是 JSON，請換一個模型' };
  }
}

// ── 遮蔽：敏感欄位、Email、電話 ──
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?:\+?886[-\s]?|0)9\d{2}[-\s]?\d{3}[-\s]?\d{3}|\(?0\d{1,2}\)?[-\s]?\d{3,4}[-\s]?\d{3,4}/g;
export function scrubText(s: string): string {
  return s.split(/\r?\n/).map((l) => maskSensitive(l)).join('\n').replace(EMAIL, '〔Email〕').replace(PHONE, '〔電話〕');
}
/** 把輸入物件裡的所有文字遮蔽（鍵名不動）。 */
export function scrub<T>(v: T): T {
  if (typeof v === 'string') return scrubText(v) as T;
  if (Array.isArray(v)) return v.map((x) => scrub(x)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, scrub(x)])) as T;
  return v;
}

// ── 任務：指示、輸出格式、檢查 ──
const COMMON = '你是招募專員的助理。只能根據提供的資料回答，不可編造；資料沒有的就留空。只回傳 JSON，不要其他文字。使用繁體中文。不可替公司做任何承諾，不可寄信。';
const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v: unknown, max = 50): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const norm = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, '').toLowerCase();
/** 引用的原文必須真的出現在資料裡（去掉空白後比對），避免 AI 捏造。 */
const inSource = (quote: string, source: string) => !!quote && norm(source).includes(norm(quote));

export interface TaskSpec { instruction: string; output: string; check: (out: Record<string, unknown>, ctx: Record<string, unknown>) => unknown }
const TYPES = ['正職', '兼職', '實習', '接案', '自由工作'];

export const TASK_SPECS: Record<AiTaskId, TaskSpec> = {
  'resume-fields': {
    instruction: '從這封信（含附件文字）找出應徵者姓名、應徵的職缺（只能從 jobs 清單選代碼）、管道（只能從 channels 清單選）、技能。電話與 Email 已遮蔽，不必找。',
    output: '{"name":"","jobCode":"","channel":"","skills":"","note":""}',
    check: (o, c) => {
      const jobs = (c.jobs as Array<{ code: string }>).map((j) => j.code);
      const chs = c.channels as string[];
      return { name: str(o.name, 40), jobCode: jobs.includes(str(o.jobCode)) ? str(o.jobCode) : '', channel: chs.includes(str(o.channel)) ? str(o.channel) : '', skills: str(o.skills, 500), note: str(o.note, 300) };
    },
  },
  ocr: {
    instruction: '讀出附件（掃描 PDF 或圖片）裡的文字，照原本的順序逐行輸出，不要改寫或摘要。',
    output: '{"text":""}',
    check: (o) => ({ text: scrubText(str(o.text, 20000)) }),
  },
  'mail-class': {
    instruction: '判斷這封信是哪一類：resume（履歷）、inquiry（應徵者詢問）、job_notice（職缺通知或到期提醒）、ad（廣告）、other（其他），並用一句話說明原因。',
    output: '{"kind":"resume|inquiry|job_notice|ad|other","reason":""}',
    check: (o) => {
      const kinds: Record<string, string> = { resume: '可能是履歷', inquiry: '可能是應徵者詢問', job_notice: '可能是職缺通知', ad: '可能是廣告', other: '其他' };
      const k = str(o.kind);
      if (!kinds[k]) throw new AiError('bad_output', 'AI 回傳的分類不認得，已不採用');
      return { kind: k, label: kinds[k], reason: str(o.reason, 300) };
    },
  },
  evidence: {
    instruction: '這條必要條件在履歷裡找不到關鍵字。請從履歷原文找出「可能相關」的句子（最多 3 句），一定要逐字引用原文，並說明為什麼可能相關。這只是提示，不代表符合。',
    output: '{"quotes":[{"text":"逐字引用的原文","why":""}]}',
    check: (o, c) => ({ quotes: arr(o.quotes, 3).map((x) => x as Record<string, unknown>).map((x) => ({ text: str(x.text, 300), why: str(x.why, 200) })).filter((x) => inSource(x.text, c.source as string)) }),
  },
  'employment-type': {
    instruction: '這些工作經歷沒有寫工作性質。請依職稱與工作內容，提示每段「可能」的工作性質（正職／兼職／實習／接案／無法判斷），並說明依據。這只是提示，要由專員確認。',
    output: '{"items":[{"index":0,"type":"","reason":""}]}',
    check: (o, c) => {
      const n = (c.count as number) ?? 0;
      return { items: arr(o.items, 30).map((x) => x as Record<string, unknown>).filter((x) => Number.isInteger(x.index) && (x.index as number) >= 0 && (x.index as number) < n)
        .map((x) => ({ index: x.index as number, type: [...TYPES, '無法判斷'].includes(str(x.type)) ? str(x.type) : '無法判斷', reason: str(x.reason, 200) })) };
    },
  },
  summary: {
    instruction: '為每位候選人寫最多 3 點重點（技能、相關經歷、還要確認的事），每點都要附一段逐字引用的原文。不評價、不排名、不給錄取建議。',
    output: '{"people":[{"key":"","points":[{"text":"","quote":"逐字引用的原文"}]}]}',
    check: (o, c) => {
      const src = c.sources as Record<string, string>;
      return { people: arr(o.people, 4).map((x) => x as Record<string, unknown>).filter((x) => str(x.key) in src).map((x) => ({
        key: str(x.key), points: arr(x.points, 3).map((p) => p as Record<string, unknown>).map((p) => ({ text: str(p.text, 200), quote: str(p.quote, 300) })).filter((p) => p.text && inSource(p.quote, src[str(x.key)])),
      })) };
    },
  },
  'mail-polish': {
    instruction: '只潤飾這封信的措辭，讓語氣自然有禮。不可新增任何承諾、日期、金額、數字或原文沒有的事實；「（請填寫）」等待填處要保留。',
    output: '{"subject":"","body":""}',
    check: (o, c) => {
      const before = `${c.subject}\n${c.body}`;
      const subject = str(o.subject, 200) || (c.subject as string);
      const body = str(o.body, 8000);
      if (!body) throw new AiError('bad_output', 'AI 沒有回傳內容，已不採用');
      const after = `${subject}\n${body}`;
      const nums = (s: string) => new Set(s.match(/\d+/g) ?? []);
      const nb = nums(before);
      const newNum = [...nums(after)].some((n) => !nb.has(n));
      const promise = /保證|承諾|一定會|必定|錄取|正式聘用|聘用您|錄用/;
      const newPromise = (after.match(new RegExp(promise, 'g')) ?? []).some((w) => !before.includes(w));
      if (newNum || newPromise) throw new AiError('unsafe', 'AI 潤飾後加入了原文沒有的數字或承諾字眼，已不採用');
      if ((before.match(/（請填寫）/g) ?? []).length !== (after.match(/（請填寫）/g) ?? []).length) throw new AiError('unsafe', 'AI 潤飾後少了「（請填寫）」的待填處，已不採用');
      return { subject, body };
    },
  },
  'template-draft': {
    instruction: '替招募專員寫一封信的範本（只寫主旨與內文）。只能用 {姓名}、{職缺} 兩個代入欄位。語氣自然有禮、簡短。不可寫任何數字、日期、金額，不可替公司做承諾（例如錄取、保證、資料會保留、日後會再聯絡、另行通知）。面試時間、地點、聯絡人等一律寫「（請填寫）」讓專員自己填。若提供了目前的範本與專員的要求，依要求改寫。',
    output: '{"subject":"","body":""}',
    check: (o, c) => {
      const subject = str(o.subject, 200), body = str(o.body, 8000);
      if (!subject || !body) throw new AiError('bad_output', 'AI 沒有回傳完整的主旨與內文，已不採用');
      const all = subject + '\n' + body;
      const bad = [...new Set([...all.matchAll(/\{([^{}\n]{1,10})\}/g)].map((m) => m[1]).filter((k) => !['姓名', '職缺'].includes(k)))];
      if (bad.length) throw new AiError('unsafe', 'AI 用了系統不認得的欄位：' + bad.map((b) => '{' + b + '}').join('、') + '，已不採用');
      if (!/\{姓名\}/.test(body)) throw new AiError('unsafe', 'AI 寫的內文沒有 {姓名}，已不採用');
      if (/\d/.test(all)) throw new AiError('unsafe', 'AI 寫了數字或日期，已不採用（時間地點請用「（請填寫）」）');
      if (/保證|承諾|一定會|必定|錄取|正式聘用|聘用您|錄用|保留|日後|未來|另行通知|後續通知|再與您聯絡|有機會/.test(all)) throw new AiError('unsafe', 'AI 寫了承諾或對外保證的字眼，已不採用');
      if (c.kind === 'interview' && !/（請填寫）/.test(body)) throw new AiError('unsafe', 'AI 寫的面試信沒有留「（請填寫）」的時間地點，已不採用');
      return { subject, body };
    },
  },
  'search-query': {
    instruction: '把招募專員的口語需求轉成搜尋條件：每行一個條件，同一條件的不同寫法用「 | 」隔開（例如「Java | Java 開發」）。年資等數字條件不要寫進關鍵字。',
    output: '{"conditions":["Java | Java 開發","Docker"],"note":"沒有轉成關鍵字的部分"}',
    check: (o) => ({ conditions: arr(o.conditions, 15).map((x) => str(x, 120).replace(/^#+/, '').replace(/[\r\n]+/g, ' ')).filter(Boolean), note: str(o.note, 300) }),
  },
  'talent-similar': {
    instruction: '依職缺條件，從候選人清單挑出背景意思相近的人（最多 10 位），說明相近的地方。這只是參考，不代表符合必要條件。',
    output: '{"items":[{"key":"","reason":""}]}',
    check: (o, c) => {
      const keys = new Set(c.keys as string[]);
      return { items: arr(o.items, 10).map((x) => x as Record<string, unknown>).filter((x) => keys.has(str(x.key))).map((x) => ({ key: str(x.key), reason: str(x.reason, 200) })) };
    },
  },
  'rules-draft': {
    instruction: '從職缺說明整理必要條件與加分條件的草稿。每條條件要有名稱與關鍵字組：groups 是「每一組都要有」，同一組內是「任一寫法即可」。年資條件只寫關鍵字，年數由專員自己設定。',
    output: '{"must":[{"label":"","groups":[["寫法一","寫法二"]]}],"bonus":[{"label":"","groups":[["寫法"]]}]}',
    check: (o) => {
      const conv = (v: unknown) => arr(v, 15).map((x) => x as Record<string, unknown>).map((x) => ({
        label: str(x.label, 80), groups: arr(x.groups, 5).map((g) => arr(g, 10).map((w) => str(w, 40)).filter(Boolean)).filter((g) => g.length),
      })).filter((x) => x.label && x.groups.length);
      return { must: conv(o.must), bonus: conv(o.bonus) };
    },
  },
  synonyms: {
    instruction: '從這份技能詞清單找出「寫法不同但意思相同」的詞，分成組（每組至少 2 個詞，只能用清單裡的詞），並給每組一個名稱。',
    output: '{"groups":[{"name":"","words":["",""]}]}',
    check: (o, c) => {
      const terms = new Set((c.terms as string[]).map((t) => t.toLowerCase()));
      return { groups: arr(o.groups, 30).map((x) => x as Record<string, unknown>).map((x) => ({ name: str(x.name, 40), words: [...new Set(arr(x.words, 10).map((w) => str(w, 40)).filter((w) => terms.has(w.toLowerCase())))] })).filter((x) => x.words.length >= 2) };
    },
  },
};

export type AiResult = { ok: true; task: AiTaskId; result: unknown; notice: string } | { ok: false; code: string; error: string };

/** 執行一個 AI 任務：檢查開關 → 遮蔽輸入 → 呼叫接口 → 解析並檢查輸出。input 與 ctx（檢查用的原始資料）由 ai-tasks.ts 準備。 */
export async function runAiTask(task: AiTaskId, input: unknown, ctx: Record<string, unknown> = {}, files?: AiFile[]): Promise<AiResult> {
  if (!AI_CONFIG.enabled) return { ok: false, code: 'disabled', error: 'AI 輔助未開啟（請到「系統」頁開啟）' };
  if (!AI_CONFIG.features[task]) return { ok: false, code: 'feature_off', error: '這項 AI 功能在「系統」頁被關閉了' };
  const p = provider();
  if (!p.connected()) return { ok: false, code: 'not_connected', error: 'AI 尚未串接' };
  const spec = TASK_SPECS[task];
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raw = await Promise.race([
      p.complete({ task, instruction: `${COMMON}\n${spec.instruction}`, input: JSON.stringify(scrub(input)), output: spec.output, files, model: AI_CONFIG.model, timeoutMs: AI_CONFIG.timeoutMs }),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new AiError('timeout', `AI 超過 ${Math.round(AI_CONFIG.timeoutMs / 1000)} 秒沒有回應`)), AI_CONFIG.timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
    let out: unknown = raw;
    if (typeof raw === 'string') {
      const m = raw.match(/\{[\s\S]*\}/);
      try { out = JSON.parse(m ? m[0] : raw); } catch { throw new AiError('bad_output', 'AI 回傳的格式不對，已不採用'); }
    }
    if (!out || typeof out !== 'object' || Array.isArray(out)) throw new AiError('bad_output', 'AI 回傳的格式不對，已不採用');
    return { ok: true, task, result: spec.check(out as Record<string, unknown>, ctx), notice: 'AI 建議（僅供參考，請確認後再使用）' };
  } catch (e) {
    if (e instanceof AiError) return { ok: false, code: e.code, error: e.message };
    return { ok: false, code: 'error', error: 'AI 呼叫失敗：' + (e instanceof Error ? e.message : String(e)) };
  }
}
