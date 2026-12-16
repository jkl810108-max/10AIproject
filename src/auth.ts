// 登入（2026-12-16 依使用者要求）：單一招募專員使用，一組帳號＋密碼。
// - 帳密存在 config/auth.json（列入 .gitignore）：只存 scrypt 雜湊與鹽，不存密碼原文。
// - 沒有 auth.json＝第一次使用：登入畫面改成「建立帳號」，建好才能進系統。
// - 忘記密碼：刪掉 config/auth.json 後重新整理，就會回到「建立帳號」（資料不受影響）。
// - 工作階段只放在記憶體：關掉瀏覽器（Cookie 不設期限）或閒置超過 IDLE_MS 要重新登入；重開系統也要重新登入。
// - 連續輸錯 MAX_FAIL 次鎖 LOCK_MS，避免被一直猜密碼。
// 測試設定（test/fixtures/config/auth.json）寫 {"disabled": true}＝不需登入，其他測試照舊；登入本身的測試用 setAuthPath() 指向暫存檔。
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { configFile } from './lib/config-dir.ts';

export type AuthFile = { user: string; salt: string; hash: string; createdAt: string; changedAt?: string; disabled?: boolean; off?: boolean };
// off＝登入暫時關閉（2026-12-16 依使用者要求：測試期間不必一直輸入帳密）；帳號密碼保留，之後在系統頁打開就恢復

let authPath = configFile('auth.json');
export function setAuthPath(p: string | null): void { authPath = p ?? configFile('auth.json'); sessions.clear(); fails = 0; lockUntil = 0; }

export const IDLE_MS = 12 * 60 * 60 * 1000;
export const MAX_FAIL = 5;
export const LOCK_MS = 60 * 1000;
export const COOKIE = 'rsid';

export function loadAuth(): AuthFile | null {
  if (!existsSync(authPath)) return null;
  try {
    const j = JSON.parse(readFileSync(authPath, 'utf8')) as Partial<AuthFile>;
    if (j.disabled === true) return { user: '', salt: '', hash: '', createdAt: '', disabled: true };
    if (typeof j.user === 'string' && typeof j.salt === 'string' && typeof j.hash === 'string') return j as AuthFile;
  } catch { /* 壞掉的檔案當成沒有：回到建立帳號 */ }
  return null;
}

const hashOf = (pw: string, salt: string): string => scryptSync(pw, Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 }).toString('hex');

function writeAuth(a: AuthFile): void {
  const tmp = authPath + '.tmp';
  writeFileSync(tmp, JSON.stringify(a, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, authPath);
}

/** 登入是否暫時關閉（帳號保留）。 */
export const loginOff = (a: AuthFile | null): boolean => !!a && (!!a.disabled || !!a.off);
/** 打開或關閉登入：只改 off，帳號與密碼不動。 */
export function setLoginOn(on: boolean): { ok: true } | { ok: false; error: string } {
  const a = loadAuth();
  if (!a || a.disabled) return { ok: false, error: '尚未建立帳號' };
  const { off: _old, ...rest } = a;
  writeAuth(on ? rest : { ...rest, off: true });
  if (!on) sessions.clear();
  return { ok: true };
}

/** 帳號、密碼的格式檢查（建立帳號與修改密碼共用）。 */
export function checkCreds(user: unknown, pw: unknown, pw2?: unknown): string | null {
  if (typeof user !== 'string' || !/^[A-Za-z0-9._@-]{2,40}$/.test(user.trim())) return '帳號請用 2～40 個英文字母、數字或 . _ @ -';
  if (typeof pw !== 'string' || pw.length < 8) return '密碼至少 8 個字';
  if (pw.length > 200) return '密碼太長（最多 200 個字）';
  if (pw2 !== undefined && pw !== pw2) return '兩次輸入的密碼不一樣';
  return null;
}

/** 第一次使用：建立帳號（已有帳號時拒絕）。 */
export function setupAuth(user: unknown, pw: unknown, pw2: unknown): { ok: true } | { ok: false; error: string } {
  if (loadAuth()) return { ok: false, error: '已經建立過帳號，請直接登入' };
  const err = checkCreds(user, pw, pw2);
  if (err) return { ok: false, error: err };
  const salt = randomBytes(16).toString('hex');
  writeAuth({ user: String(user).trim(), salt, hash: hashOf(String(pw), salt), createdAt: new Date().toISOString() });
  return { ok: true };
}

let fails = 0;
let lockUntil = 0;
/** 登入檢查：帳號與密碼都對才算；連續錯 MAX_FAIL 次鎖一段時間。 */
export function verifyLogin(user: unknown, pw: unknown, now = Date.now()): { ok: true } | { ok: false; error: string } {
  const a = loadAuth();
  if (!a || a.disabled) return { ok: false, error: '尚未建立帳號' };
  if (now < lockUntil) return { ok: false, error: `輸入錯誤太多次，請 ${Math.ceil((lockUntil - now) / 1000)} 秒後再試` };
  const u = typeof user === 'string' ? user.trim() : '';
  const p = typeof pw === 'string' ? pw.slice(0, 200) : '';
  const good = Buffer.from(a.hash, 'hex');
  const got = Buffer.from(hashOf(p, a.salt), 'hex');
  const ok = u === a.user && got.length === good.length && timingSafeEqual(got, good);
  if (ok) { fails = 0; return { ok: true }; }
  fails++;
  if (fails >= MAX_FAIL) { fails = 0; lockUntil = now + LOCK_MS; return { ok: false, error: `帳號或密碼不正確；已連續錯 ${MAX_FAIL} 次，請 ${LOCK_MS / 1000} 秒後再試` }; }
  return { ok: false, error: '帳號或密碼不正確' };
}

/** 修改密碼（要先輸入目前的密碼）；帳號名稱也可一起改。成功後其他工作階段全部登出。 */
export function changePassword(oldPw: unknown, user: unknown, pw: unknown, pw2: unknown): { ok: true } | { ok: false; error: string } {
  const a = loadAuth();
  if (!a || a.disabled) return { ok: false, error: '尚未建立帳號' };
  const v = verifyLogin(a.user, oldPw);
  if (!v.ok) return { ok: false, error: v.error.replace('帳號或密碼不正確', '目前的密碼不正確') };
  const err = checkCreds(user, pw, pw2);
  if (err) return { ok: false, error: err };
  const salt = randomBytes(16).toString('hex');
  writeAuth({ ...a, user: String(user).trim(), salt, hash: hashOf(String(pw), salt), changedAt: new Date().toISOString() });
  sessions.clear();
  return { ok: true };
}

// ── 工作階段（只在記憶體） ──
const sessions = new Map<string, number>(); // token → 最後使用時間
export function newSession(now = Date.now()): string { const t = randomBytes(32).toString('hex'); sessions.set(t, now); return t; }
export function endSession(token: string | null): void { if (token) sessions.delete(token); }
export function tokenOf(cookie: string | undefined): string | null {
  const m = (cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`));
  return m ? m[1] : null;
}
/** 有效就更新最後使用時間並回 true；閒置過久就刪掉。 */
export function touchSession(token: string | null, now = Date.now()): boolean {
  if (!token) return false;
  const last = sessions.get(token);
  if (last === undefined) return false;
  if (now - last > IDLE_MS) { sessions.delete(token); return false; }
  sessions.set(token, now);
  return true;
}
export const sessionCookie = (token: string): string => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`;
export const clearCookie = `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
