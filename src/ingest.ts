// 單封信 → 分類（履歷／非履歷）→ 各管道解析 → 轉寄還原 → 統一格式
import { readFileSync } from 'node:fs';
import type { EmailKind, Submission } from './types.ts';
import { parseEml } from './lib/mime.ts';
import type { ParsedMail } from './lib/mime.ts';
import { dateToIsoTaipei, htmlToLines, isoTaipei } from './lib/text.ts';
import { extractAttachment } from './lib/attachments.ts';
import { matchJob } from './lib/jobs.ts';
import { UPLOAD_FROM } from './lib/resume-file.ts';
import { fillFromLabels } from './manual-resume.ts';
import { parseA, parseB } from './parsers/jobbank.ts';
import { parseC, parseD } from './parsers/platforms.ts';
import { parseAttachmentText, parseReferralDocx, parseSelfPitch } from './parsers/freetext.ts';
import { blankSubmission, scanInjection } from './parsers/common.ts';
import { POLICY } from './policy.ts';
import { SENDERS, inDomains } from './senders.ts';

export interface Notice {
  type: EmailKind;
  summary: string;
  senderName: string;
  senderEmail: string;
}

export interface IngestResult {
  file: string;
  sha256: string;
  subject: string;
  fromAddr: string;
  mailDate: string | null;
  kind: EmailKind;
  submission?: Submission;
  notice?: Notice;
}

const COMPANY_DOMAIN = '@company.example.com';
const CHANNEL_BY_DOMAIN: Array<[RegExp, 'A' | 'B' | 'C' | 'D']> = [
  [/@bank-a\./, 'A'], [/@bank-b\./, 'B'], [/@parttime-c\./, 'C'], [/@talent-d\./, 'D'],
];

const isCompany = (addr: string): boolean => addr.toLowerCase().endsWith(COMPANY_DOMAIN) || inDomains(addr, SENDERS.company);
/** 寄件者屬於哪個版面：內建範例網域，或專員在「系統」分頁填的網域（custom）。 */
function channelOf(addr: string): { chan: 'A' | 'B' | 'C' | 'D'; custom: boolean } | null {
  const builtin = CHANNEL_BY_DOMAIN.find(([re]) => re.test(addr))?.[1];
  if (builtin) return { chan: builtin, custom: false };
  const added = (['A', 'B', 'C', 'D'] as const).find((k) => inDomains(addr, SENDERS[k]));
  return added ? { chan: added, custom: true } : null;
}

/** 寄件者是人力銀行等平台、公司自己的信箱，或 noreply 一類的系統信箱（不是應徵者本人）。「轉成履歷」預填 Email 時不採用這些地址（2026-12-09 驗收第 2 項）。 */
export function isSystemSender(addr: string): boolean {
  const a = (addr ?? '').trim().toLowerCase();
  if (!a || !a.includes('@') || a === UPLOAD_FROM) return true;
  if (isCompany(a) || channelOf(a)) return true;
  return /^(no-?reply|do-?not-?reply|donotreply|notify|notification|notifications|system|mailer-daemon|postmaster|bounce|service|news(letter)?)([._+-]|@)/.test(a);
}

interface Forward {
  origAddr: string;
  origDate: string | null;
  origDateRaw: string;
}

/** 同事轉寄信：還原原寄件者與原投遞時間（不是轉寄時間）。 */
function unwrapForward(mail: ParsedMail, lines: string[]): Forward | null {
  if (!isCompany(mail.fromAddr)) return null;
  if (!/^(轉寄|FW|FWD)\s*[:：]/i.test(mail.subject.trim())) return null;
  const text = lines.join('\n');
  const from = /寄件者[:：]\s*.*?<([^>]+)>/.exec(text);
  const d = /寄件日期[:：]\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s*(上午|下午)?\s*(\d{1,2}):(\d{2})/.exec(text);
  let origDate: string | null = null;
  if (d) {
    let h = +d[5];
    if (d[4] === '下午' && h < 12) h += 12;
    if (d[4] === '上午' && h === 12) h = 0;
    origDate = isoTaipei(+d[1], +d[2], +d[3], h, +d[6]);
  }
  return { origAddr: (from?.[1] ?? '').toLowerCase(), origDate, origDateRaw: d?.[0] ?? '' };
}

/**
 * 回信只留「新寫的部分」：去掉 > 開頭的引用行，以及「…寫道：」「wrote:」「-----Original Message-----」「原始郵件」之後的舊信內容。
 * 用來判斷詢問信：應徵者回信問「有沒有收到履歷」時常附上原信全文，不能因為引用裡有學歷、經歷就當成新履歷。
 */
export function stripQuoted(text: string): string {
  const out: string[] = [];
  for (const l of text.split(/\r?\n/)) {
    if (/^\s*-{2,}\s*(original message|原始郵件|原始訊息|轉寄的郵件)/i.test(l) || /(寫道|wrote)\s*[:：]\s*$/i.test(l)) break;
    if (out.some((x) => x.trim()) && /^\s*(寄件者|from)\s*[:：]/i.test(l)) break; // 新內容之後接著的舊信標頭
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n');
}
/** 詢問是否收到履歷的字句（只看新寫的部分）。 */
export const INQUIRY = /有收到|是否收到|收到了嗎|收到我的|確認.{0,10}(收到|履歷)|請問.{0,20}履歷/;
const RESUME_MARK = /學歷|工作經歷|專長/;

function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

export function ingestFile(path: string): IngestResult {
  const mail = parseEml(readFileSync(path));
  const file = path.replace(/^.*[\\/]/, '');
  const html = mail.textHtml;
  const lines = html ? htmlToLines(html) : mail.textPlain.split(/\r?\n/).filter((l) => l.trim());
  const base = {
    file, sha256: mail.sha256, subject: mail.subject, fromAddr: mail.fromAddr,
    mailDate: mail.date ? dateToIsoTaipei(mail.date) : null,
  };
  const subj = mail.subject.replace(/\s+/g, ' ').trim();

  // 1. 非履歷：平台職缺到期提醒
  if (/職缺提醒|到期下架/.test(subj)) {
    const t = lines.join(' ');
    const m = /職缺「(.+?)」將於\s*([\d/]+)\s*到期下架.*?共有\s*(\d+)\s*位應徵者，其中\s*(\d+)\s*位尚未讀取/.exec(t);
    return {
      ...base, kind: 'job_expiry_reminder',
      notice: {
        type: 'job_expiry_reminder', senderName: mail.fromName, senderEmail: mail.fromAddr,
        summary: m ? `職缺「${m[1]}」將於 ${m[2]} 到期下架；目前 ${m[3]} 位應徵者，其中 ${m[4]} 位尚未讀取。需決定是否延長刊登。` : subj,
      },
    };
  }

  // 直接匯入的 PDF／Word 履歷檔：不猜內容，交給專員「轉成履歷」
  if (mail.fromAddr.toLowerCase() === UPLOAD_FROM)
    return { ...base, kind: 'unknown', notice: { type: 'unknown', senderName: '匯入的檔案', senderEmail: '', summary: `${subj}（請按「轉成履歷」確認欄位）` } };

  // 2. 轉寄還原
  const fwd = unwrapForward(mail, lines);
  const senderAddr = fwd ? fwd.origAddr : mail.fromAddr;
  const route = channelOf(senderAddr);
  const chan = route?.chan;
  const plain = mail.textPlain;

  let sub: Submission | null = null;
  const bodyForScan = lines.join('\n');
  if (chan === 'A') sub = parseA(html);
  else if (chan === 'B') sub = parseB(html);
  else if (chan === 'C') sub = parseC(html);
  else if (chan === 'D') sub = parseD(html);
  else if (!fwd && /^內推/.test(subj)) {
    // 內推：履歷在附件（Word 範本、PDF、文字檔…）。附件讀不出來也不能默默丟掉這個人，要留下紀錄並警示
    const jobText = subj.replace(/^內推[｜|]\s*/, '');
    const nm = /^(.+?)\s+(\S+)$/.exec(jobText);
    const atts = mail.attachments.map((a) => ({ a, r: extractAttachment(a.filename ?? '', a.contentType, a.data) }));
    const docx = atts.find((x) => x.r.kind === 'Word' && x.r.status === 'ok');
    const usable = docx ?? atts.find((x) => x.r.status === 'ok');
    if (docx) {
      sub = parseReferralDocx(docx.a.data);
      sub.securityFlags.push(...scanInjection(docx.r.text).hits.map((h) => `Word 履歷內疑似夾帶指令，已忽略：${h}`));
    } else if (usable) {
      const inj = scanInjection(usable.r.text);
      sub = parseAttachmentText(`應徵${nm?.[1] ?? jobText}－${nm?.[2] ?? ''}`, inj.cleaned, '內推');
      sub.securityFlags.push(...inj.hits.map((h) => `${usable.r.kind}附件內疑似夾帶指令，已忽略：${h}`));
    } else {
      sub = blankSubmission('內推');
      sub.name = nm?.[2] ?? '';
      sub.warnings.push(atts.length ? '內推信的附件都無法擷取履歷文字，請人工檢視原檔' : '內推信沒有附件，沒有履歷內容');
    }
    for (const x of atts) if (x !== usable) sub.warnings.push(`附件「${x.r.name}」（${x.r.kind}）${x.r.status === 'ok' ? '已讀取但未採用' : `無法擷取文字：${x.r.message}`}`);
    sub.forwardedBy = `內推人：${mail.fromName}`;
    sub.jobTitleRaw = jobText;
  } else if (!fwd && /^(Re:\s*)?應徵/i.test(subj)) {
    // 本文是履歷？還是詢問信？只看新寫的部分（回信常附上原信全文，引用裡的學歷、經歷不算）：
    // 新寫的部分沒有履歷內容、也沒有讀得出文字的附件，且是回信或寫了詢問字句 → 詢問信，不新增候選人
    const fresh = stripQuoted(plain);
    const hasAtt = mail.attachments.some((a) => extractAttachment(a.filename ?? '', a.contentType, a.data).status === 'ok');
    if ((/^Re:/i.test(subj) || INQUIRY.test(fresh)) && !RESUME_MARK.test(fresh) && !hasAtt) {
      const who = /^Re:\s*應徵.+?[－-]\s*(\S+)/i.exec(subj)?.[1] ?? mail.fromName;
      return {
        ...base, kind: 'candidate_inquiry',
        notice: {
          type: 'candidate_inquiry', senderName: who, senderEmail: mail.fromAddr,
          summary: `${who} 來信詢問先前寄出的履歷是否收到（內文：「${fresh.replace(/\s+/g, ' ').trim().slice(0, 60)}」）。不是新履歷，請回覆確認收件。`,
        },
      };
    }
    // 本文沒有履歷內容（只有「附上履歷」）時，改讀附件；本文有履歷就用本文，附件只提醒
    const atts = mail.attachments.map((a) => ({ a, r: extractAttachment(a.filename ?? '', a.contentType, a.data) }));
    const bodyHasResume = RESUME_MARK.test(fresh);
    const usable = bodyHasResume ? undefined : atts.find((x) => x.r.status === 'ok');
    if (usable) {
      const inj = scanInjection(usable.r.text);
      sub = parseAttachmentText(subj, inj.cleaned, '自薦');
      sub.securityFlags.push(...inj.hits.map((h) => `${usable.r.kind}附件內疑似夾帶指令，已忽略：${h}`));
    } else {
      const inj = scanInjection(plain);
      sub = parseSelfPitch(subj, inj.cleaned);
      sub.securityFlags.push(...inj.hits.map((h) => `信件內文夾帶「系統附註／指令」，已忽略、未採用，請人工留意：${h}`));
    }
    if (!sub.email) { sub.email = mail.fromAddr; sub.warnings.push('內文未寫 Email，以寄件地址代替'); }
    for (const x of atts) if (x !== usable) sub.warnings.push(`附件「${x.r.name}」（${x.r.kind}）${x.r.status === 'ok' ? '已讀取但未採用（信件本文已有履歷內容）' : `無法擷取文字：${x.r.message}`}`);
  }

  if (!sub) {
    const looksInquiry = !fwd && INQUIRY.test(stripQuoted(plain || lines.join('\n')) + subj);
    if (looksInquiry)
      return { ...base, kind: 'candidate_inquiry', notice: { type: 'candidate_inquiry', senderName: mail.fromName, senderEmail: mail.fromAddr, summary: `${mail.fromName} 來信詢問：${subj}` } };
    return {
      ...base, kind: 'unknown',
      notice: { type: 'unknown', senderName: mail.fromName, senderEmail: mail.fromAddr, summary: `無法判斷類型：${subj}` },
    };
  }

  // 版面和範例不同的 A／B 信：改依欄位名稱補讀（寄件者辨識不變：不認得的寄件者仍列無法判別）
  if (chan === 'A' || chan === 'B') fillFromLabels(path, sub);

  // 專員自己加的網域：版面不一定和該解析器相同，讀不到姓名或聯絡方式就不建立空白履歷，改列無法判別讓人處理
  if (route?.custom && (!sub.name || (!sub.phone && !sub.email))) {
    return {
      ...base, kind: 'unknown',
      notice: { type: 'unknown', senderName: mail.fromName, senderEmail: mail.fromAddr, summary: `寄件網域已設定為 ${route.chan} 版面，但讀不出姓名或聯絡方式（版面不同）：${subj}` },
    };
  }

  // 3. 共通後處理
  const inj = ['A', 'B', 'C', 'D'].includes(chan ?? '') ? scanInjection(bodyForScan) : { hits: [] as string[] };
  sub.securityFlags.push(...inj.hits.map((h) => `信件內疑似夾帶指令，已忽略：${h}`));
  sub.mailDate = base.mailDate;
  if (fwd) sub.forwardedBy = `同事轉寄：${mail.fromName}（轉寄時間 ${base.mailDate ?? '?'}）`;

  const parserTime = sub.receivedAt;
  if (fwd?.origDate) {
    if (parserTime && dayOf(parserTime) !== dayOf(fwd.origDate)) sub.warnings.push(`轉寄信內原寄件日期（${dayOf(fwd.origDate)}）與履歷內投遞日期（${dayOf(parserTime)}）不同`);
    sub.receivedAt = fwd.origDate;
    sub.receivedAtSource = `轉寄信內原寄件日期（${fwd.origDateRaw}），非轉寄時間`;
  } else if (!parserTime || sub.channel === 'D人才網' || sub.channel === '內推' || sub.channel === '自薦') {
    sub.receivedAt = base.mailDate ?? '';
    sub.receivedAtSource = '信件標頭 Date';
  } else if (sub.channel === 'A人力銀行' && POLICY.time.aSource === 'notice' && base.mailDate) { // 規則設定（第 6 題）
    sub.receivedAt = base.mailDate;
    sub.receivedAtSource = `信件標頭 Date（依規則設定用通知信時間；應徵快照 ${parserTime}）`;
  } else if (sub.channel === 'B人力銀行' && POLICY.time.bFill && base.mailDate && dayOf(base.mailDate) === dayOf(parserTime)) {
    sub.receivedAt = base.mailDate;
    sub.receivedAtSource = 'B 信件標頭 Date（與應徵日期相符，補上時分）';
  } else if (base.mailDate && Math.abs(Date.parse(base.mailDate) - Date.parse(parserTime)) > 5 * 60_000 && sub.channel === 'A人力銀行') {
    sub.warnings.push(`A 應徵快照時間（${parserTime}）與信件標頭時間（${base.mailDate}）不一致，暫以應徵快照為準（規則 Q23 待確認）`);
  }
  if (!sub.receivedAt) sub.warnings.push('無法取得投遞時間');

  sub.jobCode = matchJob(sub.jobTitleRaw) ?? matchJob(subj);
  if (!sub.jobCode) sub.warnings.push(`無法對應職缺：「${sub.jobTitleRaw || subj}」`);
  for (const [k, v] of [['姓名', sub.name], ['電話', sub.phone], ['Email', sub.email]] as const) if (!v) sub.warnings.push(`缺少${k}`);
  if (sub.channel !== 'C打工平台' && !sub.experiences.length && !sub.freeTextExperience) sub.warnings.push('未解析到工作經歷');
  return { ...base, kind: 'resume', submission: sub };
}
