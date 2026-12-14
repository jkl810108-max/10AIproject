// 「規則設定」分頁的後端（2026-12-08）：讀取、儲存（原因必填、版本要對上、先備份）、還原。
// 做法比照「評分設定」（src/rules-edit.ts）。畫面沒有試算（2026-12-14 依使用者要求移除）。
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { FLAG_CONFIG } from './flags.ts';
import { rescore } from './judge.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import { JUDGE_KEYS, OPTIONS, POLICY, REIMPORT_KEYS, defaultValues, loadPolicy, policyPath, policyValues, reloadPolicy, templatePath, toFile, validateValues } from './policy.ts';
import { importInbox, inboxDirOf } from './pipeline.ts';
import type { PolicyValues } from './policy.ts';
import { loadRules } from './rules.ts';
import type { RulesFile } from './rules.ts';
import { REPORT_CONFIG, reloadReportConfig, reportConfigPath, saveReportValues } from './settings.ts';

type Fail = { ok: false; error: string };
interface HistoryEntry { at: string; fromVersion: number; toVersion: number; reason: string; changes: string[]; backup: string; restoredFrom?: string }

const stamp = (): string => new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const DAY_NAMES = '一二三四五六日';

// ---------------------------------------------------------------- 顯示文字
function showValue(key: keyof PolicyValues, v: PolicyValues): string {
  const o = OPTIONS.find((x) => x.key === key);
  const val = v[key];
  if (key === 'quota') {
    const q = val as Record<string, number>;
    return Object.keys(q).length ? Object.entries(q).map(([c, n]) => `${jobName(c)} ${n} 人`).join('、') : '未設定';
  }
  if (o?.kind === 'number') return String(val);
  if (o?.kind === 'text') return `${String(val).length} 字`;
  const s = val === null ? '' : String(val);
  return o?.choices?.find(([c]) => c === s)?.[1] ?? s;
}
/** 兩組選項的差異（一行一項，給修改紀錄與試算用）。 */
export function diffValues(a: PolicyValues, b: PolicyValues): string[] {
  return OPTIONS.filter((o) => JSON.stringify(a[o.key]) !== JSON.stringify(b[o.key]))
    .map((o) => (o.kind === 'text' ? `「${o.label}」已修改（${showValue(o.key, a)} → ${showValue(o.key, b)}）` : `「${o.label}」：${showValue(o.key, a)} → ${showValue(o.key, b)}`));
}
const changed = (keys: Array<keyof PolicyValues>) => (a: PolicyValues, b: PolicyValues): boolean => keys.some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
const judgeChanged = changed(JUDGE_KEYS);
/** 年資類選項：要從信件副本重新匯入（履歷資料庫的正職年資與提醒在匯入時算好）。 */
const reimportChanged = changed(REIMPORT_KEYS);
const hasInbox = (dbPath: string): boolean => existsSync(inboxDirOf(dbPath)) && readdirSync(inboxDirOf(dbPath)).length > 0;

/** 已在「評分設定」可以切換的相關做法（這一頁只顯示目前值，不重複提供修改）。 */
function linked(rules: RulesFile): Array<{ q: string; label: string; value: string }> {
  const sched = Object.entries(rules.jobs).flatMap(([code, j]) => j.must.filter((m) => m.type === 'schedule' || (m.type === 'manual' && m.showSchedule)).map((m) => ({ code, m })));
  return [
    { q: '第 14 題 a', label: '跨職缺推薦是否另列「可能適合」這一層', value: rules.recommend?.possible?.enabled === false ? '只列建議推薦' : `兩層都列（可能適合：至少 ${rules.recommend?.possible?.minPassMust ?? 1} 條必要條件已符合）` },
    ...sched.map(({ code, m }) => ({ q: '第 13 題 a', label: `${jobName(code)}：排班怎麼判定`, value: m.type === 'schedule' ? `用 C 打工平台篩選題判定（每週 ≥${m.minWeeklyHours ?? 24} 小時、每次 ≥${m.minSessionHours ?? 4} 小時）` : '一律電話確認' })),
    ...sched.filter(({ m }) => m.businessDays?.length).map(({ code, m }) => ({ q: '第 13 題（J4）', label: `${jobName(code)}：營業日`, value: (m.businessDays as number[]).map((d) => '週' + DAY_NAMES[d]).join('、') })),
    { q: '第 15 題', label: '通勤：住在這些縣市不標「住得遠」', value: `全職：${FLAG_CONFIG.commuteOk.join('、')}；兼職：${FLAG_CONFIG.commuteOkParttime.join('、')}` },
    { q: '第 15 題', label: '算「可以北上」的寫法', value: FLAG_CONFIG.northPhrases.join('、') },
  ];
}

function history(dir: string): HistoryEntry[] {
  const f = join(dir, 'log.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as HistoryEntry).reverse();
}

export function getPolicyForEdit(historyDir: string) {
  const rules = loadRules();
  return {
    version: POLICY.version, values: policyValues(), defaults: defaultValues(), options: OPTIONS,
    jobs: JOBS.map((j) => ({ code: j.code, title: j.title, closed: !!rules.jobs[j.code]?.closed })),
    linked: linked(rules), history: history(historyDir),
  };
}

// ---------------------------------------------------------------- 儲存與還原
function formatPolicy(v: PolicyValues, version: number): string {
  const f = toFile(v, { ...POLICY, version });
  delete f.templates.rejectionBody; // 婉拒信內文另存在 rejection-template.txt
  return JSON.stringify({ ...f, note: f.note ?? '【暫定】規則決定紀錄中尚未定案的做法；預設＝系統原本的做法。請在網頁「規則設定」分頁修改（會留修改紀錄、可還原）。' }, null, 2) + '\n';
}

function writeValues(db: DatabaseSync, next: PolicyValues, reason: string, historyDir: string, dbPath: string | undefined, restoredFrom?: string) {
  const cur = policyValues();
  const changes = diffValues(cur, next);
  if (!changes.length) return { ok: false as const, error: '選項沒有任何變更' };
  mkdirSync(historyDir, { recursive: true });
  const backup = `policy-v${POLICY.version}-${stamp()}`;
  mkdirSync(join(historyDir, backup));
  const files: Array<[string, string]> = [['policy.json', policyPath()], ['report.json', reportConfigPath()], ['rejection-template.txt', templatePath()]];
  for (const [name, p] of files) if (existsSync(p)) copyFileSync(p, join(historyDir, backup, name));
  const fromVersion = POLICY.version;
  const toVersion = fromVersion + 1;
  const needImport = reimportChanged(cur, next) && !!dbPath && hasInbox(dbPath);
  const restore = () => {
    for (const [name, p] of files) { const b = join(historyDir, backup, name); if (existsSync(b)) copyFileSync(b, p); }
    reloadPolicy(); reloadReportConfig();
  };
  try {
    writeFileSync(policyPath() + '.tmp', formatPolicy(next, toVersion), 'utf8');
    renameSync(policyPath() + '.tmp', policyPath());
    if (next.rejectBody !== cur.rejectBody) {
      writeFileSync(templatePath() + '.tmp', next.rejectBody + '\n', 'utf8');
      renameSync(templatePath() + '.tmp', templatePath());
    }
    if (next.overdueDays !== REPORT_CONFIG.overdue.days || next.metric !== REPORT_CONFIG.report.metric || next.minSample !== REPORT_CONFIG.report.minSample)
      saveReportValues({ days: next.overdueDays, metric: next.metric, minSample: next.minSample });
    reloadPolicy();
    if (needImport) importInbox(dbPath as string); // 年資類選項：從信件副本重新匯入（含重算判定；人工表不動）
    else if (judgeChanged(cur, next) || reimportChanged(cur, next)) rescore(db, loadRules()); // 判定類選項：重算判定（人工表不動）
  } catch (e) {
    restore();
    try { if (needImport) importInbox(dbPath as string); else rescore(db, loadRules()); } catch { /* 維持原資料 */ }
    return { ok: false as const, error: `儲存失敗，已還原成原本的選項：${e instanceof Error ? e.message : String(e)}` };
  }
  const entry: HistoryEntry = { at: new Date().toISOString(), fromVersion, toVersion, reason, changes, backup, ...(restoredFrom ? { restoredFrom } : {}) };
  appendFileSync(join(historyDir, 'log.jsonl'), JSON.stringify(entry) + '\n', 'utf8');
  return { ok: true as const, version: toVersion, changes, rescored: judgeChanged(cur, next) || reimportChanged(cur, next), reimported: needImport };
}

/** 儲存：原因必填、版本要對得上（避免兩個視窗互相覆蓋）；舊版先備份，寫檔後立即生效（判定類選項會重算判定）。 */
export function savePolicy(db: DatabaseSync, input: unknown, historyDir: string, dbPath?: string) {
  const x = (input ?? {}) as { values?: unknown; reason?: unknown; baseVersion?: unknown };
  const reason = typeof x.reason === 'string' ? x.reason.trim().slice(0, 500) : '';
  if (!reason) return { ok: false as const, error: '請寫修改原因（例如：人資回覆第 9 題改用工作天）' };
  if (Number(x.baseVersion) !== POLICY.version) return { ok: false as const, error: '選項已在其他視窗被修改過，請重新整理後再改' };
  const v = validateValues(x.values, JOBS.map((j) => j.code));
  if (!v.ok) return v as Fail;
  return writeValues(db, v.values, reason, historyDir, dbPath);
}

/** 還原成某一次修改前的版本（還原也要原因，也會留紀錄、可再還原）。 */
export function restorePolicy(db: DatabaseSync, backup: unknown, reason: unknown, historyDir: string, dbPath?: string) {
  const name = String(backup ?? '');
  if (!/^policy-v\d+-\d{14}$/.test(name) || !existsSync(join(historyDir, name))) return { ok: false as const, error: '找不到這個備份' };
  const why = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
  if (!why) return { ok: false as const, error: '請寫還原原因' };
  const dir = join(historyDir, name);
  const tpl = join(dir, 'rejection-template.txt');
  const f = loadPolicy(join(dir, 'policy.json'), existsSync(tpl) ? tpl : templatePath()); // 舊備份沒有婉拒信範本：沿用目前的
  const rep = existsSync(join(dir, 'report.json')) ? (JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as { overdue?: { days?: number }; report?: { metric?: string; minSample?: number } }) : {};
  const values: PolicyValues = {
    ...policyValues(f),
    overdueDays: rep.overdue?.days ?? REPORT_CONFIG.overdue.days,
    metric: (rep.report?.metric as PolicyValues['metric']) ?? REPORT_CONFIG.report.metric,
    minSample: rep.report?.minSample ?? REPORT_CONFIG.report.minSample,
  };
  // 備份裡的名額若有已不存在的職缺，略過（職缺不能刪，通常不會發生）
  values.quota = Object.fromEntries(Object.entries(values.quota).filter(([c]) => JOBS.some((j) => j.code === c)));
  return writeValues(db, values, why, historyDir, dbPath, name);
}

/** 備份清單（還原用）。 */
export function policyBackups(historyDir: string): string[] {
  return existsSync(historyDir) ? readdirSync(historyDir).filter((n) => /^policy-v\d+-\d{14}$/.test(n)).sort().reverse() : [];
}
