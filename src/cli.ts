// 用法（也可直接用網頁按鈕：node src/cli.ts serve → http://127.0.0.1:3000）：
//   node src/cli.ts import <信件資料夾>      讀取 .eml → 解析 → 去重 → 寫入 data/recruit.db
//   node src/cli.ts serve [port]             啟動本機操作中心（預設 http://127.0.0.1:3000）
import { defaultCtx, runImport } from './actions.ts';
import type { ActionResult } from './actions.ts';
import { startServer } from './server.ts';

const [cmd, arg] = process.argv.slice(2);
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
  await startServer(ctx, port);
  console.log(`操作中心已啟動：http://127.0.0.1:${port}　（只限本機；按 Ctrl+C 結束）`);
} else console.log(`用法：node src/cli.ts <${cmds.join('|')}> [參數]`);
