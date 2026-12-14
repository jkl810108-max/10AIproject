// 人工轉成履歷：系統無法判斷的信，由招募專員確認「這是履歷」後轉入履歷資料庫。
// 人工決定存在 mail_as_resume（以信件內容 sha256 為鍵，人工表，永不 drop），在「匯入時」套用，所以重新匯入不會消失。
// 版面無法自動辨識，所以：姓名／電話／Email／職缺／管道以專員填寫為準；其餘欄位依「標籤 | 值」盡量帶入；
// 工作經歷：「工作經歷」段落裡有「公司 ｜ 職稱」＋起訖年月（2023/07–2026/09、March 2022 to September 2026）的，逐段整理成經歷、
// 照一般規則算年資（2026-12-08 依使用者要求；工作性質沒寫的照規則標正職待確認）；整理不出來才把段落文字當「自由敘述經歷」，年資需人工確認。
// 不改寄件者辨識：任何寄件者的信都不會因此被自動當成人力銀行履歷。敏感欄位在存入前先遮蔽。
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { IngestResult } from './ingest.ts';
import { isSystemSender } from './ingest.ts';
import { extractAttachment } from './lib/attachments.ts';
import { JOBS, jobName, matchJob } from './lib/jobs.ts';
import { parseEml } from './lib/mime.ts';
import type { ParsedMail } from './lib/mime.ts';
import { MASK, maskSensitive } from './lib/sensitive.ts';
import { dateToIsoTaipei, htmlToLines, normEmail, normPhone } from './lib/text.ts';
import { blankSubmission, extractUrls, makeExperience, scanInjection, splitCompanyTitle } from './parsers/common.ts';
import type { ExpInput } from './parsers/common.ts';
import type { Channel, Submission } from './types.ts';

type Row = Record<string, unknown>;

export const MANUAL_RESUME_DDL = `
CREATE TABLE IF NOT EXISTS mail_as_resume (
  sha256 TEXT PRIMARY KEY,
  name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  job_code TEXT NOT NULL, channel TEXT NOT NULL, reason TEXT NOT NULL, decided_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_as_resume_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('convert','undo')),
  detail TEXT NOT NULL, reason TEXT NOT NULL, logged_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resume_as_mail (
  sha256 TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL, decided_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resume_as_mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('return','undo')),
  detail TEXT NOT NULL, reason TEXT NOT NULL, logged_at TEXT NOT NULL
);`;

export const CHANNELS: Channel[] = ['A人力銀行', 'B人力銀行', 'C打工平台', 'D人才網', '內推', '自薦'];

export interface ManualResume { sha256: string; name: string; phone: string; email: string; jobCode: string; channel: Channel; reason: string }
export type Guess = Omit<ManualResume, 'sha256' | 'reason'>;

/** 表格「標籤 | 值」的標籤 → 欄位（中英文；雙語標籤「中文 / English」任一邊認得就算）。 */
const LABELS: Array<[RegExp, keyof Submission]> = [
  [/^(姓名|name|full name)$/i, 'name'],
  [/^(電話|手機|聯絡電話|行動電話|phone|mobile|tel)$/i, 'phone'],
  [/^(e-?mail|電子郵件|電子信箱)$/i, 'email'],
  [/^(應徵職務|應徵職缺|position|position applied for)$/i, 'jobTitleRaw'],
  [/^(居住地|現居地|居住地區|residence|location)$/i, 'residence'],
  [/^(希望待遇|期望待遇|期望薪資|expected salary|salary)$/i, 'desiredSalary'],
  [/^(可上班日|到職日|可到職日|availability|available date)$/i, 'availableDate'],
  [/^(希望地點|希望工作地點|preferred location)$/i, 'desiredLocation'],
  [/^(就業狀態|employment status)$/i, 'employmentStatus'],
  [/^(擅長工具|技能專長|技能|專長|tools|skills|technical skills)$/i, 'skills'],
  [/^(語文能力|語言能力|languages)$/i, 'languages'],
  [/^(證照|certificates|certifications|licenses)$/i, 'certs'],
  [/^(總年資|total experience)$/i, 'claimedYears'],
  [/^(自我推薦|cover note|cover letter)$/i, 'selfIntro'],
  [/^(通勤|通勤時間|commute)$/i, 'commute'],
];
/** 應徵者自述不會、沒用過的句子；以及整欄都是「不會的項目」的標籤。 */
// 單獨的「不會」不算（例：「重送時不會重複寫入」），要是「我不會」「不會操作／使用」這類自述才算。
const NEGATION = /我(本人)?(完全)?不會|不會(操作|使用|寫)|沒有(實作|實務|使用|相關)?經驗|沒有使用過|沒用過|未曾(使用|接觸|部署|操作)?|不熟悉?|只看過|not familiar|no experience|never used|have not used|haven't used/i;
/** 工作經歷段落的標題（「■ 工作經歷 / Experience」任一邊認得就算）。 */
const EXP_SECTION = /^(工作經歷|工作經驗|經歷|work experience|experience|employment history|professional experience)$/i;
const NEG_SECTION =/^(我?不會的項目|不熟悉的項目|不會的技能|skills not held|not familiar with)$/i;
const EDU =/^(最高學歷|學歷|education|highest education)$/i;

// ── 工作經歷逐段整理 ──
const YM = String.raw`(\d{4})\s*[/.\-年]\s*(\d{1,2})\s*月?`;
const EN = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})`;
const NOW = String.raw`(仍在職|至今|迄今|現在|present|now|current)`;
const RANGE = new RegExp(`(?:${YM}|${EN})\\s*(?:–|—|～|~|-|\\bto\\b|至|到)\\s*(?:${YM}|${EN}|${NOW})`, 'i');
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ym = (y: string, m: string) => `${y}/${m.padStart(2, '0')}`;
const en = (m: string, y: string) => ym(y, String(MON.indexOf(m.slice(0, 3).toLowerCase()) + 1));
/** 一行裡的起訖年月 → YYYY/MM；沒有就回傳 null。before＝日期前面的文字（可能是「公司 ｜ 職稱」）。 */
export function parseRange(line: string): { start: string; end: string | null; ongoing: boolean; text: string; before: string } | null {
  const m = RANGE.exec(line);
  if (!m) return null;
  const start = m[1] ? ym(m[1], m[2]) : en(m[3], m[4]);
  const ongoing = !!m[9];
  const end = ongoing ? null : m[5] ? ym(m[5], m[6]) : en(m[7], m[8]);
  if (+start.slice(5) < 1 || +start.slice(5) > 12 || (end && (+end.slice(5) < 1 || +end.slice(5) > 12))) return null;
  return { start, end, ongoing, text: m[0], before: line.slice(0, m.index).trim() };
}
const anyPart = (label: string, re: RegExp) => label.split('/').some((p) => re.test(p.trim()));
const TYPE_LABEL = /^(工作性質|僱用性質|employment type|job type|type)$/i;
const SKILL_LABEL = /^(工作技能|使用技能|work skills|skills used)$/i;
const DUTY_LABEL = /^(工作內容|職務內容|responsibilities|duties|description)$/i;
const SKIP_LABEL = /^(職務類別|職稱|產業類別|公司規模|role|industry|company size|總年資|年資|total experience|experience|duration)$/i;
/** 經歷段落的各行（已去掉敏感欄位、自述不會的句子）→ 逐段經歷。 */
export function structureExps(items: string[]): ExpInput[] {
  const out: ExpInput[] = [];
  let cur: ExpInput | null = null;
  let pending = '';
  const addDuty = (t: string) => { if (cur && t.trim()) cur.duties = cur.duties ? `${cur.duties}\n${t.trim()}` : t.trim(); };
  for (const k of items) {
    const cells = k.split(' | ');
    const r = cells.length < 2 ? parseRange(k) : null;
    if (r) {
      if (cur) out.push(cur);
      const head = (r.before || pending).replace(/[,，、]\s*$/, '').trim();
      pending = '';
      const bar = head.split(/\s*[｜|]\s*/);
      const ct = bar.length >= 2 ? { company: bar[0], title: bar.slice(1).join(' ') } : splitCompanyTitle(head);
      cur = { ...ct, start: r.start, end: r.end, ongoing: r.ongoing, declaredType: null, industry: null, duties: '', evidence: `${head} ${r.text}`.trim() };
      continue;
    }
    if (cells.length < 2) { if (pending) addDuty(pending); pending = k; continue; }
    if (pending) { addDuty(pending); pending = ''; }
    if (!cur) continue;
    const label = cells[0].trim();
    const value = cells.slice(1).join(' | ').trim();
    if (!value) continue;
    if (anyPart(label, TYPE_LABEL)) cur.declaredType = value;
    else if (anyPart(label, SKILL_LABEL)) addDuty(`[技能] ${value}`);
    else if (anyPart(label, DUTY_LABEL)) cur.duties = cur.duties ? `${value}\n${cur.duties}` : value;
    else if (anyPart(label, SKIP_LABEL)) continue;
    else addDuty(`${label}：${value}`);
  }
  if (pending) addDuty(pending);
  if (cur) out.push(cur);
  return out;
}

function fieldOf(label: string): keyof Submission | 'education' | null {
  for (const part of label.replace(/[:：]/g, '').split('/').map((p) => p.trim().replace(/\s+/g, ' '))) {
    if (EDU.test(part)) return 'education';
    const hit = LABELS.find(([re]) => re.test(part));
    if (hit) return hit[1];
  }
  return null;
}

interface MailText { mail: ParsedMail; lines: string[]; attachmentText: string[]; attachmentNotes: string[] }

function readMail(path: string): MailText {
  const mail = parseEml(readFileSync(path));
  // <head>（含 <title> 主旨）不是履歷內容，先去掉
  const raw = mail.textHtml ? htmlToLines(mail.textHtml.replace(/<head[\s\S]*?<\/head>/i, '')) : mail.textPlain.split(/\r?\n/);
  const lines = raw.map((l) => maskSensitive(l.replace(/\s*\|\s*$/, '').trim())).filter(Boolean);
  const attachmentText: string[] = [];
  const attachmentNotes: string[] = [];
  for (const a of mail.attachments) {
    const r = extractAttachment(a.filename ?? '', a.contentType, a.data);
    if (r.status === 'ok') attachmentText.push(...r.text.split(/\r?\n/).map((l) => maskSensitive(l.trim())).filter(Boolean));
    else attachmentNotes.push(`附件「${r.name}」（${r.kind}）無法擷取文字：${r.message}`);
  }
  return { mail, lines, attachmentText, attachmentNotes };
}

function guessChannel(mail: ParsedMail): Channel {
  const t = `${mail.fromName} ${mail.subject}`;
  if (/A人力銀行|A Job Bank/i.test(t)) return 'A人力銀行';
  if (/B人力銀行|B Job Bank/i.test(t)) return 'B人力銀行';
  if (/C打工|Part-?time C/i.test(t)) return 'C打工平台';
  if (/D人才網|Talent D/i.test(t)) return 'D人才網';
  if (/^內推/.test(mail.subject.trim())) return '內推';
  return '自薦';
}

/** 依信件內容建立履歷（欄位盡量帶入）；manual 有值時以專員填寫的為準。 */
function buildSubmission(t: MailText, manual?: ManualResume): Submission {
  const { mail } = t;
  const s = blankSubmission(manual?.channel ?? guessChannel(mail));
  const all = [...t.lines, ...t.attachmentText];
  for (const line of all) {
    const cells = line.split(' | ');
    if (cells.length < 2) continue;
    const f = fieldOf(cells[0]);
    const value = cells.slice(1).join(' | ').trim();
    if (!f || !value || value.includes(MASK)) continue;
    if (f === 'education') { if (!s.education.length) s.education.push(value); continue; }
    const cur = (s as unknown as Record<string, unknown>)[f];
    if (typeof cur === 'string' && !cur) (s as unknown as Record<string, string>)[f] = value;
  }
  const text = all.join('\n');
  // 「工作經歷」欄只放經歷段落（■ 工作經歷／Work experience 到下一個 ■ 之間），已帶入其他欄位的
  // 「標籤 | 值」（學歷、待遇、技能…）不重複放；信裡沒有經歷段落時，才用「沒有帶入任何欄位的其餘文字」。
  // 另外：去掉平台抬頭（含寄件者名稱、又不是欄位的行）；應徵者自述「不會／沒用過」的句子移出、另列提醒。
  const brand = mail.fromName.trim();
  const negated: string[] = [];
  const expLines: string[] = [];
  const expItems: string[] = []; // 經歷段落的每一行（含「標籤 | 值」），用來逐段整理
  const restLines: string[] = [];
  let section: 'exp' | 'other' | '' = '';
  let sawExp = false;
  for (const line of all) {
    const cells = line.split(' | ');
    if (brand.length >= 2 && line.includes(brand) && !fieldOf(cells[0])) continue;
    if (/^■/.test(line.trim())) {
      section = cells[0].replace(/^■\s*/, '').split('/').some((p) => EXP_SECTION.test(p.trim())) ? 'exp' : 'other';
      if (section === 'exp') sawExp = true;
      continue;
    }
    const negLabel = cells.length >= 2 && NEG_SECTION.test(cells[0].trim());
    const body = negLabel ? cells.slice(1).join(' | ') : line;
    const keep: string[] = [];
    for (const p of body.split(/(?<=[。；;！!])/)) {
      if (!p.trim()) continue;
      if (negLabel || NEGATION.test(p)) negated.push(p.trim()); else keep.push(p.trim());
    }
    const k = keep.join('').replace(/[⟦⟧↳]/g, ' ').replace(/[ \t　]{2,}/g, ' ').trim();
    if (section === 'exp' && k && !negLabel) expItems.push(k);
    if (!k || (cells.length >= 2 && fieldOf(cells[0]))) continue;
    (section === 'exp' ? expLines : restLines).push(k);
  }
  const matchText = (sawExp ? expLines : restLines).join('\n');
  // Email 預填（2026-12-09 驗收第 2 項）：寄件者是應徵者本人時用寄件者地址；寄件者是人力銀行等平台、公司或系統信箱時不帶入，
  // 改從信件內文找（同樣略過平台、公司與系統信箱，例如回信引用的招募信箱）。專員仍可在表單修改。
  if (!s.email && !isSystemSender(mail.fromAddr)) s.email = mail.fromAddr.trim();
  if (!s.email) s.email = [...text.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)].map((m) => m[0]).find((a) => a !== mail.fromAddr && !isSystemSender(a)) ?? '';
  if (!s.phone) s.phone = /(?<!\d)(09\d{2}-?\d{3}-?\d{3}|0\d{1,2}-?\d{3,4}-?\d{4})(?!\d)/.exec(text)?.[1] ?? '';
  if (!s.name) {
    const m = /[】\]]\s*([^【】[\]]{2,40}?)\s*$/.exec(mail.subject.trim()) ?? /[－-]\s*(\S{2,20})\s*$/.exec(mail.subject.trim());
    s.name = m?.[1] ?? '';
  }
  if (!s.jobTitleRaw) s.jobTitleRaw = mail.subject;
  s.portfolioUrls = extractUrls(text);
  const inj = scanInjection(matchText);
  const exps = sawExp ? structureExps(expItems) : [];
  if (exps.length) {
    // 整理得出逐段經歷：年資照一般規則算；工作內容也要去掉夾帶的指令
    s.experiences = exps.map((e) => makeExperience({ ...e, duties: scanInjection(e.duties ?? '').cleaned.trim() }));
    s.freeTextExperience = '';
  } else s.freeTextExperience = inj.cleaned.trim();
  s.securityFlags.push(...inj.hits.map((h) => `信件內疑似夾帶指令，已忽略：${h}`));
  if (text.includes(MASK)) s.sensitiveRemoved.push('原信中的敏感欄位（已遮蔽）');
  if (negated.length) s.warnings.push(`應徵者自述不會／沒用過（未納入條件比對）：${negated.join(' ')}`);
  if (manual) {
    s.name = manual.name; s.phone = manual.phone; s.email = manual.email; s.channel = manual.channel;
  }
  s.jobCode = manual?.jobCode ?? matchJob(s.jobTitleRaw) ?? matchJob(mail.subject);
  return s;
}

/**
 * A／B 人力銀行的信版面和範例不同（全英文、中英混合、欄位順序不同…）時的後備讀法（2026-12-14 依使用者要求）：
 * 改依欄位名稱（中英文）讀取，只補原本讀不到的欄位。讀不出逐段經歷時不使用（避免把不是履歷的信當成履歷）。
 */
export function fillFromLabels(path: string, sub: Submission): void {
  if (sub.name && (sub.phone || sub.email) && sub.experiences.length) return;
  const g = buildSubmission(readMail(path));
  if (!g.experiences.length) return;
  const to = sub as unknown as Record<string, unknown>, from = g as unknown as Record<string, unknown>;
  for (const k of ['name', 'phone', 'email', 'jobTitleRaw', 'residence', 'desiredSalary', 'availableDate', 'desiredLocation', 'employmentStatus', 'skills', 'languages', 'certs', 'claimedYears', 'commute'])
    if (!to[k] && from[k]) to[k] = from[k];
  if (!sub.education.length) sub.education = g.education;
  if (!sub.experiences.length) sub.experiences = g.experiences;
  sub.warnings.push('版面和範例不同：部分欄位改依欄位名稱讀取，請核對原信', ...g.warnings);
}

/** 轉成履歷表單的預填值（專員確認後才會存）。 */
export function guessResume(path: string): Guess {
  const s = buildSubmission(readMail(path));
  return { name: s.name, phone: s.phone, email: s.email, jobCode: s.jobCode ?? '', channel: s.channel };
}

/** 匯入時：把人工判定為履歷的信轉成履歷結果。 */
export function ingestManualResume(path: string, base: IngestResult, m: ManualResume): IngestResult {
  const t = readMail(path);
  const s = buildSubmission(t, m);
  s.mailDate = base.mailDate;
  s.receivedAt = base.mailDate ?? '';
  s.receivedAtSource = '信件標頭 Date（人工轉成履歷）';
  s.warnings.push(`招募專員從「無法判別」人工轉為履歷（理由：${m.reason}）`);
  s.warnings.push(s.experiences.length
    ? `版面無法自動辨識：工作經歷依信中「公司 ｜ 職稱＋起訖年月」整理出 ${s.experiences.length} 段，請核對（沒寫工作性質的依規則標正職待確認）`
    : '版面無法自動辨識：工作經歷未逐段整理（只取信中「工作經歷」段落的文字），年資需人工確認');
  s.warnings.push('條件比對用帶入的欄位（技能、學歷、語文…）與工作經歷段落；應徵者自述不會／沒用過的句子不納入，判定請人工核對');
  s.warnings.push(...t.attachmentNotes);
  if (!s.receivedAt) s.warnings.push('無法取得投遞時間');
  for (const [k, v] of [['電話', s.phone], ['Email', s.email]] as const) if (!v) s.warnings.push(`缺少${k}`);
  return { ...base, kind: 'resume', submission: s, notice: undefined };
}

export function loadManualResumes(db: DatabaseSync): Map<string, ManualResume> {
  const m = new Map<string, ManualResume>();
  for (const r of db.prepare('SELECT * FROM mail_as_resume').all() as Row[]) {
    m.set(r.sha256 as string, { sha256: r.sha256 as string, name: r.name as string, phone: r.phone as string, email: r.email as string, jobCode: r.job_code as string, channel: r.channel as Channel, reason: r.reason as string });
  }
  return m;
}

/** 匯入流程用：結果是非履歷、但專員判定為履歷者，改成履歷。 */
export function applyManualResumes(results: Array<{ path: string; res: IngestResult }>, map: Map<string, ManualResume>): IngestResult[] {
  return results.map(({ path, res }) => {
    const m = map.get(res.sha256);
    return m && res.kind !== 'resume' ? ingestManualResume(path, res, m) : res;
  });
}

/** 電話或 Email 與既有應徵者相同的履歷（轉成履歷前提醒用）。 */
export interface DupHit { name: string; jobTitle: string; channel: string; receivedAt: string; by: string }
type Result = { ok: true } | { ok: false; error: string; duplicates?: DupHit[] };
const now8 = (d: Date): string => dateToIsoTaipei(d);

/** 2026-12-09 驗收第 2 項：找電話或 Email（正規化後）與這次要轉入的人相同的既有履歷（不含這封信本身）。只提醒，不改合併規則。 */
export function findExistingApplicants(db: DatabaseSync, sha: string, phone: string, email: string): DupHit[] {
  const p = normPhone(phone), e = normEmail(email);
  if (!p && !e) return [];
  const rows = db.prepare('SELECT s.name, s.phone, s.email, s.job_code, s.channel, s.received_at FROM submissions s JOIN emails m ON m.file = s.file WHERE m.sha256 != ? ORDER BY s.received_at').all(sha) as Row[];
  return rows.flatMap((r) => {
    const by = [p && normPhone(r.phone as string) === p ? '電話' : '', e && normEmail(r.email as string) === e ? 'Email' : ''].filter(Boolean);
    return by.length ? [{ name: r.name as string, jobTitle: jobName(r.job_code as string), channel: r.channel as string, receivedAt: String(r.received_at ?? '').slice(0, 10), by: by.join('、') }] : [];
  });
}

export function saveManualResume(db: DatabaseSync, i: Partial<ManualResume> & { confirmDuplicate?: boolean }, now: Date = new Date()): Result {
  const sha = String(i.sha256 ?? '');
  if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, error: '信件代碼格式不對' };
  const mail = db.prepare('SELECT kind FROM emails WHERE sha256 = ? LIMIT 1').get(sha) as Row | undefined;
  if (!mail) return { ok: false, error: '找不到這封信' };
  if (mail.kind === 'resume') return { ok: false, error: '這封信已經是履歷' };
  if (mail.kind === 'job_expiry_reminder') return { ok: false, error: '職缺到期提醒不是履歷，不能轉入' };
  if (db.prepare('SELECT 1 FROM resume_as_mail WHERE sha256 = ?').get(sha)) return { ok: false, error: '這封信是從履歷退回的，請按「改回履歷」' };
  const v = {
    name: String(i.name ?? '').trim(), phone: String(i.phone ?? '').trim(), email: String(i.email ?? '').trim(),
    jobCode: String(i.jobCode ?? '').trim(), channel: String(i.channel ?? '').trim(), reason: String(i.reason ?? '').trim(),
  };
  if (!v.name) return { ok: false, error: '請填姓名' };
  if (!v.phone && !v.email) return { ok: false, error: '電話與 Email 至少要填一個（用來辨識是不是同一人）' };
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) return { ok: false, error: 'Email 格式不對' };
  if (!JOBS.some((j) => j.code === v.jobCode)) return { ok: false, error: '請選應徵職缺' };
  if (!(CHANNELS as string[]).includes(v.channel)) return { ok: false, error: '請選管道' };
  if (!v.reason) return { ok: false, error: '請填理由（為什麼判斷這封是履歷）' };
  if (v.name.length > 60 || v.phone.length > 40 || v.email.length > 200 || v.reason.length > 1000) return { ok: false, error: '內容太長' };
  // 電話或 Email 與既有應徵者相同：先回給畫面讓專員確認或取消（確認後帶 confirmDuplicate 再送一次）
  const dups = findExistingApplicants(db, sha, v.phone, v.email);
  if (dups.length && i.confirmDuplicate !== true) return { ok: false, error: '電話或 Email 與既有應徵者相同，請確認是否仍要轉入', duplicates: dups };
  const at = now8(now);
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT OR REPLACE INTO mail_as_resume (sha256, name, phone, email, job_code, channel, reason, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(sha, v.name, v.phone, v.email, v.jobCode, v.channel, v.reason, at);
    db.prepare('INSERT INTO mail_as_resume_log (sha256, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)')
      .run(sha, 'convert', JSON.stringify({ name: v.name, phone: v.phone, email: v.email, jobCode: v.jobCode, channel: v.channel, ...(dups.length ? { duplicateConfirmed: dups.map((d) => `${d.name}（${d.jobTitle}，${d.by}相同）`) } : {}) }), v.reason, at);
    db.prepare('DELETE FROM mail_trash WHERE sha256 = ?').run(sha); // 從垃圾桶轉入的，一併移出垃圾桶
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

export function undoManualResume(db: DatabaseSync, sha: string, reason: string, now: Date = new Date()): Result {
  const r = db.prepare('SELECT * FROM mail_as_resume WHERE sha256 = ?').get(sha) as Row | undefined;
  if (!r) return { ok: false, error: '這封信沒有被人工轉成履歷' };
  if (!reason.trim()) return { ok: false, error: '請填理由（為什麼改回無法判斷）' };
  const at = now8(now);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM mail_as_resume WHERE sha256 = ?').run(sha);
    db.prepare('INSERT INTO mail_as_resume_log (sha256, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)')
      .run(sha, 'undo', JSON.stringify({ name: r.name, jobCode: r.job_code }), reason.trim(), at);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

export interface ConvertedRow { sha256: string; file: string; subject: string; name: string; phone: string; email: string; jobCode: string; jobTitle: string; channel: string; reason: string; decidedAt: string; applied: boolean }

/** 已人工轉成履歷的信（applied=false：信件副本不在了或尚未重新匯入）。 */
export function listManualResumes(db: DatabaseSync): ConvertedRow[] {
  const rows = db.prepare(`SELECT m.*, e.file, e.subject, e.kind FROM mail_as_resume m LEFT JOIN emails e ON e.sha256 = m.sha256 ORDER BY m.decided_at DESC`).all() as Row[];
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.sha256 as string) && seen.add(r.sha256 as string)).map((r) => ({
    sha256: r.sha256 as string, file: (r.file as string) ?? '', subject: (r.subject as string) ?? '', name: r.name as string, phone: r.phone as string, email: r.email as string,
    jobCode: r.job_code as string, jobTitle: JOBS.find((j) => j.code === r.job_code)?.title ?? '', channel: r.channel as string, reason: r.reason as string,
    decidedAt: r.decided_at as string, applied: r.kind === 'resume',
  }));
}

// ---------------------------------------------------------------- #44 履歷退回無法判別（2026-12-08 依使用者要求）
// 系統自動認成履歷、但其實不是（例如廣告）的信：專員填理由退回，存在 resume_as_mail（sha256 為鍵，人工表，永不 drop），
// 在「匯入時」（去重之前）套用，所以重新匯入不會變回履歷；可「改回履歷」（也要理由），兩者都記 resume_as_mail_log。
// 只處理系統自動認出的履歷；人工轉入的履歷請用原本的「改回」。退回後該人的覆核紀錄留在人工表裡，改回履歷時會再對上。

export function loadReturnedResumes(db: DatabaseSync): Map<string, string> {
  return new Map((db.prepare('SELECT sha256, reason FROM resume_as_mail').all() as Row[]).map((r) => [r.sha256 as string, r.reason as string]));
}

/** 匯入流程用：專員退回的履歷改成「無法判斷」的信（列在郵件匣）。 */
export function applyReturnedResumes(results: IngestResult[], map: Map<string, string>): IngestResult[] {
  return results.map((r) => {
    const reason = map.get(r.sha256);
    if (reason === undefined || r.kind !== 'resume') return r;
    return {
      ...r, kind: 'unknown', submission: undefined,
      notice: { type: 'unknown', senderName: r.submission?.name ?? '', senderEmail: r.fromAddr, summary: `招募專員從履歷退回：${r.subject}` },
    };
  });
}

export function returnResume(db: DatabaseSync, sha: string, reason: string, now: Date = new Date()): Result {
  if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, error: '信件代碼格式不對' };
  const row = db.prepare('SELECT e.kind, s.name FROM emails e LEFT JOIN submissions s ON s.file = e.file WHERE e.sha256 = ? LIMIT 1').get(sha) as Row | undefined;
  if (!row) return { ok: false, error: '找不到這封信' };
  if (row.kind !== 'resume') return { ok: false, error: '這封信已經不是履歷' };
  if (db.prepare('SELECT 1 FROM mail_as_resume WHERE sha256 = ?').get(sha)) return { ok: false, error: '這封是人工轉入的履歷，請到「郵件匣」的「人工履歷」按「改回」' };
  const why = String(reason ?? '').trim();
  if (!why) return { ok: false, error: '請填理由（為什麼這封不是履歷）' };
  if (why.length > 1000) return { ok: false, error: '理由太長' };
  const at = now8(now);
  db.exec('BEGIN');
  try {
    db.prepare('INSERT OR REPLACE INTO resume_as_mail (sha256, name, reason, decided_at) VALUES (?, ?, ?, ?)').run(sha, (row.name as string) ?? '', why, at);
    db.prepare('INSERT INTO resume_as_mail_log (sha256, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)').run(sha, 'return', JSON.stringify({ name: row.name ?? '' }), why, at);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

export function undoReturnResume(db: DatabaseSync, sha: string, reason: string, now: Date = new Date()): Result {
  const r = db.prepare('SELECT * FROM resume_as_mail WHERE sha256 = ?').get(sha) as Row | undefined;
  if (!r) return { ok: false, error: '這封信沒有被退回' };
  const why = String(reason ?? '').trim();
  if (!why) return { ok: false, error: '請填理由（為什麼改回履歷）' };
  if (why.length > 1000) return { ok: false, error: '理由太長' };
  const at = now8(now);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM resume_as_mail WHERE sha256 = ?').run(sha);
    db.prepare('INSERT INTO resume_as_mail_log (sha256, action, detail, reason, logged_at) VALUES (?, ?, ?, ?, ?)').run(sha, 'undo', JSON.stringify({ name: r.name }), why, at);
    db.prepare('DELETE FROM mail_trash WHERE sha256 = ?').run(sha); // 在垃圾桶裡改回的，一併移出
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}
