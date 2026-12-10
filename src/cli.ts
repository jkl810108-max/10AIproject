// 用法（也可直接用網頁按鈕：node src/cli.ts serve → http://127.0.0.1:3000）：
//   node src/cli.ts import <信件資料夾>      讀取 .eml → 解析 → 去重 → 寫入 data/recruit.db
//   node src/cli.ts serve [port] [--open]    啟動本機操作中心（預設 http://127.0.0.1:3000）；--open 啟動後自動開瀏覽器
import { spawn } from 'node:child_process';
import { defaultCtx, runImport } from './actions.ts';
import type { ActionResult } from './actions.ts';
import { startServer } from './server.ts';

const argv = process.argv.slice(2);
const open = argv.includes('--open');
const [cmd, arg] = argv.filter((a) => a !== '--open');

function openBrowser(url: string): void {
  const [bin, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(bin, args, { detached: true, stdio: 'ignore' }).unref(); } catch { console.log(`請自行用瀏覽器開啟 ${url}`); }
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
  const port = Number(arg ?? 3000);
  const url = `http://127.0.0.1:${port}`;
  try {
    await startServer(ctx, port);
    console.log(`操作中心已啟動：${url}　（只限本機；關閉此視窗或按 Ctrl+C 結束）`);
    if (open) openBrowser(url);
  } catch (e) {
    // Windows 上另一個程式已占用連接埠時，常回報 EACCES（Node 以獨占方式綁定），不一定是 EADDRINUSE（2026-12-10 修正：原本直接崩潰）
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EADDRINUSE' && code !== 'EACCES') throw e;
    let ours = false;
    try { ours = (await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(3000) })).ok; } catch { /* 沒有回應＝不是本系統 */ }
    if (ours) {
      console.log(`系統已經在執行中（可能是另一個視窗或背景程式），直接開啟 ${url}`);
      console.log('這個視窗可以關閉，不影響已在執行的系統。');
      if (open) openBrowser(url);
      process.exitCode = 1; // 讓啟動檔停在這裡顯示訊息，不印「系統已結束」
    } else {
      console.log(`[錯誤] 無法使用連接埠 ${port}：被其他程式占用，或被 Windows 保留。`);
      console.log('請先關閉其他「履歷篩選系統」視窗後再試；仍不行請重新開機，或把維護人員找來看這個視窗。');
      process.exitCode = 1;
    }
  }
} else console.log(`用法：node src/cli.ts <${cmds.join('|')}> [參數]`);
