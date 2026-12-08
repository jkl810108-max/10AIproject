// A 人力銀行、B 人力銀行：通知信內含整份履歷（HTML 表格）。兩家版面與欄位名稱不同。
import type { Experience, Submission } from '../types.ts';
import { dropForwardHeader, htmlToLines, isoTaipei, toRecords } from '../lib/text.ts';
import { addSensitive, blankSubmission, kv, makeExperience, splitCompanyTitle } from './common.ts';
import type { ExpInput } from './common.ts';

function flush(list: Experience[], d: ExpInput | null): void {
  if (d) list.push(makeExperience(d));
}

export function parseA(html: string): Submission {
  const s = blankSubmission('A人力銀行');
  const recs = toRecords(dropForwardHeader(htmlToLines(html, true))); // 轉寄前言不可黏到履歷列
  let section = '';
  let cur: ExpInput | null = null;
  for (const raw of recs) {
    const rec = raw.replace(/^\s*\|\s*/, '').trim();
    if (rec.startsWith('■')) {
      flush(s.experiences, cur);
      cur = null;
      section = rec.replace(/[■\s|]/g, '');
      continue;
    }
    // 姓名列可能不在記錄開頭（前面黏了其他沒有「|」的行），逐行找
    const head = /(?:^|\n)\s*(\S+)　(\d+)歲　(男|女)/.exec(rec);
    if (head) {
      s.name = head[1];
      addSensitive(s, '性別', '年齡');
      const snap = /應徵快照：(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})/.exec(rec);
      if (snap) {
        s.receivedAt = isoTaipei(+snap[1], +snap[2], +snap[3], +snap[4], +snap[5]);
        s.receivedAtSource = 'A 應徵快照';
      }
      continue;
    }
    const expHead =
      section === '工作經歷' ? /^(.+?)\s+(\d{4}\/\d{2})～(仍在職|\d{4}\/\d{2})(?:（([^）]+)）)?\s*\|?$/.exec(rec) : null;
    if (expHead) {
      flush(s.experiences, cur);
      const ct = splitCompanyTitle(expHead[1]);
      cur = {
        ...ct, start: expHead[2], end: expHead[3] === '仍在職' ? null : expHead[3], ongoing: expHead[3] === '仍在職',
        statedDuration: expHead[4], declaredType: null, industry: null, duties: '', evidence: rec.replace(/\s*\|$/, ''),
      };
      continue;
    }
    const p = kv(rec);
    if (!p) continue;
    const [label, value] = p;
    if (label === '應徵職務：') { s.jobTitleRaw = value; continue; }
    if (label === '自我推薦：') { s.selfIntro = value; continue; }
    if (section === '工作經歷' && cur) {
      if (label === '產業類別') { cur.industry = value; continue; }
      if (label === '工作性質') { cur.declaredType = value; continue; }
      // 「工作技能」可能在「工作內容」之前或之後：兩者都保留，不可互相覆蓋
      if (label === '工作內容') { cur.duties = cur.duties ? `${value}\n${cur.duties}` : value; continue; }
      if (label === '工作技能') { cur.duties += `${cur.duties ? '\n' : ''}[技能] ${value}`; continue; }
      if (label === '職務類別' || label === '公司規模') continue;
    }
    switch (label) {
      case '最高學歷': s.education.push(value); break;
      case '最高': if (section === '教育背景' && !s.education.length) s.education.push(value); break;
      case '次高': s.education.push(value); break;
      case '總年資': if (!s.claimedYears) s.claimedYears = value.split('\n')[0]; break;
      case 'E-mail': s.email = value; break;
      case '聯絡電話': s.phone = value; break;
      case '居住地': s.residence = value; break;
      case '持有駕照': s.driverLicense = value; break;
      case '通勤': s.commute = value; break;
      case '就業狀態': s.employmentStatus = value; break;
      case '基本資料': addSensitive(s, '出生年次'); break;
      case '希望待遇': s.desiredSalary = value; break;
      case '可上班日': s.availableDate = value; break;
      case '希望地點': s.desiredLocation = value; break;
      case '擅長工具': s.skills = value; break;
      case '認證資格': s.certs = value; break;
      case '英文': case '日文': case '其他':
        if (section === '語文能力') s.languages += `${s.languages ? '；' : ''}${label}：${value}`;
        break;
      case '自傳': s.autobiography = value; break;
      default: break;
    }
  }
  flush(s.experiences, cur);
  return s;
}

export function parseB(html: string): Submission {
  const s = blankSubmission('B人力銀行');
  const recs = toRecords(dropForwardHeader(htmlToLines(html, true))); // 轉寄前言不可黏到履歷列
  let section = '';
  let cur: ExpInput | null = null;
  for (const raw of recs) {
    const rec = raw.replace(/^\s*\|\s*/, '').trim();
    if (rec.startsWith('■')) {
      flush(s.experiences, cur);
      cur = null;
      section = rec.replace(/[■\s　|]/g, '');
      continue;
    }
    const head = /(?:^|\n)\s*(\S+)　代碼\s*\d+/.exec(rec);
    if (head) { s.name = head[1]; continue; }
    const t = /應徵時間：(\d{4})\/(\d{2})\/(\d{2})/.exec(rec);
    if (t) {
      s.receivedAt = isoTaipei(+t[1], +t[2], +t[3]);
      s.receivedAtSource = 'B 應徵時間（僅日期）';
      continue;
    }
    const g = /^(男性|女性)\s*\|\s*(\d+)歲\s*\|\s*(.+?)\s*\|?$/.exec(rec);
    if (g) { addSensitive(s, '性別', '年齡'); s.employmentStatus = g[3]; continue; }
    const expHead =
      section === '工作經驗' ? /^▍(\S+)\s+(.+?)（([^）]*)）\s*(\d{4}\/\d{2})\s*~\s*(仍在職|\d{4}\/\d{2})/.exec(rec) : null;
    if (expHead) {
      flush(s.experiences, cur);
      cur = {
        company: expHead[1], title: expHead[2].trim(), start: expHead[4], end: expHead[5] === '仍在職' ? null : expHead[5],
        ongoing: expHead[5] === '仍在職', statedDuration: expHead[3], declaredType: null, industry: null, duties: '',
        evidence: rec.replace(/\s*\|$/, ''),
      };
      continue;
    }
    if (section === '教育程度' && rec.startsWith('▍')) {
      s.education.push(rec.replace(/^▍/, '').replace(/\s*\|$/, '').trim());
      continue;
    }
    const p = kv(rec);
    if (!p) continue;
    const [label, value] = p;
    if (label === '應徵職務：') { s.jobTitleRaw = value; continue; }
    if (label === '自我推薦：') { s.selfIntro = value; continue; }
    if (section === '工作經驗' && cur) {
      if (label === '工作性質') { cur.declaredType = value; continue; }
      if (label === '產業規模') { cur.industry = value.replace(/\s*[（(].*$/, ''); continue; }
      if (label === '工作內容') { cur.duties = cur.duties ? `${value}\n${cur.duties}` : value; continue; }
      if (label === '工作技能') { cur.duties += `${cur.duties ? '\n' : ''}[技能] ${value}`; continue; }
    }
    switch (label) {
      case '身高體重': addSensitive(s, '身高體重'); break;
      case '婚姻兵役': addSensitive(s, '婚姻狀況'); break;
      case '聯絡電話': s.phone = value; break;
      case '電子郵件': s.email = value; break;
      case '聯絡地址': s.residence = value; break;
      case '持有駕照': s.driverLicense = value; break;
      case '通勤': s.commute = value; break;
      case '期望薪資': s.desiredSalary = value; break;
      case '可上班日': s.availableDate = value; break;
      case '上班地點': s.desiredLocation = value; break;
      case '累計年資': s.claimedYears = value.split('\n')[0]; break;
      case '專長': s.skills = value; break;
      case '證照': s.certs = value; break;
      case '英文': case '日文': case '其他': s.languages += `${s.languages ? '；' : ''}${label}：${value}`; break;
      case '自傳': s.autobiography = value; break;
      default: break;
    }
  }
  flush(s.experiences, cur);
  return s;
}
