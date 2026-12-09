// 自薦信（純文字）與內推 Word 履歷：格式不固定，以規則盡量結構化，抓不到的原文保留並警示。
import type { Submission } from '../types.ts';
import { maskSensitive } from '../lib/sensitive.ts';
import { docxToText } from '../lib/text.ts';
import { blankSubmission, extractUrls, makeExperience, splitCompanyTitle } from './common.ts';
import type { ExpInput } from './common.ts';

const END_WORDS = /^(現在|至今|迄今|仍在職)$/;

/** 自傳與敘述文字整段保存前，逐行遮蔽敏感欄位（性別、年齡、生日、婚姻、身高體重、國籍等；2026-12-09：原本自薦信最後一段整段存成自傳，沒有遮蔽）。 */
function scrubSensitive(s: Submission): Submission {
  for (const k of ['autobiography', 'freeTextExperience'] as const) {
    const before = s[k] ?? '';
    const after = before.split('\n').map(maskSensitive).join('\n');
    if (after !== before) { s[k] = after; if (!s.sensitiveRemoved.includes('自傳／敘述中的敏感欄位（已遮蔽）')) s.sensitiveRemoved.push('自傳／敘述中的敏感欄位（已遮蔽）'); }
  }
  return s;
}

function field(text: string, label: string): string {
  const m = new RegExp(`^${label}[:：]\\s*(.+)$`, 'm').exec(text);
  return m ? m[1].trim() : '';
}

/** 自薦信：標題「應徵○○－姓名」，內文為半結構化文字或純敘述。 */
export function parseSelfPitch(subject: string, body: string): Submission {
  const s = blankSubmission('自薦');
  const sm = /^(?:Re:\s*)?應徵\s*(.+?)\s*[－-]\s*(\S+)\s*$/.exec(subject.replace(/\s+/g, ' ').trim());
  s.jobTitleRaw = sm?.[1] ?? subject;
  s.name = sm?.[2] ?? '';
  s.phone = field(body, '手機') || (/(0\d{2,3}-?\d{3}-?\d{3,4})/.exec(body)?.[1] ?? '');
  s.email = field(body, 'Email');
  const loc = field(body, '居住地'); // 例：新北市，兩週內可上班。
  if (loc) {
    const m = /^(.+?)[，,]\s*(.+?)可上班/.exec(loc);
    s.residence = m ? m[1] : loc;
    s.availableDate = m ? m[2] : '';
  } else {
    const m = /目前住(?:在)?(\S+?)[，,。]\s*(\S+?)可以?上班/.exec(body);
    if (m) { s.residence = m[1]; s.availableDate = m[2]; }
  }
  s.desiredSalary = field(body, '期望待遇');
  const edu = field(body, '學歷');
  if (edu) s.education.push(edu);
  s.skills = field(body, '專長');
  const further = field(body, '進修');
  if (further) s.skills += `${s.skills ? '；' : ''}[進修] ${further}`;
  s.portfolioUrls = extractUrls(body);

  // 經歷區塊：以「・」開頭的項目
  const lines = body.split(/\r?\n/);
  let cur: ExpInput | null = null;
  let any = false;
  const flush = () => { if (cur) s.experiences.push(makeExperience(cur)); cur = null; };
  for (const line of lines) {
    const m = /^[・•]\s*(\d{4}\/\d{2})\s*[～~-]\s*(現在|至今|迄今|\d{4}\/\d{2})\s+(.+)$/.exec(line.trim());
    if (m) {
      flush();
      any = true;
      const ongoing = END_WORDS.test(m[2]);
      const parts = m[3].split('　').map((x) => x.trim()).filter(Boolean);
      let company: string, title: string;
      if (parts.length >= 2) { company = parts[0]; title = parts.slice(1).join(' '); }
      else { const ct = splitCompanyTitle(m[3]); company = ct.company; title = ct.title; }
      // 職稱後括號標示的工作性質：「正職」與「全職」同義，都算明載正職（否則寫「正職」的會被當成未註明）
      const TYPE_TAG = /[（(]\s*(兼職|全職|正職|實習|工讀)\s*[）)]\s*$/;
      const dt = TYPE_TAG.exec(title);
      cur = {
        company, title: title.replace(TYPE_TAG, '').trim(), start: m[1], end: ongoing ? null : m[2], ongoing,
        declaredType: dt ? (dt[1] === '全職' || dt[1] === '正職' ? dt[1] : dt[1] === '實習' ? '實習' : '兼職') : null, industry: null, duties: '', evidence: line.trim(),
      };
      continue;
    }
    // 編號行也算工作內容（從 PDF 擷取的文字會丟掉縮排）
    if (cur && (/^\s+\S/.test(line) || /^\d+[.、)]\s*\S/.test(line.trim()))) cur.duties += `${cur.duties ? '\n' : ''}${line.trim()}`;
    else if (cur && line.trim() === '') flush();
  }
  flush();
  // 自傳／其餘敘述：聯絡資料行之後的段落
  const tail = body.split(/期望待遇[:：].*\n/)[1];
  if (tail) s.autobiography = tail.replace(/\n\s*\S{2,4}\s*$/, '').trim();
  if (!any) {
    s.freeTextExperience = body.trim();
    s.warnings.push('自薦信經歷為敘述文字，無法逐段結構化，年資需人工確認');
  }
  return scrubSensitive(s);
}

/** 內推：信件本文很短，履歷在 Word 附件。 */
export function parseReferralDocx(data: Buffer): Submission {
  return parseReferralText(docxToText(data));
}

/** 內推履歷範本（Word 表格版型）的文字版：以換行／定位符號切成記號，找「標籤 → 下一個記號」。 */
export function parseReferralText(text: string): Submission {
  const s = blankSubmission('內推');
  const toks = text.split(/[\n\t]+/).map((t) => t.trim()).filter(Boolean);
  s.name = toks[0] ?? '';
  const after = (label: string): string => {
    const i = toks.indexOf(label);
    return i >= 0 ? (toks[i + 1] ?? '') : '';
  };
  s.email = after('E-mail');
  s.phone = after('聯絡電話');
  s.residence = after('居住地');
  s.availableDate = after('可上班日');
  s.desiredSalary = after('期望待遇');
  s.driverLicense = after('持有駕照');
  const edu = after('最高學歷');
  if (edu) s.education.push(edu);
  const wi = toks.indexOf('工作經歷');
  const ei = toks.findIndex((t, k) => k > wi && /^(專長技能|自傳)$/.test(t));
  const block = wi >= 0 ? toks.slice(wi + 1, ei > 0 ? ei : undefined) : [];
  let cur: ExpInput | null = null;
  const flush = () => { if (cur) s.experiences.push(makeExperience(cur)); cur = null; };
  let expectIndustry = false;
  for (const t of block) {
    const m = /^(.+?)｜(.+?)\s+(\d{4}\/\d{2})\s*[–-]\s*(至今|現在|\d{4}\/\d{2})$/.exec(t);
    if (m) {
      flush();
      const ongoing = END_WORDS.test(m[4]);
      cur = { company: m[2].trim(), title: m[1].trim(), start: m[3], end: ongoing ? null : m[4], ongoing, declaredType: null, industry: null, duties: '', evidence: t };
      expectIndustry = true;
      continue;
    }
    if (!cur) continue;
    if (expectIndustry && /｜/.test(t)) { cur.industry = t.split('｜')[0]; expectIndustry = false; continue; }
    cur.duties += `${cur.duties ? '\n' : ''}${t}`;
  }
  flush();
  const si = toks.indexOf('專長技能');
  if (si >= 0) {
    s.skills = toks[si + 1] ?? '';
    const rest = toks.slice(si + 2);
    s.languages = rest.filter((t) => /^(英文|日文)[:：]/.test(t)).join('；');
    s.certs = (rest.find((t) => /^證照[:：]/.test(t)) ?? '').replace(/^證照[:：]/, '');
  }
  const ai = toks.indexOf('自傳');
  if (ai >= 0) s.autobiography = toks.slice(ai + 1).join('\n');
  if (!s.experiences.length) s.warnings.push('內推 Word：未解析到工作經歷');
  return scrubSensitive(s);
}

/**
 * 附件（PDF、txt、html…）擷取出來的履歷文字。版面不固定：先試內推 Word 範本的版型，
 * 抓不到姓名與聯絡方式就改用「標籤：內容」格式。一律附上警示，提醒欄位要人工核對。subject 用來取姓名與職缺。
 */
export function parseAttachmentText(subject: string, text: string, channel: Submission['channel']): Submission {
  const viaTemplate = parseReferralText(text);
  let s: Submission;
  if (viaTemplate.name && viaTemplate.experiences.length && (viaTemplate.phone || viaTemplate.email)) s = viaTemplate;
  else {
    s = parseSelfPitch(subject, text);
    // PDF 的第一行通常是姓名
    if (!s.name) {
      const first = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (first && first.length <= 8 && !/[:：]/.test(first)) s.name = first;
    }
  }
  s.channel = channel;
  s.warnings.push('履歷內容來自附件文字，版面不固定，欄位請人工核對');
  return s;
}
