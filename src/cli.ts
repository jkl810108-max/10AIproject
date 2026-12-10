// 用法（也可直接用網頁按鈕：node src/cli.ts serve → http://127.0.0.1:3000）：
//   node src/cli.ts import <信件資料夾>      讀取 .eml → 解析 → 去重 → 寫入 data/recruit.db
//   node src/cli.ts serve [port] [--open]    啟動本機操作中心（預設 http://127.0.0.1:3000，被別的程式占用時自動改用往後 10 個內的空連接埠）；--open 啟動後自動開瀏覽器
import { spawn } from 'node:child_process';
import { defaultCtx, runImport } from './actions.ts';
import type { ActionResult } from './actions.ts';
import { createServer as createNetServer } from 'node:net';
import { startServer, APP_ID, PORT_FALLBACK } from './server.ts';

const argv = process.argv.slice(2);
const open = argv.includes('--open');
const [cmd, arg] = argv.filter((a) => a !== '--open');

function openBrowser(url: string): void {
  const [bin, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(bin, args, { detached: true, stdio: 'ignore' }).unref(); } catch { console.log(`請自行用瀏覽器開啟 ${url}`); }
}
/** 這個連接埠上跑的是不是本系統（/api/ping 回本系統的識別字）。沒回應或回別的內容＝不是。 */
async function isOurs(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    return r.ok && ((await r.json()) as { app?: string }).app === APP_ID;
  } catch { return false; }
}
async function findRunning(ports: number[]): Promise<number | null> {
  const hits = await Promise.all(ports.map(isOurs));
  const i = hits.indexOf(true);
  return i < 0 ? null : ports[i];
}
/** 能不能在 127.0.0.1 綁這個連接埠：先用空的伺服器試綁再放掉，真正啟動只做一次（startServer 會重算判定、開資料庫）。
 *  Windows 上被別的程式占用時常回 EACCES（Node 以獨占方式綁定），不一定是 EADDRINUSE。 */
function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createNetServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
async function firstFreePort(ports: number[]): Promise<number | null> {
  for (const p of ports) if (await canBind(p)) return p;
  return null;
}
const ctx = defaultCtx();
const cmds = ['import', 'serve'];

function show(r: ActionResult): void {
  console.log(r.message);
  if (r.errors?.length) console.log(`- ${r.errors.join('\n- ')}`);
  if (!r.ok) process.exitCode = 1;
}

if (cmd === 'import') { if (!arg) throw new Error('請指定信件資料夾'); show(runImport(ctx, arg)); }
else if (cmd === 'serve') {
  // 2026-12-10 依使用者要求：預設連接埠被「別的程式」占用時，自動改用下一個（最多往後 PORT_FALLBACK 個），不讓使用者自己處理。
  // 先找已在執行的本系統（任何一個連接埠上都算）→ 有就直接開它、不再多開一套；沒有才找第一個空的連接埠啟動。
  const base = Number(arg ?? 3000);
  const ports = Array.from({ length: PORT_FALLBACK + 1 }, (_, i) => base + i);
  const urlOf = (p: number) => `http://127.0.0.1:${p}`;
  const running = await findRunning(ports);
  if (running) {
    console.log(`系統已經在執行中（可能是另一個視窗或背景程式），直接開啟 ${urlOf(running)}`);
    if (open) openBrowser(urlOf(running));
    process.exitCode = 3; // 3＝系統已在執行：啟動檔看到後顯示說明、幾秒後自動關閉視窗
  } else {
    const port = await firstFreePort(ports);
    if (port === null) {
      console.log(`[錯誤] 連接埠 ${ports[0]}～${ports[ports.length - 1]} 都被其他程式占用或被 Windows 保留，系統無法啟動。`);
      console.log('請關閉其他程式後再試；仍不行請重新開機，或把維護人員找來看這個視窗。');
      process.exitCode = 1;
    } else {
      await startServer(ctx, port);
      if (port !== base) console.log(`連接埠 ${base} 被其他程式占用，這次改用 ${port}。`);
      console.log(`操作中心已啟動：${urlOf(port)}　（只限本機；關閉此視窗或按 Ctrl+C 結束）`);
      if (open) openBrowser(urlOf(port));
    }
  }
} else console.log(`用法：node src/cli.ts <${cmds.join('|')}> [參數]`);
