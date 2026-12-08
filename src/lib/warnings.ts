// 履歷提醒（⚠）分兩級（#41，2026-12-07）：「需要處理」＝缺資料、讀不出來、要人工確認；「僅供參考」＝系統已處理、只是說明。
// 只影響畫面顯示（顏色、順序），不影響判定、不刪除任何提醒。沒列在下面的提醒一律當「需要處理」（寧可多提醒）。
export type WarnLevel = 'action' | 'info';

/** 「僅供參考」的提醒：系統已經處理好、或只是說明來源。 */
const INFO: RegExp[] = [
  /平台自填總年資.*僅供對照/, // 年資一律以起訖日重算，平台數字只是對照
  /同時有中文姓名與英文姓名，已以中文姓名為準/,
  /內文未寫 Email，以寄件地址代替/,
  /欄位經招募人員人工修正/,
  /招募專員從「無法判斷郵件」人工轉為履歷/,
  /^條件比對用帶入的欄位/,
  /已讀取但未採用/, // 另一個附件已採用
  /應徵快照時間.*不一致，暫以應徵快照為準/,
  /轉寄信內原寄件日期.*不同/, // 已改用原寄件日期
  /正職經歷期間有重疊，重疊的月份/, // 已只算一次
  /正職經歷之間有 \d+ 個月空窗/, // 人資規則選項：只是標示
];

export function warnLevel(w: string): WarnLevel {
  return INFO.some((re) => re.test(w)) ? 'info' : 'action';
}

/** 需要處理的排前面；回傳排好的提醒與「需要處理」的項數。 */
export function rankWarnings(ws: string[]): { warnings: string[]; warnAction: number } {
  const act = ws.filter((w) => warnLevel(w) === 'action');
  return { warnings: [...act, ...ws.filter((w) => warnLevel(w) === 'info')], warnAction: act.length };
}
