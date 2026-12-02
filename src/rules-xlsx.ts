// 規則填寫表（Excel）：招募專員用下拉選單設定每條條件的角色，匯入後寫回 config/rules.json。
import ExcelJS from 'exceljs';
import { writeFileSync } from 'node:fs';
import { JOBS } from './lib/jobs.ts';
import { RANK_KEYS, validateRules } from './rules.ts';
import type { Criterion, OnMissing, RankKey, Role, RulesFile } from './rules.ts';

const ROLE_ZH: Record<Role, string> = { must: '必要', nice: '加分', ignore: '忽略', unset: '未設定' };
const ROLE_FROM = Object.fromEntries(Object.entries(ROLE_ZH).map(([k, v]) => [v, k])) as Record<string, Role>;
const MISS_ZH: Record<string, string> = { fail: '算未達', unknown: '算待確認' };
const MISS_FROM: Record<string, OnMissing> = { 算未達: 'fail', 算待確認: 'unknown' };
const RANK_ZH: Record<RankKey, string> = { must_pass_count: '必要條件通過數', nice_count: '加分條件符合數', fulltime_months: '正職年資', received_at: '投遞時間' };
const RANK_FROM = Object.fromEntries(Object.entries(RANK_ZH).map(([k, v]) => [v, k])) as Record<string, RankKey>;
const TYPE_ZH: Record<string, string> = { education_level: '學歷等級', major: '科系關鍵字', fulltime_years: '正職年資', keyword: '履歷關鍵字', url_present: '附連結', license: '駕照', manual: '電話／面談確認' };
const list = (xs: string[]) => ({ type: 'list' as const, allowBlank: true, formulae: [`"${xs.join(',')}"`] });
const split = (s: unknown): string[] => String(s ?? '').split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
const cell = (v: ExcelJS.CellValue): string => (v === null || v === undefined ? '' : typeof v === 'object' && 'text' in v ? String(v.text) : String(v)).trim();

export async function exportRulesTemplate(rules: RulesFile, path: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const guide = wb.addWorksheet('填寫說明');
  guide.columns = [{ width: 110 }];
  [
    '一、到「條件」分頁，把每一列的【角色】選成：必要／加分／忽略／未設定。沒有任何「必要」的職缺，系統不會評分。',
    '二、角色是「必要」或「加分」時，【履歷沒寫時】一定要選：算未達（沒寫就當不符）或算待確認（沒寫就打電話問）。系統不替您決定。',
    '三、「正職年資」類的【最少年數】可改；【相關字樣】只計算與這些字有關的正職經歷（留空 = 任何正職都算）；【排除字樣】含這些字的經歷不計。',
    '四、「履歷關鍵字」類的【關鍵字】是系統在履歷裡找證據的字（用逗號分隔），可自行增刪。',
    '五、到「排序」分頁，由上而下設定「符合者」的比較順序；留空則只依投遞時間先後排列，並在結果中註明未設定排序規則。',
    '六、填好後存檔，執行：node src/cli.ts rules-import <此檔路徑>。匯入會檢查漏填並回報。',
    '七、性別、年齡等個人屬性、自傳內容不會用來評分。',
  ].forEach((t) => guide.addRow([t]));

  const ws = wb.addWorksheet('條件', { views: [{ state: 'frozen', ySplit: 1, xSplit: 3 }] });
  ws.columns = [['職缺', 20], ['編號', 14], ['條件', 40], ['類型', 14], ['職缺說明原文', 40], ['訪談備註', 34], ['角色', 10], ['履歷沒寫時', 12], ['最少年數', 9], ['學歷等級', 9], ['關鍵字（逗號分隔）', 36], ['相關字樣（正職年資用）', 28], ['排除字樣', 20], ['確認問題', 30]]
    .map(([header, width]) => ({ header: header as string, width: width as number }));
  for (const [job, def] of Object.entries(rules.jobs)) {
    const jn = JOBS.find((j) => j.code === job);
    for (const c of def.criteria) {
      const r = ws.addRow([`${job} ${jn?.title ?? ''}`, c.id, c.label, TYPE_ZH[c.type], c.source ?? '', c.note ?? '', ROLE_ZH[c.role], c.onMissing ? MISS_ZH[c.onMissing] : '', c.min ?? '', c.level ?? '', (c.any ?? []).join('，'), (c.related ?? []).join('，'), (c.exclude ?? []).join('，'), c.question ?? '']);
      r.getCell(7).dataValidation = list(Object.values(ROLE_ZH));
      r.getCell(8).dataValidation = list(Object.values(MISS_ZH));
      for (const col of [7, 8, 9, 10, 11, 12, 13]) r.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7E0' } };
    }
  }
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D8A' } };
  ws.eachRow((row, i) => { if (i > 1) row.alignment = { vertical: 'top', wrapText: true }; });

  const rk = wb.addWorksheet('排序');
  rk.columns = [{ header: '順序', width: 8 }, { header: '比較依據（符合者之間）', width: 28 }, { header: '方向', width: 14 }];
  for (let i = 0; i < RANK_KEYS.length; i++) {
    const o = rules.ranking.order[i];
    const r = rk.addRow([i + 1, o ? RANK_ZH[o.key] : '', o ? ((o.dir ?? (o.key === 'received_at' ? 'asc' : 'desc')) === 'asc' ? '小／早的優先' : '大／多的優先') : '']);
    r.getCell(2).dataValidation = list(Object.values(RANK_ZH));
    r.getCell(3).dataValidation = list(['大／多的優先', '小／早的優先']);
  }
  rk.getRow(1).font = { bold: true };
  await wb.xlsx.writeFile(path);
}

export async function importRulesTemplate(xlsxPath: string, current: RulesFile, jsonPath: string): Promise<{ rules: RulesFile; errors: string[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const next: RulesFile = JSON.parse(JSON.stringify(current)) as RulesFile;
  const ws = wb.getWorksheet('條件');
  if (!ws) throw new Error('找不到「條件」分頁');
  ws.eachRow((row, i) => {
    if (i === 1) return;
    const job = cell(row.getCell(1).value).split(' ')[0];
    const id = cell(row.getCell(2).value);
    const c = next.jobs[job]?.criteria.find((x: Criterion) => x.id === id);
    if (!c) return;
    c.role = ROLE_FROM[cell(row.getCell(7).value)] ?? 'unset';
    c.onMissing = MISS_FROM[cell(row.getCell(8).value)] ?? null;
    const min = cell(row.getCell(9).value);
    if (min && c.type === 'fulltime_years') c.min = Number(min);
    const level = cell(row.getCell(10).value);
    if (level && c.type === 'education_level') c.level = level;
    if (['major', 'keyword', 'license'].includes(c.type)) c.any = split(row.getCell(11).value);
    if (c.type === 'fulltime_years') { const rel = split(row.getCell(12).value); c.related = rel.length ? rel : null; c.exclude = split(row.getCell(13).value); }
  });
  const rk = wb.getWorksheet('排序');
  if (rk) {
    const order: RulesFile['ranking']['order'] = [];
    rk.eachRow((row, i) => {
      if (i === 1) return;
      const key = RANK_FROM[cell(row.getCell(2).value)];
      if (!key) return;
      const d = cell(row.getCell(3).value);
      order.push({ key, dir: d.startsWith('小') ? 'asc' : 'desc' });
    });
    next.ranking.order = order;
  }
  next.version = current.version + 1;
  const errors = validateRules(next);
  if (!errors.length) writeFileSync(jsonPath, `${JSON.stringify(next, null, 2)}\n`);
  return { rules: next, errors };
}
