// 必要條件判定：符合（必要條件都過）／待確認（需要再打電話問）／未達（必要條件有一條不符）。
// 不淘汰：未達也保留紀錄。加分條件每條 1 分，只用來排序。受保護的個人資料與自傳不參與判定。
import type { DatabaseSync } from 'node:sqlite';
import { hasPositive, matchResume, norm, snippet, JUDGE_SCOPES } from './lib/match.ts';
import type { CondResult } from './lib/match.ts';
import type { MatchExp, MatchView } from './lib/match.ts';
import { effExp, monthsUnion, tenure, tenureKind } from './lib/exp.ts';
import type { TenureKind } from './lib/exp.ts';
import { expandGroups, synonymNote } from './lib/synonyms.ts';
import type { BonusRule, JobRules, MustRule, RulesFile } from './rules.ts';
import { computeFlags } from './flags.ts';
import type { Flag } from './flags.ts';
import { JOBS } from './lib/jobs.ts';
import { REPORT_CONFIG } from './settings.ts';
import { POLICY } from './policy.ts';

export type Status = 'pass' | 'pending' | 'fail';
export const STATUS_LABEL: Record<Status, string> = { pass: '符合', pending: '條件待確認', fail: '未達' };
const STATUS_ORDER: Record<Status, number> = { pass: 0, pending: 1, fail: 2 };

export interface JudgeExp extends MatchExp {
  start: string | null; months: number | null; employmentType: string; typeBasis: string; precision: string; notes: string[];
  end?: string | null; ongoing?: boolean; declaredType?: string | null;
}
export interface JudgeView extends MatchView {
  key: string; jobCode: string; name: string; channels: string[]; firstReceivedAt: string; appliedJobs: string[]; experiences: JudgeExp[];
  hasStructuredExp: boolean;
  /** 「人」的鍵（同一人投多個職缺時相同）；沒給就當作一人一個候選人。 */
  personKey?: string;
  /** 同一候選人（同職缺重複投遞）的其他份履歷。判定以代表份為準（Q8d），這些只用來提醒「另一份有寫、未計入」的加分證據。 */
  others?: JudgeView[];
}

export interface MustResult { id: string; label: string; status: Status; reason: string; evidence: string[] /* 已跳脫的 HTML */ }
/** weight：這條加分的權重（評分條件設定，預設 1）。 */
export interface BonusHit { id: string; label: string; evidence: string; weight?: number }
/** 加分權重（不設＝1 分）。 */
export const weightOf = (b: { weight?: number }): number => b.weight ?? 1;
/** 加分合計（權重相加；權重都是 1 時＝命中條數，排序與原本相同）。 */
export const scoreOf = (hits: Array<{ weight?: number }>): number => Math.round(hits.reduce((n, b) => n + weightOf(b), 0) * 10) / 10;
const fmtW = (n: number): string => String(Math.round(n * 10) / 10);
export interface Judgement {
  candidateKey: string; jobCode: string; status: Status; must: MustResult[]; bonus: BonusHit[];
  /** score＝命中加分的權重合計；bonusTotal＝全部加分條件的權重合計（權重都是 1 時＝條數）。 */
  score: number; bonusTotal: number;
  /** 職缺尚未設定必要條件（整體列為條件待確認，交由人資確認）。 */
  noMust?: boolean;
  /** 相關年資（明載正職＋正職待確認）；relatedConfirmedMonths 只算明載正職。 */
  relatedMonths: number | null; relatedConfirmedMonths: number | null;
  /** 全部正職年資（與履歷資料庫同一個計算函式 tenure()）。 */
  allFulltimeMonths: number; allTentativeCount: number;
  /** 提醒：重複投遞的其他份履歷有、但代表份沒有的加分證據（未計入）。 */
  notes?: string[];
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function fmtMonths(n: number): string {
  const y = Math.floor(n / 12);
  const m = n % 12;
  return `${y ? `${y} 年` : ''}${m ? `${y ? ' ' : ''}${m} 個月` : y ? '' : '0 個月'}`;
}

export { monthsUnion }; // 年資計算統一放在 lib/exp.ts（履歷資料庫與判定共用）

const groupsMatch = (text: string, groups: string[][]): string[] | null => {
  const hits: string[] = [];
  for (const g of groups) {
    const f = g.find((w) => hasPositive(text, w)); // 否定句（「不會 Java」）不算
    if (!f) return null;
    hits.push(f);
  }
  return hits;
};

const DAY: Record<string, number> = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };
export interface Schedule { days: number[]; hours: number; weekly: number; start: number }

/** 解析「可排班的星期與時段」。無法確定就回傳 null（需詢問）。 */
export function parseSchedule(ans: string): Schedule | null {
  const t = (ans ?? '').normalize('NFKC');
  const tm = /(\d{1,2}):(\d{2})\s*[-~～到至]\s*(\d{1,2}):(\d{2})/.exec(t);
  if (!tm) return null;
  const start = +tm[1] + +tm[2] / 60;
  const end = +tm[3] + +tm[4] / 60;
  if (!(end > start)) return null;
  const hours = end - start;
  const dp = t.slice(0, tm.index);
  const days = new Set<number>();
  const rg = /[週周]([一二三四五六日天])\s*(?:到|至|～|~|-)\s*[週周]?([一二三四五六日天])/.exec(dp);
  if (rg) {
    const a = DAY[rg[1]], b = DAY[rg[2]];
    if (a <= b) for (let i = a; i <= b; i++) days.add(i);
  } else {
    if (/每天|每日|天天/.test(dp)) for (let i = 0; i < 7; i++) days.add(i);
    if (dp.includes('平日')) for (let i = 0; i < 5; i++) days.add(i);
    if (/週末|假日/.test(dp)) { days.add(5); days.add(6); }
    for (const ch of dp.replace(/平日|假日|週末|每日|每天|白天|日間/g, '').match(/[一二三四五六日天]/g) ?? []) days.add(DAY[ch]);
  }
  if (!days.size) return null;
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  return { days: [...days].sort(), hours: r1(hours), weekly: r1(hours * days.size), start };
}

const scheduleCalc = (s: Schedule): string => `週${s.days.map((d) => '一二三四五六日'[d]).join('、')}，每次 ${s.hours} 小時，每週最多 ${s.weekly} 小時`;

interface RelatedItem { e: JudgeExp; label: string; hits: string[]; text: string; excluded: string[]; kind: TenureKind; why: string }

/** 與 years 規則相關的每一段經歷（比對時套用同義詞表），並標出年資歸類（與履歷資料庫共用 tenureKind）。 */
function relatedItems(r: MustRule, v: JudgeView): RelatedItem[] {
  const groups = expandGroups(r.groups ?? []);
  const out: RelatedItem[] = [];
  for (const e of v.experiences) {
    const text = `${e.company} ${e.title}\n${e.duties}`;
    const hits = groupsMatch(text, groups);
    if (!hits) continue;
    const { kind, why } = tenureKind(e);
    out.push({ e: effExp(e), label: `${e.start ?? '?'} ${e.company} ${e.title}`.trim(), hits, text, excluded: (r.exclude ?? []).filter((w) => w && norm(text).includes(norm(w))), kind, why });
  }
  return out;
}

const hitText = (r: MustRule, hits: string[]): string => hits.map((h, i) => `「${esc(h)}」${esc(synonymNote(h, (r.groups ?? [])[i] ?? []))}`).join('、');
/** 原文引用：該段經歷的公司、職稱與工作內容，標出命中的詞。 */
const quote = (x: RelatedItem): string => `原文：${snippet(x.text, x.hits, 40)}`;

function evalYears(r: MustRule, v: JudgeView): MustResult {
  const need = (r.minYears as number) * 12;
  const items = relatedItems(r, v);
  // 人資規則選項（第 11 題 d）：預設把未註明工作性質的經歷先計入並標正職待確認；選「只算明寫正職」時不計入
  const onlyDeclared = POLICY.judge.unspecifiedType === 'declaredOnly';
  const counted = items.filter((x) => !x.excluded.length && (x.kind === 'confirmed' || (!onlyDeclared && x.kind === 'tentative')));
  const dropped = onlyDeclared ? items.filter((x) => !x.excluded.length && x.kind === 'tentative') : [];
  const confirmed = counted.filter((x) => x.kind === 'confirmed');
  const tentative = counted.filter((x) => x.kind === 'tentative');
  const unknown = items.filter((x) => !x.excluded.length && x.kind === 'unknownPeriod');
  const invalid = items.filter((x) => !x.excluded.length && x.kind === 'invalidDate');
  const ev: string[] = [];
  for (const x of counted) {
    const tag = x.kind === 'confirmed' ? '計入' : '計入（正職待確認）';
    ev.push(`${tag}：${esc(x.label)}（${fmtMonths(x.e.months as number)}，${esc(x.why)}；命中${hitText(r, x.hits)}）－${quote(x)}`);
  }
  for (const x of items) {
    if (x.excluded.length) ev.push(`不計入：${esc(x.label)}（含「${esc(x.excluded.join('、'))}」，依規則不列計）－${quote(x)}`);
    else if (x.kind === 'excluded') ev.push(`不計入：${esc(x.label)}（${esc(x.why)}）－${quote(x)}`);
    else if (dropped.includes(x)) ev.push(`不計入：${esc(x.label)}（${esc(x.why)}；依人資規則選項只算明寫正職）－${quote(x)}`);
    else if (x.kind === 'invalidDate') ev.push(`待確認：${esc(x.label)}（${esc(x.why)}）－${quote(x)}`);
    else if (x.kind === 'unknownPeriod') ev.push(`待確認：${esc(x.label)}（${esc(x.why)}）－${quote(x)}`);
  }
  const gotC = monthsUnion(confirmed.map((x) => x.e));
  const gotAll = monthsUnion(counted.map((x) => x.e));
  const base = { id: r.id, label: r.label, evidence: ev };
  if (gotC >= need) return { ...base, status: 'pass', reason: `相關正職經驗 ${fmtMonths(gotC)}，達 ${r.minYears} 年` };
  if (gotAll >= need) {
    const whys = [...new Set(tentative.map((x) => x.why.replace(/，正職待確認$/, '')))].join('、');
    return { ...base, status: 'pending', reason: `相關經驗 ${fmtMonths(gotAll)}，已達 ${r.minYears} 年；但其中 ${tentative.length} 段${whys}（正職待確認），需確認是否為正職${gotC ? `（明載正職的部分為 ${fmtMonths(gotC)}）` : ''}` };
  }
  if (unknown.length || invalid.length) return { ...base, status: 'pending', reason: `可計算的相關經驗 ${fmtMonths(gotAll)}${tentative.length ? '（含正職待確認）' : ''}；另有${[unknown.length && ` ${unknown.length} 段經歷只寫年份，月數待確認`, invalid.length && ` ${invalid.length} 段經歷日期異常（可能誤植），需確認`].filter(Boolean).join('；')}` };
  if (!v.hasStructuredExp) return { ...base, status: 'pending', reason: v.freeText ? '經歷為敘述文字，無法逐段計算，需人工確認' : '履歷沒有條列工作經歷，需詢問' };
  return { ...base, status: 'fail', reason: `相關經驗 ${fmtMonths(gotAll)}${tentative.length ? '（已含正職待確認的經歷）' : ''}，未達 ${r.minYears} 年${dropped.length ? `（另有 ${dropped.length} 段未註明工作性質的經歷，依人資規則選項只算明寫正職，不計入）` : ''}` };
}

/** 否定句的引用（不採計）：讓專員看到系統讀到了「不會…」，而不是漏讀。 */
const negEvidence = (c: CondResult, tag = '否定句，不採計'): string[] => c.negated.slice(0, 1).map((h) => `${tag}－${esc(h.field)}：${h.snippet}`);

function evalKeyword(r: MustRule, v: JudgeView): MustResult {
  const groups = r.groups ?? [];
  const crs = matchResume(v, expandGroups(groups), JUDGE_SCOPES);
  const label = (i: number, c: CondResult) => groups[i].join(' 或 ') + (c.alts.length > groups[i].length ? '（含同義詞）' : '');
  const missing = crs.map((c, i) => (c.matched || c.negated.length ? '' : label(i, c))).filter(Boolean);
  const denied = crs.map((c, i) => (!c.matched && c.negated.length ? `「${c.negated[0].kw.join('、')}」` : '')).filter(Boolean);
  const conflicts = crs.map((c, i) => (c.conflict ? `寫了「${c.hits[0].kw[0]}${synonymNote(c.hits[0].kw[0], groups[i])}」，也寫了不會／沒用過「${c.negated[0].kw.join('、')}」` : '')).filter(Boolean);
  const evidence = crs.flatMap((c, i) => [...c.hits.slice(0, 1).map((h) => `${esc(h.field)}：${h.snippet}${esc(synonymNote(h.kw[0], groups[i]))}`), ...negEvidence(c)]);
  if (!missing.length && !denied.length && !conflicts.length) return { id: r.id, label: r.label, status: 'pass', reason: `履歷提到：${crs.map((c, i) => c.hits[0].kw[0] + synonymNote(c.hits[0].kw[0], groups[i])).join('、')}`, evidence };
  const why = [
    conflicts.length && `履歷描述互相矛盾：${conflicts.join('；')}，需確認`,
    denied.length && `履歷寫明不會／沒有：${denied.join('、')}（否定句不算具備，需確認）`,
    missing.length && `履歷沒有寫到：${missing.join('；')}（需詢問）`,
  ].filter(Boolean);
  return { id: r.id, label: r.label, status: 'pending', reason: why.join('；'), evidence };
}

function evalLicense(r: MustRule, v: JudgeView): MustResult {
  // 人資規則選項（第 4 題）：選「不存駕照」時一律電話確認
  if (POLICY.privacy.driverLicense === 'drop') return { id: r.id, label: r.label, status: 'pending', reason: '依人資規則選項不存駕照資料，需電話確認', evidence: [] };
  const lic = v.driverLicense.trim();
  const base = { id: r.id, label: r.label, evidence: lic ? [`駕照：${esc(lic)}`] : [] };
  if (lic && groupsMatch(lic, r.groups ?? [])) return { ...base, status: 'pass', reason: `持有駕照：${lic}` };
  if (lic) return { ...base, status: 'fail', reason: `履歷寫明的駕照為「${lic}」，不含要求的駕照` };
  return { ...base, status: 'pending', reason: '履歷沒有寫駕照，需詢問' };
}

function evalSchedule(r: MustRule, v: JudgeView, forceManual: boolean): MustResult {
  const ans = v.screening.trim();
  if (!ans) return { id: r.id, label: r.label, status: 'pending', reason: '履歷沒有可排班時段的資料，需詢問', evidence: [] };
  const s = parseSchedule(ans);
  const q = '篩選題「固定可排班的星期與時段區間？」回答：';
  if (!s) return { id: r.id, label: r.label, status: 'pending', reason: `無法從回答判斷排班時數，需詢問（回答：${ans}）`, evidence: [`${q}${esc(ans)}`] };
  const ev = [`${q}${esc(ans)}`, `系統計算：${scheduleCalc(s)}`];
  if (forceManual) return { id: r.id, label: r.label, status: 'pending', reason: `需電話確認（系統計算僅供參考：${scheduleCalc(s)}）`, evidence: ev };
  // 營業日（暫定，依職缺說明：公司週六日未營業，只能週六日排班者為未達；2026-12-09 更正：原誤記為訪談逐字稿）：只算營業日的時數
  const bd = r.businessDays?.length ? r.businessDays : null;
  let weekly = s.weekly;
  if (bd) {
    const usable = s.days.filter((d) => bd.includes(d));
    const dayNames = (ds: number[]) => ds.map((d) => '週' + '一二三四五六日'[d]).join('、');
    if (!usable.length) return { id: r.id, label: r.label, status: 'fail', reason: `可排班的日子（${dayNames(s.days)}）都不是營業日（營業日：${dayNames(bd)}）`, evidence: ev };
    // 平日與週末都有：目前只明訂「僅能週六日」為未達（依職缺說明），週末時數要不要扣掉尚未確認 → 照原本算法，只在引用中提醒（待人資確認）
    if (usable.length < s.days.length && POLICY.judge.weekendHours === 'exclude') {
      weekly = Math.round(s.hours * usable.length * 10) / 10; // 人資規則選項（J4）：非營業日的時數不計
      ev.push(`依人資規則選項，非營業日（${dayNames(s.days.filter((d) => !bd.includes(d)))}）的時數不計：只算營業日（${dayNames(usable)}）每週最多 ${weekly} 小時`);
    } else if (usable.length < s.days.length) ev.push(`提醒：含非營業日（${dayNames(s.days.filter((d) => !bd.includes(d)))}）；若只算營業日（${dayNames(usable)}）每週最多 ${Math.round(s.hours * usable.length * 10) / 10} 小時（週末時數是否扣除待人資確認）`);
  }
  const wOk = weekly >= (r.minWeeklyHours ?? 24);
  const hOk = s.hours >= (r.minSessionHours ?? 4);
  if (wOk && hOk) return { id: r.id, label: r.label, status: 'pass', reason: scheduleCalc(s), evidence: ev };
  const why = [!wOk && `每週最多 ${weekly} 小時${weekly !== s.weekly ? '（只算營業日）' : ''}，未達 ${r.minWeeklyHours ?? 24} 小時`, !hOk && `每次 ${s.hours} 小時，未達 ${r.minSessionHours ?? 4} 小時`].filter(Boolean);
  return { id: r.id, label: r.label, status: 'fail', reason: why.join('；'), evidence: ev };
}

function evalManual(r: MustRule, v: JudgeView): MustResult {
  if (r.showSchedule) {
    const x = evalSchedule(r, v, true);
    return { ...x, reason: x.reason.startsWith('需電話') ? x.reason : `需電話確認：${r.question}。${x.reason}` };
  }
  const evidence: string[] = [];
  let said = '';
  const byResume = POLICY.judge.manualMode === 'resume'; // 人資規則選項（J1）：預設一律電話確認（A1）
  if (r.hintGroups?.length) {
    const crs = matchResume(v, expandGroups(r.hintGroups), JUDGE_SCOPES);
    if (crs.every((c) => c.matched)) { evidence.push(...crs.flatMap((c) => c.hits.slice(0, 1).map((h) => `履歷提到${byResume ? '' : '（仍需電話確認）'}－${esc(h.field)}：${h.snippet}`))); said = '履歷寫可以'; }
    const neg = crs.flatMap((c) => negEvidence(c, byResume ? '履歷寫明不行（否定句）' : '履歷寫明不行（否定句，仍需電話確認）'));
    if (neg.length) { evidence.push(...neg); said = said ? '履歷正反都有寫' : '履歷寫明不行'; }
  }
  if (byResume) {
    const note = '（依人資規則選項：依履歷判定）';
    if (said === '履歷寫可以') return { id: r.id, label: r.label, status: 'pass', reason: `履歷寫可以：${r.question}${note}`, evidence };
    if (said === '履歷寫明不行') return { id: r.id, label: r.label, status: 'fail', reason: `履歷寫明不行：${r.question}${note}`, evidence };
    return { id: r.id, label: r.label, status: 'pending', reason: `${said ? '履歷正反都有寫' : '履歷沒有寫'}，需電話確認：${r.question}${note}`, evidence };
  }
  // 這種條件依人資規定一律電話確認（例如 J04 出差，readme.md 第二篇第三章 A1）：不論履歷怎麼寫都列待確認，理由寫明，避免誤以為系統沒讀到
  return { id: r.id, label: r.label, status: 'pending', reason: `需電話確認：${r.question}（此條件依人資規定一律電話確認${said ? `；${said}，見下方引用` : ''}）`, evidence };
}

function evalMust(r: MustRule, v: JudgeView): MustResult {
  switch (r.type) {
    case 'years': return evalYears(r, v);
    case 'keyword': return evalKeyword(r, v);
    case 'license': return evalLicense(r, v);
    case 'schedule': return evalSchedule(r, v, false);
    case 'manual': return evalManual(r, v);
  }
}

function evalBonus(r: BonusRule, v: JudgeView): BonusHit | null {
  if (r.type === 'keyword') {
    const crs = matchResume(v, expandGroups(r.groups ?? []), JUDGE_SCOPES);
    if (crs.length && crs.every((c) => c.matched && !c.conflict)) return { id: r.id, label: r.label, evidence: `${esc(crs[0].hits[0].field)}：${crs[0].hits[0].snippet}${esc(synonymNote(crs[0].hits[0].kw[0], (r.groups ?? [])[0] ?? []))}` };
  } else if (r.type === 'toeic') {
    const txt = `${v.languages} ${v.certs} ${v.selfIntro}`;
    const m = /(?:多益|toeic)\D{0,6}(\d{3})/i.exec(txt.normalize('NFKC'));
    if (m && +m[1] >= (r.min ?? 650)) return { id: r.id, label: r.label, evidence: `多益 ${m[1]} 分` };
  } else if (r.type === 'weekday_daytime') {
    const s = v.screening ? parseSchedule(v.screening) : null;
    if (s && s.days.some((d) => d < 5) && s.start < 12) return { id: r.id, label: r.label, evidence: `篩選題回答：${esc(v.screening)}` };
  }
  return null;
}

/**
 * 判定一位候選人。人資規則選項（第 8 題 d）：預設以代表份（經歷最完整、一樣完整用最新）判定；
 * 選「結果最好」時，同一候選人的每份投遞各自判定，取符合＞條件待確認＞未達、加分多、代表份優先的那份，理由註明用的是哪一份。
 */
export function judge(v: JudgeView, job: string, rules: JobRules): Judgement {
  if (POLICY.judge.representative !== 'best' || !v.others?.length) return judgeOne(v, job, rules);
  const all = [v, ...v.others].map((x, i) => ({ x, i, j: i === 0 ? judgeOne(v, job, rules) : judgeOne({ ...x, key: v.key, others: undefined }, job, rules) }));
  const best = [...all].sort((a, b) => STATUS_ORDER[a.j.status] - STATUS_ORDER[b.j.status] || b.j.score - a.j.score || a.i - b.i)[0];
  if (best.i === 0) return best.j;
  return { ...best.j, notes: [`依人資規則選項以結果最好的一份判定（${best.x.channels.join('、')}，${best.x.firstReceivedAt.slice(0, 10)}）`] };
}

/** 找不到可引用的原文時顯示的文字（2026-12-11 依使用者要求：每條判定都要有理由與原文，沒有原文就寫明）。 */
export const NO_EVIDENCE = '履歷未提供足夠資訊';
/** 職缺尚未設定必要條件：整體列為條件待確認（交由人資確認），理由寫明。 */
export const NO_MUST = '尚未設定必要條件';

function judgeOne(v: JudgeView, job: string, rules: JobRules): Judgement {
  const must = rules.must.map((r) => evalMust(r, v)).map((m) => (m.evidence.length ? m : { ...m, evidence: [NO_EVIDENCE] }));
  const st = must.map((m) => m.status);
  // 任一未達＝未達；沒有未達但有待確認＝待確認；全部符合＝符合；沒有任何必要條件＝待確認（尚未設定必要條件，交由人資確認，不可當成符合）
  const status: Status = !must.length ? 'pending' : st.includes('fail') ? 'fail' : st.includes('pending') ? 'pending' : 'pass';
  const bonus = rules.bonus.map((b) => { const h = evalBonus(b, v); return h ? (weightOf(b) !== 1 ? { ...h, weight: weightOf(b) } : h) : null; }).filter((b): b is BonusHit => !!b);
  const yearsRule = rules.must.find((r) => r.type === 'years');
  const counted = yearsRule ? relatedItems(yearsRule, v).filter((x) => !x.excluded.length && (x.kind === 'confirmed' || x.kind === 'tentative')) : null;
  const all = tenure(v.experiences); // 與履歷資料庫同一個計算函式
  // 代表份沒有、但同一人另一份投遞有的加分證據：不計分（代表份規則 Q8d），但要讓專員知道
  const notes: string[] = [];
  for (const o of v.others ?? []) {
    const extra = rules.bonus.filter((b) => !bonus.some((x) => x.id === b.id) && evalBonus(b, o)).map((b) => b.label);
    if (extra.length) notes.push(`另一份投遞（${o.channels.join('、')}，${o.firstReceivedAt.slice(0, 10)}）寫了「${extra.join('、')}」，依代表份規則未計入加分`);
  }
  return {
    notes, ...(!must.length ? { noMust: true } : {}),
    candidateKey: v.key, jobCode: job, status, must, bonus, score: scoreOf(bonus), bonusTotal: scoreOf(rules.bonus),
    relatedMonths: counted ? monthsUnion(counted.map((x) => x.e)) : null,
    relatedConfirmedMonths: counted ? monthsUnion(counted.filter((x) => x.kind === 'confirmed').map((x) => x.e)) : null,
    allFulltimeMonths: all.months, allTentativeCount: all.tentativeCount,
  };
}

export interface Ranked extends Judgement { rank: number | null; pendingRank: number | null; rankReason: string }

const tenureLine = (j: Judgement): string => {
  const rel = j.relatedMonths === null ? '' : `相關正職年資 ${fmtMonths(j.relatedMonths)}${j.relatedConfirmedMonths !== null && j.relatedConfirmedMonths < j.relatedMonths ? `（含正職待確認；明載正職 ${fmtMonths(j.relatedConfirmedMonths)}）` : ''}；`;
  return `${rel}全部正職年資 ${fmtMonths(j.allFulltimeMonths)}${j.allTentativeCount ? `（含 ${j.allTentativeCount} 段工作性質未註明，正職待確認）` : ''}`;
};

/**
 * 排序：符合 → 待確認 → 未達；同層分數（符合的加分條件數）高者先，同分依投遞時間先到先排。
 * 名次（rank）只給「符合」者；待確認者另給「待確認中的順序」（pendingRank），方便安排電話確認，不是名次。
 */
export function rankJob(rows: Array<{ j: Judgement; v: JudgeView }>): Ranked[] {
  const sorted = [...rows].sort((a, b) => STATUS_ORDER[a.j.status] - STATUS_ORDER[b.j.status] || b.j.score - a.j.score || a.v.firstReceivedAt.localeCompare(b.v.firstReceivedAt));
  let pos = 0, pend = 0;
  return sorted.map(({ j }) => {
    if (j.status === 'pass') pos++;
    if (j.status === 'pending') pend++;
    const order = j.status === 'pass' ? '。排序：分數高者先，同分依投遞時間先到先排' : j.status === 'pending' ? `。條件待確認中排第 ${pend}（同樣依分數高者先、同分先到先排；確認後才會有正式名次）` : '';
    return {
      ...j, rank: j.status === 'pass' ? pos : null, pendingRank: j.status === 'pending' ? pend : null,
      rankReason: `${j.noMust ? `${NO_MUST}，請人資確認（列在條件待確認）` : STATUS_LABEL[j.status]}；加分 ${fmtW(j.score)}/${fmtW(j.bonusTotal)} 分${j.bonus.length ? `（${j.bonus.map((b) => b.label + (weightOf(b) !== 1 ? ` ${fmtW(weightOf(b))} 分` : '')).join('、')}）` : ''}${j.notes?.length ? `；提醒：${j.notes.join('；')}` : ''}；${tenureLine(j)}${order}`,
    };
  });
}

/** 跨職缺推薦的兩層：recommend＝必要條件全符合；possible＝沒有未達、有待確認，且至少一條必要條件已符合（暫定，見 rules.json 的 recommend）。 */
export type RecommendTier = 'recommend' | 'possible';
export interface Recommendation { candidateKey: string; jobCode: string; tier: RecommendTier; j: Judgement }
export interface JudgeOutput { applied: Ranked[]; recommended: Recommendation[] }

export function recommendTier(j: Judgement, rules: RulesFile): RecommendTier | null {
  if (j.status === 'pass') return 'recommend';
  const p = rules.recommend?.possible;
  if (j.status !== 'pending' || p?.enabled === false || j.noMust) return null;
  return j.must.filter((m) => m.status === 'pass').length >= (p?.minPassMust ?? 1) ? 'possible' : null;
}

export function judgeAll(views: JudgeView[], rules: RulesFile): JudgeOutput {
  const applied: Ranked[] = [];
  for (const job of Object.keys(rules.jobs)) {
    const rows = views.filter((v) => v.jobCode === job).map((v) => ({ v, j: judge(v, job, rules.jobs[job]) }));
    applied.push(...rankJob(rows));
  }
  // 跨職缺推薦：本人沒投過、且仍開放中的職缺；分「建議推薦」與「可能適合」兩層，都另列，不計入該職缺的符合人數
  // 以「人」為單位：同一人投 A、B 兩職缺、兩份都可推薦到 C 時，C 只列一筆（取建議推薦優先、加分多、投遞早的那份）
  const personOf = (v: JudgeView): string => v.personKey || v.key;
  const appliedByPerson = new Map<string, Set<string>>();
  for (const v of views) { const s = appliedByPerson.get(personOf(v)) ?? new Set<string>(); for (const x of v.appliedJobs) s.add(x); appliedByPerson.set(personOf(v), s); }
  const best = new Map<string, Recommendation & { at: string }>();
  for (const v of views) {
    const applied = appliedByPerson.get(personOf(v)) as Set<string>;
    for (const job of Object.keys(rules.jobs)) {
      if (applied.has(job) || rules.jobs[job].closed) continue; // 本人（任一份履歷）已投過的、已關閉的職缺不推薦
      const j = judge(v, job, rules.jobs[job]);
      const tier = recommendTier(j, rules);
      if (!tier) continue;
      const id = personOf(v) + '|' + job, cur = best.get(id);
      const better = !cur || (tier === 'recommend' && cur.tier !== 'recommend') || (tier === cur.tier && (j.score > cur.j.score || (j.score === cur.j.score && v.firstReceivedAt < cur.at)));
      if (better) best.set(id, { candidateKey: v.key, jobCode: job, tier, j, at: v.firstReceivedAt });
    }
  }
  // 人資規則選項（第 5 題 b）：不可比對沒投的職缺時，不產生跨職缺推薦
  let picked = POLICY.retention.crossJob ? [...best.values()] : [];
  const cap = POLICY.recommend.maxPerPerson; // 人資規則選項（第 14 題 b）：每人最多推薦幾個職缺；預設不設上限
  if (cap) {
    const pOf = new Map(views.map((v) => [v.key, personOf(v)]));
    const byP = new Map<string, typeof picked>();
    for (const r of picked) { const p = pOf.get(r.candidateKey) ?? r.candidateKey; byP.set(p, [...(byP.get(p) ?? []), r]); }
    const keep = new Set([...byP.values()].flatMap((list) => [...list].sort((a, b) => (a.tier === b.tier ? 0 : a.tier === 'recommend' ? -1 : 1) || b.j.score - a.j.score || a.at.localeCompare(b.at)).slice(0, cap)));
    picked = picked.filter((r) => keep.has(r));
  }
  const recommended: Recommendation[] = picked.map(({ at: _at, ...r }) => r);
  return { applied, recommended };
}

export function loadJudgeViews(db: DatabaseSync): JudgeView[] {
  type Row = Record<string, unknown>;
  const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
  const cands = db.prepare('SELECT * FROM candidates').all() as Row[];
  const sub = db.prepare('SELECT * FROM submissions WHERE id = ?');
  const exps = db.prepare('SELECT * FROM experiences WHERE submission_id = ? ORDER BY id');
  const othersOf = db.prepare('SELECT id, channel, received_at FROM submissions WHERE candidate_key = ? AND id != ? ORDER BY received_at');
  const viewOf = (c: Row, sid: number, channels: string[], at: string): JudgeView => {
    const s = sub.get(sid) as Row;
    const xs = (exps.all(sid) as Row[]).map((x): JudgeExp => ({
      company: x.company as string, title: x.title as string, duties: (x.duties as string) ?? '', industry: (x.industry as string) ?? '',
      start: (x.start as string) ?? null, months: (x.months as number | null) ?? null, employmentType: x.employment_type as string,
      typeBasis: x.type_basis as string, precision: x.precision as string, notes: arr(x.notes),
      end: (x.end as string) ?? null, ongoing: !!x.ongoing, declaredType: (x.declared_type as string) ?? null,
    }));
    return {
      key: c.candidate_key as string, jobCode: c.job_code as string, name: c.name as string, channels, firstReceivedAt: at,
      appliedJobs: [c.job_code as string, ...arr(c.other_jobs)], experiences: xs, hasStructuredExp: xs.length > 0, personKey: (c.person_key as string) || (c.candidate_key as string),
      skills: (s.skills as string) ?? '', certs: (s.certs as string) ?? '', languages: (s.languages as string) ?? '', education: arr(s.education),
      selfIntro: (s.self_intro as string) ?? '', screening: (s.screening_answer as string) ?? '', links: arr(s.portfolio_urls),
      freeText: (s.free_text_experience as string) ?? '', jobTitleRaw: (s.job_title_raw as string) ?? '', residence: (s.residence as string) ?? '',
      desiredLocation: (s.desired_location as string) ?? '', driverLicense: (s.driver_license as string) ?? '', availableDate: (s.available_date as string) ?? '',
      desiredSalary: (s.desired_salary as string) ?? '', commute: (s.commute as string) ?? '',
    };
  };
  return cands.map((c) => ({
    ...viewOf(c, c.primary_submission_id as number, arr(c.channels), c.first_received_at as string),
    others: (othersOf.all(c.candidate_key as string, c.primary_submission_id as number) as Row[]).map((o) => viewOf(c, o.id as number, [o.channel as string], o.received_at as string)),
  }));
}

/** 依目前資料與規則重算全部判定，寫入 evaluations（機器表，每次匯入重建）。 */
export function rescore(db: DatabaseSync, rules: RulesFile): JudgeOutput {
  const views = loadJudgeViews(db);
  const out = judgeAll(views, rules);
  db.exec('BEGIN');
  try {
    writeEvaluations(db, views, out, rules);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return out;
}

/** 把判定結果寫進 evaluations（不開交易；呼叫端負責交易。人資規則選項的試算會在交易內寫入、算完整個還原）。 */
export function writeEvaluations(db: DatabaseSync, views: JudgeView[], out: JudgeOutput, rules: RulesFile): void {
  const byKey = new Map(views.map((v) => [v.key, v]));
  // 旗標：只標示，不影響判定
  const flagsOf = (key: string, job: string): Flag[] => {
    const jd = JOBS.find((x) => x.code === job);
    const v = byKey.get(key);
    return jd && v ? computeFlags(v, jd, REPORT_CONFIG.asOf) : [];
  };
  const ins = db.prepare('INSERT INTO evaluations (candidate_key, job_code, kind, status, bonus_count, bonus_total, rank, rank_reason, detail, rules_version) VALUES (?,?,?,?,?,?,?,?,?,?)');
  {
    db.exec('DELETE FROM evaluations'); // 刪除與寫入在同一個交易（由呼叫端開）：失敗就整個還原，不會留下空的判定
    const tenureOf = (j: Judgement) => ({ relatedMonths: j.relatedMonths, relatedConfirmedMonths: j.relatedConfirmedMonths, allFulltimeMonths: j.allFulltimeMonths, allTentativeCount: j.allTentativeCount });
    for (const e of out.applied) ins.run(e.candidateKey, e.jobCode, 'applied', e.status, e.score, e.bonusTotal, e.rank, e.rankReason, JSON.stringify({ must: e.must, bonus: e.bonus, ...tenureOf(e), pendingRank: e.pendingRank, ...(e.noMust ? { noMust: true } : {}), flags: flagsOf(e.candidateKey, e.jobCode), notes: e.notes ?? [] }), rules.version);
    for (const r of out.recommended) ins.run(r.candidateKey, r.jobCode, 'recommended', r.j.status, r.j.score, r.j.bonusTotal, null, '', JSON.stringify({ must: r.j.must, bonus: r.j.bonus, ...tenureOf(r.j), tier: r.tier, flags: flagsOf(r.candidateKey, r.jobCode) }), rules.version);
  }
}
