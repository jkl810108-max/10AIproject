// 直接匯入 PDF／Word 履歷檔（2026-12-14 依使用者要求）：包成一封 .eml 存進 data/inbox，之後的流程和信件完全相同。
// 系統不猜這個人是誰、應徵什麼：一律列在「無法判別」，由專員按「轉成履歷」確認姓名、聯絡方式、職缺與管道。
// 同一個檔案（內容與修改時間相同）產生的內容相同，重複匯入只算一次。
export const UPLOAD_FROM = 'resume-file@upload.invalid';
const MIME: Record<string, string> = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const extOf = (name: string): string => name.toLowerCase().split('.').pop() ?? '';
export const isResumeFile = (name: string): boolean => Object.hasOwn(MIME, extOf(name));

export function wrapResumeFile(name: string, data: Buffer, modified: number): Buffer {
  const word = (s: string): string => `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
  const lines = [
    `From: <${UPLOAD_FROM}>`,
    'To: <me@upload.invalid>',
    `Subject: ${word(`匯入的履歷檔：${name}`)}`,
    `Date: ${new Date(modified > 0 ? modified : 0).toUTCString().replace('GMT', '+0000')}`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="resume-file-boundary"',
    '',
    '--resume-file-boundary',
    `Content-Type: ${MIME[extOf(name)]}`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
    '',
    ...(data.toString('base64').match(/.{1,76}/g) ?? []),
    '--resume-file-boundary--',
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8');
}
