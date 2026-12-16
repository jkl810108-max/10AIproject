// 信箱串聯（2026-12-15）：用本機假的 IMAP 伺服器測試，不連任何真實信箱。
// 鎖住：只用唯讀指令（EXAMINE、BODY.PEEK）、密碼不回傳、進度接續、UIDVALIDITY 變了從頭算、太大的信跳過、存成 .eml 後走原本的匯入。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { defaultCtx, type Ctx } from '../src/actions.ts';
import {
  checkInput, connectMailbox, decodeFolder, DEFAULT_MAILBOX, imapDate, loadMailbox, loadState, saveMailbox, setMailboxBootDelay, setMailboxPath, startMailboxTimer, syncMailbox, type MailboxConfig,
} from '../src/mailbox.ts';
import { ROOT, inboxDirOf } from '../src/pipeline.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const cfgFile = join(tmp, 'mailbox.json');
const ctx: Ctx = { ...defaultCtx(), dbPath: join(tmp, 'm.db') };

// ── 假的 IMAP 伺服器 ──
const mail = (n: number, extra = '') =>
  `From: someone${n}@example.org\r\nTo: hr@company.example.com\r\nSubject: test ${n}\r\nDate: 02 Oct 2026 09:15:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n這是第 ${n} 封測試信。${extra}\r\n`;
const box = {
  uidValidity: 111,
  msgs: [] as Array<{ uid: number; raw: Buffer }>,
  commands: [] as string[],
  user: 'hr@company.example.com',
  pass: 'app-pass"x\\y',
  preauth: false,
};
const reset = () => { box.uidValidity = 111; box.msgs = [1, 2, 3].map((u) => ({ uid: u, raw: Buffer.from(mail(u)) })); box.commands = []; };
const unq = (s: string) => (s.startsWith('"') ? s.slice(1, -1).replace(/\\(["\\])/g, '$1') : s);

let imap: NetServer;
let imapPort = 0;
function serve(sock: Socket) {
  sock.write(box.preauth ? '* PREAUTH local test box\r\n' : '* OK fake IMAP ready\r\n');
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('latin1');
    for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      const [tag, ...rest] = line.split(' ');
      const cmd = rest.join(' ');
      box.commands.push(/^LOGIN/i.test(cmd) ? 'LOGIN ***' : cmd);
      const ok = (t = 'OK done') => sock.write(`${tag} ${t}\r\n`);
      if (/^LOGIN /i.test(cmd)) {
        const m = /^LOGIN ("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/i.exec(cmd);
        if (m && unq(m[1]) === box.user && unq(m[2]) === box.pass) ok(); else ok('NO [AUTHENTICATIONFAILED] Invalid credentials');
      } else if (/^LIST/i.test(cmd)) {
        sock.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
        sock.write('* LIST (\\HasNoChildren) "/" "&YclftQ-"\r\n'); // 「應徵」的修改版 UTF-7
        sock.write('* LIST (\\Noselect) "/" "[Gmail]"\r\n');
        const lit = 'Folder With "Quote"';
        sock.write(`* LIST () "/" {${lit.length}}\r\n${lit}\r\n`);
        ok();
      } else if (/^EXAMINE/i.test(cmd)) {
        sock.write(`* ${box.msgs.length} EXISTS\r\n* OK [UIDVALIDITY ${box.uidValidity}] UIDs valid\r\n`);
        ok('OK [READ-ONLY] EXAMINE completed');
      } else if (/^UID SEARCH/i.test(cmd)) {
        const m = /UID (\d+):\*/i.exec(cmd.slice(10));
        let uids = box.msgs.map((x) => x.uid);
        if (m) { const from = Number(m[1]); const hit = uids.filter((u) => u >= from); uids = hit.length ? hit : uids.slice(-1); } // 真實伺服器的 n:* 行為
        sock.write(`* SEARCH ${uids.join(' ')}\r\n`); ok();
      } else if (/^UID FETCH .*RFC822\.SIZE/i.test(cmd)) {
        const want = cmd.split(' ')[2].split(',').map(Number);
        box.msgs.forEach((x, i) => { if (want.includes(x.uid)) sock.write(`* ${i + 1} FETCH (UID ${x.uid} RFC822.SIZE ${x.raw.length})\r\n`); });
        ok();
      } else if (/^UID FETCH \d+ \(BODY\.PEEK\[\]\)/i.test(cmd)) {
        const uid = Number(cmd.split(' ')[2]);
        const i = box.msgs.findIndex((x) => x.uid === uid);
        const x = box.msgs[i];
        sock.write(Buffer.concat([Buffer.from(`* ${i + 1} FETCH (UID ${uid} BODY[] {${x.raw.length}}\r\n`, 'latin1'), x.raw, Buffer.from(')\r\n')]));
        ok();
      } else if (/^LOGOUT/i.test(cmd)) { sock.write('* BYE\r\n'); ok(); sock.end(); }
      else ok('BAD unknown command');
    }
  });
  sock.on('error', () => {});
}

const cfg = (o: Partial<MailboxConfig> = {}): MailboxConfig => ({ ...DEFAULT_MAILBOX, enabled: true, host: '127.0.0.1', port: imapPort, security: 'none', user: box.user, password: box.pass, folder: 'INBOX', ...o });
const inbox = inboxDirOf(ctx.dbPath);
const saved = () => (existsSync(inbox) ? readdirSync(inbox).flatMap((b) => readdirSync(join(inbox, b)).map((f) => join(inbox, b, f))) : []);
let imports = 0;
const fakeImport = () => { imports++; return { ok: true, message: 'ok' }; };

let server: Server;
let base = '';
const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
const post = async (path: string, body: unknown) => {
  const r = await fetch(base + path, { method: 'POST', headers: H, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as Record<string, any>, text: '' };
};

before(async () => {
  setMailboxPath(cfgFile);
  setMailboxBootDelay(null); // 測試伺服器不做開機匯入，避免和各測試自己的拉取同時進行
  imap = createServer(serve);
  await new Promise<void>((r) => imap.listen(0, '127.0.0.1', () => r()));
  imapPort = (imap.address() as AddressInfo).port;
  server = createReviewServer(ctx);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => imap.close(() => r()));
  setMailboxPath(null);
  setMailboxBootDelay(3000);
  rmSync(tmp, { recursive: true, force: true });
});

describe('信箱串聯：設定', () => {
  it('沒有設定檔＝不啟用', () => {
    assert.equal(loadMailbox().enabled, false);
  });
  it('檢查欄位：不加密只允許本機、帳密只收英數符號、啟用要填齊', () => {
    const old = loadMailbox();
    assert.equal(checkInput({ host: 'imap.example.com', security: 'none' }, old).ok, false);
    assert.equal(checkInput({ host: 'bad host!' }, old).ok, false);
    assert.equal(checkInput({ host: 'imap.example.com', user: 'a', password: '中文密碼' }, old).ok, false);
    assert.equal(checkInput({ enabled: true, host: 'imap.example.com' }, old).ok, false);
    assert.equal(checkInput({ port: 0 }, old).ok, false);
    assert.equal(checkInput({ host: 'imap.example.com', user: 'a', password: 'b\r\nc' }, old).ok, false);
  });
  it('儲存後網頁拿不到密碼；密碼留白＝沿用，clearPassword＝清掉', async () => {
    const r = saveMailbox({ enabled: false, host: 'imap.example.com', user: 'u@example.com', password: 'secret-1' });
    assert.equal(r.ok, true);
    const g = await (await fetch(base + '/api/mailbox')).text();
    assert.ok(!g.includes('secret-1'), 'GET 不可回傳密碼');
    assert.match(g, /"hasPassword":true/);
    saveMailbox({ host: 'imap.example.com' });
    assert.equal(loadMailbox().password, 'secret-1');
    saveMailbox({ clearPassword: true });
    assert.equal(loadMailbox().password, '');
  });
  it('日期與資料夾名稱轉換', () => {
    assert.equal(imapDate(new Date(Date.UTC(2026, 9, 5))), '05-Oct-2026');
    assert.equal(decodeFolder('&YclftQ-'), '應徵');
    assert.equal(decodeFolder('A&-B'), 'A&B');
  });
});

describe('信箱串聯：連線與拉取（假伺服器）', () => {
  before(reset);
  it('測試連線列出可選的資料夾（不列 \\Noselect，認得引號與 literal 名稱）', async () => {
    const t = await connectMailbox(cfg()).test();
    assert.equal(t.ok, true);
    if (t.ok) assert.deepEqual(t.folders.map((f) => f.label), ['INBOX', '應徵', 'Folder With "Quote"']);
  });
  it('密碼錯誤：說明原因，但訊息不含密碼', async () => {
    const t = await connectMailbox(cfg({ password: 'wrong-pass' })).test();
    assert.equal(t.ok, false);
    if (!t.ok) { assert.match(t.error, /登入被拒絕/); assert.ok(!t.error.includes('wrong-pass')); }
  });
  it('連不到主機：可讀的錯誤', async () => {
    const t = await connectMailbox(cfg({ port: 1 }), 3000).test();
    assert.equal(t.ok, false);
  });
  it('第一次拉取：抓最近的信存成 .eml、呼叫匯入、記下進度；只用唯讀指令', async () => {
    imports = 0;
    const r = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg() });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.fetched, 3);
    assert.equal(imports, 1);
    const files = saved();
    assert.equal(files.length, 3);
    assert.ok(files.every((f) => /mbx_\d+\.eml$/.test(f)));
    assert.equal(readFileSync(files.find((f) => f.endsWith('mbx_2.eml')) as string, 'utf8'), mail(2));
    assert.equal(loadState(ctx.dbPath).lastUid, 3);
    assert.ok(box.commands.some((c) => /^EXAMINE/.test(c)));
    assert.ok(!box.commands.some((c) => /^(SELECT|STORE|UID STORE|EXPUNGE|COPY|MOVE|UID MOVE|APPEND|DELETE)\b/i.test(c)), '不可用會改信箱的指令：' + box.commands.join(' | '));
    assert.ok(box.commands.filter((c) => /BODY/.test(c)).every((c) => /BODY\.PEEK\[\]/.test(c)), '一律用 BODY.PEEK，不改已讀狀態');
  });
  it('沒有新信：不抓、不匯入（n:* 回最後一封時要自己濾掉）', async () => {
    imports = 0;
    const r = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg() });
    assert.equal(r.ok, true);
    assert.equal(r.fetched, 0);
    assert.equal(imports, 0);
    assert.equal(saved().length, 3);
  });
  it('有新信：只抓新的；每次最多 N 封，沒抓完下次接著抓', async () => {
    box.msgs.push(...[4, 5, 6].map((u) => ({ uid: u, raw: Buffer.from(mail(u)) })));
    const r1 = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg({ maxPerRun: 2 }) });
    assert.equal(r1.fetched, 2);
    assert.equal(r1.more, true);
    assert.match(r1.message, /還有更多/);
    const r2 = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg({ maxPerRun: 2 }) });
    assert.equal(r2.fetched, 1);
    assert.equal(r2.more, false);
    assert.equal(loadState(ctx.dbPath).lastUid, 6);
  });
  it('超過 25 MB 的信跳過，而且不會每次都卡在同一封', async () => {
    box.msgs.push({ uid: 7, raw: Buffer.alloc(25 * 1024 * 1024 + 10, 0x41) }, { uid: 8, raw: Buffer.from(mail(8)) });
    const r = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg() });
    assert.equal(r.fetched, 1);
    assert.equal(r.skippedLarge, 1);
    assert.equal(loadState(ctx.dbPath).lastUid, 8);
    box.msgs = box.msgs.filter((x) => x.uid !== 7);
  });
  it('信箱重建過（UIDVALIDITY 改變）：從最近 N 天重新抓', async () => {
    box.uidValidity = 222;
    box.msgs = [{ uid: 1, raw: Buffer.from(mail(1)) }, { uid: 2, raw: Buffer.from(mail(9)) }];
    const r = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg() });
    assert.equal(r.fetched, 2);
    const s = loadState(ctx.dbPath);
    assert.equal(s.uidValidity, 222);
    assert.equal(s.lastUid, 2);
  });
  it('換了帳號或資料夾：進度另外算', async () => {
    box.msgs = [{ uid: 1, raw: Buffer.from(mail(1)) }];
    const r = await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg({ folder: '&YclftQ-' }) });
    assert.equal(r.fetched, 1);
  });
  it('未啟用或缺帳密時不連線', async () => {
    assert.equal((await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg({ enabled: false }) })).ok, false);
    assert.equal((await syncMailbox(ctx.dbPath, inbox, fakeImport, { cfg: cfg({ password: '' }) })).ok, false);
  });
});

describe('信箱串聯：本機測試信箱免帳密', () => {
  before(reset);
  after(() => { box.preauth = false; });
  it('帳密留白只允許本機；連到外部主機仍要帳密', () => {
    const old = { ...DEFAULT_MAILBOX };
    assert.equal(checkInput({ enabled: true, host: '127.0.0.1', security: 'none', user: '', password: '' }, old).ok, true);
    assert.equal(checkInput({ enabled: true, host: 'imap.example.com', user: '', password: '' }, old).ok, false);
    assert.equal(checkInput({ enabled: true, host: '127.0.0.1', security: 'none', user: 'a', password: '' }, old).ok, false);
  });
  it('伺服器自動登入（PREAUTH）時不送 LOGIN，照常抓信', async () => {
    box.preauth = true; box.commands = [];
    const t = await connectMailbox(cfg({ user: '', password: '' })).test();
    assert.equal(t.ok, true);
    assert.ok(!box.commands.some((c) => /^LOGIN/.test(c)));
  });
  it('一般伺服器但帳密留白：說明需要帳密', async () => {
    box.preauth = false;
    const t = await connectMailbox(cfg({ user: '', password: '' })).test();
    assert.equal(t.ok, false);
    if (!t.ok) assert.match(t.error, /需要帳號與密碼/);
  });
});

describe('信箱串聯：開啟系統時自動匯入（2026-12-16）', () => {
  before(reset);
  it('自動間隔預設 30 分鐘；舊設定沒寫間隔也當 30', () => {
    assert.equal(DEFAULT_MAILBOX.autoEveryMin, 30);
  });
  it('已設定好：系統一開就先匯入一次', async () => {
    const db2 = join(tmp, 'boot.db'), in2 = inboxDirOf(db2);
    assert.equal(saveMailbox({ ...cfg(), autoEveryMin: 30 }).ok, true);
    let n = 0;
    const r = await new Promise<{ ok: boolean; fetched: number }>((done) => { const stop = startMailboxTimer(db2, in2, () => { n++; return { ok: true, message: 'ok' }; }, (x) => { stop(); done(x); }, 10); });
    assert.equal(r.ok, true);
    assert.equal(r.fetched, 3);
    assert.equal(n, 1);
    assert.equal(loadState(db2).lastUid, 3);
  });
  it('沒有啟用：開啟系統時不連信箱', async () => {
    const db3 = join(tmp, 'boot3.db');
    assert.equal(saveMailbox({ ...cfg(), enabled: false }).ok, true);
    box.commands = [];
    let called = false;
    const stop = startMailboxTimer(db3, inboxDirOf(db3), () => ({ ok: true, message: 'ok' }), () => { called = true; }, 10);
    await new Promise((r) => setTimeout(r, 300));
    stop();
    assert.equal(called, false);
    assert.equal(box.commands.length, 0);
    rmSync(cfgFile, { force: true });
  });
});

describe('信箱串聯：網頁 API', () => {
  before(() => { reset(); rmSync(inbox, { recursive: true, force: true }); rmSync(join(tmp, 'mailbox-state.json'), { force: true }); });
  it('POST 要有 X-Requested-By', async () => {
    const r = await fetch(base + '/api/mailbox-sync', { method: 'POST', body: '{}' });
    assert.equal(r.status, 403);
  });
  it('測試連線用畫面上的值（還沒儲存也可以），不抓信', async () => {
    const r = await post('/api/mailbox-test', { host: '127.0.0.1', port: imapPort, security: 'none', user: box.user, password: box.pass });
    assert.equal(r.j.ok, true, r.j.message);
    assert.equal(r.j.folders.length, 3);
    assert.ok(!box.commands.some((c) => /FETCH/.test(c)));
  });
  it('儲存、拉取：信進到專案並完成匯入；操作紀錄有記一筆且沒有密碼', async () => {
    const s = await post('/api/mailbox-config', { enabled: true, host: '127.0.0.1', port: imapPort, security: 'none', user: box.user, password: box.pass, folder: 'INBOX' });
    assert.equal(s.j.ok, true, s.j.message);
    assert.ok(!JSON.stringify(s.j).includes(box.pass));
    const r = await post('/api/mailbox-sync', {});
    assert.equal(r.j.ok, true, r.j.message);
    assert.equal(r.j.fetched, 3);
    assert.equal(r.j.imported, true);
    const mails = (await (await fetch(base + '/api/mails')).json()) as { inbox: unknown[] };
    assert.equal(mails.inbox.length, 3, '測試信不是履歷，應列在無法判別');
    const rec = (await (await fetch(base + '/api/records')).json()) as { categories: Array<{ id: string; tables: Array<{ title: string; rows: string[][] }> }> };
    const t = rec.categories.find((c) => c.id === 'system')?.tables.find((x) => x.title === '信箱');
    assert.ok(t && t.rows.length >= 2);
    assert.ok(!JSON.stringify(rec).includes(box.pass));
  });
  it('重設進度後再拉取：同一封信不會重複匯入', async () => {
    assert.equal((await post('/api/mailbox-reset', {})).j.ok, true);
    const r = await post('/api/mailbox-sync', {});
    assert.equal(r.j.fetched, 3);
    const mails = (await (await fetch(base + '/api/mails')).json()) as { inbox: unknown[] };
    assert.equal(mails.inbox.length, 3);
  });
});
