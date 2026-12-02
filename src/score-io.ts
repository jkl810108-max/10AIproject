// 評分結果寫入資料庫與匯出 Excel。人工決定／理由只讀取、不寫入（寫入由人工覆核流程負責）。
import ExcelJS from 'exceljs';
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import type { CriterionResult, ScoreOutput } from './score.ts';
import type { RulesFile } from './rules.ts';

const mark = (o: CriterionResult['outcome']): string => (o === 'pass' ? '✔' : o === 'fail' ? '✘' : '？');
const lines = (xs: CriterionResult[]): string => xs.map((x) => `${mark(x.outcome)} ${x.label} — ${x.evidence}`).join('\n');
const jobName = (c: string): string => { const j = JOBS.find((x) => x.code === c); return j ? `${j.code} ${j.title}` : c; };

export function writeEvaluations(db: DatabaseSync, out: ScoreOutput, rules: RulesFile): void {
  db.exec('DELETE FROM evaluations');
  const ins = db.prepare('INSERT INTO evaluations VALUES (?,?,?,?,?,?,?,?)');
  db.exec('BEGIN');
  try {
    for (const e of out.applied) ins.run(e.candidateKey, e.jobCode, 'applied', e.status, e.rank, e.rankReason, JSON.stringify({ must: e.must, nice: e.nice }), rules.version);
    for (const r of out.recommended) ins.run(r.candidateKey, r.jobCode, 'recommended', r.ev.status, null, '', JSON.stringify({ must: r.ev.must, nice: r.ev.nice }), rules.version);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
}

export async function exportScores(db: DatabaseSync, out: ScoreOutput, rules: RulesFile, path: string): Promise<void> {
  const cand = new Map((db.prepare('SELECT c.candidate_key k, c.name, c.phone, c.email, c.channels, c.first_received_at, c.warnings, m.decision, m.reason, m.note FROM candidates c LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key').all() as Array<Record<string, string>>).map((r) => [r.k, r]));
  const wb = new ExcelJS.Workbook();
  const style = (ws: ExcelJS.Worksheet) => {
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D8A' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.eachRow((row, i) => { if (i > 1) row.alignment = { vertical: 'top', wrapText: true }; });
  };
  const recBy = new Map<string, string[]>();
  for (const r of out.recommended) recBy.set(r.candidateKey, [...(recBy.get(r.candidateKey) ?? []), `${jobName(r.jobCode)}（必要條件全過）\n${lines(r.ev.must)}`]);

  const ws = wb.addWorksheet('評分結果');
  ws.columns = [['職缺', 20], ['名次', 6], ['姓名', 10], ['狀態', 12], ['排序理由', 46], ['必要條件（✔符合 ✘不符 ？待確認，附履歷引用）', 70], ['加分條件', 50], ['推薦其他職缺（另列，不計入原職缺）', 50], ['旗標（通勤／到職日／薪資）', 18], ['警示', 30], ['人工決定', 10], ['人工理由', 24]].map(([header, width]) => ({ header: header as string, width: width as number }));
  for (const e of out.applied) {
    const c = cand.get(e.candidateKey) ?? {};
    ws.addRow([jobName(e.jobCode), e.rank ?? '', c.name, e.status, e.rankReason, lines(e.must), lines(e.nice), (recBy.get(e.candidateKey) ?? []).join('\n\n'), '（待旗標規則確認）', JSON.parse(c.warnings ?? '[]').join('\n'), c.decision ?? '', c.reason ?? '']);
  }
  style(ws);

  const rs = wb.addWorksheet('目前使用的規則');
  rs.columns = [['職缺', 20], ['條件', 40], ['角色', 8], ['型別', 14], ['職缺說明原文', 50], ['備註', 40]].map(([header, width]) => ({ header: header as string, width: width as number }));
  for (const [job, def] of Object.entries(rules.jobs)) for (const c of def.criteria) rs.addRow([jobName(job), c.label, { must: '必要', nice: '加分', ignore: '忽略', unset: '未設定' }[c.role], c.type, c.source ?? '', c.note ?? '']);
  style(rs);

  const un = wb.addWorksheet('未評分的職缺');
  un.columns = [{ header: '職缺', width: 24 }, { header: '原因', width: 60 }];
  for (const j of out.unscoredJobs) un.addRow([jobName(j), '尚未設定任何「必要」條件，系統不會替您假設規則，因此未評分']);
  style(un);
  await wb.xlsx.writeFile(path);
}
