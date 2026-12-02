// 匯出 Excel。敏感欄位（性別、年齡、生日、婚姻、身高體重、國籍等）與自傳不會出現在任何匯出中。
import ExcelJS from 'exceljs';
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { monthsText } from './dedupe.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
const fmt = (iso: unknown): string => (typeof iso === 'string' ? iso.slice(0, 16).replace('T', ' ') : '');
const jobName = (code: unknown): string => {
  const j = JOBS.find((x) => x.code === code);
  return j ? `${j.code} ${j.title}` : String(code ?? '');
};

/** 正職年資顯示：月數不明的段落不推算，明確標示。 */
function ftText(c: Row): string {
  const m = c.fulltime_months as number;
  const u = c.fulltime_unknown_count as number;
  const base = m ? monthsText(m) : u ? '不明' : '0（履歷無正職經歷資料）';
  return u ? `${base}（另有 ${u} 段正職僅標示年份，月數未計入）` : base;
}

function sheet(wb: ExcelJS.Workbook, name: string, cols: Array<[string, number]>, rows: unknown[][]): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, width]) => ({ header, width }));
  rows.forEach((r) => ws.addRow(r));
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D8A' } };
  head.alignment = { vertical: 'middle', wrapText: true };
  ws.eachRow((row, i) => { if (i > 1) row.alignment = { vertical: 'top', wrapText: true }; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
}

export async function exportExcel(db: DatabaseSync, outPath: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = '履歷篩選系統（本機）';

  const cands = db.prepare(`SELECT c.*, m.decision, m.reason, m.note FROM candidates c LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key ORDER BY c.job_code, c.first_received_at`).all() as Row[];
  const subOf = db.prepare('SELECT * FROM submissions WHERE id = (SELECT primary_submission_id FROM candidates WHERE candidate_key = ?)');
  sheet(wb, '候選人總表', [
    ['職缺', 18], ['姓名', 10], ['電話', 14], ['Email', 26], ['居住地', 10], ['投遞次數', 8], ['投遞管道', 16], ['首次投遞', 16], ['最近投遞', 16],
    ['學歷（履歷原文）', 30], ['希望待遇', 12], ['可上班日', 10], ['正職年資（依起訖日加總）', 14], ['其他經歷備註（非正職，不計年資）', 44],
    ['履歷自填總年資（對照）', 14], ['警示（需人工留意）', 44], ['疑似夾帶指令（已忽略）', 40], ['同一人亦投其他職缺', 12], ['同名提示', 30],
    ['人工決定', 10], ['人工理由', 24], ['人工備註', 24],
  ], cands.map((c) => {
    const s = subOf.get(c.candidate_key as string) as Row;
    return [
      jobName(c.job_code), c.name, c.phone, c.email, c.residence, c.submission_count, arr(c.channels).join('、'), fmt(c.first_received_at), fmt(c.last_received_at),
      arr(s.education).join('\n'), s.desired_salary, s.available_date,
      ftText(c), arr(c.other_experience_notes).join('\n'),
      s.claimed_years, arr(c.warnings).join('\n'), arr(c.security_flags).join('\n'), arr(c.other_jobs).map(jobName).join('、'), arr(c.same_name_hints).join('\n'),
      c.decision ?? '', c.reason ?? '', c.note ?? '',
    ];
  }));

  const subs = db.prepare(`SELECT s.*, e.subject FROM submissions s JOIN emails e ON e.file = s.file ORDER BY s.received_at`).all() as Row[];
  sheet(wb, '投遞紀錄', [
    ['原投遞時間', 16], ['時間依據', 30], ['管道', 12], ['職缺', 18], ['姓名', 10], ['電話', 14], ['Email', 26], ['轉寄／內推人', 30], ['信件檔名', 40], ['警示', 40],
  ], subs.map((s) => [
    fmt(s.received_at), s.received_at_source, s.channel, jobName(s.job_code), s.name, s.phone, s.email, s.forwarded_by ?? '', s.file,
    arr(s.warnings).join('\n'),
  ]));

  const exps = db.prepare(`SELECT x.*, s.name, s.job_code, s.channel FROM experiences x JOIN submissions s ON s.id = x.submission_id ORDER BY s.job_code, s.name, x.start DESC`).all() as Row[];
  sheet(wb, '經歷明細', [
    ['職缺', 18], ['姓名', 10], ['管道', 12], ['公司', 24], ['職稱', 22], ['起', 9], ['迄', 9], ['工作性質（履歷標示）', 12], ['判定', 12], ['判定依據', 10], ['月數', 7], ['履歷自標月數', 9], ['備註', 40], ['原文出處', 44],
  ], exps.map((x) => [
    jobName(x.job_code), x.name, x.channel, x.company, x.title, x.start, x.ongoing ? '仍在職' : x.end, x.declared_type ?? '（未標示）', x.employment_type,
    ({ declared: '履歷標示', keyword: '職稱關鍵字', assumed: '視為正職' } as Record<string, string>)[x.type_basis as string], x.months, x.months_stated, arr(x.notes).join('\n'), x.evidence,
  ]));

  const notes = db.prepare('SELECT * FROM notices ORDER BY id').all() as Row[];
  sheet(wb, '非履歷信件（需通知專員）', [['類型', 16], ['說明', 90], ['寄件者', 20], ['信件檔名', 50]],
    notes.map((n) => [({ job_expiry_reminder: '職缺到期提醒', candidate_inquiry: '應徵者詢問', unknown: '無法判斷' } as Record<string, string>)[n.type as string], n.summary, `${n.sender_name} <${n.sender_email}>`, n.file]));

  await wb.xlsx.writeFile(outPath);
}
