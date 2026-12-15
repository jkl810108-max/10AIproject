// 本機測試信箱（2026-12-15）：用來測試「從信箱匯入」，不用真實信箱、不用帳號密碼。
// 只聽 127.0.0.1，不連外。把資料夾裡的 .eml 當成信箱「INBOX」裡的信；之後放新的 .eml 進去，就像收到新信。
//
// 用法：node tools/test-imap-server.mjs [信件資料夾] [--port 1143] [--login]
//   信件資料夾  預設 data/test-mailbox（沒有就建立，並放 3 封範例信）
//   --port      預設 1143
//   --login     改成要登入（任何帳密都接受）；預設連上就自動登入，系統的帳號密碼可留白
//
// 系統「郵件匣 → 匯入資料 → 從信箱匯入」填：主機 127.0.0.1、連接埠 1143、加密選「不加密（只限這台電腦的測試信箱）」、帳號密碼留白。
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const dir = resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port') ?? 'data/test-mailbox');
const port = Number(opt('--port', '1143'));
const needLogin = flag('--login');

const sample = (n, subject, body) => [
  `From: =?utf-8?b?${Buffer.from('測試寄件者' + n).toString('base64')}?= <tester${n}@example.org>`,
  'To: hr@company.example.com',
  `Subject: =?utf-8?b?${Buffer.from(subject).toString('base64')}?=`,
  `Date: ${new Date(Date.now() - (4 - n) * 3600e3).toUTCString().replace('GMT', '+0000')}`,
  `Message-ID: <test-mailbox-${n}@example.org>`,
  'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
  Buffer.from(body).toString('base64'), '',
].join('\r\n');

if (!existsSync(dir)) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '01-測試信.eml'), sample(1, '測試信箱：第一封信', '這是本機測試信箱的範例信（虛構），用來確認「從信箱匯入」有把信抓進系統。'));
  writeFileSync(join(dir, '02-詢問信.eml'), sample(2, '請問有收到我的履歷嗎', '您好，想請問上週寄的履歷有收到嗎？謝謝。（虛構）'));
  writeFileSync(join(dir, '03-活動通知.eml'), sample(3, '本週平台活動通知', '這是一封與應徵無關的通知信（虛構）。'));
  console.log('已建立範例信件資料夾：' + dir);
}

/** 每次都重讀資料夾：依檔名排序給 UID（新放進來的檔名排在後面＝新信）。 */
function messages() {
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.eml')).sort();
  return files.map((f, i) => {
    const raw = readFileSync(join(dir, f));
    return { uid: i + 1, raw, file: f, date: statSync(join(dir, f)).mtime };
  });
}
// UIDVALIDITY 依資料夾路徑固定；檔案被刪掉或改名排序時 UID 可能錯位，請只「新增」檔案
const uidValidity = parseInt(createHash('sha1').update(dir).digest('hex').slice(0, 6), 16);
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function serve(sock) {
  let authed = !needLogin;
  sock.write(needLogin ? '* OK 本機測試信箱，請登入（任何帳密都可以）\r\n' : '* PREAUTH 本機測試信箱，已自動登入\r\n');
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('latin1');
    for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      const sp = line.indexOf(' ');
      const tag = line.slice(0, sp); const cmd = line.slice(sp + 1);
      const up = cmd.toUpperCase();
      const ok = (t = 'OK done') => sock.write(`${tag} ${t}\r\n`);
      console.log('[測試信箱] ' + (up.startsWith('LOGIN') ? 'LOGIN ***' : cmd));
      if (up.startsWith('CAPABILITY')) { sock.write('* CAPABILITY IMAP4rev1\r\n'); ok(); continue; }
      if (up.startsWith('NOOP')) { ok(); continue; }
      if (up.startsWith('LOGOUT')) { sock.write('* BYE\r\n'); ok(); sock.end(); continue; }
      if (up.startsWith('LOGIN')) { if (!needLogin) { ok('BAD 已經登入'); continue; } authed = true; ok('OK 已登入'); continue; }
      if (!authed) { ok('NO 請先登入'); continue; }
      const msgs = messages();
      if (up.startsWith('LIST')) { sock.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n'); ok(); continue; }
      if (up.startsWith('EXAMINE') || up.startsWith('SELECT')) {
        sock.write(`* ${msgs.length} EXISTS\r\n* OK [UIDVALIDITY ${uidValidity}] UIDs valid\r\n`);
        ok(up.startsWith('EXAMINE') ? 'OK [READ-ONLY] 唯讀開啟' : 'OK [READ-WRITE] done'); continue;
      }
      if (up.startsWith('UID SEARCH')) {
        let list = msgs;
        const r = /UID (\d+):\*/i.exec(cmd.slice(10));
        const since = /SINCE (\d{1,2})-([A-Za-z]{3})-(\d{4})/i.exec(cmd);
        if (r) { const from = Number(r[1]); const hit = list.filter((m) => m.uid >= from); list = hit.length ? hit : list.slice(-1); }
        if (since) { const t = Date.UTC(Number(since[3]), MON[since[2].toLowerCase()], Number(since[1])); list = list.filter((m) => m.date.getTime() >= t); }
        sock.write(`* SEARCH ${list.map((m) => m.uid).join(' ')}`.trimEnd() + '\r\n'); ok(); continue;
      }
      if (up.startsWith('UID FETCH')) {
        const [, , set, ...rest] = cmd.split(' ');
        const items = rest.join(' ').toUpperCase();
        const want = new Set(set.split(',').flatMap((p) => { const [a, b] = p.split(':'); if (!b) return [Number(a)]; const hi = b === '*' ? Infinity : Number(b); return msgs.filter((m) => m.uid >= Number(a) && m.uid <= hi).map((m) => m.uid); }));
        for (const [i, m] of msgs.entries()) {
          if (!want.has(m.uid)) continue;
          if (items.includes('BODY')) sock.write(Buffer.concat([Buffer.from(`* ${i + 1} FETCH (UID ${m.uid} BODY[] {${m.raw.length}}\r\n`, 'latin1'), m.raw, Buffer.from(')\r\n')]));
          else sock.write(`* ${i + 1} FETCH (UID ${m.uid} RFC822.SIZE ${m.raw.length})\r\n`);
        }
        ok(); continue;
      }
      ok('BAD 測試信箱不支援這個指令');
    }
  });
  sock.on('error', () => {});
}

createServer(serve).listen(port, '127.0.0.1', () => {
  console.log(`本機測試信箱已啟動：127.0.0.1:${port}（${needLogin ? '需要登入，任何帳密都可以' : '免帳號密碼'}）`);
  console.log('信件資料夾：' + dir + `（目前 ${messages().length} 封；放新的 .eml 進去就是新信）`);
  console.log('系統設定：主機 127.0.0.1、連接埠 ' + port + '、加密選「不加密（只限這台電腦的測試信箱）」' + (needLogin ? '、帳號密碼隨便填' : '、帳號密碼留白'));
  console.log('按 Ctrl+C 結束。');
}).on('error', (e) => { console.error('啟動失敗：' + e.message); process.exit(1); });
