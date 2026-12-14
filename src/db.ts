// SQLite（Node 內建 node:sqlite）。機器產生的表每次匯入重建；人工表（manual_review）永不被重建或覆蓋。
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Candidate, SubEntry } from './dedupe.ts';
import type { IngestResult } from './ingest.ts';
import { rescore } from './judge.ts';
import { HUMAN_DDL, backfillPersonKeys } from './dupes.ts';
import { MANUAL_RESUME_DDL } from './manual-resume.ts';
import { TRANSFER_DDL } from './transfer.ts';
import { loadRules } from './rules.ts';
import { reconcileReviews } from './review.ts';
import { jobName } from './lib/jobs.ts';

// evaluations 為已移除的舊評分表，仍列在此以便清掉舊資料庫裡殘留的表
const MACHINE_TABLES = ['candidate_links', 'evaluations', 'experiences', 'submissions', 'candidates', 'notices', 'emails'];

/** 判定表；舊資料庫（尚未用新版重新匯入）也要能讀，所以開啟時就確保存在。 */
const EVALUATIONS_DDL = `CREATE TABLE IF NOT EXISTS evaluations (
  candidate_key TEXT NOT NULL, job_code TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('applied','recommended')),
  status TEXT NOT NULL, bonus_count INTEGER, bonus_total INTEGER, rank INTEGER, rank_reason TEXT, detail TEXT, rules_version INTEGER,
  PRIMARY KEY (candidate_key, job_code)
)`;

/** 人工確認為同一人、但投遞不同職缺的候選人連結（機器表，匯入時依人工判定重建） */
const LINKS_DDL = 'CREATE TABLE IF NOT EXISTS candidate_links (a TEXT NOT NULL, b TEXT NOT NULL)';

/** 決定「進面試」改名為「面試」（2026-12-14 依使用者要求）：舊資料庫（含從備份還原的）開啟時轉換一次，內容與順序不變。 */
function renameDecision(db: DatabaseSync): void {
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'manual_review'").get() as { sql: string }).sql;
  if (!sql.includes("'進面試'")) return;
  const cols = (db.prepare("SELECT name FROM pragma_table_info('manual_review')").all() as Array<{ name: string }>).map((c) => c.name);
  const conv = (c: string): string => c === 'decision' ? "CASE decision WHEN '進面試' THEN '面試' ELSE decision END" : c === 'stage_notes' ? `replace(stage_notes, '"進面試":', '"面試":')` : c;
  db.exec('BEGIN');
  try {
    db.exec(sql.replace('manual_review', 'manual_review_new').replace("'進面試'", "'面試'"));
    db.exec(`INSERT INTO manual_review_new (${cols.join(', ')}) SELECT ${cols.map(conv).join(', ')} FROM manual_review`);
    db.exec('DROP TABLE manual_review');
    db.exec('ALTER TABLE manual_review_new RENAME TO manual_review');
    db.exec(`UPDATE review_log SET ${['decision', 'stage_notes'].map((c) => c + ' = ' + conv(c)).join(', ')}`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** 記一筆系統操作。 */
export function logSystem(db: DatabaseSync, action: string, detail = ''): void {
  db.prepare('INSERT INTO system_log (action, detail, logged_at) VALUES (?, ?, ?)').run(action, detail, new Date().toISOString());
}

export function openDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  // 人工作業表：專員的決定與備註。以候選人穩定 key 對應，重跑匯入不會被洗掉。
  db.exec(`CREATE TABLE IF NOT EXISTS manual_review (
    candidate_key TEXT PRIMARY KEY,
    decision TEXT CHECK (decision IN ('面試','備取','不適合') OR decision IS NULL),
    reason TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    replied_at TEXT,
    updated_at TEXT NOT NULL,
    shas TEXT -- 存檔當時這位候選人的信件內容 sha256（JSON 陣列），候選人鍵改變時靠它對回正確的人
  )`);
  // 舊資料庫的覆核表沒有 shas：補欄位，並以目前鍵對應的候選人補上指紋（只新增欄位，不改原有內容）
  if (!(db.prepare("SELECT name FROM pragma_table_info('manual_review')").all() as Array<{ name: string }>).some((c) => c.name === 'shas')) {
    db.exec('ALTER TABLE manual_review ADD COLUMN shas TEXT');
    const hasData = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('submissions','emails')").all() as unknown[]).length === 2;
    if (hasData) db.exec(`UPDATE manual_review SET shas = (SELECT json_group_array(sha) FROM (SELECT DISTINCT e.sha256 sha FROM submissions s JOIN emails e ON e.file = s.file WHERE s.candidate_key = manual_review.candidate_key ORDER BY 1))
      WHERE EXISTS (SELECT 1 FROM submissions s WHERE s.candidate_key = manual_review.candidate_key)`);
  }
  // 只增不改的歷史紀錄：每次覆核異動都留一筆，專員的決定與理由不會因覆寫而遺失。
  db.exec(`CREATE TABLE IF NOT EXISTS review_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_key TEXT NOT NULL,
    decision TEXT, reason TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', replied_at TEXT,
    logged_at TEXT NOT NULL
  )`);
  // 各階段備註（2026-12-11）：JSON {"面試": "...", "備取": "...", "不適合": "..."}；覆核階段的備註仍是 reason 欄
  for (const t of ['manual_review', 'review_log']) {
    if (!(db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as Array<{ name: string }>).some((c) => c.name === 'stage_notes')) db.exec(`ALTER TABLE ${t} ADD COLUMN stage_notes TEXT`);
  }
  renameDecision(db);
  // 非履歷郵件的垃圾桶：以信件內容 sha256 為鍵，重新匯入不會被洗掉。
  // 系統操作紀錄（2026-12-14 依使用者要求：匯入、基準日、寄件網域、AI 設定、備份還原、刪除全部資料、垃圾桶救回）：人工表。
  // detail 不放姓名、聯絡資料或信件主旨（刪除全部資料後這張表會保留）
  db.exec(`CREATE TABLE IF NOT EXISTS system_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    logged_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS mail_trash (
    sha256 TEXT PRIMARY KEY,
    trashed_at TEXT NOT NULL
  )`);
  // 全新的資料庫（還沒匯入過）：先建立空的機器表，各分頁顯示「尚無資料」而不是錯誤
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'candidates'").get()) rebuildMachineTables(db);
  db.exec(EVALUATIONS_DDL);
  db.exec(LINKS_DDL);
  // 舊資料庫的投遞表沒有 commute（通勤，2026-12-08）：補空欄位，下次匯入時填入
  const subCols = db.prepare("SELECT name FROM pragma_table_info('submissions')").all() as Array<{ name: string }>;
  if (subCols.length && !subCols.some((c) => c.name === 'commute')) db.exec('ALTER TABLE submissions ADD COLUMN commute TEXT');
  // 舊資料庫的候選人表沒有 person_key：補欄位並用舊算法填一次（重新匯入後由去重重算）
  const cols = db.prepare("SELECT name FROM pragma_table_info('candidates')").all() as Array<{ name: string }>;
  if (cols.length && !cols.some((c) => c.name === 'person_key')) {
    db.exec("ALTER TABLE candidates ADD COLUMN person_key TEXT NOT NULL DEFAULT ''");
    backfillPersonKeys(db);
  }
  db.exec(HUMAN_DDL); // 疑似重複判定與人工修正：人工表，永不重建
  // 常用檢視與各職缺搜尋條件已依使用者要求刪除（2026-12-14）：舊資料庫開啟時一併移除這三張表
  for (const t of ['table_views', 'search_presets', 'search_preset_log']) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec(MANUAL_RESUME_DDL); // 人工轉成履歷的信：人工表
  db.exec(TRANSFER_DDL); // 人才庫轉介建立的應徵紀錄：人工表
  return db;
}

export function rebuildMachineTables(db: DatabaseSync): void {
  for (const t of MACHINE_TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
  db.exec(`
    CREATE TABLE emails (
      file TEXT PRIMARY KEY, sha256 TEXT NOT NULL, subject TEXT, from_addr TEXT, mail_date TEXT, kind TEXT NOT NULL
    );
    CREATE TABLE candidates (
      candidate_key TEXT PRIMARY KEY, job_code TEXT NOT NULL, name TEXT, phone TEXT, email TEXT, residence TEXT,
      channels TEXT, submission_count INTEGER, first_received_at TEXT, last_received_at TEXT,
      fulltime_months INTEGER, fulltime_unknown_count INTEGER, other_experience_notes TEXT,
      warnings TEXT, other_jobs TEXT, same_name_hints TEXT, security_flags TEXT, primary_submission_id INTEGER,
      fulltime_tentative_count INTEGER NOT NULL DEFAULT 0,
      person_key TEXT NOT NULL DEFAULT '' -- 「人」的鍵（跨職缺，含人工判定同一人／不是同一人）
    );
    CREATE TABLE submissions (
      id INTEGER PRIMARY KEY, file TEXT NOT NULL REFERENCES emails(file), candidate_key TEXT NOT NULL REFERENCES candidates(candidate_key),
      channel TEXT, job_code TEXT, job_title_raw TEXT, received_at TEXT, received_at_source TEXT, mail_date TEXT, forwarded_by TEXT,
      name TEXT, phone TEXT, email TEXT, residence TEXT, desired_salary TEXT, available_date TEXT, desired_location TEXT,
      employment_status TEXT, education TEXT, skills TEXT, certs TEXT, languages TEXT, driver_license TEXT,
      self_intro TEXT, autobiography TEXT /* 受限欄位：不匯出 */, screening_answer TEXT, claimed_years TEXT,
      portfolio_urls TEXT, sensitive_removed TEXT, warnings TEXT, security_flags TEXT, free_text_experience TEXT,
      commute TEXT
    );
    CREATE TABLE experiences (
      id INTEGER PRIMARY KEY AUTOINCREMENT, submission_id INTEGER NOT NULL REFERENCES submissions(id),
      company TEXT, title TEXT, start TEXT, end TEXT, ongoing INTEGER, precision TEXT, declared_type TEXT,
      employment_type TEXT, type_basis TEXT, months_stated INTEGER, months_computed INTEGER, months INTEGER,
      industry TEXT, duties TEXT, evidence TEXT, notes TEXT
    );
    CREATE TABLE notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL REFERENCES emails(file), type TEXT, summary TEXT,
      sender_name TEXT, sender_email TEXT, related_candidate_key TEXT
    );
  `);
  db.exec(EVALUATIONS_DDL);
  db.exec(LINKS_DDL);
}

const j = (v: unknown): string => JSON.stringify(v);

export function writeAll(db: DatabaseSync, results: IngestResult[], entries: SubEntry[], candidates: Candidate[], links: Array<[string, string]> = []): void {
  // 重建資料表與寫入在同一個交易裡：中途失敗就整個還原，不會留下空的資料庫
  db.exec('BEGIN');
  try {
    rebuildMachineTables(db);
    const insEmail = db.prepare('INSERT INTO emails VALUES (?,?,?,?,?,?)');
    for (const r of results) insEmail.run(r.file, r.sha256, r.subject, r.fromAddr, r.mailDate, r.kind);

    const keyOf = new Map<number, string>();
    const insCand = db.prepare('INSERT INTO candidates VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const c of candidates) {
      for (const m of c.members) keyOf.set(m.id, c.key);
      const p = c.primary.sub;
      insCand.run(
        c.key, c.jobCode, p.name, p.phone, p.email, p.residence, j(c.channels), c.members.length, c.firstReceivedAt, c.lastReceivedAt,
        c.fullTimeMonths, c.fullTimeUnknownCount, j(c.otherExperienceNotes), j(c.warnings), j(c.otherJobs), j(c.sameNameHints),
        j([...new Set(c.members.flatMap((m) => m.sub.securityFlags))]), c.primary.id, c.fullTimeTentativeCount, c.personKey || c.key,
      );
    }

    const insSub = db.prepare(`INSERT INTO submissions VALUES (${new Array(33).fill('?').join(',')})`);
    const insExp = db.prepare('INSERT INTO experiences (submission_id,company,title,start,end,ongoing,precision,declared_type,employment_type,type_basis,months_stated,months_computed,months,industry,duties,evidence,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const e of entries) {
      const s = e.sub;
      insSub.run(
        e.id, e.file, keyOf.get(e.id) as string, s.channel, s.jobCode, s.jobTitleRaw, s.receivedAt, s.receivedAtSource, s.mailDate, s.forwardedBy,
        s.name, s.phone, s.email, s.residence, s.desiredSalary, s.availableDate, s.desiredLocation, s.employmentStatus, j(s.education),
        s.skills, s.certs, s.languages, s.driverLicense, s.selfIntro, s.autobiography, s.screeningAnswer, s.claimedYears,
        j(s.portfolioUrls), j(s.sensitiveRemoved), j(s.warnings), j(s.securityFlags), s.freeTextExperience, s.commute ?? '',
      );
      for (const x of s.experiences)
        insExp.run(e.id, x.company, x.title, x.start, x.end, x.ongoing ? 1 : 0, x.precision, x.declaredType, x.employmentType, x.typeBasis,
          x.monthsStated, x.monthsComputed, x.months, x.industry, x.duties, x.evidence, j(x.notes));
    }

    const insLink = db.prepare('INSERT INTO candidate_links (a, b) VALUES (?,?)');
    for (const [a, b] of links) insLink.run(a, b);

    // 非履歷通知；詢問信嘗試對應到已有候選人（以 Email 比對）
    const insNotice = db.prepare('INSERT INTO notices (file,type,summary,sender_name,sender_email,related_candidate_key) VALUES (?,?,?,?,?,?)');
    for (const r of results) {
      if (!r.notice) continue;
      const hit = candidates.find((c) => c.members.some((m) => m.email && m.email === r.notice?.senderEmail.toLowerCase()));
      insNotice.run(r.file, r.notice.type, r.notice.summary + (hit ? `（對應已收履歷：${hit.primary.sub.name}／${jobName(hit.jobCode)}，投遞 ${hit.lastReceivedAt.slice(0, 16).replace('T', ' ')}）` : ''), r.notice.senderName, r.notice.senderEmail, hit?.key ?? null);
    }
    reconcileReviews(db); // 候選人鍵可能改變：把覆核紀錄以信件指紋對回正確的人（同一個交易）
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  rescore(db, loadRules()); // 資料重建後依目前規則重算判定
}
