// C 打工平台（只有基本資料與篩選題答案）、D 人才網（經歷常只寫年份）
import type { Submission } from '../types.ts';
import { htmlToLines, isoTaipei } from '../lib/text.ts';
import { addSensitive, blankSubmission, makeExperience } from './common.ts';
import { POLICY } from '../policy.ts';

export function parseC(html: string): Submission {
  const s = blankSubmission('C打工平台');
  const lines = htmlToLines(html).map((l) => l.replace(/\s*\|\s*$/, '').trim());
  const t = lines.map((l) => /(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})/.exec(l)).find((m) => m && /C打工平台/.test(m.input));
  if (t) {
    s.receivedAt = isoTaipei(+t[1], +t[2], +t[3], +t[4], +t[5]);
    s.receivedAtSource = 'C 平台信內時間';
  }
  const ni = lines.findIndex((l) => /應徵您的職缺「/.test(l));
  if (ni < 0) {
    s.warnings.push('C 打工平台：找不到應徵者區塊，格式可能改變');
    return s;
  }
  const m = /^(.+?)\s*應徵您的職缺「(.+?)」/.exec(lines[ni]);
  s.name = (m?.[1] ?? '').trim();
  s.jobTitleRaw = m?.[2] ?? '';
  // 之後依序：生日+性別、電話、Email、居住地
  let i = ni + 1;
  if (lines[i] === s.name) i++; // 句子之後會再重複一行姓名
  const birth = /^\d{4}\/\d{2}\/\d{2}\s*(男|女)?/;
  if (birth.test(lines[i] ?? '')) { addSensitive(s, '生日', '性別'); i++; }
  if (/^\+?\d[\d\s-]{7,}$/.test(lines[i] ?? '')) { s.phone = lines[i]; i++; }
  if (/@/.test(lines[i] ?? '')) { s.email = lines[i]; i++; }
  if (lines[i] && !/^自我介紹/.test(lines[i])) { s.residence = lines[i]; i++; }
  const intro = lines.findIndex((l, k) => k >= i && l.startsWith('自我介紹'));
  const q = lines.findIndex((l, k) => k > intro && /固定可排班/.test(l));
  const end = lines.findIndex((l, k) => k > q && /立即回覆|此信件透過/.test(l));
  if (intro >= 0) s.selfIntro = lines.slice(intro + 1, q > 0 ? q : undefined).join('\n').trim();
  if (q >= 0) s.screeningAnswer = lines.slice(q + 1, end > 0 ? end : undefined).join('\n').trim();
  s.warnings.push('C 打工平台無工作經歷資料，需電話確認');
  return s;
}

export function parseD(html: string): Submission {
  const s = blankSubmission('D人才網');
  const lines = htmlToLines(html).map((l) => l.replace(/\s*\|\s*$/, '').trim());
  const get = (re: RegExp): string => {
    for (const l of lines) { const m = re.exec(l); if (m) return m[1].trim(); }
    return '';
  };
  s.jobTitleRaw = get(/^職缺名稱：\s*(.+)$/);
  const noteIdx = lines.findIndex((l) => /^．?\s*由於外籍求職者/.test(l));
  if (noteIdx >= 0) {
    s.name = lines[noteIdx + 1] ?? '';
    const en = lines[noteIdx + 2] ?? '';
    if (/^[A-Za-z .'-]+$/.test(en)) s.warnings.push('D 人才網：同時有中文姓名與英文姓名，已以中文姓名為準');
  }
  if (/國籍[:：]/.test(lines.join('\n'))) addSensitive(s, '國籍');
  if (/身份別[:：]/.test(lines.join('\n'))) addSensitive(s, '身份別');
  if (/出生日期[:：]/.test(lines.join('\n'))) addSensitive(s, '出生日期');
  s.driverLicense = get(/^駕照[:：]\s*(.*)$/);
  s.employmentStatus = get(/^就業狀態[:：]\s*(.+)$/);
  s.phone = get(/聯絡方式電話[:：]\s*(.+)$/);
  s.email = get(/^Email[:：]\s*(\S+)/);
  s.desiredLocation = get(/^希望工作地[:：]\s*(.+)$/);
  // D 無居住地欄位，僅有希望工作地。人資規則選項（第 13 題）：預設改看希望工作地；選「當作沒寫」時留空
  if (POLICY.flags.dResidence === 'desired') s.residence = s.desiredLocation;
  s.availableDate = get(/^可到職日[:：]\s*(.+)$/);
  s.desiredSalary = get(/^希望待遇[:：]\s*(.+)$/);
  const edu = get(/^學歷(?![^\s]*：)(.+)$/);
  if (edu) s.education.push(edu);
  else if (noteIdx >= 0 && lines[noteIdx + 3]) s.education.push(lines[noteIdx + 3]);
  s.skills = get(/^技能專長(.+)$/);
  const li = lines.findIndex((l) => l.startsWith('語言能力'));
  if (li >= 0) s.languages = [lines[li].replace(/^語言能力/, ''), lines[li + 1] ?? ''].filter(Boolean).join('；');
  s.autobiography = get(/^自傳與備註(.+)$/);
  s.warnings.push(POLICY.flags.dResidence === 'desired' ? 'D 人才網：無居住地欄位，通勤判斷以希望工作地為準時需人工確認' : 'D 人才網：無居住地欄位，依人資規則選項當作沒寫居住地');

  // 工作經驗：「Taiwan－公司 ：職稱 (2022年)」後接工作內容，可能多段連在一起
  const wi = lines.findIndex((l) => l.startsWith('工作經驗'));
  const si = lines.findIndex((l, k) => k > wi && l.startsWith('技能專長'));
  if (wi >= 0) {
    const block = [lines[wi].replace(/^工作經驗/, ''), ...lines.slice(wi + 1, si > 0 ? si : undefined)].join('\n');
    const re = /(?:[^－\s：]+)－\s*([^：\n]+?)\s*：\s*([^(（\n]+?)\s*[（(](\d{4})年[）)]/g;
    const hits = [...block.matchAll(re)];
    hits.forEach((h, k) => {
      const next = hits[k + 1]?.index ?? block.length;
      const duties = block.slice((h.index ?? 0) + h[0].length, next).replace(/[。\s]+$/, '').trim();
      s.experiences.push(
        makeExperience({
          company: h[1].trim(), title: h[2].trim(), start: h[3], end: null,
          ongoing: false, declaredType: null, industry: null, duties, evidence: h[0].trim(),
        }),
      );
    });
    if (!hits.length) s.freeTextExperience = block;
    // D 的年份通常是起始年；結束年無法確定，不推算
    for (const e of s.experiences) e.notes.push('D 人才網只寫一個年份，無法判斷起訖，已保留原文');
  }
  return s;
}
