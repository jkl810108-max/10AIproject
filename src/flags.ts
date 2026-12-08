// 旗標：打電話前一定要先知道、但不是條件的事。只標示，不扣分、不淘汰、不影響判定（逐字稿 6:19）。
//   1. 住很遠（正職與兼職的範圍不同；履歷有寫可以北上會一併註明）
//   2. 可到職日超過一個月（以「今天」為基準）
//   3. 期望薪資超過職缺範圍
import { configFile } from './lib/config-dir.ts';
import { readFileSync } from 'node:fs';
import type { JobDef } from './lib/jobs.ts';
import type { JudgeView } from './judge.ts';
import { parseSalary } from './resumes.ts';
import { POLICY } from './policy.ts';

export interface Flag { kind: 'commute' | 'available' | 'salary'; level: 'info' | 'warn'; text: string }
export interface FlagConfig { provisional?: boolean; note?: string; commuteOk: string[]; commuteOkParttime: string[]; northPhrases: string[] }

const DEFAULT_FLAGS_PATH = configFile('flags.json');
let flagsPath = DEFAULT_FLAGS_PATH;
export const getFlagsPath = (): string => flagsPath;
export function loadFlags(path = flagsPath): FlagConfig { return JSON.parse(readFileSync(path, 'utf8')) as FlagConfig; }
/** 旗標設定。「評分條件設定」儲存後就地重新載入。 */
export const FLAG_CONFIG: FlagConfig = loadFlags();
export function reloadFlags(): void { const f = loadFlags(); for (const k of Object.keys(FLAG_CONFIG)) delete (FLAG_CONFIG as unknown as Record<string, unknown>)[k]; Object.assign(FLAG_CONFIG, f); }
/** 測試可改成暫存檔；null 改回正式檔。 */
export function setFlagsPath(p: string | null): void { flagsPath = p ?? DEFAULT_FLAGS_PATH; reloadFlags(); }

const place = (s: string): string => (s ?? '').normalize('NFKC').replace(/台/g, '臺');

/**
 * F2（2026-12-08）居住地辨識成縣市：接受全名（新北市板橋區）、省略「市／縣」（新北板橋）、英文（Zhonghe, New Taipei）。
 * 取文字中最早出現的縣市；新竹、嘉義只寫兩字時當成市（與縣同樣不在預設通勤範圍內）。認不出來回 null。
 */
const COUNTIES: Array<[string, string[], string[]]> = [
  // [標準名稱, 中文寫法（長的放前面）, 英文寫法]
  ['新北市', ['新北市', '新北', '臺北縣'], ['new taipei']],
  ['臺北市', ['臺北市', '臺北', '北市'], ['taipei']],
  ['基隆市', ['基隆市', '基隆'], ['keelung', 'jilong']],
  ['桃園市', ['桃園市', '桃園縣', '桃園'], ['taoyuan']],
  ['新竹縣', ['新竹縣', '竹北'], ['hsinchu county', 'zhubei']],
  ['新竹市', ['新竹市', '新竹'], ['hsinchu']],
  ['苗栗縣', ['苗栗縣', '苗栗'], ['miaoli']],
  ['臺中市', ['臺中市', '臺中'], ['taichung']],
  ['彰化縣', ['彰化縣', '彰化'], ['changhua']],
  ['南投縣', ['南投縣', '南投'], ['nantou']],
  ['雲林縣', ['雲林縣', '雲林'], ['yunlin']],
  ['嘉義縣', ['嘉義縣'], ['chiayi county']],
  ['嘉義市', ['嘉義市', '嘉義'], ['chiayi']],
  ['臺南市', ['臺南市', '臺南'], ['tainan']],
  ['高雄市', ['高雄市', '高雄'], ['kaohsiung']],
  ['屏東縣', ['屏東縣', '屏東'], ['pingtung']],
  ['宜蘭縣', ['宜蘭縣', '宜蘭'], ['yilan']],
  ['花蓮縣', ['花蓮縣', '花蓮'], ['hualien']],
  ['臺東縣', ['臺東縣', '臺東'], ['taitung']],
  ['澎湖縣', ['澎湖縣', '澎湖'], ['penghu']],
  ['金門縣', ['金門縣', '金門'], ['kinmen']],
  ['連江縣', ['連江縣', '馬祖'], ['lienchiang', 'matsu']],
];
export function countyOf(s: string): string | null {
  const t = place(s).toLowerCase();
  let best: { at: number; len: number; name: string } | null = null;
  for (const [name, zh, en] of COUNTIES) {
    for (const w of [...zh, ...en]) {
      const at = w.charCodeAt(0) < 128 ? t.search(new RegExp('\\b' + w.replace(/ /g, '\\s+') + '\\b')) : t.indexOf(w);
      if (at < 0) continue;
      // 同一位置取較長的寫法（New Taipei 優先於 Taipei、新竹縣優先於新竹）
      if (!best || at < best.at || (at === best.at && w.length > best.len)) best = { at, len: w.length, name };
    }
  }
  return best ? best.name : null;
}

function addMonths(d: Date, n: number): Date {
  const total = d.getUTCMonth() + n;
  const y = d.getUTCFullYear() + Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last)));
}

export function availabilityFlag(text: string, asOf: Date): Flag | null {
  if (!text.trim()) return { kind: 'available', level: 'info', text: '可到職日未提供' };
  const t = text.normalize('NFKC');
  const limit = addMonths(asOf, 1);
  const ymd = /(\d{4})[/.-](\d{1,2})(?:[/.-](\d{1,2}))?/.exec(t);
  if (ymd) {
    const d = new Date(Date.UTC(+ymd[1], +ymd[2] - 1, +(ymd[3] ?? 1)));
    if (d > limit) return { kind: 'available', level: 'warn', text: `可到職日 ${text}，超過一個月（基準日 ${asOf.toISOString().slice(0, 10).replace(/-/g, '/')}）` };
    return null;
  }
  if (/(兩|二|三|四|五|六|[2-9])\s*個月|半年|提前.{0,4}(兩|二|三|[2-9])\s*個月/.test(t)) return { kind: 'available', level: 'warn', text: `可到職日「${text}」，超過一個月` };
  if (/隨時|一週|1週|兩週|2週|三週|3週|一個月|1個月|錄取後|立即/.test(t)) return null;
  return { kind: 'available', level: 'warn', text: `可到職日「${text}」無法判斷是否超過一個月，需確認` };
}

export function computeFlags(v: JudgeView, job: JobDef, asOfIso: string, cfg: FlagConfig = FLAG_CONFIG): Flag[] {
  const out: Flag[] = [];
  const parttime = job.type === '兼職';
  const ok = parttime ? cfg.commuteOkParttime : cfg.commuteOk;
  const loc = v.residence.trim();
  // 人資規則選項（第 4 題）：預設可看自傳；選「不看自傳」時只看希望工作地與可到職日欄位
  const north = cfg.northPhrases.some((p) => `${POLICY.flags.commuteSelfIntro ? v.selfIntro : ''} ${v.desiredLocation} ${v.availableDate}`.includes(p));
  // 人資規則選項（第 13 題）：沒寫居住地預設提醒
  if (!loc) { if (POLICY.flags.noResidence) out.push({ kind: 'commute', level: 'warn', text: '居住地未提供，需詢問通勤' }); }
  else if (!countyOf(loc)) out.push({ kind: 'commute', level: 'warn', text: `居住地「${loc}」看不出是哪個縣市，通勤待確認` });
  else if (!ok.some((a) => (countyOf(a) ?? place(a)) === countyOf(loc)))
    out.push({ kind: 'commute', level: 'warn', text: `居住地 ${loc}，離工作地點較遠${north ? '（履歷寫可北上／可搬遷）' : '，需詢問通勤'}${parttime ? '；兼職職缺請特別注意' : ''}` });

  // 人資規則選項（第 13 題）：預設從基準日算；選「從投遞那天算」時用最早的投遞日
  const base = POLICY.flags.availableBase === 'received' && /^\d{4}-\d{2}-\d{2}/.test(v.firstReceivedAt) ? v.firstReceivedAt.slice(0, 10) : asOfIso;
  const af0 = availabilityFlag(v.availableDate, new Date(`${base}T00:00:00Z`));
  const af = af0 && !POLICY.flags.unclearAvailable && af0.text.includes('無法判斷是否超過一個月') ? null : af0;
  // C 打工平台的履歷本來就沒有「可到職日」欄位：沒寫是正常的，不標「未提供」（避免每個人都掛同一個旗標）
  const cOnly = v.channels.length > 0 && v.channels.every((c) => c.startsWith('C'));
  if (af && !(cOnly && !v.availableDate.trim())) out.push(af);

  const exp = parseSalary(v.desiredSalary);
  // 人資規則選項（第 13 題）：面議、沒填預設不提醒；業務「底薪＋獎金」預設拿底薪當月薪比
  if (POLICY.flags.negotiable && (exp.type === '面議' || exp.type === '未填')) out.push({ kind: 'salary', level: 'info', text: `期望薪資${exp.type === '面議' ? '寫「面議」' : '沒填'}，要問期望薪資` });
  if (POLICY.flags.salesBase === 'confirm' && job.salary.unit === '底薪') {
    if (exp.amount !== null) out.push({ kind: 'salary', level: 'info', text: `期望薪資「${v.desiredSalary}」；職缺是底薪加獎金（底薪 ${job.salary.min.toLocaleString()}–${job.salary.max.toLocaleString()}），依人資規則選項不直接比較，需確認` });
    return out;
  }
  const jobUnit = job.salary.unit === '時薪' ? '時薪' : '月薪'; // 底薪、月薪都以月計
  const range = `${job.salary.unit} ${job.salary.min.toLocaleString()}–${job.salary.max.toLocaleString()}`;
  // 年薪、日薪：不靜默略過。年薪以 12 個月概算月薪僅供參考（是否含年終等獎金月數未知），超過上限時提醒；日薪只提醒計薪方式不同
  if (exp.amount !== null && exp.type === '年薪' && jobUnit === '月薪') {
    const am = POLICY.flags.annualMonths; // 人資規則選項（第 15 題 J5）：預設 ÷12
    const monthly = Math.round(exp.amount / am);
    if (monthly > job.salary.max || POLICY.flags.unitMismatch) out.push(monthly > job.salary.max
      ? { kind: 'salary', level: 'warn', text: `期望年薪 ${v.desiredSalary}，以 ${am} 個月概算約月薪 ${monthly.toLocaleString()} 元，超過職缺範圍（${range}）；年薪是否含年終等獎金待確認` }
      : { kind: 'salary', level: 'info', text: `期望薪資以年薪表示（${v.desiredSalary}，以 ${am} 個月概算約月薪 ${monthly.toLocaleString()} 元），與職缺計薪方式不同（${range}），需確認` });
  } else if (exp.amount !== null && (exp.type === '年薪' || exp.type === '日薪')) {
    if (POLICY.flags.unitMismatch) out.push({ kind: 'salary', level: 'info', text: `期望薪資「${v.desiredSalary}」與職缺計薪方式不同（${range}），需確認` });
  }
  if (exp.amount !== null && (exp.type === '月薪' || exp.type === '時薪')) {
    if (exp.type !== jobUnit) { if (POLICY.flags.unitMismatch) out.push({ kind: 'salary', level: 'info', text: `期望薪資「${v.desiredSalary}」與職缺計薪方式不同（${job.salary.unit} ${job.salary.min.toLocaleString()}–${job.salary.max.toLocaleString()}），需確認` }); }
    else if (exp.amount > job.salary.max) out.push({ kind: 'salary', level: 'warn', text: `期望薪資 ${v.desiredSalary}，超過職缺範圍（${job.salary.unit} ${job.salary.min.toLocaleString()}–${job.salary.max.toLocaleString()}）` });
  }
  return out;
}
