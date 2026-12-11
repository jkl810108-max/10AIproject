// 人資規則選項（2026-12-08 依使用者要求新增；config/policy.json，皆為暫定）。
// 《人資確認問題》中系統原本寫死的暫定做法，做成可切換的選項：**預設值＝原本的做法**（不切換時結果完全不變），
// 人資回覆後由專員在「人資規則選項」分頁切換。逾期天數、管道指標、樣本門檻仍存在 config/report.json（REPORT_CONFIG），
// 這一頁一起編輯。程式要用這些做法時一律讀這裡（POLICY／policyValues()），不要在別處再寫死。
import { existsSync, readFileSync } from 'node:fs';
import { configFile } from './lib/config-dir.ts';
import { REPORT_CONFIG } from './settings.ts';
import type { ChannelMetric } from './settings.ts';

export interface PolicyFile {
  version: number;
  provisional: boolean;
  note?: string;
  overdue: { unit: 'calendar' | 'workday'; stopOn: 'decision_or_replied' | 'replied' };
  recommend: { maxPerPerson: number | null; reportTiers: 'recommend' | 'both' };
  report: {
    week: 'rolling7' | 'monSun'; available: 'pass' | 'interview'; excludeClosed: boolean; quota: Record<string, number>;
    channelGroup: 'type' | 'all' | 'job'; mergeReferral: boolean; advice: boolean;
    forwardTime: 'original' | 'forwarded'; failNames: boolean;
  };
  judge: {
    unspecifiedType: 'tentative' | 'declaredOnly'; useSynonyms: boolean; manualMode: 'phone' | 'resume'; weekendHours: 'count' | 'exclude';
    representative: 'complete' | 'best';
  };
  tenure: {
    yearOnly: 'unknown' | 'estimateTentative' | 'estimate'; contractType: 'asIs' | 'fulltime' | 'exclude'; gapMonths: number;
    monthCount: 'inclusive' | 'exclusive'; overlap: 'once' | 'sum'; contradict: 'tentative' | 'confirmed' | 'exclude';
  };
  flags: {
    commuteSelfIntro: boolean; annualMonths: 12 | 14;
    noResidence: boolean; dResidence: 'desired' | 'none'; availableBase: 'asOf' | 'received'; unclearAvailable: boolean;
    salesBase: 'base' | 'confirm'; negotiable: boolean; unitMismatch: boolean;
  };
  /** 個資（第 4 題）：匯入時就不存的欄位。 */
  privacy: { driverLicense: 'keep' | 'drop'; autobiography: 'keep' | 'drop' };
  /** 保存與再聯絡（第 5 題）。 */
  retention: { months: number; crossJob: boolean; talentPool: boolean; consent: 'none' | 'beforeContact' };
  /** 投遞時間（第 6 題）。 */
  time: { aSource: 'applied' | 'notice'; bFill: boolean };
  /** 打開系統時的提醒（第 9 題）。 */
  notify: { unknownMail: boolean; renewal: boolean };
  review: { reasonRequired: 'all' | 'unsuitable' | 'none'; managerBackup: boolean; managerPortfolio: boolean };
  /** 範本。婉拒信內文另存在 config/rejection-template.txt（rejectionBody 只在記憶體，不寫進 policy.json）。 */
  templates: { rejectionSubject: string; managerMail: string; rejectionBody?: string; inquiryMail: string;
    /** 面試邀約信、備取通知信（2026-12-11 依使用者要求，面試／備取頁的信件草稿）。系統只產生草稿、不寄信。 */
    interviewSubject: string; interviewBody: string; backupSubject: string; backupBody: string };
}

/** 畫面與 API 用的扁平值（含 report.json 的三個值）。 */
export interface PolicyValues {
  overdueDays: number; overdueUnit: PolicyFile['overdue']['unit']; overdueStopOn: PolicyFile['overdue']['stopOn'];
  maxPerPerson: number | null; reportTiers: PolicyFile['recommend']['reportTiers'];
  week: PolicyFile['report']['week']; available: PolicyFile['report']['available']; excludeClosed: boolean; quota: Record<string, number>;
  metric: ChannelMetric; minSample: number; channelGroup: PolicyFile['report']['channelGroup']; mergeReferral: boolean; advice: boolean;
  unspecifiedType: PolicyFile['judge']['unspecifiedType']; useSynonyms: boolean; manualMode: PolicyFile['judge']['manualMode']; weekendHours: PolicyFile['judge']['weekendHours'];
  representative: PolicyFile['judge']['representative']; forwardTime: PolicyFile['report']['forwardTime']; failNames: boolean;
  yearOnly: PolicyFile['tenure']['yearOnly']; contractType: PolicyFile['tenure']['contractType']; gapMonths: number;
  commuteSelfIntro: boolean; annualMonths: 12 | 14;
  monthCount: PolicyFile['tenure']['monthCount']; overlap: PolicyFile['tenure']['overlap']; contradict: PolicyFile['tenure']['contradict'];
  noResidence: boolean; dResidence: PolicyFile['flags']['dResidence']; availableBase: PolicyFile['flags']['availableBase']; unclearAvailable: boolean;
  salesBase: PolicyFile['flags']['salesBase']; negotiable: boolean; unitMismatch: boolean;
  driverLicense: PolicyFile['privacy']['driverLicense']; autobiography: PolicyFile['privacy']['autobiography'];
  retentionMonths: number; crossJob: boolean; talentPool: boolean; consent: PolicyFile['retention']['consent'];
  aTime: PolicyFile['time']['aSource']; bFill: boolean; notifyUnknown: boolean; notifyRenewal: boolean;
  reasonRequired: PolicyFile['review']['reasonRequired']; managerBackup: boolean; managerPortfolio: boolean;
  rejectSubject: string; rejectBody: string; managerMail: string; inquiryMail: string;
  interviewSubject: string; interviewBody: string; backupSubject: string; backupBody: string;
}

/** 預設範本（＝原本寫死的內容）。 */
export const DEFAULT_REJECTION_SUBJECT = '應徵結果通知｜{職缺}';
export const DEFAULT_MANAGER_MAIL = '收件人：（用人主管）\n主旨：招募週報 {期間}\n\n{重點摘要}\n\n詳細數據見附件「招募週報」。';
export const REJECTION_VARS = ['姓名', '職缺'];
/** 人才庫轉介：詢問應徵意願的信件草稿（2026-12-10）。只寫職缺名稱，不替公司做承諾；系統不寄信。 */
export const DEFAULT_INQUIRY_MAIL = '主旨：{職缺} 職缺應徵意願詢問\n\n{姓名} 您好：\n\n感謝您先前應徵本公司的「{原應徵職缺}」職缺。\n我們目前有「{職缺}」職缺，想請問您是否有意願應徵？\n如有意願，請直接回覆此信告知。\n\n謝謝。';
export const INQUIRY_VARS = ['姓名', '職缺', '原應徵職缺'];
/** 面試邀約信、備取通知信的預設內容（2026-12-11）。只寫事實與待填欄位，不替公司做對外承諾；面試時間等由專員自行填寫。 */
export const DEFAULT_INTERVIEW_SUBJECT = '面試邀約｜{職缺}';
export const DEFAULT_INTERVIEW_BODY = '{姓名} 您好：\n\n感謝您應徵本公司「{職缺}」職務。\n我們看過您的資料後，想邀請您參加面試，安排如下：\n\n面試時間：（請填寫）\n面試地點／方式：（請填寫）\n聯絡人：（請填寫）\n\n如時間不便，請直接回覆此信告知。\n\n招募團隊 敬上';
export const DEFAULT_BACKUP_SUBJECT = '應徵進度通知｜{職缺}';
export const DEFAULT_BACKUP_BODY = '{姓名} 您好：\n\n感謝您應徵本公司「{職缺}」職務。\n經評估，您目前列為本職缺的備取人選。\n如有任何問題，歡迎直接回覆此信。\n\n招募團隊 敬上';
export const MANAGER_MAIL_VARS = ['期間', '起日', '迄日', '統計截止日', '製表日', '重點摘要', '收信封數', '履歷封數', '應徵人數', '逾期筆數', '最缺人職缺'];
/** 範本裡的 {代入欄位}。 */
export const TEMPLATE_VAR = /\{([^{}\n]{1,10})\}/g;
/** 範本代入：{名稱} 換成值（沒列在 vars 的原樣保留）。 */
export const fillTemplate = (t: string, vars: Record<string, string | number>): string => t.replace(TEMPLATE_VAR, (m, k: string) => (k in vars ? String(vars[k]) : m));

export const DEFAULT_POLICY: PolicyFile = {
  version: 1, provisional: true,
  overdue: { unit: 'calendar', stopOn: 'decision_or_replied' },
  recommend: { maxPerPerson: null, reportTiers: 'recommend' },
  report: { week: 'rolling7', available: 'pass', excludeClosed: false, quota: {}, channelGroup: 'type', mergeReferral: false, advice: true, forwardTime: 'original', failNames: false },
  judge: { unspecifiedType: 'tentative', useSynonyms: true, manualMode: 'phone', weekendHours: 'count', representative: 'complete' },
  tenure: { yearOnly: 'unknown', contractType: 'asIs', gapMonths: 0, monthCount: 'inclusive', overlap: 'once', contradict: 'tentative' },
  flags: { commuteSelfIntro: true, annualMonths: 12, noResidence: true, dResidence: 'desired', availableBase: 'asOf', unclearAvailable: true, salesBase: 'base', negotiable: false, unitMismatch: true },
  privacy: { driverLicense: 'keep', autobiography: 'keep' },
  retention: { months: 0, crossJob: true, talentPool: true, consent: 'none' },
  time: { aSource: 'applied', bFill: true },
  notify: { unknownMail: false, renewal: false },
  review: { reasonRequired: 'all', managerBackup: false, managerPortfolio: true },
  templates: { rejectionSubject: DEFAULT_REJECTION_SUBJECT, managerMail: DEFAULT_MANAGER_MAIL, inquiryMail: DEFAULT_INQUIRY_MAIL,
    interviewSubject: DEFAULT_INTERVIEW_SUBJECT, interviewBody: DEFAULT_INTERVIEW_BODY, backupSubject: DEFAULT_BACKUP_SUBJECT, backupBody: DEFAULT_BACKUP_BODY },
};

/** 會改變判定（evaluations 表）的選項：存檔後要重算判定。其餘在讀取時計算。 */
export const JUDGE_KEYS: Array<keyof PolicyValues> = ['unspecifiedType', 'useSynonyms', 'manualMode', 'weekendHours', 'maxPerPerson', 'representative', 'commuteSelfIntro', 'annualMonths',
  'crossJob', 'noResidence', 'availableBase', 'unclearAvailable', 'salesBase', 'negotiable', 'unitMismatch'];
/** 會改變匯入結果（履歷資料庫的正職年資、提醒）的選項：存檔後要從信件副本重新匯入（含重算判定）。 */
export const REIMPORT_KEYS: Array<keyof PolicyValues> = ['yearOnly', 'contractType', 'gapMonths', 'monthCount', 'overlap', 'contradict', 'dResidence', 'driverLicense', 'autobiography', 'aTime', 'bFill'];

type Choice = [string, string];
export interface OptionDef {
  key: keyof PolicyValues; group: string; q: string; label: string; kind: 'select' | 'number' | 'quota' | 'text';
  choices?: Choice[]; min?: number; max?: number; help: string;
  /** select 的值要轉成數字。 */ numeric?: boolean;
  /** text：可用的 {代入欄位}；rows＝輸入框行數。 */ vars?: string[]; rows?: number;
}
const YES_NO = (yes: string, no: string): Choice[] => [['false', no], ['true', yes]];
/** 選項說明（畫面依這份產生）。第一個選項＝原本的做法（預設）。 */
export const OPTIONS: OptionDef[] = [
  { key: 'overdueDays', group: '逾期與回覆', q: '第 9 題', label: '收到幾天沒處理算逾期', kind: 'number', min: 1, max: 30, help: '預設 3 天。' },
  { key: 'overdueUnit', group: '逾期與回覆', q: '第 9 題 a（G24）', label: '天數怎麼算', kind: 'select', choices: [['calendar', '日曆天（含週末）'], ['workday', '工作天（週一到週五，不扣國定假日）']], help: '工作天只扣週六日；國定假日系統不知道，仍會算進去。' },
  { key: 'overdueStopOn', group: '逾期與回覆', q: '第 9 題 c（G25a）', label: '什麼時候停止逾期提醒', kind: 'select', choices: [['decision_or_replied', '標了決定（進面試／備取／不適合）或勾「已回覆」'], ['replied', '一定要勾「已回覆」']], help: '選「一定要勾已回覆」時，標了決定但還沒回覆應徵者的人仍算逾期。' },
  { key: 'maxPerPerson', group: '跨職缺推薦', q: '第 14 題 b（E17）', label: '每人最多推薦幾個職缺', kind: 'select', choices: [['', '不設上限'], ['1', '1 個'], ['2', '2 個'], ['3', '3 個'], ['4', '4 個'], ['5', '5 個']], help: '超過時保留：建議推薦優先，再比加分多、投遞早。' },
  { key: 'reportTiers', group: '跨職缺推薦', q: '第 14 題 c', label: '週報「推薦自其他職缺」算哪幾層', kind: 'select', choices: [['recommend', '只算建議推薦（必要條件全符合）'], ['both', '建議推薦＋可能適合都算']], help: '' },
  { key: 'driverLicense', group: '個資', q: '第 4 題', label: '駕照', kind: 'select', choices: [['keep', '存下來，業務專員的駕照條件照履歷判定'], ['drop', '不存（匯入時就不留）；駕照條件一律「條件待確認」，電話確認']], help: '改了會從信件副本重新匯入，人工紀錄不受影響。' },
  { key: 'autobiography', group: '個資', q: '第 4 題', label: '自傳原文（可能寫到家人、排行）', kind: 'select', choices: [['keep', '存下來（不拿來判定、也搜尋不到）'], ['drop', '不存（匯入時就不留）']], help: '「自我介紹／自我推薦」欄不受影響。改了會重新匯入。' },
  { key: 'retentionMonths', group: '保存與再聯絡', q: '第 5 題 a', label: '沒錄取的人資料留多久', kind: 'number', min: 0, max: 120, help: '0＝不設期限（原本）。填月數時，最後一次投遞超過這麼久、而且沒被標「進面試」的人，會列在儀表板「待辦」與「系統」分頁提醒您刪除；系統不會自己刪。' },
  { key: 'crossJob', group: '保存與再聯絡', q: '第 5 題 b', label: '拿應徵者資料比對他沒投的職缺（跨職缺推薦）', kind: 'select', choices: [['true', '可以'], ['false', '不行（不產生跨職缺推薦）']], help: '關掉後人才庫回撈也只剩原應徵職缺。' },
  { key: 'talentPool', group: '保存與再聯絡', q: '第 5 題 c', label: '備取、不適合的人之後再找回來（人才庫回撈）', kind: 'select', choices: [['true', '可以（符合其他職缺時提醒）'], ['false', '不行（不列人才庫、不提醒）']], help: '' },
  { key: 'consent', group: '保存與再聯絡', q: '第 5 題 d', label: '主動聯絡之前要不要先問過本人', kind: 'select', choices: [['none', '不用'], ['beforeContact', '要（跨職缺推薦與人才庫上方提醒「聯絡前先徵得本人同意」）']], help: '「比對前就要問」請把上面「比對他沒投的職缺」改成不行。' },
  { key: 'aTime', group: '投遞時間', q: '第 6 題', label: 'A 人力銀行的投遞時間', kind: 'select', choices: [['applied', '用信裡的「應徵時間」（與通知信差超過 5 分鐘會提醒）'], ['notice', '用平台寄通知信的時間']], help: '改了會重新匯入。' },
  { key: 'bFill', group: '投遞時間', q: '第 6 題', label: 'B 人力銀行應徵時間只有日期', kind: 'select', choices: [['true', '和通知信同一天時，用通知信的時間補上幾點幾分'], ['false', '不補，只記日期']], help: '改了會重新匯入。' },
  { key: 'notifyUnknown', group: '打開系統時的提醒', q: '第 9 題 a', label: '有無法判斷郵件時', kind: 'select', choices: [['false', '不另外提醒（看郵件匣的數字）'], ['true', '打開系統時跳出提醒']], help: '' },
  { key: 'notifyRenewal', group: '打開系統時的提醒', q: '第 9 題 b', label: '收到職缺到期提醒信時', kind: 'select', choices: [['false', '列在週報「待決事項」就好'], ['true', '打開系統時也跳出提醒']], help: '' },
  { key: 'reasonRequired', group: '覆核與主管名單', q: '第 6 題 a', label: '標決定時要不要寫理由', kind: 'select', choices: [['all', '進面試／備取／不適合都要寫理由'], ['unsuitable', '只有「不適合」要寫理由'], ['none', '都不必寫理由']], help: '已經寫好的理由不受影響。' },
  { key: 'managerBackup', group: '覆核與主管名單', q: '第 1 題 c', label: '給主管的面試名單列哪些人', kind: 'select', choices: [['false', '只列「進面試」'], ['true', '「進面試」＋「備取」（另標決定）']], help: '履歷覆核的「面試」表與唯讀網址 /manager-list 都跟著改；一律不含電話、Email。' },
  { key: 'managerPortfolio', group: '覆核與主管名單', q: '第 1 題 d', label: '給主管的面試名單要不要列作品集／GitHub 連結', kind: 'select', choices: [['true', '列出'], ['false', '不列（連結常含本名或個人資料）']], help: '' },
  { key: 'week', group: '週報與管道', q: '第 7 題（G22）', label: '週報的「這一週」', kind: 'select', choices: [['rolling7', '統計截止日的前 7 天'], ['monSun', '統計截止日之前的上一個週一到週日']], help: '儀表板的「本週」也跟著改。' },
  { key: 'forwardTime', group: '週報與管道', q: '第 7 題（G22）', label: '同事轉寄的履歷，週報依哪個時間歸到哪一週', kind: 'select', choices: [['original', '原始投遞時間（轉寄前；原投遞在期間前就不算本週）'], ['forwarded', '同事轉寄的時間']], help: '只影響週報與儀表板的「本週」歸屬；履歷上顯示的投遞時間不變。' },
  { key: 'available', group: '週報與管道', q: '第 16 題 a', label: '週報的「符合（可約）」是指', kind: 'select', choices: [['pass', '必要條件全部符合（系統判定）'], ['interview', '專員標了「進面試」']], help: '只影響各職缺的「可約」人數與最缺人；管道品質仍看系統判定。' },
  { key: 'failNames', group: '週報與管道', q: '第 16 題 b', label: '週報的「未達」要不要列姓名', kind: 'select', choices: [['false', '只列人數'], ['true', '專員版週報也列姓名（給主管的版本一律不列）']], help: '' },
  { key: 'excludeClosed', group: '週報與管道', q: '第 16 題 d（E18a）', label: '已關閉的職缺', kind: 'select', choices: YES_NO('從各職缺統計與「最缺人」排除', '照常列入統計'), help: '職缺關閉在「評分條件設定」設定。' },
  { key: 'quota', group: '週報與管道', q: '第 16 題 c（H26、J3）', label: '各職缺招募名額', kind: 'quota', help: '有填名額的職缺，「最缺人」改用「名額－已進面試人數」；都沒填時照舊用符合人數最少者推估。' },
  { key: 'metric', group: '週報與管道', q: '第 17 題 a（H27）', label: '管道品質怎麼算', kind: 'select', choices: [['pass_rate', '符合率（符合封數 ÷ 履歷封數）'], ['pass_pending_rate', '（符合＋條件待確認）÷ 履歷封數'], ['pass_count', '直接比符合封數']], help: '週報頁的暫時調整仍可用；這裡改的是預設。' },
  { key: 'minSample', group: '週報與管道', q: '第 17 題', label: '履歷少於幾封的管道不參與「最好」的比較', kind: 'number', min: 1, max: 100, help: '' },
  { key: 'channelGroup', group: '週報與管道', q: '第 17 題 b（J2）', label: '管道要怎麼分組比較', kind: 'select', choices: [['type', '依職缺類型（全職／兼職）分開比'], ['all', '全部職缺一起比'], ['job', '每個職缺分開比']], help: '' },
  { key: 'mergeReferral', group: '週報與管道', q: '第 17 題 c（H28）', label: '內推與自薦', kind: 'select', choices: YES_NO('合併成一個管道「內推／自薦」', '分成兩個管道'), help: '' },
  { key: 'advice', group: '週報與管道', q: '第 17 題 d', label: '給主管的信最後一句「下週建議」', kind: 'select', choices: [['true', '依數字寫建議'], ['false', '不寫建議，只放數字']], help: '' },
  { key: 'unspecifiedType', group: '判定細節', q: '第 11 題 d', label: '履歷沒寫工作性質（正職或兼職）的經歷', kind: 'select', choices: [['tentative', '先照期間計入，標「正職待確認」（12/03 紀錄）'], ['declaredOnly', '不計入，只算明寫正職的經歷（12/01 紀錄）']], help: '選「不計入」時，靠這些經歷才達到年數的人會從「條件待確認」變成「未達」。' },
  { key: 'representative', group: '判定細節', q: '第 8 題 d', label: '同一人同一職缺投了好幾份、內容不同時', kind: 'select', choices: [['complete', '以經歷寫得最完整的那份判定（一樣完整用最新的）'], ['best', '每份各自判定，以結果最好的一份為準']], help: '選「結果最好」時，理由會註明用的是哪一份（管道、日期）。' },
  { key: 'useSynonyms', group: '判定細節', q: '第 12 題 b', label: '判定時用同義詞表', kind: 'select', choices: [['true', '使用（理由註明「依同義詞表視同」）'], ['false', '不使用，必須寫一模一樣的字']], help: '同義詞表內容在「評分條件設定」編輯。' },
  { key: 'manualMode', group: '判定細節', q: 'J1（第 12 題 a-4）', label: '需電話確認的條件（例如客服系統導入顧問的出差）', kind: 'select', choices: [['phone', '一律「條件待確認」，電話確認（A1）'], ['resume', '依履歷：寫可以＝符合、寫明不行＝未達、沒寫或正反都有＝條件待確認（訪談逐字稿）']], help: '' },
  { key: 'weekendHours', group: '判定細節', q: 'J4（第 13 題）', label: '兼職排班：平日＋週末都可排的人，週末的時數', kind: 'select', choices: [['count', '照算，只在引用中提醒'], ['exclude', '不算（只加營業日的時數）']], help: '營業日在「評分條件設定」的排班條件勾選。' },
  { key: 'yearOnly', group: '年資計算', q: '第 11 題 e', label: '經歷只寫年份（例如「2021～2022」）', kind: 'select', choices: [['unknown', '不推算，標「月數不明」，必要條件判條件待確認'], ['estimateTentative', '依整年推算月數並計入，但標「正職待確認」'], ['estimate', '依整年推算月數，照一般經歷計入']], help: '推算：2021～2022＝2021/01～2022/12 共 24 個月（不超過基準日）。改了會從信件副本重新匯入，人工紀錄不受影響。' },
  { key: 'contractType', group: '年資計算', q: '第 11 題 f', label: '約聘、派遣算不算正職', kind: 'select', choices: [['asIs', '沒有特別規則（標全職就算，沒標或標約聘的當正職待確認）'], ['fulltime', '約聘、派遣算正職'], ['exclude', '約聘、派遣不算正職']], help: '依工作性質或職稱裡的「約聘、派遣、契約」判斷。改了會重新匯入。' },
  { key: 'gapMonths', group: '年資計算', q: '第 11 題', label: '正職經歷之間空窗幾個月以上要標提醒', kind: 'number', min: 0, max: 60, help: '0＝不標（原本）。提醒列在履歷資料庫（灰色 ⓘ，僅供參考）。改了會重新匯入。' },
  { key: 'monthCount', group: '年資計算', q: '第 10 題', label: '開始和結束的月份', kind: 'select', choices: [['inclusive', '頭尾都算（2024/01～2024/12＝12 個月；在職到今天這個月）'], ['exclusive', '只算相差的月數（2024/01～2024/12＝11 個月）']], help: '改了會重新匯入。' },
  { key: 'overlap', group: '年資計算', q: '第 10 題', label: '兩份工作時間重疊', kind: 'select', choices: [['once', '重疊的月份只算一次'], ['sum', '兩份分開加總']], help: '改了會重新匯入。' },
  { key: 'contradict', group: '年資計算', q: '第 10 題', label: '寫「全職」但職稱是工讀生這類互相矛盾的', kind: 'select', choices: [['tentative', '照時間算，標「正職待確認」'], ['confirmed', '照履歷寫的「全職」算正職'], ['exclude', '不算正職']], help: '改了會重新匯入。' },
  { key: 'commuteSelfIntro', group: '旗標', q: '第 4 題', label: '通勤提醒可不可以看自傳', kind: 'select', choices: [['true', '可以（自傳寫「可北上」會註明）'], ['false', '不看自傳，只看希望工作地與可到職日欄位']], help: '自傳本來就不拿來判定；這裡只影響通勤提醒的註明。' },
  { key: 'annualMonths', group: '旗標', q: '第 15 題（J5）', label: '期望年薪換算月薪', kind: 'select', numeric: true, choices: [['12', '÷ 12'], ['14', '÷ 14（含年終約 2 個月）']], help: '只影響「期望薪資超過範圍」的提醒。' },
  { key: 'noResidence', group: '旗標', q: '第 13 題', label: '履歷沒寫住哪裡', kind: 'select', choices: [['true', '提醒「要問通勤」'], ['false', '不提醒']], help: '' },
  { key: 'dResidence', group: '旗標', q: '第 13 題', label: 'D 人才網沒有居住地欄位', kind: 'select', choices: [['desired', '改看「希望工作地點」，並提醒專員確認'], ['none', '當作沒寫居住地']], help: '改了會重新匯入。' },
  { key: 'availableBase', group: '旗標', q: '第 13 題', label: '「超過一個月才能上班」從哪天算', kind: 'select', choices: [['asOf', '從今天（基準日）算'], ['received', '從投遞那天算']], help: '' },
  { key: 'unclearAvailable', group: '旗標', q: '第 13 題', label: '可到職日寫法看不懂時', kind: 'select', choices: [['true', '提醒「需確認」'], ['false', '不提醒']], help: '' },
  { key: 'salesBase', group: '旗標', q: '第 13 題', label: '業務「底薪＋獎金」的職缺', kind: 'select', choices: [['base', '拿底薪當月薪來比'], ['confirm', '不比，只提醒「底薪加獎金，需確認」']], help: '' },
  { key: 'negotiable', group: '旗標', q: '第 13 題', label: '期望薪資寫「面議」或沒填', kind: 'select', choices: [['false', '不提醒'], ['true', '提醒「要問期望薪資」']], help: '' },
  { key: 'unitMismatch', group: '旗標', q: '第 13 題', label: '期望薪資的算法和職缺不同（例如寫時薪、職缺是月薪）', kind: 'select', choices: [['true', '提醒「要確認」'], ['false', '不提醒']], help: '' },
  { key: 'rejectSubject', group: '範本', q: '第 6 題 b', label: '婉拒信主旨', kind: 'text', rows: 1, vars: REJECTION_VARS, help: '' },
  { key: 'rejectBody', group: '範本', q: '第 6 題 b', label: '婉拒信內文', kind: 'text', rows: 11, vars: REJECTION_VARS, help: '系統只產生草稿、不寄信。請勿寫入公司尚未同意的對外承諾（例如「資料會保留」「之後有職缺會再聯絡」）。' },
  { key: 'interviewSubject', group: '範本', q: '面試頁', label: '面試邀約信主旨', kind: 'text', rows: 1, vars: REJECTION_VARS, help: '' },
  { key: 'interviewBody', group: '範本', q: '面試頁', label: '面試邀約信內文', kind: 'text', rows: 12, vars: REJECTION_VARS, help: '在「面試」頁按「面試邀約信草稿」時使用。面試時間、地點請在範本留空白讓專員逐封填寫。系統只產生草稿、不寄信；請勿寫入公司尚未同意的對外承諾。' },
  { key: 'backupSubject', group: '範本', q: '備取頁', label: '備取通知信主旨', kind: 'text', rows: 1, vars: REJECTION_VARS, help: '' },
  { key: 'backupBody', group: '範本', q: '備取頁', label: '備取通知信內文', kind: 'text', rows: 9, vars: REJECTION_VARS, help: '在「備取」頁按「備取通知信草稿」時使用。系統只產生草稿、不寄信；請勿寫入公司尚未同意的對外承諾（例如「之後一定會再聯絡」）。' },
  { key: 'inquiryMail', group: '範本', q: '人才庫轉介', label: '詢問應徵意願的信（人才庫轉介草稿）', kind: 'text', rows: 9, vars: INQUIRY_VARS, help: '在履歷覆核的人才庫、履歷資料庫所選候選人面板按「詢問意願草稿」時使用。系統只產生草稿、不寄信；請勿寫入公司尚未同意的對外承諾。' },
  { key: 'managerMail', group: '範本', q: '第 17 題 d', label: '給主管的信（週報草稿）', kind: 'text', rows: 7, vars: MANAGER_MAIL_VARS, help: '{重點摘要}＝系統依數字產生的 3–5 行（已編號）。最上方「【草稿｜…系統不會自動寄送】」固定保留。給主管的信不可放姓名。' },
];

let path = configFile('policy.json');
let tplPath = configFile('rejection-template.txt');
/** 原本的婉拒信內文（config/rejection-template.txt 不存在時用這份）。不可替公司加對外承諾。 */
export const DEFAULT_REJECTION_BODY = '{姓名} 您好：\n\n感謝您應徵本公司「{職缺}」職務，也謝謝您撥冗投遞履歷。\n\n我們已仔細檢視您的資料，經綜合評估後，本次無法安排後續面試，十分抱歉。\n\n祝福您求職順利。\n\n招募團隊 敬上';
const normText = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
function readBody(p: string): string {
  try { return existsSync(p) ? normText(readFileSync(p, 'utf8')) || DEFAULT_REJECTION_BODY : DEFAULT_REJECTION_BODY; } catch { return DEFAULT_REJECTION_BODY; }
}

function readFile(p: string): Partial<PolicyFile> {
  try { return JSON.parse(readFileSync(p, 'utf8')) as Partial<PolicyFile>; } catch { return {}; } // 沒有這個檔：全部用預設（＝原本的做法）
}
/** 讀檔並補齊缺的欄位（缺的一律用預設＝原本的做法）。 */
export function loadPolicy(p: string = path, tp: string = tplPath): PolicyFile {
  const f = readFile(p);
  return {
    version: typeof f.version === 'number' ? f.version : 1,
    provisional: true,
    ...(f.note ? { note: f.note } : {}),
    overdue: { ...DEFAULT_POLICY.overdue, ...(f.overdue ?? {}) },
    recommend: { ...DEFAULT_POLICY.recommend, ...(f.recommend ?? {}) },
    report: { ...DEFAULT_POLICY.report, ...(f.report ?? {}), quota: { ...(f.report?.quota ?? {}) } },
    judge: { ...DEFAULT_POLICY.judge, ...(f.judge ?? {}) },
    tenure: { ...DEFAULT_POLICY.tenure, ...(f.tenure ?? {}) },
    flags: { ...DEFAULT_POLICY.flags, ...(f.flags ?? {}) },
    review: { ...DEFAULT_POLICY.review, ...(f.review ?? {}) },
    privacy: { ...DEFAULT_POLICY.privacy, ...(f.privacy ?? {}) },
    retention: { ...DEFAULT_POLICY.retention, ...(f.retention ?? {}) },
    time: { ...DEFAULT_POLICY.time, ...(f.time ?? {}) },
    notify: { ...DEFAULT_POLICY.notify, ...(f.notify ?? {}) },
    templates: { ...DEFAULT_POLICY.templates, ...(f.templates ?? {}), rejectionBody: readBody(tp) },
  };
}

/** 就地更新的同一個物件（存檔、試算後各模組立刻看到新值）。 */
export const POLICY: PolicyFile = loadPolicy();
export function reloadPolicy(): void { delete POLICY.note; Object.assign(POLICY, loadPolicy()); }
export function policyPath(): string { return path; }
/** 測試可改成暫存檔（不動正式的 config/policy.json）；null 改回正式檔。 */
export function setPolicyPath(p: string | null): void { path = p ?? configFile('policy.json'); reloadPolicy(); }
/** 婉拒信內文範本的檔案（config/rejection-template.txt）。 */
export function templatePath(): string { return tplPath; }
export function setTemplatePath(p: string | null): void { tplPath = p ?? configFile('rejection-template.txt'); reloadPolicy(); }

export function policyValues(f: PolicyFile = POLICY): PolicyValues {
  return {
    overdueDays: REPORT_CONFIG.overdue.days, overdueUnit: f.overdue.unit, overdueStopOn: f.overdue.stopOn,
    maxPerPerson: f.recommend.maxPerPerson, reportTiers: f.recommend.reportTiers,
    week: f.report.week, available: f.report.available, excludeClosed: f.report.excludeClosed, quota: { ...f.report.quota },
    metric: REPORT_CONFIG.report.metric, minSample: REPORT_CONFIG.report.minSample,
    channelGroup: f.report.channelGroup, mergeReferral: f.report.mergeReferral, advice: f.report.advice,
    unspecifiedType: f.judge.unspecifiedType, useSynonyms: f.judge.useSynonyms, manualMode: f.judge.manualMode, weekendHours: f.judge.weekendHours,
    representative: f.judge.representative, forwardTime: f.report.forwardTime, failNames: f.report.failNames,
    yearOnly: f.tenure.yearOnly, contractType: f.tenure.contractType, gapMonths: f.tenure.gapMonths,
    commuteSelfIntro: f.flags.commuteSelfIntro, annualMonths: f.flags.annualMonths,
    monthCount: f.tenure.monthCount, overlap: f.tenure.overlap, contradict: f.tenure.contradict,
    noResidence: f.flags.noResidence, dResidence: f.flags.dResidence, availableBase: f.flags.availableBase, unclearAvailable: f.flags.unclearAvailable,
    salesBase: f.flags.salesBase, negotiable: f.flags.negotiable, unitMismatch: f.flags.unitMismatch,
    driverLicense: f.privacy.driverLicense, autobiography: f.privacy.autobiography,
    retentionMonths: f.retention.months, crossJob: f.retention.crossJob, talentPool: f.retention.talentPool, consent: f.retention.consent,
    aTime: f.time.aSource, bFill: f.time.bFill, notifyUnknown: f.notify.unknownMail, notifyRenewal: f.notify.renewal,
    reasonRequired: f.review.reasonRequired, managerBackup: f.review.managerBackup, managerPortfolio: f.review.managerPortfolio,
    rejectSubject: f.templates.rejectionSubject, rejectBody: f.templates.rejectionBody ?? DEFAULT_REJECTION_BODY, managerMail: f.templates.managerMail, inquiryMail: f.templates.inquiryMail,
    interviewSubject: f.templates.interviewSubject, interviewBody: f.templates.interviewBody, backupSubject: f.templates.backupSubject, backupBody: f.templates.backupBody,
  };
}
export const defaultValues = (): PolicyValues => ({ ...policyValues(DEFAULT_POLICY), overdueDays: 3, metric: 'pass_rate', minSample: 5, rejectBody: DEFAULT_REJECTION_BODY });

/** 扁平值 → 檔案內容（版本與說明沿用 base）。 */
export function toFile(v: PolicyValues, base: PolicyFile): PolicyFile {
  return {
    version: base.version, provisional: true, ...(base.note ? { note: base.note } : {}),
    overdue: { unit: v.overdueUnit, stopOn: v.overdueStopOn },
    recommend: { maxPerPerson: v.maxPerPerson, reportTiers: v.reportTiers },
    report: { week: v.week, available: v.available, excludeClosed: v.excludeClosed, quota: { ...v.quota }, channelGroup: v.channelGroup, mergeReferral: v.mergeReferral, advice: v.advice, forwardTime: v.forwardTime, failNames: v.failNames },
    judge: { unspecifiedType: v.unspecifiedType, useSynonyms: v.useSynonyms, manualMode: v.manualMode, weekendHours: v.weekendHours, representative: v.representative },
    tenure: { yearOnly: v.yearOnly, contractType: v.contractType, gapMonths: v.gapMonths, monthCount: v.monthCount, overlap: v.overlap, contradict: v.contradict },
    flags: {
      commuteSelfIntro: v.commuteSelfIntro, annualMonths: v.annualMonths, noResidence: v.noResidence, dResidence: v.dResidence, availableBase: v.availableBase,
      unclearAvailable: v.unclearAvailable, salesBase: v.salesBase, negotiable: v.negotiable, unitMismatch: v.unitMismatch,
    },
    privacy: { driverLicense: v.driverLicense, autobiography: v.autobiography },
    retention: { months: v.retentionMonths, crossJob: v.crossJob, talentPool: v.talentPool, consent: v.consent },
    time: { aSource: v.aTime, bFill: v.bFill },
    notify: { unknownMail: v.notifyUnknown, renewal: v.notifyRenewal },
    review: { reasonRequired: v.reasonRequired, managerBackup: v.managerBackup, managerPortfolio: v.managerPortfolio },
    templates: { rejectionSubject: v.rejectSubject, managerMail: v.managerMail, rejectionBody: v.rejectBody, inquiryMail: v.inquiryMail,
      interviewSubject: v.interviewSubject, interviewBody: v.interviewBody, backupSubject: v.backupSubject, backupBody: v.backupBody },
  };
}

/** 檢查畫面送來的值；回傳整理好的值或錯誤。jobCodes＝目前的職缺代碼（名額只接受這些）。 */
export function validateValues(input: unknown, jobCodes: string[]): { ok: true; values: PolicyValues } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: '選項格式不正確' };
  const x = input as Record<string, unknown>;
  const v = { ...policyValues() } as PolicyValues;
  const errs: string[] = [];
  for (const o of OPTIONS) {
    if (!(o.key in x)) continue;
    const raw = x[o.key];
    if (o.kind === 'number') {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < (o.min ?? 0) || n > (o.max ?? 9999)) { errs.push(`「${o.label}」要填 ${o.min}～${o.max} 的整數`); continue; }
      (v as unknown as Record<string, unknown>)[o.key] = n;
    } else if (o.kind === 'text') {
      const t = normText(String(raw ?? ''));
      if (!t.trim()) { errs.push(`「${o.label}」不可空白`); continue; }
      if (t.length > 3000) { errs.push(`「${o.label}」太長（最多 3000 字）`); continue; }
      const bad = [...new Set([...t.matchAll(TEMPLATE_VAR)].map((m) => m[1]).filter((k) => !(o.vars ?? []).includes(k)))];
      if (bad.length) { errs.push(`「${o.label}」有系統不認得的欄位：${bad.map((b) => `{${b}}`).join('、')}（可用：${(o.vars ?? []).map((x) => `{${x}}`).join('、')}）`); continue; }
      (v as unknown as Record<string, unknown>)[o.key] = t;
    } else if (o.kind === 'quota') {
      const q: Record<string, number> = {};
      if (raw && typeof raw === 'object') for (const [code, val] of Object.entries(raw as Record<string, unknown>)) {
        if (val === '' || val === null || val === undefined) continue;
        const n = Number(val);
        if (!jobCodes.includes(code)) { errs.push(`名額：沒有這個職缺（${code}）`); continue; }
        if (!Number.isInteger(n) || n < 1 || n > 999) { errs.push('名額要填 1～999 的整數，沒有名額請留空'); continue; }
        q[code] = n;
      }
      v.quota = q;
    } else {
      const s = String(raw ?? '');
      if (!o.choices?.some(([c]) => c === s)) { errs.push(`「${o.label}」的選項不正確`); continue; }
      const val = o.key === 'maxPerPerson' ? (s === '' ? null : Number(s)) : o.numeric ? Number(s) : s === 'true' ? true : s === 'false' ? false : s;
      (v as unknown as Record<string, unknown>)[o.key] = val;
    }
  }
  return errs.length ? { ok: false, error: errs.join('；') } : { ok: true, values: v };
}

/** 暫時套用一組選項算完再還原（試算用；不寫檔）。 */
export function withPolicy<T>(v: PolicyValues, fn: () => T): T {
  const saved = structuredClone(POLICY);
  const rc = { days: REPORT_CONFIG.overdue.days, metric: REPORT_CONFIG.report.metric, minSample: REPORT_CONFIG.report.minSample };
  Object.assign(POLICY, toFile(v, POLICY));
  REPORT_CONFIG.overdue.days = v.overdueDays; REPORT_CONFIG.report.metric = v.metric; REPORT_CONFIG.report.minSample = v.minSample;
  try { return fn(); } finally {
    Object.assign(POLICY, saved);
    REPORT_CONFIG.overdue.days = rc.days; REPORT_CONFIG.report.metric = rc.metric; REPORT_CONFIG.report.minSample = rc.minSample;
  }
}

// ---------------------------------------------------------------- 共用算法（覆核清單、週報、儀表板一致）
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const diffDays = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

/** 週報的「這一週」：rolling7＝統計截止日前 7 天；monSun＝統計截止日之前的上一個週一到週日。 */
export function reportWeek(asOf: string, week: PolicyFile['report']['week'] = POLICY.report.week): { weekStart: string; weekEnd: string } {
  if (week === 'monSun') {
    const dowMon0 = (new Date(`${asOf}T00:00:00Z`).getUTCDay() + 6) % 7; // 週一＝0
    const weekEnd = addDays(asOf, -(dowMon0 + 1));
    return { weekStart: addDays(weekEnd, -6), weekEnd };
  }
  return { weekStart: addDays(asOf, -7), weekEnd: addDays(asOf, -1) };
}

/** 從收件日到 asOf 經過幾天（日曆天，或只算週一到週五的工作天）。 */
export function elapsedDays(asOf: string, first: string, unit: PolicyFile['overdue']['unit'] = POLICY.overdue.unit): number {
  const cal = diffDays(asOf, first);
  if (unit !== 'workday' || cal <= 0) return cal;
  let n = 0;
  for (let i = 1; i <= cal; i++) { const d = new Date(`${addDays(first, i)}T00:00:00Z`).getUTCDay(); if (d !== 0 && d !== 6) n++; }
  return n;
}

/** 這位候選人有沒有被處理（停止逾期提醒）。 */
export const handled = (m: { decision?: unknown; replied_at?: unknown } | undefined): boolean =>
  !!m && (!!m.replied_at || (POLICY.overdue.stopOn !== 'replied' && !!m.decision));

/** 逾期：經過天數超過設定、而且還沒處理；backlog＝收件日在本週之前（積件）。 */
export function overdueOf(asOf: string, first: string, m: { decision?: unknown; replied_at?: unknown } | undefined, job?: { days?: number; unit?: PolicyFile['overdue']['unit'] } | null, defDays: number = REPORT_CONFIG.overdue.days): { days: number; overdue: boolean; backlog: boolean; limit: number; unit: PolicyFile['overdue']['unit'] } {
  // 個別職缺的覆核期限（評分條件設定）優先；沒設＝人資規則選項的天數與單位
  const unit = job?.unit ?? POLICY.overdue.unit;
  const limit = job?.days ?? defDays;
  const days = elapsedDays(asOf, first, unit);
  const overdue = days > limit && !handled(m);
  return { days, overdue, backlog: overdue && first < reportWeek(asOf).weekStart, limit, unit };
}

/** 管道名稱（內推、自薦可設定合併）。 */
export const channelName = (c: string): string => (POLICY.report.mergeReferral && (c === '內推' || c === '自薦') ? '內推／自薦' : c);
