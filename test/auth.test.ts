// 登入（2026-12-16）：沒登入時網頁轉到 /login、API 回 401；第一次建立帳號；密碼只存雜湊；輸錯鎖定；登出；修改密碼；閒置逾時。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { IDLE_MS, LOCK_MS, MAX_FAIL, newSession, setAuthPath, touchSession, verifyLogin } from '../src/auth.ts';
import { ROOT } from '../src/pipeline.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const authFile = join(tmp, 'auth.json');
let server: Server;
let base = '';
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const get = (p: string, cookie = '') => fetch(base + p, { redirect: 'manual', headers: cookie ? { cookie } : {} });
const post = async (p: string, body: unknown, cookie = '', headers: Record<string, string> = H) => {
  const r = await fetch(base + p, { method: 'POST', headers: { ...headers, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as Record<string, any>, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
};

before(async () => {
  setAuthPath(authFile);
  server = createReviewServer(join(tmp, 'a.db'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  setAuthPath(null);
  rmSync(tmp, { recursive: true, force: true });
});

describe('登入畫面', () => {
  let cookie = '';
  it('還沒有帳號：網頁轉到 /login，API 回 401，ping 照常', async () => {
    const r = await get('/');
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/login');
    const api = await get('/api/status');
    assert.equal(api.status, 401);
    assert.equal(((await api.json()) as { login: boolean }).login, true);
    assert.equal((await get('/web/common.js')).status, 302);
    assert.equal((await get('/api/ping')).status, 200);
    const st = (await (await get('/api/auth-state')).json()) as { setup: boolean; loggedIn: boolean };
    assert.equal(st.setup, true);
    assert.equal(st.loggedIn, false);
    const page = await (await get('/login')).text();
    assert.match(page, /履歷篩選系統/);
    assert.doesNotMatch(page, /https?:\/\/(?!www\.w3\.org)/); // 不連外
  });
  it('建立帳號：密碼太短、兩次不同、沒帶標頭都擋下；建立後不自動登入（要另外按登入），密碼只存雜湊', async () => {
    assert.equal((await post('/api/auth-setup', { user: 'hr', password: 'short', password2: 'short' })).status, 400);
    assert.equal((await post('/api/auth-setup', { user: 'hr', password: 'longenough1', password2: 'different1' })).status, 400);
    assert.equal((await post('/api/auth-setup', { user: 'hr', password: 'longenough1', password2: 'longenough1' }, '', { 'Content-Type': 'application/json' })).status, 403);
    const r = await post('/api/auth-setup', { user: 'hr', password: 'longenough1', password2: 'longenough1' });
    assert.equal(r.status, 200);
    assert.equal(r.cookie, ''); // 建立帳號與登入分開（2026-12-16）
    const lg = await post('/api/login', { user: 'hr', password: 'longenough1' });
    assert.match(lg.cookie, /^rsid=[0-9a-f]{64}$/);
    cookie = lg.cookie;
    const file = readFileSync(authFile, 'utf8');
    assert.ok(!file.includes('longenough1'));
    assert.match(file, /"hash": "[0-9a-f]{128}"/);
    assert.equal((await get('/', cookie)).status, 200);
    assert.equal((await get('/api/status', cookie)).status, 200);
    assert.equal((await post('/api/auth-setup', { user: 'x', password: 'another123', password2: 'another123' })).status, 400); // 已有帳號不可再建
  });
  it('登出後同一個 Cookie 失效', async () => {
    assert.equal((await post('/api/logout', {}, cookie)).status, 200);
    assert.equal((await get('/api/status', cookie)).status, 401);
  });
  it('登入：帳號或密碼錯回 401；正確就給新的 Cookie', async () => {
    assert.equal((await post('/api/login', { user: 'hr', password: 'wrong-pass' })).status, 401);
    assert.equal((await post('/api/login', { user: 'other', password: 'longenough1' })).status, 401);
    const r = await post('/api/login', { user: 'hr', password: 'longenough1' });
    assert.equal(r.status, 200);
    cookie = r.cookie;
    assert.equal((await get('/api/status', cookie)).status, 200);
    assert.equal((await get('/login', cookie)).status, 302); // 已登入就回系統
  });
  it('修改密碼：要對目前的密碼；改完舊工作階段全部登出，舊密碼不能再用', async () => {
    assert.equal((await post('/api/password-change', { oldPassword: 'bad', user: 'hr', password: 'newpass123', password2: 'newpass123' }, cookie)).status, 400);
    const other = (await post('/api/login', { user: 'hr', password: 'longenough1' })).cookie;
    const r = await post('/api/password-change', { oldPassword: 'longenough1', user: 'hr2', password: 'newpass123', password2: 'newpass123' }, cookie);
    assert.equal(r.status, 200);
    assert.equal((await get('/api/status', other)).status, 401);
    assert.equal((await get('/api/status', r.cookie)).status, 200);
    assert.equal((await post('/api/login', { user: 'hr2', password: 'longenough1' })).status, 401);
    assert.equal((await post('/api/login', { user: 'hr2', password: 'newpass123' })).status, 200);
  });
  it('關閉登入：帳號保留、不用登入就能用；再打開要登入，原密碼照常', async () => {
    const lg = await post('/api/login', { user: 'hr2', password: 'newpass123' });
    assert.equal((await post('/api/auth-toggle', { on: false }, lg.cookie)).status, 200);
    assert.match(readFileSync(authFile, 'utf8'), /"off": true/);
    assert.match(readFileSync(authFile, 'utf8'), /"user": "hr2"/);
    assert.equal((await get('/api/status')).status, 200);
    assert.equal((await get('/')).status, 200);
    const st = (await (await get('/api/auth-state')).json()) as { off: boolean; account: string; user: string };
    assert.deepEqual([st.off, st.account, st.user], [true, 'hr2', '']);
    const on = await post('/api/auth-toggle', { on: true });
    assert.equal(on.status, 200);
    assert.match(on.cookie, /^rsid=/); // 打開的這個視窗不會馬上被踢出去
    assert.doesNotMatch(readFileSync(authFile, 'utf8'), /"off"/);
    assert.equal((await get('/api/status')).status, 401);
    assert.equal((await get('/api/status', on.cookie)).status, 200);
    assert.equal((await post('/api/login', { user: 'hr2', password: 'newpass123' })).status, 200);
  });
  it(`連續輸錯 ${MAX_FAIL} 次鎖定，時間到才能再登入`, () => {
    const t = Date.now();
    for (let i = 0; i < MAX_FAIL - 1; i++) assert.equal(verifyLogin('hr2', 'nope', t).ok, false);
    const r = verifyLogin('hr2', 'nope', t);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /秒後再試/);
    assert.equal(verifyLogin('hr2', 'newpass123', t + 1000).ok, false); // 鎖定中，對的也不行
    assert.equal(verifyLogin('hr2', 'newpass123', t + LOCK_MS + 1).ok, true);
  });
  it('閒置超過時限要重新登入', () => {
    const t = Date.now();
    const s = newSession(t);
    assert.equal(touchSession(s, t + IDLE_MS - 1000), true);
    assert.equal(touchSession(s, t + IDLE_MS * 2 + 1), false);
  });
});
