/** 人才庫轉介：專員依原履歷為同一人建立的其他職缺應徵（transfer.ts），不是新投遞的信。 */
export type Channel = 'A人力銀行' | 'B人力銀行' | 'C打工平台' | 'D人才網' | '內推' | '自薦' | '人才庫轉介';
export type EmploymentType = '正職' | '兼職' | '實習' | '接案/自由工作' | '未知';

export interface Experience {
  company: string;
  title: string;
  start: string | null; // YYYY-MM；D 人才網僅有年份時為 YYYY
  end: string | null; // YYYY-MM；仍在職為 null
  ongoing: boolean;
  /** invalid：有起訖月份但日期不合理（起始晚於基準日、結束早於起始），不計入年資、要人工確認。 */
  precision: 'month' | 'year' | 'none' | 'invalid';
  declaredType: string | null; // 履歷上標示的工作性質（全職/兼職/實習）
  employmentType: EmploymentType;
  typeBasis: 'declared' | 'keyword' | 'assumed'; // 判定依據
  monthsStated: number | null; // 履歷平台自己標示的期間
  monthsComputed: number | null;
  months: number | null; // 取 monthsStated，否則 monthsComputed
  industry: string | null;
  duties: string; // 工作內容原文
  evidence: string; // 來源原文（標題行）
  notes: string[];
}

export interface Submission {
  channel: Channel;
  jobCode: string | null;
  jobTitleRaw: string;
  receivedAt: string; // 原投遞時間（轉寄信已還原）ISO +08:00
  receivedAtSource: string; // 時間來源說明
  mailDate: string | null; // 信件標頭 Date
  forwardedBy: string | null;
  name: string;
  phone: string;
  email: string;
  residence: string;
  desiredSalary: string;
  availableDate: string;
  desiredLocation: string;
  employmentStatus: string;
  education: string[]; // 學歷原文，第一筆為最高
  skills: string;
  certs: string;
  languages: string;
  driverLicense: string;
  commute: string; // 通勤時間（應徵者自填，只顯示，不影響判定與旗標）
  selfIntro: string; // 應徵時的自我推薦／自我介紹
  autobiography: string; // 自傳（受限欄位，預設不匯出）
  screeningAnswer: string; // C 打工平台篩選題答案（可排班時段）
  claimedYears: string; // 平台自填總年資（僅供對照）
  experiences: Experience[];
  portfolioUrls: string[];
  sensitiveRemoved: string[]; // 已移除不保存的敏感欄位類型
  warnings: string[]; // 解析警示（需人工留意）
  securityFlags: string[]; // 疑似夾帶指令等
  freeTextExperience: string; // 經歷為敘述文字、無法結構化時的原文
}

export type EmailKind = 'resume' | 'job_expiry_reminder' | 'candidate_inquiry' | 'unknown';
