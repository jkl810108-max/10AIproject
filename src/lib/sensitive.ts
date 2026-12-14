// 敏感欄位遮蔽：性別、年齡、生日、婚姻、身高體重、國籍不儲存、不顯示（看原信、人工轉成履歷共用）。

/** 敏感欄位的標籤（中英文）：整格的值會被遮掉。 */
const SENSITIVE_LABEL = /^(性別|年齡|年紀|生日|出生(年月日|日期|年次)?|婚姻(狀況|兵役)?|兵役|身高(體重)?|體重|國籍|gender|sex|age|date of birth|birth ?date|birthday|dob|marital( status)?|height|weight|nationality)$/i;
export const MASK = '〔敏感欄位，不顯示〕';

/** 遮掉一行文字裡的敏感資訊：表格「標籤 | 值」、「標籤：值」、以及「30歲　男」這類寫法。 */
export function maskSensitive(line: string): string {
  // 單獨成格的性別、婚姻（例如 B 人力銀行的「男性 | 28歲 | 待業中」）
  const cells = line.split(' | ').map((c) => c.replace(/^(\s*\|?\s*)(男|女|男性|女性|已婚|未婚)(\s*\|?\s*)$/, `$1${MASK}$3`));
  const isSensitiveLabel = (c: string) => c.replace(/[:：]/g, '').split('/').some((p) => SENSITIVE_LABEL.test(p.trim().replace(/[\s　]+/g, ' ')) || SENSITIVE_LABEL.test(p.replace(/[\s　]+/g, '')));
  if (cells.length >= 2 && isSensitiveLabel(cells[0])) {
    return `${cells[0]} | ${MASK}`;
  }
  let out = cells.join(' | ').replace(/(?<![A-Za-z])(性別|年齡|生日|出生(?:年月日|日期|年次)?|婚姻(?:狀況|兵役)?|兵役|身高(?:體重)?|體重|國籍|Gender|Sex|Age|Date of birth|Birthday|Marital status|Nationality|Height|Weight)\s*[:：]\s*[^|，,。；;]+/gi, `$1：${MASK}`);
  out = out.replace(/\d{1,3}\s*歲[\s　]*[男女]?/g, MASK);
  out = out.replace(/(?:民國)?\d{2,4}\s*年次/g, MASK);
  return out;
}
