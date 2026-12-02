// 招募週報 v1：只做目前可以確定計算的指標；依賴必要條件的指標標示「待規則確認」，不編造數字。
// 主管版只含彙總數字（無姓名／電話／Email）；含姓名的逾期清單只放在專員附表。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { jobHasRules } from './rules.ts';
import type { RulesFile } from './rules.ts';

export interface ReportConfig {
  weekStart: string;
  weekEnd: string;
  asOf: string;
  overdue: { days: number; defaultUnreplied: boolean };
}

export const REPORT_CONFIG: ReportConfig = JSON.parse(
  readFileSync(fileURLToPath(new URL('../config/report.json', import.meta.url)), 'utf8'),
) as ReportConfig;

type Row = Record<string, unknown>;

export interface OverdueRow {
  name: string; jobCode: string; channels: string[]; firstReceivedAt: string; daysElapsed: number; phone: string; email: string;
}

export interface ReportData {
  config: ReportConfig;
  mails: { total: number; resume: number; nonResume: number; inquiry: number; reminder: number };
  submissions: number;
  candidates: number;
  mergedPeople: number; // 同職缺被合併的人數
  mergedExtraSubmissions: number; // 因合併而多出的投遞封數
  crossJobPeople: number;
  forwarded: number;
  outOfWindow: number;
  // fit / qualityTotal：符合封數與收信封數（只含已設規則的職缺）；尚無規則時為 null
  channels: Array<{ channel: string; mails: number; people: number; share: number; fit: number | null; qualityTotal: number | null }>;
  jobs: Array<{ code: string; title: string; mails: number; people: number; overdue: number; scored: boolean; fit: number; pending: number; miss: number; recommendedIn: number }>;
  scoredJobs: number;
  overdue: OverdueRow[];
  scarcest: { jobs: string[]; people: number } | null;
  pendingNotices: string[];
  reminderFacts: string[];
}

const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

export function computeReport(db: DatabaseSync, cfg: ReportConfig = REPORT_CONFIG, rules?: RulesFile): ReportData {
  const all = (sql: string, ...p: Array<string | number>): Row[] => db.prepare(sql).all(...p) as Row[];
  const kinds = Object.fromEntries(all('SELECT kind, COUNT(*) n FROM emails GROUP BY kind').map((r) => [r.kind as string, r.n as number]));
  const total = Object.values(kinds).reduce((a, b) => a + b, 0);
  const submissions = (all('SELECT COUNT(*) n FROM submissions')[0].n as number);
  const cands = all('SELECT c.*, m.replied_at FROM candidates c LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key');

  const inWeek = (iso: string): boolean => iso.slice(0, 10) >= cfg.weekStart && iso.slice(0, 10) <= cfg.weekEnd;
  const outOfWindow = all('SELECT received_at FROM submissions').filter((r) => !inWeek(r.received_at as string)).length;

  const channels = all('SELECT channel, COUNT(*) mails, COUNT(DISTINCT candidate_key) people FROM submissions GROUP BY channel ORDER BY mails DESC').map((r) => ({
    channel: r.channel as string, mails: r.mails as number, people: r.people as number, share: (r.mails as number) / submissions,
    fit: null as number | null, qualityTotal: null as number | null,
  }));

  const overdue: OverdueRow[] = cands
    .map((c) => ({ c, days: dayDiff(cfg.asOf, (c.first_received_at as string).slice(0, 10)) }))
    .filter(({ c, days }) => days > cfg.overdue.days && !c.replied_at) // 未登記回覆時間 = 未回覆
    .map(({ c, days }) => ({
      name: c.name as string, jobCode: c.job_code as string, channels: JSON.parse(c.channels as string) as string[],
      firstReceivedAt: c.first_received_at as string, daysElapsed: days, phone: c.phone as string, email: c.email as string,
    }))
    .sort((a, b) => a.firstReceivedAt.localeCompare(b.firstReceivedAt));

  const jobs = JOBS.map((j) => {
    const mails = all('SELECT COUNT(*) n FROM submissions WHERE job_code = ?', j.code)[0].n as number;
    const people = cands.filter((c) => c.job_code === j.code).length;
    const scored = !!rules && jobHasRules(rules, j.code);
    const count = (sql: string): number => all(sql, j.code)[0].n as number;
    const st = (s: string): number => (scored ? count(`SELECT COUNT(*) n FROM evaluations WHERE job_code = ? AND kind = 'applied' AND status = '${s}'`) : 0);
    return {
      code: j.code, title: j.title, mails, people, overdue: overdue.filter((o) => o.jobCode === j.code).length, scored,
      fit: st('符合'), pending: st('待確認'), miss: st('未達'),
      recommendedIn: scored ? count("SELECT COUNT(*) n FROM evaluations WHERE job_code = ? AND kind = 'recommended'") : 0,
    };
  });
  // 管道品質 = 符合封數 ÷ 收信封數；每封投遞都計（不去重），只含已設規則的職缺
  if (jobs.some((j) => j.scored))
    for (const ch of channels) {
      const rows = all("SELECT e.status FROM submissions s JOIN evaluations e ON e.candidate_key = s.candidate_key AND e.kind = 'applied' WHERE s.channel = ?", ch.channel);
      ch.qualityTotal = rows.length;
      ch.fit = rows.filter((x) => x.status === '符合').length;
    }
  const min = Math.min(...jobs.map((j) => j.people));
  const reminders = all("SELECT summary FROM notices WHERE type = 'job_expiry_reminder'").map((r) => r.summary as string);
  const inquiries = all("SELECT summary FROM notices WHERE type = 'candidate_inquiry'").map((r) => r.summary as string);

  return {
    config: cfg,
    mails: { total, resume: kinds.resume ?? 0, nonResume: total - (kinds.resume ?? 0), inquiry: kinds.candidate_inquiry ?? 0, reminder: kinds.job_expiry_reminder ?? 0 },
    submissions,
    candidates: cands.length,
    mergedPeople: cands.filter((c) => (c.submission_count as number) > 1).length,
    mergedExtraSubmissions: cands.reduce((a, c) => a + ((c.submission_count as number) - 1), 0),
    crossJobPeople: cands.filter((c) => (c.other_jobs as string) !== '[]').length,
    forwarded: all("SELECT COUNT(*) n FROM submissions WHERE forwarded_by LIKE '同事轉寄%'")[0].n as number,
    outOfWindow,
    channels,
    jobs,
    scoredJobs: jobs.filter((j) => j.scored).length,
    overdue,
    scarcest: jobs.length ? { jobs: jobs.filter((j) => j.people === min).map((j) => `${j.code} ${j.title}`), people: min } : null,
    pendingNotices: [...reminders, ...inquiries],
    reminderFacts: reminders,
  };
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const md = (iso: string): string => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;

/** 管道行：有評分結果就列出符合率最高的管道（符合封數／收信封數），否則明說待規則。 */
function channelLine(r: ReportData, top: ReportData['channels'][number]): string {
  const q = r.channels.filter((c) => c.qualityTotal);
  if (!q.length) return `管道：${top.channel}最多，${top.mails} 封（占 ${pct(top.share)}）；各管道「符合率」需待必要條件確認後才能計算，目前不下品質結論。`;
  const rate = (c: ReportData['channels'][number]): number => (c.fit as number) / (c.qualityTotal as number);
  const best = [...q].sort((a, b) => rate(b) - rate(a))[0];
  const cover = r.scoredJobs < r.jobs.length ? `（僅含已設規則的 ${r.scoredJobs}/${r.jobs.length} 個職缺）` : '';
  return `管道：${top.channel}收信最多（${top.mails} 封，占 ${pct(top.share)}）；符合率最高為${best.channel}，${best.fit}/${best.qualityTotal} 封符合（${pct(rate(best))}）${cover}。`;
}

/** 給主管的信：3–5 行，每行有數據；待規則的部分明確標示，不寫沒有依據的結論。 */
export function mailLines(r: ReportData): string[] {
  const top = r.channels[0];
  const overdueDates = r.overdue.length ? `${md(r.overdue[0].firstReceivedAt)}–${md(r.overdue[r.overdue.length - 1].firstReceivedAt)}` : '';
  return [
    `上週（${md(r.config.weekStart)}–${md(r.config.weekEnd)}）招募信箱共收 ${r.mails.total} 封，其中履歷 ${r.submissions} 封（去重後 ${r.candidates} 位候選人，${r.mergedPeople} 位同職缺重複投遞已合併），另 ${r.mails.nonResume} 封為非履歷（職缺到期提醒、應徵者詢問）。`,
    channelLine(r, top),
    r.scarcest
      ? `職缺：${r.scarcest.jobs.join('、')}上週僅 ${r.scarcest.people} 位候選人，候選池最薄（暫以人數判斷，待提供各職缺名額後改為缺額判斷）。`
      : '職缺：無資料。',
    `時效：收到超過 ${r.config.overdue.days} 天尚未回覆的有 ${r.overdue.length} 位${overdueDates ? `（${overdueDates} 收到）` : ''}，需優先處理。`,
    `下週建議：先清掉 ${r.overdue.length} 位逾期未回覆；${r.scarcest ? `${r.scarcest.jobs.join('、')}候選池最薄（各 ${r.scarcest.people} 位），建議評估加開刊登` : ''}${r.reminderFacts.length ? '；另有職缺即將到期下架（見附表）' : ''}。`,
  ];
}

export function renderHtml(r: ReportData): string {
  const lines = mailLines(r);
  const th = (...h: string[]) => `<tr>${h.map((x) => `<th>${esc(x)}</th>`).join('')}</tr>`;
  const td = (...c: Array<string | number>) => `<tr>${c.map((x) => `<td>${esc(String(x))}</td>`).join('')}</tr>`;
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>招募週報 ${r.config.weekStart}～${r.config.weekEnd}</title>
<style>body{font-family:"Microsoft JhengHei",sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#222}h1{font-size:22px}h2{font-size:17px;margin-top:28px;border-bottom:2px solid #2f5d8a;padding-bottom:4px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #ccc;padding:6px 10px;text-align:left;font-size:14px}th{background:#2f5d8a;color:#fff}
.note{background:#fff7e0;border:1px solid #f0d58c;padding:8px 12px;border-radius:6px;font-size:13px}.pend{color:#a15c00}</style></head><body>
<h1>招募週報（主管版）</h1><p>統計期間：${r.config.weekStart} ～ ${r.config.weekEnd}　製表日：${r.config.asOf}　<span class="pend">v1 暫定版</span></p>
<div class="note">本版只含彙總數字，不含任何應徵者姓名或聯絡資料，也不含性別、年齡等個人屬性。標示「待規則確認」的欄位需招募專員與用人主管確認必要條件後才能計算。</div>
<h2>重點摘要</h2><ol>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ol>
<h2>一、收信量與人數</h2><table>${th('項目', '數量', '說明')}
${td('收到信件', r.mails.total, '上週招募信箱全部信件')}${td('履歷投遞（封）', r.submissions, '每次投遞都計，管道效果以此為準')}
${td('候選人（人）', r.candidates, `同職缺同一人合併；同一人投不同職缺分開看。${r.mergedPeople} 位被合併，少計 ${r.mergedExtraSubmissions} 封重複`)}
${td('非履歷信件', r.mails.nonResume, '不計入候選人，列於專員附表')}${td('同事轉寄還原', r.forwarded, '投遞時間已還原為原投遞時間')}</table>
<h2>二、各管道（收信封數照實計算）</h2><table>${th('管道', '收信封數', '占比', '涵蓋人數', '符合率（品質）')}
${r.channels.map((c) => td(c.channel, c.mails, pct(c.share), c.people, c.qualityTotal ? `${c.fit}/${c.qualityTotal}（${pct((c.fit as number) / c.qualityTotal)}）` : '待規則確認')).join('')}</table>
<h2>三、各職缺</h2><table>${th('職缺', '收信封數', '候選人數', '符合', '待確認', '未達', '推薦自其他職缺（另列）', '逾 3 天未回覆')}
${r.jobs.map((j) => td(`${j.code} ${j.title}`, j.mails, j.people, j.scored ? j.fit : '待規則確認', j.scored ? j.pending : '待規則確認', j.scored ? j.miss : '待規則確認', j.scored ? j.recommendedIn : '待規則確認', j.overdue)).join('')}</table>
<p class="note">推薦自其他職缺的人數會另列，不計入原職缺的符合人數。</p>
<h2>四、時效</h2><p>收到超過 ${r.config.overdue.days} 天尚未回覆：<b>${r.overdue.length}</b> 位（<span class="pend">暫定：日曆天；未登記回覆者一律視為未回覆</span>）。</p>
<h2>五、待決事項</h2><ul>${r.reminderFacts.map((x) => `<li>${esc(x)}</li>`).join('') || '<li>無</li>'}</ul>
</body></html>`;
}

export function renderMailDraft(r: ReportData): string {
  return `【草稿｜請招募專員確認後自行寄出，系統不會自動寄送】
收件人：（用人主管）
主旨：招募週報 ${r.config.weekStart.slice(5).replace('-', '/')}–${r.config.weekEnd.slice(5).replace('-', '/')}

${mailLines(r).map((l, i) => `${i + 1}. ${l}`).join('\n')}

詳細數據見附件「招募週報（主管版）」。
`;
}

/** 專員附表：含姓名的逾期清單、非履歷信件、資料差異。僅給招募專員，不給主管。 */
export async function exportReportXlsx(r: ReportData, db: DatabaseSync, path: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const add = (name: string, cols: Array<[string, number]>, rows: unknown[][]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = cols.map(([header, width]) => ({ header, width }));
    rows.forEach((x) => ws.addRow(x));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D8A' } };
    ws.eachRow((row, i) => { if (i > 1) row.alignment = { vertical: 'top', wrapText: true }; });
  };
  const jobName = (c: string) => { const j = JOBS.find((x) => x.code === c); return j ? `${j.code} ${j.title}` : c; };
  add('逾期未回覆（專員用）', [['職缺', 22], ['姓名', 10], ['電話', 14], ['Email', 28], ['管道', 18], ['最早投遞', 16], ['已過天數', 8]],
    r.overdue.map((o) => [jobName(o.jobCode), o.name, o.phone, o.email, o.channels.join('、'), o.firstReceivedAt.slice(0, 16).replace('T', ' '), o.daysElapsed]));
  const notices = db.prepare('SELECT type, summary, file FROM notices ORDER BY id').all() as Row[];
  add('非履歷信件', [['類型', 14], ['說明', 90], ['信件檔名', 50]], notices.map((n) => [n.type === 'job_expiry_reminder' ? '職缺到期提醒' : '應徵者詢問', n.summary, n.file]));
  add('統計定義（暫定）', [['項目', 22], ['目前定義', 90]], [
    ['逾期未回覆', `今天（${r.config.asOf}）減最早投遞日，大於 ${r.config.overdue.days} 個日曆天；未登記回覆者視為未回覆（暫定，待 Q24、Q25）`],
    ['最缺人職缺', '本週去重人數最少的職缺（暫定，待 Q26 提供名額）'],
    ['管道品質', '符合封數 ÷ 收信封數；需要必要條件，待 A1–A3 確認後才能計算'],
    ['人數', '同職缺同一人合併；管道收信量不去重'],
  ]);
  await wb.xlsx.writeFile(path);
}
