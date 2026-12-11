// 「人資規則選項」分頁的後端（2026-12-08）：讀取、試算（不寫檔）、儲存（原因必填、版本要對上、先備份）、還原。
// 做法比照「評分條件設定」（src/rules-edit.ts）。試算：在交易裡用新選項重算判定並寫入，算完週報與覆核清單後整個 ROLLBACK，資料庫不會改變。
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { FLAG_CONFIG } from './flags.ts';
import { judgeAll, loadJudgeViews, rescore, writeEvaluations } from './judge.ts';
import type { JudgeOutput } from './judge.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import { JUDGE_KEYS, OPTIONS, POLICY, REIMPORT_KEYS, defaultValues, fillTemplate, loadPolicy, policyPath, policyValues, reloadPolicy, templatePath, toFile, validateValues, withPolicy } from './policy.ts';
import { importInbox, inboxDirOf } from './pipeline.ts';
import type { PolicyValues } from './policy.ts';
import { buildReport, renderMailDraft } from './report.ts';
import type { Report } from './report.ts';
import { listCandidates } from './review.ts';
import type { CandidateRow } from './review.ts';
import { countsOf, rankChanges } from './rules-edit.ts';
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

/** 已在「評分條件設定」可以切換的相關做法（這一頁只顯示目前值，不重複提供修改）。 */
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

// ---------------------------------------------------------------- 試算
interface Snap { out: JudgeOutput; cands: CandidateRow[]; rep: Report; draft: string; reject: { subject: string; body: string } }
/** 婉拒信範例用的虛構姓名（只給試算對照）。 */
const SAMPLE_NAME = '王小明';
function snapshot(db: DatabaseSync, rules: RulesFile, write: boolean): Snap {
  const views = loadJudgeViews(db);
  const out = judgeAll(views, rules);
  if (write) writeEvaluations(db, views, out, rules); // 呼叫端在交易內、算完會 ROLLBACK
  const rep = buildReport(db);
  const vars = { 姓名: SAMPLE_NAME, 職缺: JOBS[0] ? jobName(JOBS[0].code) : '（職缺）' };
  const t = POLICY.templates;
  return { out, cands: listCandidates(db), rep, draft: renderMailDraft(rep), reject: { subject: fillTemplate(t.rejectionSubject, vars), body: fillTemplate(t.rejectionBody ?? '', vars) } };
}

interface Row { section: string; label: string; before: string; after: string }
function summaryRows(a: Snap, b: Snap): Row[] {
  const rows: Row[] = [];
  const codes = JOBS.map((j) => j.code);
  const ca = countsOf(a.out, codes), cb = countsOf(b.out, codes);
  for (const code of codes) rows.push({ section: '各職缺判定（原應徵職缺）', label: jobName(code), before: `符合 ${ca[code].pass}、條件待確認 ${ca[code].pending}、未達 ${ca[code].fail}`, after: `符合 ${cb[code].pass}、條件待確認 ${cb[code].pending}、未達 ${cb[code].fail}` });
  for (const code of codes) rows.push({ section: '跨職缺推薦（另列）', label: jobName(code), before: `建議推薦 ${ca[code].recommend}、可能適合 ${ca[code].possible}`, after: `建議推薦 ${cb[code].recommend}、可能適合 ${cb[code].possible}` });
  const od = (s: Snap) => { const o = s.cands.filter((c) => c.overdue); return [o.length, o.filter((c) => !c.overdueBacklog).length, o.filter((c) => c.overdueBacklog).length]; };
  const [oa, ob] = [od(a), od(b)];
  rows.push({ section: '逾期（履歷覆核、儀表板）', label: '逾期（全部）', before: `${oa[0]} 人`, after: `${ob[0]} 人` });
  rows.push({ section: '逾期（履歷覆核、儀表板）', label: '本週收件', before: `${oa[1]} 人`, after: `${ob[1]} 人` });
  rows.push({ section: '逾期（履歷覆核、儀表板）', label: '上週以前的積件', before: `${oa[2]} 人`, after: `${ob[2]} 人` });
  const r = (s: Snap, f: (x: Report) => string) => f(s.rep);
  const W = '週報';
  rows.push({ section: W, label: '統計期間', before: r(a, (x) => `${x.weekStart}～${x.weekEnd}`), after: r(b, (x) => `${x.weekStart}～${x.weekEnd}`) });
  rows.push({ section: W, label: '各職缺「可約」合計', before: r(a, (x) => `${x.labels.available} ${x.jobs.reduce((n, j) => n + j.pass, 0)} 人`), after: r(b, (x) => `${x.labels.available} ${x.jobs.reduce((n, j) => n + j.pass, 0)} 人`) });
  rows.push({ section: W, label: '列入統計的職缺數', before: `${a.rep.jobs.length} 個`, after: `${b.rep.jobs.length} 個` });
  rows.push({ section: W, label: '推薦自其他職缺（合計）', before: `${a.rep.jobs.reduce((n, j) => n + j.recommendedIn, 0)} 人次`, after: `${b.rep.jobs.reduce((n, j) => n + j.recommendedIn, 0)} 人次` });
  const sc = (x: Report) => (x.scarcest ? `${x.scarcest.title}${x.scarcest.quota !== null ? `（名額 ${x.scarcest.quota}、還缺 ${x.scarcest.gap}）` : `（${x.labels.available} ${x.scarcest.pass} 人）`}` : '—');
  rows.push({ section: W, label: '最缺人的職缺', before: sc(a.rep), after: sc(b.rep) });
  const best = (x: Report) => x.channelGroups.filter((g) => g.type !== '未對應職缺').map((g) => `${g.type}：${g.best ? g.best.name : '資料不足'}`).join('；') || '—';
  rows.push({ section: W, label: '品質最好的管道', before: `${best(a.rep)}（${a.rep.labels.group}）`, after: `${best(b.rep)}（${b.rep.labels.group}）` });
  rows.push({ section: W, label: '管道數', before: `${a.rep.channels.length} 個（${a.rep.channels.map((c) => c.name).join('、')}）`, after: `${b.rep.channels.length} 個（${b.rep.channels.map((c) => c.name).join('、')}）` });
  return rows;
}

/** 受影響的人：判定狀態或名次、逾期、跨職缺推薦有變動的（含姓名，只在專員畫面）。 */
function affected(db: DatabaseSync, a: Snap, b: Snap): { judge: string[]; overdue: string[]; recommend: string[] } {
  const names = new Map((db.prepare('SELECT candidate_key k, name FROM candidates').all() as Array<{ k: string; name: string }>).map((r) => [r.k, r.name]));
  const st = (c: CandidateRow | undefined) => (!c ? '—' : c.overdue ? `逾期 ${c.daysElapsed} ${c.dayUnit}${c.overdueBacklog ? '（積件）' : ''}` : '未逾期');
  const ba = new Map(a.cands.map((c) => [c.key, c]));
  const overdue = b.cands.filter((c) => st(ba.get(c.key)) !== st(c)).map((c) => `${c.jobTitle} ${c.name}：${st(ba.get(c.key))} → ${st(c)}`);
  const TIER = { recommend: '建議推薦', possible: '可能適合' } as const;
  const rec = (s: Snap) => new Map(s.out.recommended.map((r) => [`${r.candidateKey}|${r.jobCode}`, TIER[r.tier]]));
  const ra = rec(a), rb = rec(b);
  const recommend = [...new Set([...ra.keys(), ...rb.keys()])].filter((k) => ra.get(k) !== rb.get(k)).map((k) => {
    const [key, job] = k.split('|');
    return `${names.get(key) ?? '?'}：推薦到 ${jobName(job)}　${ra.get(k) ?? '不列'} → ${rb.get(k) ?? '不列'}`;
  });
  return { judge: rankChanges(db, a.out, b.out), overdue, recommend };
}

export function previewPolicy(db: DatabaseSync, input: unknown) {
  const v = validateValues((input as { values?: unknown })?.values, JOBS.map((j) => j.code));
  if (!v.ok) return v;
  const cur = policyValues();
  const rules = loadRules();
  const needJudge = judgeChanged(cur, v.values);
  const A = snapshot(db, rules, false);
  let B: Snap;
  db.exec('BEGIN');
  try { B = withPolicy(v.values, () => snapshot(db, rules, needJudge)); } finally { db.exec('ROLLBACK'); } // 試算不留下任何寫入
  return { ok: true as const, changes: diffValues(cur, v.values), rows: summaryRows(A, B), affected: affected(db, A, B), mail: { before: A.draft, after: B.draft },
    reject: { before: A.reject, after: B.reject }, reimport: reimportChanged(cur, v.values) };
}

// ---------------------------------------------------------------- 儲存與還原
function formatPolicy(v: PolicyValues, version: number): string {
  const f = toFile(v, { ...POLICY, version });
  delete f.templates.rejectionBody; // 婉拒信內文另存在 rejection-template.txt
  return JSON.stringify({ ...f, note: f.note ?? '【暫定】人資確認問題中尚未定案的做法；預設＝系統原本的做法。請在網頁「人資規則選項」分頁修改（會留修改紀錄、可還原）。' }, null, 2) + '\n';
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
