// 信箱串聯（2026-12-15 依使用者要求）：從專員的信箱（IMAP）把新信拉進專案，之後走原本的匯入流程。
// 這是「完全本機」規則的例外（使用者決定），預設關閉；沒有設定檔＝行為與原本完全相同。
// 規則：
// - 只讀、不寫：用 EXAMINE（唯讀開啟）＋BODY.PEEK[]，不會改信箱裡信件的已讀狀態，不刪信、不移信、不寄信。
// - 只抓指定的資料夾，不碰整個收件匣；信存成 data/inbox/<批次>/ 的 .eml，之後和手動匯入完全相同（內容相同的信靠 sha256 去重）。
// - 帳號與密碼存在 config/mailbox.json（已列入 .gitignore，不上傳）；密碼永遠不會回傳給網頁、不寫進任何紀錄。
// - 接口：MailboxProvider（測試連線、列資料夾、取新信）。要換成別種連線方式（例如官方 OAuth 授權）只改 connectMailbox()。
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { configFile } from './lib/config-dir.ts';

// ───────────────────────── 設定 ─────────────────────────
export type MailboxSecurity = 'ssl' | 'starttls' | 'none';
export interface MailboxConfig {
  enabled: boolean;
  host: string;
  port: number;
  /** ssl＝直接加密連線（通常 993）；starttls＝先連線再升級加密（通常 143）；none＝不加密，只允許本機（測試用）。 */
  security: MailboxSecurity;
  user: string;
  password: string;
  /** 要抓的資料夾（IMAP 原始名稱）。 */
  folder: string;
  /** 第一次（或重設進度後）只抓最近幾天的信。 */
  sinceDays: number;
  /** 每次最多抓幾封（由舊到新，沒抓完下次接著抓）。 */
  maxPerRun: number;
  /** 自動拉取的間隔（分鐘），0＝不自動，只在按鈕時拉取。 */
  autoEveryMin: number;
  /** 公司內部信箱用自簽憑證時才勾（預設一律驗證憑證）。 */
  allowSelfSigned: boolean;
}
export const DEFAULT_MAILBOX: MailboxConfig = {
  enabled: false, host: '', port: 993, security: 'ssl', user: '', password: '', folder: 'INBOX',
  sinceDays: 30, maxPerRun: 200, autoEveryMin: 30, allowSelfSigned: false,
};
/** 給網頁的設定（沒有密碼）。 */
export type MailboxPublic = Omit<MailboxConfig, 'password'> & { hasPassword: boolean };

export const MAX_MAIL_BYTES = 25 * 1024 * 1024; // 與手動匯入的單檔上限一致

const isLocalHost = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '::1';
/** 帳號密碼：都填，或連到本機時都留白（本機測試信箱會自動登入）。 */
export const credsOk = (c: { host: string; user: string; password: string }): boolean => (!!c.user && !!c.password) || (isLocalHost(c.host) && !c.user && !c.password);
const validHost = (h: unknown): h is string => typeof h === 'string' && h.length <= 253 && /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(h);
const int = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : d);

let cfgPath = configFile('mailbox.json');
/** 測試用：指向暫存檔，null＝改回設定資料夾。 */
export function setMailboxPath(p: string | null): void { cfgPath = p ?? configFile('mailbox.json'); }

function normalize(raw: Partial<MailboxConfig>): MailboxConfig {
  const security: MailboxSecurity = raw.security === 'starttls' || raw.security === 'none' ? raw.security : 'ssl';
  const host = validHost(raw.host) ? raw.host : '';
  return {
    enabled: raw.enabled === true,
    host,
    port: int(raw.port, 1, 65535, security === 'ssl' ? 993 : 143),
    security: security === 'none' && !isLocalHost(host) ? 'ssl' : security,
    user: typeof raw.user === 'string' ? raw.user.slice(0, 200) : '',
    password: typeof raw.password === 'string' ? raw.password.slice(0, 500) : '',
    folder: typeof raw.folder === 'string' && raw.folder.trim() && !/[\r\n\0]/.test(raw.folder) ? raw.folder.slice(0, 200) : 'INBOX',
    sinceDays: int(raw.sinceDays, 1, 3650, DEFAULT_MAILBOX.sinceDays),
    maxPerRun: int(raw.maxPerRun, 1, 2000, DEFAULT_MAILBOX.maxPerRun),
    autoEveryMin: int(raw.autoEveryMin, 0, 1440, DEFAULT_MAILBOX.autoEveryMin),
    allowSelfSigned: raw.allowSelfSigned === true,
  };
}

export function loadMailbox(): MailboxConfig {
  try { return existsSync(cfgPath) ? normalize(JSON.parse(readFileSync(cfgPath, 'utf8')) as Partial<MailboxConfig>) : { ...DEFAULT_MAILBOX }; }
  catch { return { ...DEFAULT_MAILBOX }; }
}
export const toPublic = (c: MailboxConfig): MailboxPublic => { const { password, ...rest } = c; return { ...rest, hasPassword: !!password }; };

/**
 * 驗證並儲存設定。password 留白＝沿用已存的密碼；clearPassword＝忘記密碼；
 * 啟用時必須有主機、帳號、密碼。回傳新的（無密碼）設定。
 */
export function saveMailbox(input: unknown): { ok: true; config: MailboxPublic } | { ok: false; error: string } {
  const b = (input ?? {}) as Record<string, unknown>;
  const old = loadMailbox();
  const check = checkInput(b, old);
  if (!check.ok) return check;
  const next = check.value;
  mkdirSync(dirname(cfgPath), { recursive: true });
  const tmp = cfgPath + '.tmp';
  writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, cfgPath);
  return { ok: true, config: toPublic(next) };
}

/** 把網頁送來的欄位和已存設定合併、逐項檢查（也給「測試連線」用，不寫檔）。 */
export function checkInput(b: Record<string, unknown>, old: MailboxConfig): { ok: true; value: MailboxConfig } | { ok: false; error: string } {
  const pick = <K extends keyof MailboxConfig>(k: K): unknown => (k in b ? b[k] : old[k]);
  const host = String(pick('host') ?? '').trim();
  if (host && !validHost(host)) return { ok: false, error: '主機名稱只能是英數字、點與減號（例如 imap.gmail.com）' };
  const security = pick('security');
  if (security !== undefined && security !== 'ssl' && security !== 'starttls' && security !== 'none') return { ok: false, error: '加密方式只能是 ssl、starttls、none' };
  if (security === 'none' && !isLocalHost(host)) return { ok: false, error: '不加密的連線只允許連到這台電腦（localhost）' };
  const port = pick('port');
  if (port !== undefined && !(typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535)) return { ok: false, error: '連接埠必須是 1～65535 的整數' };
  for (const [k, lo, hi, label] of [['sinceDays', 1, 3650, '第一次抓最近幾天'], ['maxPerRun', 1, 2000, '每次最多幾封'], ['autoEveryMin', 0, 1440, '自動間隔（分鐘）']] as const) {
    const v = pick(k);
    if (v !== undefined && !(typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi)) return { ok: false, error: `「${label}」必須是 ${lo}～${hi} 的整數` };
  }
  const user = String(pick('user') ?? '').trim();
  if (/[\r\n\0]/.test(user)) return { ok: false, error: '帳號不可包含換行' };
  let password = old.password;
  if (b.clearPassword === true) password = '';
  else if (typeof b.password === 'string' && b.password !== '') password = b.password;
  if (/[\r\n\0]/.test(password)) return { ok: false, error: '密碼不可包含換行' };
  // eslint-disable-next-line no-control-regex
  if (/[^\x20-\x7e]/.test(password) || /[^\x20-\x7e]/.test(user)) return { ok: false, error: '帳號與密碼目前只支援英數字與一般符號（建議使用信箱的「應用程式密碼」）' };
  const folder = String(pick('folder') ?? 'INBOX').trim() || 'INBOX';
  if (/[\r\n\0]/.test(folder)) return { ok: false, error: '資料夾名稱不可包含換行' };
  const value = normalize({
    enabled: b.enabled === undefined ? old.enabled : b.enabled === true,
    host, port: port as number | undefined, security: security as MailboxSecurity | undefined, user, password, folder,
    sinceDays: pick('sinceDays') as number, maxPerRun: pick('maxPerRun') as number, autoEveryMin: pick('autoEveryMin') as number,
    allowSelfSigned: b.allowSelfSigned === undefined ? old.allowSelfSigned : b.allowSelfSigned === true,
  });
  if (value.enabled && !value.host) return { ok: false, error: '啟用前請填好主機' };
  if (value.enabled && !credsOk(value)) return { ok: false, error: '啟用前請填好帳號與密碼（只有連到這台電腦的測試信箱可以留白）' };
  return { ok: true, value };
}

// ───────────────────────── 進度（已抓到哪一封） ─────────────────────────
export interface MailboxState {
  /** 對應的信箱位置；換了帳號或資料夾就從頭算。 */
  scope: string;
  uidValidity: number;
  lastUid: number;
  lastRun: { at: string; ok: boolean; message: string; fetched: number } | null;
}
const emptyState = (): MailboxState => ({ scope: '', uidValidity: 0, lastUid: 0, lastRun: null });
const statePath = (dbPath: string) => join(dirname(dbPath), 'mailbox-state.json');
export function loadState(dbPath: string): MailboxState {
  try { return { ...emptyState(), ...(JSON.parse(readFileSync(statePath(dbPath), 'utf8')) as Partial<MailboxState>) }; } catch { return emptyState(); }
}
function saveState(dbPath: string, s: MailboxState): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  const tmp = statePath(dbPath) + '.tmp';
  writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
  renameSync(tmp, statePath(dbPath));
}
/** 重設進度（下次拉取從「最近 N 天」重新抓；已匯入的信靠 sha256 去重，不會重複）。 */
export function resetMailboxState(dbPath: string): void { try { rmSync(statePath(dbPath), { force: true }); } catch { /* 沒有就算了 */ } }

// ───────────────────────── 接口 ─────────────────────────
export interface FolderInfo { /** IMAP 原始名稱（存設定、送指令都用它）。 */ raw: string; /** 給人看的名稱。 */ label: string }
export interface FetchedMail { uid: number; raw: Buffer }
export interface FetchPlan {
  folder: string;
  /** 只要 UID 大於這個數字的信（0＝不限，改看 sinceDays）。 */
  afterUid: number;
  sinceDays: number;
  max: number;
  maxBytes: number;
  /** 上次記錄的 UIDVALIDITY；信箱重建過（數字不同）時 afterUid 作廢。 */
  uidValidity: number;
}
/** 每封信的附帶資訊：reset＝信箱重建過（UIDVALIDITY 變了），進度要從頭算。 */
export interface FetchCtx { uidValidity: number; reset: boolean }
export interface FetchOutcome { uidValidity: number; found: number; mails: FetchedMail[]; skippedLarge: number[]; more: boolean }
export interface MailboxProvider {
  readonly name: string;
  /** 連線、登入、列資料夾；任何一步失敗都回 ok:false 與可讀的原因。 */
  test(): Promise<{ ok: true; folders: FolderInfo[] } | { ok: false; error: string }>;
  /** 取新信（唯讀）。每抓到一封就呼叫 onMail，讓呼叫端立即存檔、記進度。 */
  fetchNew(plan: FetchPlan, onMail: (m: FetchedMail, ctx: FetchCtx) => void): Promise<FetchOutcome>;
}

/** 唯一的連線入口：目前是 IMAP。要換別種連線方式（例如 OAuth）只改這裡。 */
export function connectMailbox(cfg: MailboxConfig, timeoutMs = 30000): MailboxProvider { return imapProvider(cfg, timeoutMs); }

// ───────────────────────── IMAP 用戶端（只用到唯讀指令） ─────────────────────────
interface Resp { line: string; lits: Buffer[] }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const imapDate = (d: Date): string => `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
const quote = (s: string): string => {
  if (/[\r\n\0]/.test(s)) throw new Error('參數含有不允許的字元');
  return '"' + s.replace(/[\\"]/g, '\\$&') + '"';
};

/** IMAP 的資料夾名稱是修改版 UTF-7（&…-），轉成人看得懂的文字（只用來顯示）。 */
export function decodeFolder(name: string): string {
  return name.replace(/&([^-]*)-/g, (_, b64: string) => {
    if (!b64) return '&';
    try {
      const buf = Buffer.from(b64.replace(/,/g, '/'), 'base64');
      let out = '';
      for (let i = 0; i + 1 < buf.length; i += 2) out += String.fromCharCode(buf.readUInt16BE(i));
      return out;
    } catch { return '&' + b64 + '-'; }
  });
}

class Imap {
  private sock!: Socket;
  private buf: Buffer = Buffer.alloc(0);
  private items: Resp[] = [];
  private waiter: { ok: (r: Resp) => void; fail: (e: Error) => void } | null = null;
  private err: Error | null = null;
  private n = 0;
  /** 伺服器在問候時就表示已登入（本機測試信箱）。 */
  preauth = false;
  private cfg: MailboxConfig;
  private timeoutMs: number;
  constructor(cfg: MailboxConfig, timeoutMs: number) { this.cfg = cfg; this.timeoutMs = timeoutMs; }

  private attach(s: Socket): void {
    this.sock = s;
    s.setTimeout(this.timeoutMs);
    s.on('data', (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
    s.on('timeout', () => this.die(new Error('連線逾時（伺服器太久沒有回應）')));
    s.on('error', (e) => this.die(friendly(e)));
    s.on('close', () => this.die(new Error('伺服器中斷了連線')));
  }
  private die(e: Error): void {
    if (this.err) return;
    this.err = e;
    this.sock.destroy();
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.fail(e); }
  }
  private tryParse(): Resp | null {
    let p = 0; let line = ''; const lits: Buffer[] = [];
    for (;;) {
      const i = this.buf.indexOf('\r\n', p, 'latin1');
      if (i < 0) return null;
      const seg = this.buf.subarray(p, i).toString('latin1');
      const m = /\{(\d+)\}$/.exec(seg);
      if (!m) { line += seg; this.buf = this.buf.subarray(i + 2); return { line, lits }; }
      const n = Number(m[1]); const start = i + 2;
      if (this.buf.length < start + n) return null;
      line += seg; lits.push(this.buf.subarray(start, start + n)); p = start + n;
    }
  }
  private pump(): void {
    for (let r = this.tryParse(); r; r = this.tryParse()) {
      if (this.waiter) { const w = this.waiter; this.waiter = null; w.ok(r); } else this.items.push(r);
    }
  }
  private next(): Promise<Resp> {
    if (this.items.length) return Promise.resolve(this.items.shift() as Resp);
    if (this.err) return Promise.reject(this.err);
    return new Promise((ok, fail) => { this.waiter = { ok, fail }; });
  }

  async open(): Promise<void> {
    const { host, port, security, allowSelfSigned } = this.cfg;
    const tlsOpts = { host, port, servername: host, rejectUnauthorized: !allowSelfSigned };
    await new Promise<void>((ok, fail) => {
      const s: Socket = security === 'ssl' ? tlsConnect({ ...tlsOpts }) : netConnect({ host, port });
      const timer = setTimeout(() => { s.destroy(); fail(new Error('連線逾時：連不到 ' + host + ':' + port)); }, this.timeoutMs);
      const onErr = (e: Error) => { clearTimeout(timer); fail(friendly(e)); };
      s.once('error', onErr);
      s.once(security === 'ssl' ? 'secureConnect' : 'connect', () => { clearTimeout(timer); s.off('error', onErr); this.attach(s); ok(); });
    });
    const hello = await this.next();
    if (!/^\* (OK|PREAUTH)/i.test(hello.line)) throw new Error('伺服器的問候不是 IMAP：' + hello.line.slice(0, 80));
    this.preauth = /^\* PREAUTH/i.test(hello.line);
    if (security === 'starttls') {
      await this.cmd('STARTTLS');
      const old = this.sock;
      old.removeAllListeners('data'); old.removeAllListeners('timeout'); old.removeAllListeners('error'); old.removeAllListeners('close');
      this.buf = Buffer.alloc(0); this.items = [];
      await new Promise<void>((ok, fail) => {
        const t = tlsConnect({ socket: old, servername: host, rejectUnauthorized: !allowSelfSigned });
        t.once('error', (e) => fail(friendly(e)));
        t.once('secureConnect', () => { t.removeAllListeners('error'); this.attach(t); ok(); });
      });
    }
  }

  /** 送一個指令，收集到有標籤的結果為止；失敗（NO／BAD）就丟錯（訊息不含密碼）。 */
  async cmd(text: string, secret = false): Promise<Resp[]> {
    const tag = 'a' + ++this.n;
    this.sock.write(`${tag} ${text}\r\n`);
    const out: Resp[] = [];
    for (;;) {
      const r = await this.next();
      if (r.line.startsWith(tag + ' ')) {
        const m = /^\S+ (OK|NO|BAD)\s*(.*)$/i.exec(r.line);
        if (m && m[1].toUpperCase() === 'OK') return out;
        const why = secret ? '登入被拒絕，請確認帳號與密碼（Gmail、Outlook 需要「應用程式密碼」，並在信箱設定開啟 IMAP）' : (m?.[2] || r.line).slice(0, 160);
        throw new Error(why);
      }
      out.push(r);
    }
  }

  async login(): Promise<void> {
    if (this.preauth) return; // 已登入，再送 LOGIN 會被拒絕
    if (!this.cfg.user && !this.cfg.password) throw new Error('這個信箱需要帳號與密碼');
    await this.cmd(`LOGIN ${quote(this.cfg.user)} ${quote(this.cfg.password)}`, true);
  }
  async logout(): Promise<void> { try { await this.cmd('LOGOUT'); } catch { /* 已離線也無妨 */ } this.sock?.destroy(); }
  close(): void { this.sock?.destroy(); }

  async list(): Promise<FolderInfo[]> {
    const rows = await this.cmd('LIST "" "*"');
    const folders: FolderInfo[] = [];
    for (const r of rows) {
      const m = /^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.*)$/.exec(r.line.replace(/\{\d+\}$/, '{L}'));
      if (!m || /\\Noselect|\\NonExistent/i.test(m[1])) continue;
      let name = m[2].trim();
      if (name === '{L}') name = r.lits[0]?.toString('latin1') ?? '';
      else if (name.startsWith('"')) name = name.slice(1, -1).replace(/\\(["\\])/g, '$1');
      if (name) folders.push({ raw: name, label: decodeFolder(name) });
    }
    return folders;
  }
}

function friendly(e: unknown): Error {
  const err = e as NodeJS.ErrnoException;
  const code = err?.code ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error('找不到這個主機名稱，請檢查拼字與網路');
  if (code === 'ECONNREFUSED') return new Error('主機拒絕連線，請檢查連接埠與加密方式（ssl 通常 993、starttls 通常 143）');
  if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return new Error('連不到主機，請檢查網路或防火牆');
  if (code === 'ECONNRESET') return new Error('連線被中斷，請檢查連接埠與加密方式是否選對');
  if (/CERT|SELF.SIGNED|certificate|ERR_TLS|HOSTNAME/i.test(code + ' ' + (err?.message ?? ''))) return new Error('憑證驗證失敗（' + (err.message ?? code).slice(0, 80) + '）。公司內部信箱若用自簽憑證，請勾「接受自簽憑證」');
  if (/wrong version number|packet length/i.test(err?.message ?? '')) return new Error('加密方式不對（這個連接埠可能不是 ssl，請改選 starttls 或 none）');
  return err instanceof Error ? err : new Error(String(e));
}

function imapProvider(cfg: MailboxConfig, timeoutMs: number): MailboxProvider {
  async function session<T>(fn: (c: Imap) => Promise<T>): Promise<T> {
    const c = new Imap(cfg, timeoutMs);
    try { await c.open(); await c.login(); return await fn(c); }
    finally { await c.logout(); }
  }
  return {
    name: 'IMAP',
    async test() {
      try { return { ok: true as const, folders: await session((c) => c.list()) }; }
      catch (e) { return { ok: false as const, error: (e as Error).message }; }
    },
    async fetchNew(plan, onMail) {
      return session(async (c) => {
        // EXAMINE＝唯讀開啟：就算程式有 bug 也改不到信箱裡的信
        const sel = await c.cmd(`EXAMINE ${quote(plan.folder)}`).catch((e: Error) => { throw new Error(`打不開資料夾「${decodeFolder(plan.folder)}」：${e.message}`); });
        const uidValidity = Number(sel.map((r) => /UIDVALIDITY (\d+)/i.exec(r.line)?.[1]).find(Boolean) ?? 0);
        const reset = !!(uidValidity && plan.uidValidity && uidValidity !== plan.uidValidity);
        const after = reset ? 0 : plan.afterUid;
        const crit = after > 0 ? `UID ${after + 1}:*` : `SINCE ${imapDate(new Date(Date.now() - plan.sinceDays * 86400000))}`;
        const found = (await c.cmd(`UID SEARCH ${crit}`)).flatMap((r) => (/^\* SEARCH ?(.*)$/i.exec(r.line)?.[1] ?? '').split(/\s+/).filter(Boolean).map(Number))
          .filter((u) => Number.isInteger(u) && u > after).sort((a, b) => a - b); // n:* 在沒有新信時會回最後一封，要自己濾掉
        const take = found.slice(0, plan.max);
        const mails: FetchedMail[] = [];
        const skippedLarge: number[] = [];
        // 先問大小，太大的跳過（避免一封巨大的信拖垮系統）
        const sizes = new Map<number, number>();
        for (let i = 0; i < take.length; i += 100) {
          const part = take.slice(i, i + 100).join(',');
          for (const r of await c.cmd(`UID FETCH ${part} (UID RFC822.SIZE)`)) {
            const u = /UID (\d+)/i.exec(r.line)?.[1]; const s = /RFC822\.SIZE (\d+)/i.exec(r.line)?.[1];
            if (u && s) sizes.set(Number(u), Number(s));
          }
        }
        for (const uid of take) {
          if ((sizes.get(uid) ?? 0) > plan.maxBytes) { skippedLarge.push(uid); continue; }
          const rows = await c.cmd(`UID FETCH ${uid} (BODY.PEEK[])`); // PEEK：不改已讀狀態
          const row = rows.find((r) => new RegExp(`UID ${uid}\\b`, 'i').test(r.line) && r.lits.length);
          if (!row) throw new Error(`第 ${uid} 封信取不到內容（伺服器沒有回傳信件本文）`);
          const m: FetchedMail = { uid, raw: row.lits[0] };
          mails.push(m);
          onMail(m, { uidValidity, reset });
        }
        return { uidValidity, found: found.length, mails, skippedLarge, more: found.length > take.length };
      });
    },
  };
}

// ───────────────────────── 拉取（存檔＋匯入） ─────────────────────────
export interface SyncResult { ok: boolean; message: string; fetched: number; skippedLarge: number; more: boolean; imported: boolean }
let running = false;
export const isSyncing = (): boolean => running;

const stamp = (d = new Date()): string => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;

/**
 * 立即拉取一次：把新信存進 inbox 的新批次、更新進度，再呼叫 runImport（通常是 runImportInbox，讓人工紀錄與去重照原本的規則）。
 * providerFor 給測試換成假的連線。
 */
export async function syncMailbox(
  dbPath: string, inboxRoot: string, runImport: () => { ok: boolean; message: string },
  opts: { providerFor?: (c: MailboxConfig) => MailboxProvider; cfg?: MailboxConfig } = {},
): Promise<SyncResult> {
  const fail = (message: string, extra: Partial<SyncResult> = {}): SyncResult => ({ ok: false, message, fetched: 0, skippedLarge: 0, more: false, imported: false, ...extra });
  if (running) return fail('上一次拉取還沒結束，請稍後再試');
  const cfg = opts.cfg ?? loadMailbox();
  if (!cfg.enabled) return fail('信箱串聯尚未啟用');
  if (!cfg.host || !credsOk(cfg)) return fail('請先填好主機、帳號與密碼');
  running = true;
  const state0 = loadState(dbPath);
  const scope = `${cfg.host}|${cfg.user}|${cfg.folder}`;
  const state: MailboxState = state0.scope === scope ? state0 : { ...emptyState(), scope };
  let batchDir = '';
  let saved = 0;
  let didReset = false;
  try {
    const provider = (opts.providerFor ?? connectMailbox)(cfg);
    const out = await provider.fetchNew(
      { folder: cfg.folder, afterUid: state.lastUid, sinceDays: cfg.sinceDays, max: cfg.maxPerRun, maxBytes: MAX_MAIL_BYTES, uidValidity: state.uidValidity },
      (m, ctx) => {
        if (ctx.reset && !didReset) { state.lastUid = 0; didReset = true; }
        if (ctx.uidValidity) state.uidValidity = ctx.uidValidity;
        if (!batchDir) { batchDir = join(inboxRoot, stamp()); mkdirSync(batchDir, { recursive: true }); }
        const file = join(batchDir, `mbx_${m.uid}.eml`);
        writeFileSync(file, m.raw);
        saved++;
        state.lastUid = Math.max(state.lastUid, m.uid); // 每存一封就記進度，中途失敗下次接著抓
      },
    );
    if (out.uidValidity && out.uidValidity !== state.uidValidity) { if (state.uidValidity && !didReset) state.lastUid = 0; state.uidValidity = out.uidValidity; }
    // 太大而跳過的信也算「看過了」，否則每次都會卡在同一封
    if (out.skippedLarge.length) state.lastUid = Math.max(state.lastUid, ...out.skippedLarge);
    let importMsg = '';
    let imported = false;
    if (saved > 0) { const r = runImport(); imported = r.ok; importMsg = r.ok ? '，已匯入：' + r.message : '，但匯入失敗：' + r.message; }
    const message = saved === 0 && !out.skippedLarge.length
      ? `信箱裡沒有新信（資料夾共找到 ${out.found} 封符合條件的信）`
      : `從信箱抓到 ${saved} 封新信${out.skippedLarge.length ? `，${out.skippedLarge.length} 封超過 25 MB 已跳過` : ''}${out.more ? '，還有更多，請再拉取一次' : ''}${importMsg}`;
    state.lastRun = { at: new Date().toISOString(), ok: true, message, fetched: saved };
    saveState(dbPath, state);
    return { ok: true, message, fetched: saved, skippedLarge: out.skippedLarge.length, more: out.more, imported };
  } catch (e) {
    const message = '信箱拉取失敗：' + (e as Error).message + (saved ? `（已先存下 ${saved} 封，下次會接著抓）` : '');
    state.lastRun = { at: new Date().toISOString(), ok: false, message, fetched: saved };
    try { saveState(dbPath, state); } catch { /* 進度寫不進去也不要蓋掉原本的錯誤 */ }
    if (saved > 0) { try { runImport(); } catch { /* 下次匯入時會一起處理 */ } }
    return fail(message, { fetched: saved });
  } finally { running = false; }
}

/** 已設定好、可以自動拉取（啟用、有主機、帳密合規定）。 */
export const readyToSync = (c: MailboxConfig): boolean => c.enabled && !!c.host && credsOk(c);

/**
 * 啟動自動拉取（2026-12-16 依使用者要求）：系統開啟時，「從信箱匯入」已設定好就先拉一次（startupDelayMs 後，讓網頁先開得起來）；
 * 之後每分鐘檢查一次，距上次拉取滿「自動間隔」（預設 30 分鐘，設定可隨時改，0＝不定時）就再拉。回傳停止函式。
 */
let bootDelay: number | null = 3000;
/** 測試用：改開機匯入的等待毫秒；null＝不做開機匯入（避免和測試自己的拉取同時進行）。 */
export function setMailboxBootDelay(ms: number | null): void { bootDelay = ms; }
export function startMailboxTimer(dbPath: string, inboxRoot: string, runImport: () => { ok: boolean; message: string }, onResult?: (r: SyncResult) => void, startupDelayMs: number | null = bootDelay): () => void {
  const first = setTimeout(() => {
    if (startupDelayMs === null) return;
    const cfg = loadMailbox();
    if (!readyToSync(cfg) || running) return;
    void syncMailbox(dbPath, inboxRoot, runImport, { cfg }).then((r) => onResult?.(r));
  }, startupDelayMs ?? 0);
  first.unref();
  const t = setInterval(() => {
    const cfg = loadMailbox();
    if (!readyToSync(cfg) || cfg.autoEveryMin <= 0 || running) return;
    const last = loadState(dbPath).lastRun?.at;
    if (last && Date.now() - Date.parse(last) < cfg.autoEveryMin * 60000) return;
    void syncMailbox(dbPath, inboxRoot, runImport, { cfg }).then((r) => onResult?.(r));
  }, 60000);
  t.unref();
  return () => { clearTimeout(first); clearInterval(t); };
}

/** 給網頁的整體狀態（沒有密碼）。 */
export function mailboxStatus(dbPath: string): { config: MailboxPublic; state: { lastUid: number; lastRun: MailboxState['lastRun'] }; syncing: boolean } {
  const s = loadState(dbPath);
  return { config: toPublic(loadMailbox()), state: { lastUid: s.lastUid, lastRun: s.lastRun }, syncing: running };
}
