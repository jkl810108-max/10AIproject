// 用法：
//   node src/cli.ts import <信件資料夾>      讀取 .eml → 解析 → 去重 → 寫入 data/recruit.db
//   node src/cli.ts score                     依 config/rules.json 評分 → output/評分結果.xlsx
//   node src/cli.ts export                    匯出 output/階段1_匯入結果.xlsx
//   node src/cli.ts report                    產生週報（主管版 HTML、信件草稿、專員附表）
//   node src/cli.ts rules-export              產生 output/規則填寫表.xlsx（Excel 下拉選單填寫）
//   node src/cli.ts rules-import <檔案.xlsx>  讀回填好的規則，檢查後寫入 config/rules.json
//   node src/cli.ts serve [port]             啟動本機覆核介面（預設 http://127.0.0.1:3000）
//   node src/cli.ts run <信件資料夾>         import → score → export → report
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DB_PATH, ROOT, XLSX_PATH, importDir } from './pipeline.ts';
import { openDb } from './db.ts';
import { exportExcel } from './export.ts';
import { computeReport, exportReportXlsx, mailLines, renderHtml, renderMailDraft } from './report.ts';
import { JOBS } from './lib/jobs.ts';
import { loadRules } from './rules.ts';
import { exportRulesTemplate, importRulesTemplate } from './rules-xlsx.ts';
import { loadViews, scoreAll } from './score.ts';
import { exportScores, writeEvaluations } from './score-io.ts';
import { startServer } from './server.ts';

const [cmd, arg] = process.argv.slice(2);
const RULES_PATH = join(ROOT, 'config', 'rules.json');
const cmds = ['import', 'score', 'export', 'report', 'rules-export', 'rules-import', 'serve', 'run'];

if (cmd === 'import' || cmd === 'run') {
  if (!arg) throw new Error('請指定信件資料夾');
  const r = importDir(arg);
  const kinds: Record<string, number> = {};
  for (const x of r.results) kinds[x.kind] = (kinds[x.kind] ?? 0) + 1;
  console.log(`讀取 ${r.results.length} 封信：`, kinds);
  console.log(`履歷投遞 ${r.entries.length} 筆 → 合併後候選人 ${r.candidates.length} 位（同職缺同一人已合併，每次投遞皆保留）`);
}
if (cmd === 'score' || cmd === 'run') {
  const db = openDb(DB_PATH);
  const rules = loadRules();
  const out = scoreAll(loadViews(db), rules, JOBS.map((j) => j.code));
  writeEvaluations(db, out, rules);
  await exportScores(db, out, rules, join(ROOT, 'output', '評分結果.xlsx'));
  db.close();
  const by: Record<string, Record<string, number>> = {};
  for (const e of out.applied) (by[e.jobCode] ??= {})[e.status] = (by[e.jobCode]?.[e.status] ?? 0) + 1;
  console.log(`規則版本 ${rules.version}；已評分職缺：`, by, `；推薦（其他職缺）${out.recommended.length} 筆`);
  if (out.unscoredJobs.length) console.log(`未評分（尚未設定必要條件）：${out.unscoredJobs.join('、')}`);
}
if (cmd === 'export' || cmd === 'run') {
  const db = openDb(DB_PATH);
  await exportExcel(db, XLSX_PATH);
  db.close();
  console.log(`已匯出：${XLSX_PATH}`);
}
if (cmd === 'report' || cmd === 'run') {
  const db = openDb(DB_PATH);
  const data = computeReport(db, undefined, loadRules());
  writeFileSync(join(ROOT, 'output', '週報_主管版.html'), renderHtml(data));
  writeFileSync(join(ROOT, 'output', '週報_信件草稿.txt'), renderMailDraft(data));
  await exportReportXlsx(data, db, join(ROOT, 'output', '週報_專員附表.xlsx'));
  db.close();
  console.log('已產生：output/週報_主管版.html、週報_信件草稿.txt、週報_專員附表.xlsx');
  console.log(mailLines(data).map((l, i) => `${i + 1}. ${l}`).join('\n'));
}
if (cmd === 'rules-export') {
  const p = join(ROOT, 'output', '規則填寫表.xlsx');
  await exportRulesTemplate(loadRules(), p);
  console.log(`已產生：${p}`);
}
if (cmd === 'rules-import') {
  if (!arg) throw new Error('請指定填好的 xlsx 檔');
  const { rules, errors } = await importRulesTemplate(arg, loadRules(), RULES_PATH);
  if (errors.length) { console.log(`規則有 ${errors.length} 處需要補：\n- ${errors.join('\n- ')}\n（尚未寫入，請修正後重新匯入）`); process.exitCode = 1; }
  else console.log(`已寫入 config/rules.json（版本 ${rules.version}）`);
}
if (cmd === 'serve') {
  const port = Number(arg ?? 3000);
  await startServer(DB_PATH, port);
  console.log(`覆核介面已啟動：http://127.0.0.1:${port}　（只限本機；按 Ctrl+C 結束）`);
}
if (!cmds.includes(cmd ?? '')) console.log(`用法：node src/cli.ts <${cmds.join('|')}> [參數]`);
