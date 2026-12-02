// 覆核畫面用的設定（今天日期、逾期未回覆的天數），來自 config/report.json。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type ChannelMetric = 'pass_rate' | 'pass_pending_rate' | 'pass_count';
export interface ReportConfig {
  asOf: string;
  overdue: { days: number };
  report: { metric: ChannelMetric; minSample: number };
}

export const REPORT_CONFIG: ReportConfig = JSON.parse(
  readFileSync(fileURLToPath(new URL('../config/report.json', import.meta.url)), 'utf8'),
) as ReportConfig;
