// 人工覆核：專員勾「進面試／備取／不適合」並寫理由；婉拒信只產草稿；主管名單只含進面試者且不含聯絡方式與敏感欄位。
import type { DatabaseSync } from 'node:sqlite';
import { JOBS } from './lib/jobs.ts';
import { dateToIsoTaipei } from './lib/text.ts';
import { tenureText } from './lib/exp.ts';
import { REPORT_CONFIG } from './settings.ts';
import { POLICY, fillTemplate, overdueOf } from './policy.ts';
import { loadRules } from './rules.ts';
import { rankWarnings } from './lib/warnings.ts';

export const DECISIONS = ['進面試', '備取', '不適合'] as const;
export type Decision = (typeof DECISIONS)[number];

type Row = Record<string, unknown>;
const arr = (s: unknown): string[] => (typeof s === 'string' && s ? (JSON.parse(s) as string[]) : []);
const jobTitle = (code: string): string => JOBS.find((j) => j.code === code)?.title ?? code;


export interface CandidateRow {
  key: string; jobCode: string; jobTitle: string; name: string; phone: string; email: string; channels: string[]; submissions: number;
  firstReceivedAt: string; overdue: boolean; daysElapsed: number; warnings: string[]; warnAction: number; securityFlags: string[];
  /** 逾期且是上週以前收件的積件（收件日早於統計期間＝基準日前 7 天；與週報的「逾期積件」同一算法）。 */
  overdueBacklog: boolean;
  /** 逾期天數的單位（人資規則選項：日曆天＝「天」、工作天＝「個工作天」）。 */
  dayUnit: string;
  /** 這個職缺的覆核期限（天數；個別職缺可在評分條件設定改）。 */ overdueLimit: number;
  decision: Decision | null; reason: string; note: string; repliedAt: string | null;
  /** 各階段備註（面試／備取／不適合各自一則；覆核階段的備註是 reason）。 */
  stageNotes: StageNotes;
  /** 改派職缺前、在原職缺的覆核紀錄（只供查閱，不沿用到新職缺）。 */
  previousReviews: PreviousReview[];
}
export interface PreviousReview { jobCode: string; jobTitle: string; decision: string | null; reason: string; note: string; updatedAt: string }

/** 候選人鍵「職缺:識別碼(#後綴)(~停放後綴)」的識別碼部分（電話／Email／檔名）。只用於沒有信件指紋的舊紀錄。 */
const identOf = (key: string): string => key.slice(key.indexOf(':') + 1).replace(/~[0-9a-f]{8}$/, '').replace(/#[0-9a-f]{8}$/, '');
const shasOf = (v: unknown): string[] | null => (typeof v === 'string' && v ? (JSON.parse(v) as string[]) : null);
const meets = (a: string[] | null, b: Set<string> | undefined): boolean => !!a && !!b && a.some((x) => b.has(x));

/** 每位候選人目前包含的信件內容 sha256（覆核紀錄靠它確認「是哪一個人」，不靠電話、姓名這些可能重複的欄位）。 */
export function candidateShas(db: DatabaseSync): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of db.prepare('SELECT s.candidate_key k, e.sha256 sha FROM submissions s JOIN emails e ON e.file = s.file').all() as Row[]) {
    const k = r.k as string;
    out.set(k, (out.get(k) ?? new Set()).add(r.sha as string));
  }
  return out;
}

/**
 * 匯入後把覆核紀錄對回正確的候選人（與機器表重建在同一個交易內）。候選人鍵由「職缺＋電話／Email」組成，會因
 * 補上電話、改派職缺、共用電話的另一人離開而改變；覆核紀錄另存當時的信件指紋（shas），以指紋為準：
 * 1. 鍵還在、指紋對得上 → 不動（指紋更新為目前的信件）。舊紀錄沒有指紋 → 以目前的候選人補上。
 * 2. 鍵還在、但指紋對不上（鍵被另一個人接手，例如共用電話的兩人之一改派職缺後，另一人的鍵少了後綴）→ 移到停放鍵
 *    「原鍵~指紋前 8 碼」，不讓接手的人看到。
 * 3. 鍵不在了（或已停放）→ 同職缺有指紋相符、且自己還沒有覆核紀錄的候選人（例如補上電話後鍵改變）→ 搬到新鍵；
 *    否則留著（不同職缺的指紋相符者會在履歷覆核列為「僅供查閱」）。
 * 每次搬動都記入 review_log。紀錄內容（決定、理由、備註、已回覆）不改。
 */
export function reconcileReviews(db: DatabaseSync, now: Date = new Date()): void {
  const stamp = dateToIsoTaipei(now);
  const shas = candidateShas(db);
  const jobOf = new Map((db.prepare('SELECT candidate_key k, job_code j FROM candidates').all() as Row[]).map((r) => [r.k as string, r.j as string]));
  const rows = db.prepare('SELECT * FROM manual_review').all() as Row[];
  const setShas = db.prepare('UPDATE manual_review SET shas = ? WHERE candidate_key = ?');
  const rename = db.prepare('UPDATE manual_review SET candidate_key = ? WHERE candidate_key = ?');
  const log = db.prepare('INSERT INTO review_log (candidate_key, decision, reason, note, replied_at, logged_at) VALUES (?,?,?,?,?,?)');
  const owned = new Set<string>();
  const loose: Row[] = [];
  const kept: Array<{ key: string; before: string[] }> = []; // 鍵仍在、且原本含有更多份履歷的紀錄（供「取消合併」複製）
  for (const r of rows) {
    const k = r.candidate_key as string;
    const mine = shasOf(r.shas);
    const live = shas.get(k);
    if (live && (!mine || meets(mine, live))) {
      owned.add(k);
      if (mine && mine.some((x) => !live.has(x))) kept.push({ key: k, before: mine });
      setShas.run(JSON.stringify([...live].sort()), k);
      continue;
    }
    if (live) { // 鍵被別人接手：先停放
      const parked = `${k}~${(mine as string[])[0].slice(0, 8)}`;
      rename.run(parked, k);
      log.run(parked, r.decision as string | null, (r.reason as string) ?? '', `識別資料變更：${k} 已屬於另一位候選人，原紀錄改存於 ${parked}`, r.replied_at as string | null, stamp);
      r.candidate_key = parked;
    }
    if (mine) loose.push(r);
  }
  for (const r of loose) {
    const k = r.candidate_key as string;
    const job = k.slice(0, k.indexOf(':'));
    const mine = shasOf(r.shas);
    const target = [...shas.keys()].find((c) => jobOf.get(c) === job && !owned.has(c) && meets(mine, shas.get(c)));
    if (target) {
      rename.run(target, k);
      setShas.run(JSON.stringify([...(shas.get(target) as Set<string>)].sort()), target);
      log.run(target, r.decision as string | null, (r.reason as string) ?? '', `識別資料變更：由 ${k} 帶入（同一份履歷，候選人鍵改變）`, r.replied_at as string | null, stamp);
      owned.add(target);
      continue;
    }
    // 修正電話／Email 後和另一位已有覆核的候選人合併：不蓋掉對方的決定，只在備註註明（舊紀錄保留，取消後可回復）
    const into = [...shas.keys()].find((c) => jobOf.get(c) === job && owned.has(c) && meets(mine, shas.get(c)));
    if (into && hasContent(r)) noteMerge(db, r, into, stamp);
  }
  // 取消合併／拆開：原本合在一起時做的覆核，複製給拆出來、還沒有覆核紀錄的那一份（判定「不是同一人」拆開的不複製）
  const different = differentPairs(db);
  for (const { key, before } of kept) {
    const src = db.prepare('SELECT * FROM manual_review WHERE candidate_key = ?').get(key) as Row | undefined;
    if (!src || !hasContent(src)) continue;
    const ownerShas = shas.get(key) as Set<string>;
    const left = before.filter((x) => !ownerShas.has(x));
    for (const [c, cs] of shas) {
      if (owned.has(c) || jobOf.get(c) !== jobOf.get(key) || !meets(left, cs)) continue;
      if ([...cs].some((y) => [...ownerShas].some((x) => different.has(pairOf(x, y))))) continue;
      const who = (db.prepare('SELECT name FROM candidates WHERE candidate_key = ?').get(key) as Row | undefined)?.name as string | undefined; // 備註會顯示在畫面上：用姓名，不用含職缺代碼的內部鍵
      const note = `${(src.note as string) ?? ''}（取消合併：複製自${who ? `「${who}」` : '合併期間'}的覆核，請確認）`.trim();
      db.prepare('INSERT INTO manual_review (candidate_key, decision, reason, note, replied_at, updated_at, shas, stage_notes) VALUES (?,?,?,?,?,?,?,?)')
        .run(c, src.decision as string | null, (src.reason as string) ?? '', note, src.replied_at as string | null, stamp, JSON.stringify([...cs].sort()), (src.stage_notes as string | null) ?? null);
      log.run(c, src.decision as string | null, (src.reason as string) ?? '', `取消合併：複製 ${key} 的覆核（合併期間標示的決定）`, src.replied_at as string | null, stamp);
      owned.add(c);
    }
  }
}

const hasContent = (r: Row): boolean => !!(r.decision || r.reason || r.note || r.replied_at);
const pairOf = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
function differentPairs(db: DatabaseSync): Set<string> {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dup_decisions'").get()) return new Set();
  return new Set((db.prepare("SELECT sha_a, sha_b FROM dup_decisions WHERE active = 1 AND decision = 'different'").all() as Row[]).map((r) => pairOf(r.sha_a as string, r.sha_b as string)));
}

/** 合併前另一份履歷的覆核標示（合併時寫進新候選人的備註；同一段文字只寫一次）。 */
export function mergeTag(o: Row): string {
  return `（合併前另一份履歷標示：${o.decision ?? '無決定'}${o.reason ? `，理由：${o.reason}` : ''}）`;
}
function noteMerge(db: DatabaseSync, o: Row, into: string, stamp: string): void {
  const n = db.prepare('SELECT * FROM manual_review WHERE candidate_key = ?').get(into) as Row;
  const tag = mergeTag(o);
  if ((n.decision === o.decision && n.reason === o.reason) || String(n.note ?? '').includes(tag)) return;
  db.prepare('UPDATE manual_review SET note = ?, updated_at = ? WHERE candidate_key = ?').run(`${n.note ?? ''}${tag}`.trim(), stamp, into);
  db.prepare('INSERT INTO review_log (candidate_key, decision, reason, note, replied_at, logged_at) VALUES (?,?,?,?,?,?)')
    .run(into, n.decision as string | null, (n.reason as string) ?? '', `合併：帶入 ${o.candidate_key as string} 的覆核`, n.replied_at as string | null, stamp);
}

export function listCandidates(db: DatabaseSync): CandidateRow[] {
  const rows = db.prepare(`
    SELECT c.*, m.decision, m.reason, m.note, m.replied_at, m.stage_notes
    FROM candidates c
    LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key
    ORDER BY c.job_code, c.first_received_at`).all() as Row[];
  // 改派職缺：候選人鍵含職缺代碼，職缺對應改變後鍵就變了，原職缺的覆核紀錄對不上任何候選人。
  // 以信件指紋（同一份履歷）找回這些紀錄，掛在同一人的新候選人上供查閱；新職缺不沿用原決定，仍是待覆核。
  // 不用電話或 Email 比對：共用電話的兩個人會互相看到對方的紀錄。
  const live = new Set(rows.map((r) => r.candidate_key as string));
  const shas = candidateShas(db);
  // 沒有指紋的舊紀錄才退回用識別碼，而且只在這個識別碼只對應到一個人時才採用
  const identOwners = new Map<string, Set<string>>();
  for (const r of rows) {
    const per = (r.person_key as string) || (r.candidate_key as string);
    for (const id of [r.phone, r.email, identOf(r.candidate_key as string)].map((x) => String(x ?? '').toLowerCase()).filter(Boolean)) identOwners.set(id, (identOwners.get(id) ?? new Set()).add(per));
  }
  const orphans: Array<{ shas: string[] | null; ident: string; p: PreviousReview }> = [];
  for (const m of db.prepare("SELECT * FROM manual_review WHERE decision IS NOT NULL OR reason != '' OR note != '' OR replied_at IS NOT NULL").all() as Row[]) {
    const k = m.candidate_key as string;
    if (live.has(k) || !k.includes(':')) continue;
    const job = k.slice(0, k.indexOf(':'));
    orphans.push({ shas: shasOf(m.shas), ident: identOf(k).toLowerCase(), p: { jobCode: job, jobTitle: jobTitle(job), decision: (m.decision as string) ?? null, reason: (m.reason as string) ?? '', note: (m.note as string) ?? '', updatedAt: (m.updated_at as string) ?? '' } });
  }
  const previousOf = (r: Row): PreviousReview[] => orphans.filter((o) => {
    if (o.p.jobCode === r.job_code) return false;
    if (o.shas && [...shas.values()].some((s) => meets(o.shas, s))) return meets(o.shas, shas.get(r.candidate_key as string));
    // 指紋對不到任何人（舊紀錄、或信件內容改過）→ 退回識別碼，且只在識別碼只屬於一個人時採用（共用電話不採用）
    return o.ident === identOf(r.candidate_key as string).toLowerCase() && (identOwners.get(o.ident)?.size ?? 0) === 1;
  }).map((o) => o.p);
  const rulesJobs = loadRules().jobs;
  return rows.map((r) => {
    // 逾期：與週報同一套算法（人資規則選項：日曆天／工作天、標了決定是否停止提醒；預設＝日曆天、標決定或勾已回覆就停）
    const od = overdueOf(REPORT_CONFIG.asOf, (r.first_received_at as string).slice(0, 10), { decision: r.decision, replied_at: r.replied_at }, rulesJobs[r.job_code as string]?.overdue);
    return {
      key: r.candidate_key as string, jobCode: r.job_code as string, jobTitle: jobTitle(r.job_code as string), name: r.name as string,
      phone: r.phone as string, email: r.email as string, channels: arr(r.channels), submissions: r.submission_count as number,
      firstReceivedAt: r.first_received_at as string, daysElapsed: od.days, dayUnit: od.unit === 'workday' ? '個工作天' : '天', overdueLimit: od.limit, overdue: od.overdue,
      overdueBacklog: od.backlog,
      ...rankWarnings(arr(r.warnings)), securityFlags: arr(r.security_flags),
      decision: (r.decision as Decision) ?? null, reason: (r.reason as string) ?? '', note: (r.note as string) ?? '', repliedAt: (r.replied_at as string) ?? null,
      stageNotes: stageNotesOf(r.stage_notes), previousReviews: previousOf(r),
    };
  });
}

export interface ReviewInput { key: string; decision?: string | null; reason?: string; note?: string; replied?: boolean; stageNotes?: StageNotes }
export type SaveResult = { ok: true } | { ok: false; error: string };
export type StageNotes = Partial<Record<Decision, string>>;
/** 讀 stage_notes 欄（JSON）；壞掉或空的當成沒有。 */
export function stageNotesOf(v: unknown): StageNotes {
  if (typeof v !== 'string' || !v) return {};
  try { const o = JSON.parse(v) as Record<string, unknown>; const out: StageNotes = {}; for (const d of DECISIONS) if (typeof o[d] === 'string' && o[d]) out[d] = o[d] as string; return out; } catch { return {}; }
}

/** 儲存人工覆核。只改有傳進來的欄位；有決定就必須有理由。每次異動另存歷史。 */
type Prepared = { key: string; decision: string | null; reason: string; note: string; replied: string | null; stage: string | null; fp: string };
/** 檢查一筆覆核並算出要寫入的值（只改有傳進來的欄位）；錯誤時回字串。 */
function prepareReview(db: DatabaseSync, input: ReviewInput, stamp: string): Prepared | string {
  if (!input || typeof input.key !== 'string') return '資料格式不正確';
  const exists = db.prepare('SELECT 1 FROM candidates WHERE candidate_key = ?').get(input.key);
  if (!exists) return '找不到這位候選人';
  const cur = (db.prepare('SELECT * FROM manual_review WHERE candidate_key = ?').get(input.key) as Row | undefined) ?? {};
  const decision = input.decision === undefined ? ((cur.decision as string) ?? null) : input.decision || null;
  if (decision !== null && !(DECISIONS as readonly string[]).includes(decision)) return `決定只能是：${DECISIONS.join('、')}`;
  const reason = String(input.reason ?? (cur.reason as string) ?? '').trim();
  const note = String(input.note ?? (cur.note as string) ?? '').trim();
  // 人資規則選項（第 6 題 a）
  const need = POLICY.review.reasonRequired === 'all' ? decision !== null : POLICY.review.reasonRequired === 'unsuitable' ? decision === '不適合' : false;
  if (need && !reason) return POLICY.review.reasonRequired === 'unsuitable' ? '請寫一句理由（標「不適合」時理由必填）' : '請寫一句理由（勾選決定時理由必填）';
  const replied = input.replied === undefined ? ((cur.replied_at as string) ?? null) : input.replied ? ((cur.replied_at as string) ?? stamp) : null;
  // 各階段備註：只改有傳進來的階段，其他階段保留
  const sn = stageNotesOf(cur.stage_notes);
  for (const [k, v] of Object.entries(input.stageNotes ?? {})) {
    if (!(DECISIONS as readonly string[]).includes(k)) return '備註的階段不正確';
    const t = String(v ?? '').trim();
    if (t.length > 2000) return '備註太長（最多 2000 字）';
    if (t) sn[k as Decision] = t; else delete sn[k as Decision];
  }
  const stage = Object.keys(sn).length ? JSON.stringify(sn) : null;
  // 同時記下這位候選人目前的信件指紋，之後候選人鍵改變（補電話、改派、共用電話）時靠它對回正確的人
  const fp = JSON.stringify([...(candidateShas(db).get(input.key) ?? [])].sort());
  return { key: input.key, decision, reason, note, replied, stage, fp };
}
function writeReview(db: DatabaseSync, p: Prepared, stamp: string): void {
  db.prepare(`INSERT INTO manual_review (candidate_key, decision, reason, note, replied_at, updated_at, shas, stage_notes) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(candidate_key) DO UPDATE SET decision=excluded.decision, reason=excluded.reason, note=excluded.note, replied_at=excluded.replied_at, updated_at=excluded.updated_at, shas=excluded.shas, stage_notes=excluded.stage_notes`)
    .run(p.key, p.decision, p.reason, p.note, p.replied, stamp, p.fp, p.stage);
  db.prepare('INSERT INTO review_log (candidate_key, decision, reason, note, replied_at, logged_at, stage_notes) VALUES (?,?,?,?,?,?,?)').run(p.key, p.decision, p.reason, p.note, p.replied, stamp, p.stage);
}

/** 儲存人工覆核。只改有傳進來的欄位；理由是否必填依人資規則選項。每次異動另存歷史。 */
export function saveReview(db: DatabaseSync, input: ReviewInput, now: Date = new Date()): SaveResult {
  return saveReviews(db, [input], now);
}

/** 一次儲存多位（2026-12-11：履歷覆核勾選多位一起標決定）。任何一位有錯就全部不存，回報是哪一位。 */
export function saveReviews(db: DatabaseSync, inputs: ReviewInput[], now: Date = new Date()): SaveResult {
  if (!Array.isArray(inputs) || !inputs.length) return { ok: false, error: '沒有要儲存的人' };
  if (inputs.length > 500) return { ok: false, error: '一次最多 500 位' };
  const stamp = dateToIsoTaipei(now);
  const ps: Prepared[] = [];
  for (const i of inputs) {
    const p = prepareReview(db, i, stamp);
    if (typeof p === 'string') {
      if (inputs.length === 1) return { ok: false, error: p };
      const nm = (db.prepare('SELECT name FROM candidates WHERE candidate_key = ?').get(i?.key ?? '') as Row | undefined)?.name as string | undefined;
      return { ok: false, error: (nm ? nm + '：' : '') + p + '（這次都沒有儲存）' };
    }
    ps.push(p);
  }
  db.exec('BEGIN');
  try { for (const p of ps) writeReview(db, p, stamp); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
  return { ok: true };
}

/** 婉拒信內文範本（config/rejection-template.txt，在「人資規則選項」編輯）。 */
const currentTemplate = (): string => POLICY.templates.rejectionBody ?? '';

/** 各決定的信件草稿（2026-12-11 依使用者要求：面試邀約信、備取通知信、婉拒信）。範本在「人資規則選項」→範本。 */
export const DRAFT_KINDS = { 進面試: '面試邀約信', 備取: '備取通知信', 不適合: '婉拒信' } as const;
export type DraftDecision = keyof typeof DRAFT_KINDS;
const draftTemplate = (d: DraftDecision): { subject: string; body: string } => {
  const t = POLICY.templates;
  return d === '進面試' ? { subject: t.interviewSubject, body: t.interviewBody } : d === '備取' ? { subject: t.backupSubject, body: t.backupBody } : { subject: t.rejectionSubject, body: currentTemplate() };
};
/** 信件草稿：只有專員已標該決定（代表已看過）才產生；不含判斷理由；系統絕不寄送。 */
export function decisionDraft(db: DatabaseSync, key: string, decision: string): { ok: true; subject: string; to: string; body: string } | { ok: false; error: string } {
  if (!(decision in DRAFT_KINDS)) return { ok: false, error: '信件種類不正確' };
  const d = decision as DraftDecision;
  if (d === '不適合') return rejectionDraft(db, key);
  const c = db.prepare('SELECT c.name, c.job_code, c.email, m.decision FROM candidates c LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key WHERE c.candidate_key = ?').get(key) as Row | undefined;
  if (!c) return { ok: false, error: '找不到這位候選人' };
  if (c.decision !== d) return { ok: false, error: `只有專員已標示「${d}」的候選人才能產生${DRAFT_KINDS[d]}草稿（需先由您看過）` };
  const vars = { 姓名: c.name as string, 職缺: jobTitle(c.job_code as string) };
  const t = draftTemplate(d);
  return { ok: true, subject: fillTemplate(t.subject, vars), to: c.email as string, body: `【草稿｜請您確認後自行寄出，系統不會自動寄送】\n\n${fillTemplate(t.body, vars)}` };
}
/** 某個決定的全部草稿（面試／備取／不適合頁的「複製全部草稿」）。 */
export function decisionDrafts(db: DatabaseSync, decision: string): RejectionDraftRow[] {
  if (!(decision in DRAFT_KINDS)) return [];
  if (decision === '不適合') return rejectionDrafts(db);
  const rows = db.prepare(`SELECT c.candidate_key k, c.name, c.job_code, m.replied_at, m.updated_at FROM manual_review m JOIN candidates c ON c.candidate_key = m.candidate_key
    WHERE m.decision = ? ORDER BY c.job_code, c.first_received_at`).all(decision) as Row[];
  return rows.flatMap((r) => {
    const d = decisionDraft(db, r.k as string, decision);
    return d.ok ? [{ key: r.k as string, name: r.name as string, jobCode: r.job_code as string, job: jobTitle(r.job_code as string), to: d.to, subject: d.subject, body: d.body, repliedAt: (r.replied_at as string) ?? null, decidedAt: (r.updated_at as string) ?? '' }] : [];
  });
}

/** 婉拒信草稿：只有專員已標「不適合」（代表已看過）才產生；不含判斷理由；系統絕不寄送。 */
export function rejectionDraft(db: DatabaseSync, key: string, template: string = currentTemplate()): { ok: true; subject: string; to: string; body: string } | { ok: false; error: string } {
  const c = db.prepare('SELECT c.name, c.job_code, c.email, m.decision, m.reason FROM candidates c LEFT JOIN manual_review m ON m.candidate_key = c.candidate_key WHERE c.candidate_key = ?').get(key) as Row | undefined;
  if (!c) return { ok: false, error: '找不到這位候選人' };
  if (c.decision !== '不適合') return { ok: false, error: '只有專員已標示「不適合」的候選人才能產生婉拒信草稿（需先由您看過）' };
  const vars = { 姓名: c.name as string, 職缺: jobTitle(c.job_code as string) };
  const body = fillTemplate(template, vars);
  return { ok: true, subject: fillTemplate(POLICY.templates.rejectionSubject, vars), to: c.email as string, body: `【草稿｜請您確認後自行寄出，系統不會自動寄送】\n\n${body}` };
}

export interface RejectionDraftRow { key: string; name: string; jobCode: string; job: string; to: string; subject: string; body: string; repliedAt: string | null; decidedAt: string }

/** 婉拒信草稿清單：所有已標「不適合」的人各一封草稿，供專員複製後自行寄出。系統不寄信、不含內部判斷理由。 */
export function rejectionDrafts(db: DatabaseSync, template: string = currentTemplate()): RejectionDraftRow[] {
  const rows = db.prepare(`SELECT c.candidate_key k, c.job_code, m.replied_at, m.updated_at FROM manual_review m JOIN candidates c ON c.candidate_key = m.candidate_key
    WHERE m.decision = '不適合' ORDER BY c.job_code, c.first_received_at`).all() as Row[];
  return rows.flatMap((r) => {
    const d = rejectionDraft(db, r.k as string, template);
    if (!d.ok) return [];
    const c = db.prepare('SELECT name FROM candidates WHERE candidate_key = ?').get(r.k as string) as Row;
    return [{ key: r.k as string, name: c.name as string, jobCode: r.job_code as string, job: jobTitle(r.job_code as string), to: d.to, subject: d.subject, body: d.body, repliedAt: (r.replied_at as string) ?? null, decidedAt: (r.updated_at as string) ?? '' }];
  });
}

export interface ManagerRow { name: string; jobCode: string; job: string; decision: string; education: string; fulltime: string; reason: string; links: string[] }

/** 給用人主管的名單：預設只含「進面試」（人資規則選項可加「備取」、可不列作品集）；不含電話、Email、性別、年齡等。 */
export function managerList(db: DatabaseSync): ManagerRow[] {
  const rows = db.prepare(`SELECT c.candidate_key k, c.name, c.job_code, c.fulltime_months, c.fulltime_unknown_count, c.fulltime_tentative_count, c.primary_submission_id pid,
    (SELECT free_text_experience FROM submissions WHERE id = c.primary_submission_id) free_text, (SELECT COUNT(*) FROM experiences WHERE submission_id = c.primary_submission_id) exp_count, m.reason, m.decision
    FROM manual_review m JOIN candidates c ON c.candidate_key = m.candidate_key
    WHERE m.decision IN (${POLICY.review.managerBackup ? "'進面試','備取'" : "'進面試'"}) ORDER BY c.job_code, m.decision DESC, c.first_received_at`).all() as Row[];
  const sub = db.prepare('SELECT education, portfolio_urls FROM submissions WHERE id = ?');
  return rows.map((r) => {
    const s = sub.get(r.pid as number) as Row;
    return {
      name: r.name as string, jobCode: r.job_code as string, job: jobTitle(r.job_code as string), decision: r.decision as string, education: arr(s.education)[0] ?? '（履歷未提供）',
      fulltime: tenureText({ months: r.fulltime_months as number, unknownCount: r.fulltime_unknown_count as number, tentativeCount: (r.fulltime_tentative_count as number) ?? 0, freeText: !(r.exp_count as number) && !!((r.free_text as string) ?? '').trim() }),
      reason: r.reason as string, links: POLICY.review.managerPortfolio ? arr(s.portfolio_urls) : [],
    };
  });
}
