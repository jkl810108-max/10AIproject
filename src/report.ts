// 每週招募週報（逐字稿 10:26–12:14）。
// 已明訂：人數去重（同一人算一個）；管道收信量照實算（不去重，轉寄信歸原平台）；推薦到其他職缺的另列、不算進原職缺的符合人數；
// 符合＝必要條件都過、條件待確認＝要再打電話問、未達＝必要條件有一條不符；到期提醒與詢問信不算；列出收到超過三天尚未處理的筆數；
// 給主管的信 3–5 行（上週總收件、品質最好的管道、最缺人的職缺、下週怎麼調，且要有數據）。系統不會自動寄信。
// 主管版只含彙總數字（無姓名、聯絡方式）；含姓名的可約名單與逾期名單只在專員畫面。
import type { DatabaseSync } from 'node:sqlite';
import { JOBS, jobName } from './lib/jobs.ts';
import { REPORT_CONFIG } from './settings.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { pendingSuggestionCount, personGroupsOf } from './dupes.ts';
import type { ChannelMetric } from './settings.ts';
import { loadRules } from './rules.ts';
import { MANAGER_MAIL_VARS, POLICY, channelName, fillTemplate, handled, overdueOf, reportWeek } from './policy.ts';
import { countyOf } from './flags.ts';

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);

export const METRIC_LABEL: Record<ChannelMetric, string> = {
  pass_rate: '符合率（符合封數 ÷ 履歷封數）', pass_pending_rate: '符合＋條件待確認率', pass_count: '符合封數',
};

export interface ReportOptions {
  metric?: ChannelMetric; minSample?: number; overdueDays?: number; asOf?: string; /** 製表時間（預設現在）。 */ now?: Date;
  /** 自訂統計期間（YYYY-MM-DD，含首尾）；不給＝統計截止日前 7 天。儀表板「全部」用整段期間。 */ from?: string; to?: string;
  /** 儀表板篩選（2026-12-10）：只算符合條件的投遞；不給＝全部（週報不用）。 */ filter?: ReportFilter;
}
/** 篩選：職缺代碼、居住縣市（countyOf，認不出＝NO_COUNTY）、管道（channelName 之後的名稱）、進度（人資覆核決定；todo＝待覆核）。 */
export interface ReportFilter { job?: string; county?: string; channel?: string; progress?: 'todo' | '面試' | '備取' | '不適合' }
export const NO_COUNTY = '未填／無法辨識';
export const countyOfResidence = (r: unknown): string => countyOf(String(r ?? '')) ?? NO_COUNTY;

export interface ChannelStat {
  name: string; mails: number; resumes: number; pass: number; pending: number; fail: number; unscored: number;
  passRate: number | null; passPendingRate: number | null; small: boolean; jobs: Array<[string, number]>;
}
export interface JobStat {
  code: string; title: string; people: number; pass: number; pending: number; fail: number; recommendedIn: number;
  interview: number; backup: number; unsuitable: number; overdue: number;
  /** 已勾「已回覆」的人（人＋職缺）。 */ replied: number;
  passNames: string[];
  /** 未達者姓名：只在規則設定「未達列姓名」打開時才有；只給專員畫面，主管版一律不列。 */
  failNames: string[];
  recommendedList: Array<{ name: string; from: string }>; passByChannel: Record<string, number>;
  byChannel: Array<[string, number]>; pendingReasons: Array<[string, number]>;
  /** 條件待確認主因裡「依人資規定一律電話確認」的條件（例如 J04 出差）；有這種條件時符合人數偏低不代表缺人。 */
  policyPending: string[];
  /** 規則設定的招募名額（沒設定＝null）；gap＝名額－已面試。 */
  quota: number | null; gap: number | null;
}
/**
 * 管道品質依「職缺類型」（全職／兼職）分組比較：不同類型的職缺判定條件差很多（兼職只有排班一條），直接混在一起排名會誤導。
 * 一組內至少要有 2 個樣本足夠的管道才比較；不足就寫「資料不足」，不硬選。
 */
export interface ChannelGroup { type: string; jobs: string[]; channels: ChannelStat[]; best: ChannelStat | null; note: string }
/** week：本週收件；backlog：上週以前收件、截至統計截止日仍未處理的積件。 */
export interface OverdueItem { name: string; jobCode: string; status: string; received: string; days: number; week: 'week' | 'backlog'; /** 該職缺的覆核期限與單位 */ limit: number; unit: 'calendar' | 'workday' }
export interface NoticeItem { type: string; summary: string; sender: string; date: string }

export interface Report {
  /** 統計截止日（統計期間＝此日前 7 天；逾期天數也以此日計算）。 */
  asOf: string; weekStart: string; weekEnd: string;
  /** 製表日：實際產生週報的日期（台北時間）。 */
  generatedAt: string;
  metric: ChannelMetric; metricLabel: string; minSample: number; overdueDays: number;
  overview: { mails: number; resumes: number; nonResume: number; people: number; candidates: number; mergedExtra: number; forwarded: number; dupPending: number; overdueWeek: number; overdueBacklog: number };
  channels: ChannelStat[]; channelGroups: ChannelGroup[]; jobs: JobStat[]; scarcest: JobStat | null;
  overdue: OverdueItem[]; notices: NoticeItem[]; provisional: string[];
  email: string[];
  /** 職缺代碼說明（J01、J02…各是哪個職缺）；來自 config/jobs.json，新增職缺會自動出現。 */
  jobLegend: Array<{ code: string; title: string; type: string; closed: boolean }>;
  /** 依規則設定產生的顯示文字：統計期間說明、管道分組說明、可約的意思、逾期天數單位。 */
  labels: { week: string; group: string; available: string; dayUnit: string };
  /** 有個別覆核期限的職缺（評分設定）；其餘職缺用 overdueDays。 */
  overdueJobs: Array<{ code: string; title: string; days: number; unit: 'calendar' | 'workday' }>;
}

const day = (iso: string): string => iso.slice(0, 10);
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const diff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
const pct = (x: number | null): string => (x === null ? '—' : `${Math.round(x * 100)}%`);
const md = (d: string): string => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;

export function buildReport(db: DatabaseSync, o: ReportOptions = {}): Report {
  const asOf = o.asOf ?? REPORT_CONFIG.asOf;
  const generatedAt = dateToIsoTaipei(o.now ?? new Date()).slice(0, 10);
  const metric = o.metric ?? REPORT_CONFIG.report.metric;
  const minSample = o.minSample ?? REPORT_CONFIG.report.minSample;
  const overdueDays = o.overdueDays ?? REPORT_CONFIG.overdue.days;
  const wk = reportWeek(asOf); // 規則設定：前 7 天（預設）或上一個週一到週日
  const weekStart = o.from ?? wk.weekStart;
  const weekEnd = o.to ?? wk.weekEnd;
  const inWeek = (iso: string | null): boolean => !!iso && day(iso) >= weekStart && day(iso) <= weekEnd;
  const all = (sql: string): Row[] => db.prepare(sql).all() as Row[];

  // 規則設定（第 7 題）：同事轉寄的履歷預設依原始投遞時間歸週；可改用轉寄時間（信件日期）
  const weekTime = (s: Row): string => (POLICY.report.forwardTime === 'forwarded' && String(s.forwarded_by ?? '').startsWith('同事轉寄') && s.mail_date ? s.mail_date : s.received_at) as string;
  const manual = new Map(all('SELECT * FROM manual_review').map((m) => [m.candidate_key as string, m]));
  // 儀表板篩選：職缺、居住縣市、管道看每封投遞；進度看該候選人（人＋職缺）的覆核決定
  const f = o.filter;
  const subOk = (s: Row): boolean => {
    if (!f) return true;
    if (f.job && s.job_code !== f.job) return false;
    if (f.channel && channelName(s.channel as string) !== f.channel) return false;
    if (f.county && countyOfResidence(s.residence) !== f.county) return false;
    if (f.progress) {
      const d = (manual.get(s.candidate_key as string)?.decision as string | null | undefined) ?? null;
      if (f.progress === 'todo' ? !!d : d !== f.progress) return false;
    }
    return true;
  };
  const allSubs = all('SELECT s.id, s.candidate_key, s.channel, s.job_code, s.received_at, s.mail_date, s.forwarded_by, s.residence FROM submissions s');
  const keyOk = new Set(allSubs.filter(subOk).map((s) => s.candidate_key as string));
  const subs = allSubs.filter((s) => inWeek(weekTime(s)) && subOk(s));
  const weekKeys = new Set(subs.map((s) => s.candidate_key as string));
  const cands = all('SELECT * FROM candidates').filter((c) => weekKeys.has(c.candidate_key as string));
  const evals = new Map(all("SELECT candidate_key, status, detail FROM evaluations WHERE kind = 'applied'").map((e) => [e.candidate_key as string, e]));
  // 週報的「推薦自其他職缺」只算「建議推薦」（必要條件全符合）；「可能適合」只在判定結果分頁另列
  // 推薦以「人」為單位：同一人上週投 A、本週投 B，推薦可能來自上週那份履歷（判定頁每人每職缺只列一筆）。
  // 只要這個人本週有投遞，他的推薦就列入本週；本週完全沒投遞的人不列，避免把期間外的事件算進來。
  const personOf = personGroupsOf(db);
  const pk = (k: string): string => personOf.get(k) ?? k;
  const weekPersons = new Set([...weekKeys].map(pk));
  const recs = all(`SELECT candidate_key, job_code FROM evaluations WHERE kind = 'recommended' AND status ${POLICY.recommend.reportTiers === 'both' ? "IN ('pass','pending')" : "= 'pass'"}`).filter((r) => weekPersons.has(pk(r.candidate_key as string)));
  const candByKey = new Map(all('SELECT * FROM candidates').map((c) => [c.candidate_key as string, c]));
  const rules = loadRules();

  // 非履歷信件（以信件日期歸屬本週）；儀表板篩選時無從歸屬職缺／縣市／管道，不列
  const emails = f ? [] : all('SELECT file, kind, mail_date, subject, from_addr FROM emails').filter((e) => inWeek(e.mail_date as string));
  const nonResume = emails.filter((e) => e.kind !== 'resume');
  const noticeRows = f ? [] : all('SELECT n.*, e.mail_date FROM notices n JOIN emails e ON e.file = n.file').filter((n) => inWeek(n.mail_date as string));
  const noticed = new Set(noticeRows.map((n) => n.file as string));
  const notices = noticeRows
    .map((n): NoticeItem => ({ type: n.type as string, summary: n.summary as string, sender: n.sender_name as string, date: (n.mail_date as string).slice(0, 16).replace('T', ' ') }));
  // 無法判斷的信（壞檔、看不出是什麼的信）也要列出，專員只看週報才不會漏處理
  // F4（2026-12-08）已有說明（notices）的信不重複列：每封信只列一次，列數才會等於「非履歷信件」封數
  for (const e of emails.filter((x) => x.kind === 'unknown' && !noticed.has(x.file as string))) notices.push({ type: 'unknown', summary: `無法判斷，請到「無法判別」查看：${(e.subject as string) || '（無主旨）'}`, sender: (e.from_addr as string) ?? '', date: ((e.mail_date as string) ?? '').slice(0, 16).replace('T', ' ') });

  // 人數：同一人（電話或 Email 相同）算 1 位，跨職缺也合併
  // 人的分組由匯入時的去重算好（含人工判定同一人／不是同一人），與履歷資料庫一致
  const people = new Set(cands.map((c) => pk(c.candidate_key as string))).size;

  const status = (key: string): string | null => (evals.get(key)?.status as string) ?? null;

  // 各管道：每封照實算（不去重）
  const channelStats = (list: Row[]): ChannelStat[] => {
    const ch = new Map<string, ChannelStat & { jobMap: Map<string, number> }>();
    for (const s of list) {
      const name = channelName(s.channel as string); // 規則設定：內推、自薦可合併
      const d = ch.get(name) ?? { name, mails: 0, resumes: 0, pass: 0, pending: 0, fail: 0, unscored: 0, passRate: null, passPendingRate: null, small: false, jobs: [], jobMap: new Map() };
      d.mails++; d.resumes++;
      const st = status(s.candidate_key as string);
      if (st === 'pass') d.pass++; else if (st === 'pending') d.pending++; else if (st === 'fail') d.fail++; else d.unscored++;
      d.jobMap.set(jobName(s.job_code as string), (d.jobMap.get(jobName(s.job_code as string)) ?? 0) + 1);
      ch.set(name, d);
    }
    return [...ch.values()].map(({ jobMap, ...d }) => ({
      ...d, passRate: d.resumes ? d.pass / d.resumes : null, passPendingRate: d.resumes ? (d.pass + d.pending) / d.resumes : null,
      small: d.resumes < minSample, jobs: [...jobMap.entries()].sort((a, b) => b[1] - a[1]),
    })).sort((a, b) => b.mails - a.mails);
  };
  const channels = channelStats(subs);
  const key = (d: ChannelStat): [number, number] =>
    metric === 'pass_count' ? [d.pass, d.passRate ?? 0] : metric === 'pass_pending_rate' ? [d.passPendingRate ?? 0, d.pass] : [d.passRate ?? 0, d.pass];
  const typeOf = (code: string): string => JOBS.find((j) => j.code === code)?.type || '未對應職缺';
  // 規則設定：依職缺類型（預設）、全部一起、每個職缺分開
  const mode = POLICY.report.channelGroup;
  const groupOf = (code: string): string => (!JOBS.some((j) => j.code === code) ? '未對應職缺' : mode === 'all' ? '全部' : mode === 'job' ? jobName(code) : typeOf(code));
  const order = (a: string, b: string): number => mode === 'type' ? (a === '全職' ? -1 : b === '全職' ? 1 : a.localeCompare(b))
    : (a === '未對應職缺' ? 1 : b === '未對應職缺' ? -1 : JOBS.findIndex((j) => j.title === a) - JOBS.findIndex((j) => j.title === b));
  const sameGroup = mode === 'all' ? '在全部職缺一起比較' : mode === 'job' ? '在同一職缺內比較' : '在同類型職缺內比較';
  const channelGroups: ChannelGroup[] = [...new Set(subs.map((s) => groupOf(s.job_code as string)))].sort(order).map((type) => {
    const list = subs.filter((s) => groupOf(s.job_code as string) === type);
    const cs = channelStats(list);
    const eligible = cs.filter((d) => !d.small).sort((a, b) => key(b)[0] - key(a)[0] || key(b)[1] - key(a)[1]);
    const jobs = [...new Set(list.map((s) => s.job_code as string))].sort().map(jobName);
    const best = type !== '未對應職缺' && eligible.length >= 2 ? eligible[0] : null;
    const note = type === '未對應職缺' ? '未對應職缺的投遞不參與比較'
      : best ? `${eligible.length} 個管道履歷達 ${minSample} 封以上，${sameGroup}`
      : `資料不足：履歷達 ${minSample} 封以上的管道只有 ${eligible.length} 個（至少要 2 個才比較），不排名`;
    return { type, jobs, channels: cs, best, note };
  });

  // 逾期：超過 N 天、未標決定、未勾已回覆（暫定）。不只本週收件——上週以前收件、截至統計截止日仍未處理的積件也要列出
  const overdue: OverdueItem[] = [];
  for (const c of all('SELECT candidate_key, name, job_code, first_received_at FROM candidates')) {
    const first = day((c.first_received_at as string) ?? '');
    if (!first || first > weekEnd) continue; // 統計截止日之後才收到的不算
    if (f && !keyOk.has(c.candidate_key as string)) continue; // 儀表板篩選
    const m = manual.get(c.candidate_key as string);
    if (handled(m)) continue; // 規則設定：標決定或勾已回覆（預設）／一定要勾已回覆
    // 日曆天（預設）／工作天；個別職缺有設覆核期限時用該職缺的（與履歷覆核同一個 overdueOf）
    const od = overdueOf(asOf, first, m, rules.jobs[c.job_code as string]?.overdue, overdueDays);
    const days = od.days;
    if (od.overdue) overdue.push({ limit: od.limit, unit: od.unit, name: c.name as string, jobCode: c.job_code as string, status: status(c.candidate_key as string) ?? '未評分', received: (c.first_received_at as string).slice(0, 16).replace('T', ' '), days, week: first >= weekStart ? 'week' : 'backlog' });
  }
  overdue.sort((a, b) => b.days - a.days);

  // 各職缺（人數去重；跨職缺推薦另列）
  // 規則設定：已關閉職缺可排除；「可約」＝系統判定符合（預設）或專員標了面試；名額
  const quota = POLICY.report.quota;
  const jobs: JobStat[] = JOBS.filter((j) => !(POLICY.report.excludeClosed && rules.jobs[j.code]?.closed) && !(f?.job && j.code !== f.job)).map((j) => {
    const mine = cands.filter((c) => c.job_code === j.code);
    const st = (s: string) => mine.filter((c) => status(c.candidate_key as string) === s);
    const avail = POLICY.report.available === 'interview' ? mine.filter((c) => manual.get(c.candidate_key as string)?.decision === '面試') : st('pass');
    const availKeys = new Set(avail.map((c) => c.candidate_key as string));
    const dec = (d: string) => mine.filter((c) => manual.get(c.candidate_key as string)?.decision === d).length;
    const chs = new Map<string, number>();
    const passChs = new Map<string, number>();
    for (const c of mine) for (const name of [...new Set(arr(c.channels).map(channelName))]) { chs.set(name, (chs.get(name) ?? 0) + 1); if (availKeys.has(c.candidate_key as string)) passChs.set(name, (passChs.get(name) ?? 0) + 1); }
    const reasons = new Map<string, number>();
    for (const c of st('pending')) for (const mu of (JSON.parse((evals.get(c.candidate_key as string)?.detail as string) ?? '{"must":[]}') as { must: Array<{ label: string; status: string }> }).must)
      if (mu.status === 'pending') reasons.set(mu.label, (reasons.get(mu.label) ?? 0) + 1);
    const recList = recs.filter((r) => r.job_code === j.code).map((r) => {
      const c = candByKey.get(r.candidate_key as string) as Row;
      return { name: c.name as string, from: [c.job_code as string, ...arr(c.other_jobs)].map(jobName).join('、') };
    });
    return {
      code: j.code, title: j.title, people: mine.length, pass: avail.length, pending: st('pending').length, fail: st('fail').length, recommendedIn: recList.length,
      interview: dec('面試'), backup: dec('備取'), unsuitable: dec('不適合'), replied: mine.filter((c) => !!manual.get(c.candidate_key as string)?.replied_at).length, overdue: overdue.filter((x) => x.jobCode === j.code).length,
      passNames: avail.map((c) => c.name as string), failNames: POLICY.report.failNames ? st('fail').map((c) => c.name as string) : [], recommendedList: recList, passByChannel: Object.fromEntries(passChs),
      byChannel: [...chs.entries()].sort((a, b) => b[1] - a[1]), pendingReasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2),
      policyPending: POLICY.judge.manualMode === 'resume' ? [] : [...reasons.keys()].filter((l) => (rules.jobs[j.code]?.must ?? []).some((m) => m.type === 'manual' && m.label === l)),
      quota: quota[j.code] ?? null, gap: quota[j.code] ? quota[j.code] - dec('面試') : null,
    };
  });
  // 最缺人：有設定名額的職缺用「名額－已面試」最大者；都沒設定時照舊用符合人數最少者推估
  const withQuota = jobs.filter((j) => j.quota !== null);
  // 2026-12-09 驗收第 7 項：這段期間一封信都沒收到時，不推估最缺人的職缺（也就不會有刊登建議）；有信件的期間照原邏輯
  const scarcest = !(subs.length + nonResume.length) ? null : withQuota.length
    ? [...withQuota].sort((a, b) => (b.gap as number) - (a.gap as number) || a.pass - b.pass)[0]
    : [...jobs].sort((a, b) => a.pass - b.pass || a.pending - b.pending || b.people - a.people)[0] ?? null;
  const dayUnit = POLICY.overdue.unit === 'workday' ? '個工作天' : '天';
  const availLabel = POLICY.report.available === 'interview' ? '已面試' : '符合';

  const r: Report = {
    asOf, weekStart, weekEnd, generatedAt, metric, metricLabel: METRIC_LABEL[metric], minSample, overdueDays,
    overview: {
      mails: subs.length + nonResume.length, resumes: subs.length, nonResume: nonResume.length, people, candidates: cands.length,
      mergedExtra: subs.length - cands.length, dupPending: pendingSuggestionCount(db), forwarded: subs.filter((s) => String(s.forwarded_by ?? '').startsWith('同事轉寄')).length,
      overdueWeek: overdue.filter((x) => x.week === 'week').length, overdueBacklog: overdue.filter((x) => x.week === 'backlog').length,
    },
    channels, channelGroups, jobs, scarcest, overdue, notices,
    provisional: [
      `管道品質：${METRIC_LABEL[metric]}；${mode === 'all' ? '全部職缺一起比較' : mode === 'job' ? '每個職缺分開比較' : '依職缺類型（全職／兼職）分組比較，不跨類型排名'}；履歷少於 ${minSample} 封的管道不參與，同組不足 2 個管道時寫「資料不足」（暫定，待 H27）`,
      withQuota.length ? '最缺人職缺：有設定名額的職缺中，「名額－已面試人數」最多者（名額依規則設定，暫定）' : '最缺人職缺：符合人數最少者，同數再比條件待確認人數；各職缺名額尚未設定，只是推估，不代表名額缺口（暫定，待 H26）',
      `逾期：超過 ${overdueDays} 個${dayUnit === '天' ? '日曆天' : '工作天（週一到週五）'}、${POLICY.overdue.stopOn === 'replied' ? '未勾已回覆（標了決定仍算）' : '未標決定且未勾已回覆'}${odJobsText(rules)}；含上週以前收件的積件（暫定，待 G24、G25：日曆天或工作天、沒有寄件紀錄時如何確認已回覆、已決定但未回覆是否仍算逾期）`,
      `統計期間：統計截止日 ${asOf} 的${POLICY.report.week === 'monSun' && !o.from ? '上一個週一到週日' : '前 7 天'}（${weekStart}～${weekEnd}）；製表日 ${generatedAt}；預設截止日＝設定的基準日（暫定，可在週報頁改）`,
    ],
    email: [],
    overdueJobs: JOBS.filter((j) => rules.jobs[j.code]?.overdue?.days || rules.jobs[j.code]?.overdue?.unit).map((j) => {
      const x = overdueOf(asOf, asOf, undefined, rules.jobs[j.code]?.overdue, overdueDays);
      return { code: j.code, title: j.title, days: x.limit, unit: x.unit };
    }),
    jobLegend: JOBS.map((j) => ({ code: j.code, title: j.title, type: j.type || '未設定', closed: !!rules.jobs[j.code]?.closed })),
    labels: {
      week: POLICY.report.week === 'monSun' && !o.from ? '上一個週一到週日' : '前 7 天',
      group: mode === 'all' ? '全部職缺一起比較' : mode === 'job' ? '每個職缺分開比較' : '依職缺類型分開比較',
      available: availLabel, dayUnit,
    },
  };
  r.email = mailLines(r);
  return r;
}

/** 個別職缺的覆核期限說明（評分設定）；沒有就空字串。 */
function odJobsText(rules: ReturnType<typeof loadRules>): string {
  const xs = JOBS.filter((j) => rules.jobs[j.code]?.overdue?.days || rules.jobs[j.code]?.overdue?.unit).map((j) => {
    const x = overdueOf('2000-01-01', '2000-01-01', undefined, rules.jobs[j.code]?.overdue);
    return `${j.title} ${x.limit} 個${x.unit === 'workday' ? '工作天' : '日曆天'}`;
  });
  return xs.length ? `（個別職缺另有期限：${xs.join('、')}）` : '';
}

/** 給主管的信：3–5 行，每行有數據；只引用該職缺自己的管道數據。 */
export function mailLines(r: Report): string[] {
  const o = r.overview;
  const s = r.scarcest;
  if (!o.mails) {
    // 本期沒有收到信件：不寫管道比較、最缺人職缺與刊登建議，只留期間與逾期（積件是從全部履歷算的，仍要提醒）
    return [`上週（${md(r.weekStart)}–${md(r.weekEnd)}）本期沒有收到信件，因此不列最缺人的職缺與刊登建議。`,
      `截至 ${md(r.asOf)} 有 ${r.overdue.length} 筆履歷收到超過 ${r.overdueDays} ${r.labels.dayUnit}尚未處理${o.overdueBacklog ? `（其中 ${o.overdueBacklog} 筆是上週以前收件的積件）` : ''}。`];
  }
  const lines = [`上週（${md(r.weekStart)}–${md(r.weekEnd)}）招募信箱共收到 ${o.mails} 封信，其中履歷 ${o.resumes} 封、應徵者 ${o.people} 人（重複投遞已合併計算，少計 ${o.mergedExtra} 封${o.dupPending ? `；另有 ${o.dupPending} 組疑似重複待確認，確認後人數可能再減少` : ""}），非履歷信件 ${o.nonResume} 封不列入統計。`];
  const groups = r.channelGroups.filter((g) => g.type !== '未對應職缺');
  if (groups.length) {
    const part = groups.map((g) => {
      const b = g.best;
      if (!b) return `${g.type}職缺資料不足、不排名（履歷達 ${r.minSample} 封的管道不足 2 個）`;
      const mv = r.metric === 'pass_count' ? `符合 ${b.pass} 封` : r.metric === 'pass_pending_rate' ? `符合＋條件待確認率 ${pct(b.passPendingRate)}` : `符合率 ${pct(b.passRate)}`;
      return `${g.type}職缺是 ${b.name}（履歷 ${b.resumes} 封、符合 ${b.pass} 封，${mv}）`;
    });
    lines.push(`品質最好的管道（${r.labels.group}）：${part.join('；')}。`);
  }
  if (s) {
    const why = s.pendingReasons.map(([l, n]) => `${l} ${n} 人`).join('、');
    lines.push(`最缺人的職缺（${s.quota !== null ? `名額 ${s.quota} 人、已面試 ${s.interview} 人，還缺 ${s.gap} 人` : `以${r.labels.available}人數推估，名額未設定`}）是 ${s.title}：應徵 ${s.people} 人，${r.labels.available} ${s.pass} 人、條件待確認 ${s.pending} 人${why ? `（條件待確認主因：${why}）` : ''}${s.policyPending.length ? `；其中「${s.policyPending.join('、')}」依人資規定一律電話確認，符合人數偏低不代表應徵者不足` : ''}。`);
  }
  lines.push(`截至 ${md(r.asOf)} 有 ${r.overdue.length} 筆履歷收到超過 ${r.overdueDays} ${r.labels.dayUnit}尚未處理${o.overdueBacklog ? `（其中 ${o.overdueBacklog} 筆是上週以前收件的積件）` : ''}。`);
  if (s && POLICY.report.advice) { // 規則設定：可設定不寫「下週建議」
    let tip = s.pending
      ? `下週建議：先電話確認 ${s.title} 的 ${s.pending} 位條件待確認人選${s.pendingReasons[0] ? `（主因：${s.pendingReasons[0][0]}）` : ''}`
      : `下週建議：${s.title} 本週${r.labels.available}僅 ${s.pass} 人，建議加開刊登或調整管道`;
    const top = Object.entries(s.passByChannel).sort((a, b2) => b2[1] - a[1])[0];
    if (top) tip += `；該職缺${r.labels.available}者多來自 ${top[0]}（${top[1]} 人），可優先加碼`;
    else if (s.byChannel[0] && !s.policyPending.length) tip += `；該職缺應徵者多來自 ${s.byChannel[0][0]}（${s.byChannel[0][1]} 人）但尚無人符合，建議檢視刊登條件或試其他管道`;
    lines.push(`${tip}。`);
  }
  return lines.slice(0, 5);
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 主管版圖表的配色（已用 dataviz 驗證：色盲可分、與白底區分；淡色另有數字標籤與明細表補足對比）。
 *  判定狀態（符合／條件待確認／未達）與收信組成（圓餅圖）用不同的顏色，避免看成同一件事。 */
const CHART = { pass: '#2A8A5F', pending: '#E0A83A', fail: '#7060C0', first: '#3A78B5', dup: '#D9822B', other: '#A0559E', ink: '#213D33', sub: '#4C6658', grid: '#CBDED2' };
type Slice = { name: string; color: string; v: number; unit: string };
/** 圓餅圖（inner=0）或環形圖（inner>0）：純 SVG、不連外；每塊滑過有數字與占比（title），塊與塊之間留白線；中央可寫總數。 */
function ringSvg(slices: Slice[], size: number, inner: number, center?: [string, string]): string {
  const total = slices.reduce((n, x) => n + x.v, 0);
  const c = size / 2, R = c - 2, r0 = R * inner;
  const pt = (rad: number, a: number) => `${(c + rad * Math.cos(a)).toFixed(2)} ${(c + rad * Math.sin(a)).toFixed(2)}`;
  const tip = (x: Slice) => `<title>${esc(x.name)}：${x.v} ${esc(x.unit)}（${total ? Math.round((x.v / total) * 100) : 0}%）</title>`;
  let a = -Math.PI / 2; const parts: string[] = [];
  if (!total) parts.push(`<circle cx="${c}" cy="${c}" r="${(R + r0) / 2}" fill="none" stroke="${CHART.grid}" stroke-width="${Math.max(R - r0, 1)}"/>`);
  for (const x of slices) {
    if (!x.v) continue;
    if (x.v === total) { parts.push(inner ? `<circle cx="${c}" cy="${c}" r="${(R + r0) / 2}" fill="none" stroke="${x.color}" stroke-width="${R - r0}">${tip(x)}</circle>` : `<circle cx="${c}" cy="${c}" r="${R}" fill="${x.color}">${tip(x)}</circle>`); break; }
    const b = a + (x.v / total) * Math.PI * 2, big = b - a > Math.PI ? 1 : 0;
    const d = inner
      ? `M${pt(R, a)} A${R} ${R} 0 ${big} 1 ${pt(R, b)} L${pt(r0, b)} A${r0} ${r0} 0 ${big} 0 ${pt(r0, a)} Z`
      : `M${c} ${c} L${pt(R, a)} A${R} ${R} 0 ${big} 1 ${pt(R, b)} Z`;
    parts.push(`<path d="${d}" fill="${x.color}" stroke="#fff" stroke-width="2" stroke-linejoin="round">${tip(x)}</path>`);
    a = b;
  }
  const mid = center && inner ? `<text x="${c}" y="${c + 2}" text-anchor="middle" font-size="${size / 6.5}" font-weight="bold" fill="${CHART.ink}">${esc(center[0])}</text><text x="${c}" y="${c + size / 9}" text-anchor="middle" font-size="${size / 11}" fill="${CHART.sub}">${esc(center[1])}</text>` : '';
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" font-family="Microsoft JhengHei,sans-serif">${parts.join('')}${mid}</svg>`;
}
const legendHtml = (items: Array<{ name: string; color: string }>, side = '') => `<div class="legend">${items.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}${side ? `<span class="cnote">${esc(side)}</span>` : ''}</div>`;
/** 橫向堆疊柱狀圖（各管道、各職缺）：一列一項，柱長＝總數（同一張圖共用比例），分三段＝判定；右側寫總數，下方寫數字與補充。內嵌 SVG、不連外、列印也看得到。 */
function hbarChart(rows: Array<{ title: string; slices: Slice[]; total: string; lines: string[] }>): string {
  const sum = (x: Slice[]) => x.reduce((n, y) => n + y.v, 0);
  const max = Math.max(1, ...rows.map((r) => sum(r.slices)));
  return `<div class="hbars">${rows.map((r) => {
    let x = 0;
    const segs = r.slices.filter((y) => y.v).map((y) => {
      const w = (y.v / max) * 100;
      const rect = `<rect x="${x.toFixed(2)}%" y="0" width="${w.toFixed(2)}%" height="16" fill="${y.color}" stroke="#fff" stroke-width="2"><title>${esc(y.name)}：${y.v} ${esc(y.unit)}（${Math.round((y.v / sum(r.slices)) * 100)}%）</title></rect>`;
      x += w;
      return rect;
    }).join('');
    return `<div class="hrow"><div class="hn">${esc(r.title)}</div><div><svg class="hbar" width="100%" height="16" role="img">${segs}</svg><div class="rl">${r.lines.filter(Boolean).map(esc).join('　')}</div></div><div class="hv">${esc(r.total)}</div></div>`;
  }).join('')}</div>`;
}

/** 圖表用的樣式（主管版 HTML 與週報頁共用；選擇器都在 .rpchart 底下，放進系統網頁也不會影響其他畫面）。 */
export const CHART_CSS = '.rpchart .ov{display:flex;flex-wrap:wrap;gap:18px 26px;align-items:center;margin:10px 0}.rpchart .plist{list-style:none;padding:0;margin:8px 0 0;font-size:14px}.rpchart .plist li{margin:4px 0}.rpchart .plist i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;vertical-align:-1px}.rpchart .tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;flex:1;min-width:300px}.rpchart .tile{border:1px solid #CBDED2;border-radius:8px;padding:8px 12px;font-size:13px;color:#4C6658}.rpchart .tile b{font-size:22px;color:#213D33}.rpchart .tile span{display:block}.rpchart .tile.big{border:0;padding:0}.rpchart .tile.big b{font-size:30px}.rpchart .hbars{margin:8px 0}.rpchart .hrow{display:grid;grid-template-columns:150px 1fr 60px;gap:10px;align-items:start;padding:5px 0;border-bottom:1px solid #eef3ef;break-inside:avoid}.rpchart .hn{font-weight:bold;font-size:14px}.rpchart .hv{text-align:right;font-size:14px}.rpchart .hbar{display:block;margin-top:3px}.rpchart .rl{font-size:12px;color:#4C6658;margin-top:2px}.rpchart svg.ring{display:block;margin:0 auto}.rpchart .legend{display:flex;flex-wrap:wrap;gap:16px;font-size:13px;margin:8px 0 0}.rpchart .legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:5px;vertical-align:-1px}.rpchart .cnote{color:#4C6658;font-size:13px}';

/** 週報的圖（2026-12-16 起主管版 HTML 與週報頁共用）：一＝收信組成圓餅圖＋數字卡、二＝每組管道一張橫向柱狀圖、三＝各職缺橫向柱狀圖。
 *  只有彙總數字，沒有姓名與聯絡資料；回傳的 HTML 已跳脫，各包在 div.rpchart 裡。 */
export function reportCharts(r: Report): { overview: string; channels: string[]; jobs: string } {
  const STATUS = [{ name: '符合', color: CHART.pass }, { name: '條件待確認', color: CHART.pending }, { name: '未達', color: CHART.fail }];
  const st3 = (p: number, q: number, f: number, unit: string): Slice[] => [{ ...STATUS[0], v: p, unit }, { ...STATUS[1], v: q, unit }, { ...STATUS[2], v: f, unit }];
  const o = r.overview;
  // 一、圓餅圖：收到的信＝第一次投遞（每位應徵者一封）＋同一人重複投遞＋非履歷信件
  const dup = Math.max(0, o.resumes - o.people), other = Math.max(0, o.mails - o.resumes);
  const ovSlices: Slice[] = [
    { name: '應徵者（每人算 1 封）', color: CHART.first, v: Math.min(o.people, o.resumes), unit: '封' },
    { name: '同一人重複投遞', color: CHART.dup, v: dup, unit: '封' },
    { name: '非履歷信件', color: CHART.other, v: other, unit: '封' },
  ];
  const pctOf = (v: number) => (o.mails ? ` ${Math.round((v / o.mails) * 100)}%` : '');
  const tile = (label: string, v: number, unit: string) => `<div class="tile"><b>${v}</b> ${esc(unit)}<span>${esc(label)}</span></div>`;
  const ovChart = `<div class="ov">${ringSvg(ovSlices, 190, 0)}<div><div class="tile big"><b>${o.mails}</b> 封<span>收到信件</span></div><ul class="plist">${ovSlices.map((x) => `<li><i style="background:${x.color}"></i>${esc(x.name)}：<b>${x.v}</b> 封${pctOf(x.v)}</li>`).join('')}</ul></div>`
    + `<div class="tiles">${tile('履歷投遞', o.resumes, '封')}${tile('應徵者（不重複）', o.people, '人')}${tile('同事轉寄還原', o.forwarded, '封')}${tile('逾期未處理（本週收件）', o.overdueWeek, '筆')}${tile('逾期積件（上週以前）', o.overdueBacklog, '筆')}</div></div>`;
  // 二、各管道：橫向柱狀圖（一個管道一列，履歷封數依判定分三段）
  const chMetric = (c: ChannelStat) => (r.metric === 'pass_count' ? `符合 ${c.pass} 封` : `${r.metricLabel.replace(/（.*$/, '')} ${pct(r.metric === 'pass_pending_rate' ? c.passPendingRate : c.passRate)}`);
  const chChart = (g: ChannelGroup) => legendHtml(STATUS, '柱長＝履歷封數；★＝同組品質最好') + hbarChart(g.channels.map((c) => ({
    title: (g.best?.name === c.name ? '★ ' : '') + c.name, slices: st3(c.pass, c.pending, c.fail, '封'), total: `${c.resumes} 封`,
    lines: [`符合 ${c.pass}・待確認 ${c.pending}・未達 ${c.fail}`, chMetric(c) + (c.small ? '（樣本少）' : '')] })));
  // 三、各職缺：橫向柱狀圖（一個職缺一列，應徵人數依判定分三段）
  const jobChart = legendHtml([{ name: `${r.labels.available}（可約）`, color: CHART.pass }, STATUS[1], STATUS[2]], '柱長＝應徵人數') + hbarChart(r.jobs.map((j) => ({
    title: (r.scarcest?.code === j.code && o.mails ? '⚠ ' : '') + j.title, slices: st3(j.pass, j.pending, j.fail, '人'), total: `${j.people} 人`,
    lines: [`符合 ${j.pass}・待確認 ${j.pending}・未達 ${j.fail}`, `推薦 ${j.recommendedIn}・面試 ${j.interview}・備取 ${j.backup}・逾期 ${j.overdue}`] })));
  const wrap = (h: string) => `<div class="rpchart">${h}</div>`;
  return { overview: wrap(ovChart), channels: r.channelGroups.map((g) => wrap(chChart(g))), jobs: wrap(jobChart) };
}

/** 主管版 HTML：樣式內嵌、不連外；只有彙總數字，沒有任何應徵者姓名或聯絡資料。一為圓餅圖、二與三為橫向柱狀圖，數字明細表收在圖下。 */
export function renderManagerHtml(r: Report): string {
  const th = (...h: string[]) => `<tr>${h.map((x) => `<th>${esc(x)}</th>`).join('')}</tr>`;
  const td = (...c: Array<string | number>) => `<tr>${c.map((x) => `<td>${esc(String(x))}</td>`).join('')}</tr>`;
  const detail = (t: string) => `<details><summary>數字明細</summary>${t}</details>`;
  const ch = reportCharts(r);
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>招募週報 ${r.weekStart}～${r.weekEnd}</title>
<style>body{font-family:"Microsoft JhengHei",sans-serif;max-width:920px;margin:24px auto;padding:0 16px;color:#222}h1{font-size:22px}h2{font-size:17px;margin-top:26px;border-bottom:2px solid #2f5d8a;padding-bottom:4px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #ccc;padding:6px 10px;text-align:left;font-size:14px}th{background:#2f5d8a;color:#fff}${CHART_CSS}details{margin:4px 0 10px}summary{cursor:pointer;color:#236C4D;font-size:13px}@media print{details{display:block}details>*{display:block}}.note{background:#fff7e0;border:1px solid #f0d58c;padding:8px 12px;border-radius:6px;font-size:13px}</style></head><body>
<h1>招募週報</h1><p>統計期間：${r.weekStart} ～ ${r.weekEnd}（統計截止日 ${r.asOf} ${r.labels.week}）　製表日：${r.generatedAt}</p>
<div class="note">本週報只含彙總數字，不含任何應徵者姓名、聯絡資料，也不含任何受保護的個人屬性（系統依規定不保存）。標示「暫定」的定義尚待招募專員與用人主管確認。</div>
${r.overview.mails ? '' : '<p class="note"><b>本期沒有收到信件</b>：不列最缺人的職缺與刊登建議。</p>'}
<h2>重點摘要</h2><ol>${r.email.map((l) => `<li>${esc(l)}</li>`).join('')}</ol>
<h2>一、收信量與人數</h2>${ch.overview}${detail(`<table>${th('項目', '數量', '說明')}${td('收到信件', r.overview.mails, '上週招募信箱全部信件')}${td('履歷投遞（封）', r.overview.resumes, '每次投遞都計，管道效果以此為準')}
${td('應徵者（人）', r.overview.people, `同一人重複投遞算 1 人；少計 ${r.overview.mergedExtra} 封重複`)}${td('非履歷信件', r.overview.nonResume, '到期提醒、詢問信等，不列入統計')}${td('同事轉寄還原', r.overview.forwarded, '投遞時間已還原為原投遞時間')}${td('逾期未處理（本週收件）', r.overview.overdueWeek, `本週收件、超過 ${r.overdueDays} ${r.labels.dayUnit}未處理`)}${td('逾期積件（上週以前收件）', r.overview.overdueBacklog, `截至 ${r.asOf} 仍未處理`)}</table>`)}
<h2>二、各管道（收信封數照實計算；${esc(r.labels.group)}）</h2>${r.channelGroups.map((g, gi) => `<p><b>${esc(g.type)}職缺（${esc(g.jobs.join('、'))}）</b>：${esc(g.note)}</p>${ch.channels[gi]}${detail(`<table>${th('管道', '履歷封數', '符合', '條件待確認', '未達', r.metricLabel, '備註')}
${g.channels.map((c) => td(c.name, c.resumes, c.pass, c.pending, c.fail, r.metric === 'pass_count' ? `${c.pass} 封` : pct(r.metric === 'pass_pending_rate' ? c.passPendingRate : c.passRate), (g.best?.name === c.name ? (r.labels.group === '依職缺類型分開比較' ? '★ 同類型中品質最好　' : '★ 同組中品質最好　') : '') + (c.small ? `樣本少（<${r.minSample} 封）` : ''))).join('')}</table>`)}`).join('')}
<h2>三、各職缺</h2>${ch.jobs}${detail(`<table>${th('職缺', '應徵人數', `${r.labels.available}（可約）`, '條件待確認', '未達', '推薦自其他職缺（另列）', '面試', '備取', '逾期未處理')}
${r.jobs.map((j) => td(j.title, j.people, j.pass, j.pending, j.fail, j.recommendedIn, j.interview, j.backup, j.overdue)).join('')}</table>`)}
<h2>四、時效</h2><p>截至 ${r.asOf}，收到超過 ${r.overdueDays} ${r.labels.dayUnit}尚未處理：<b>${r.overdue.length}</b> 筆（本週收件 ${r.overview.overdueWeek} 筆、上週以前收件的積件 ${r.overview.overdueBacklog} 筆）。</p>
<h2>五、待決事項</h2><ul>${r.notices.filter((n) => n.type === 'job_expiry_reminder').map((n) => `<li>${esc(n.summary)}</li>`).join('') || '<li>無</li>'}</ul>
<h2>六、統計定義（暫定）</h2><ul>${r.provisional.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
</body></html>`;
}

/** 給主管的信（草稿）：依「規則設定」的範本代入；最上方的草稿標示固定保留（系統不寄信）。範本裡不可放姓名（可用的欄位只有彙總數字）。 */
export function renderMailDraft(r: Report): string {
  const vars: Record<string, string | number> = {
    期間: `${md(r.weekStart)}–${md(r.weekEnd)}`, 起日: r.weekStart, 迄日: r.weekEnd, 統計截止日: r.asOf, 製表日: r.generatedAt,
    重點摘要: r.email.map((l, i) => `${i + 1}. ${l}`).join('\n'), 收信封數: r.overview.mails, 履歷封數: r.overview.resumes, 應徵人數: r.overview.people,
    逾期筆數: r.overdue.length, 最缺人職缺: r.scarcest?.title ?? '—',
  };
  void MANAGER_MAIL_VARS;
  return `【草稿｜請招募專員確認後自行寄出，系統不會自動寄送】\n${fillTemplate(POLICY.templates.managerMail, vars)}\n`;
}
