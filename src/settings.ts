// 基準日（「今天」）與週報／逾期的設定，來自 config/report.json。全系統的「今天」只從這裡來（年資、逾期、旗標、週報）。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type ChannelMetric = 'pass_rate' | 'pass_pending_rate' | 'pass_count';
export interface ReportConfig {
  asOf: string;
  overdue: { days: number };
  report: { metric: ChannelMetric; minSample: number };
}

const DEFAULT_PATH = fileURLToPath(new URL('../config/report.json', import.meta.url));
let path = DEFAULT_PATH;
const load = (): ReportConfig => JSON.parse(readFileSync(path, 'utf8')) as ReportConfig;

/** 就地更新的同一個物件（改基準日後各模組立刻看到新值）。 */
export const REPORT_CONFIG: ReportConfig = load();
export function reloadReportConfig(): void { Object.assign(REPORT_CONFIG, load()); }
/** 測試可改成暫存檔（不動正式的 config/report.json）；null 改回正式檔。 */
export function setReportConfigPath(p: string | null): void { path = p ?? DEFAULT_PATH; reloadReportConfig(); }

/** 合法的 YYYY-MM-DD 日期。 */
export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** 改基準日：只改 asOf，其他設定保持原樣（保留檔案裡的說明文字）。 */
export function saveAsOf(asOf: string): void {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  raw.asOf = asOf;
  writeFileSync(path, JSON.stringify(raw, null, 2) + '\n');
  reloadReportConfig();
}
