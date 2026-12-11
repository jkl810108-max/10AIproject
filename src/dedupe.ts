// 去重：同一職缺、聯絡方式（電話或 Email）相同 → 合併為一位候選人，但每次投遞都保留。
// 姓名相同但聯絡方式不同 → 不合併，只提示。不同職缺 → 分開看（但標示同一人亦投其他職缺）。
// 規則為暫定版（Q19–Q21 待確認），邏輯集中在此檔，日後調整只改這裡。
import type { IngestResult } from './ingest.ts';
import type { Submission } from './types.ts';
import { gaps, overlaps, tenure } from './lib/exp.ts';
import { normEmail, normPhone } from './lib/text.ts';
import { pairKey } from './dupes.ts';
import type { Decisions } from './dupes.ts';
import { jobName } from './lib/jobs.ts';

export interface SubEntry {
  id: number; // 在 submissions 陣列中的序號
  file: string;
  sha: string; // 信件內容 sha256（人工判定與修正用它當鍵）
  sub: Submission;
  phone: string;
  email: string;
}

export interface Candidate {
  key: string;
  jobCode: string;
  primary: SubEntry; // 代表資料（經歷最完整者，同則取最新）
  members: SubEntry[];
  channels: string[];
  firstReceivedAt: string;
  lastReceivedAt: string;
  fullTimeMonths: number;
  fullTimeUnknownCount: number;
  fullTimeTentativeCount: number;
  otherExperienceNotes: string[];
  warnings: string[];
  otherJobs: string[];
  /** 「人」的鍵（跨職缺）：同一人的各職缺候選人相同。履歷資料庫、週報人數、推薦、人才庫都以它分人（含人工判定）。 */
  personKey: string;
  sameNameHints: string[];
}

class UF {
  p: number[];
  constructor(n: number) { this.p = Array.from({ length: n }, (_v, i) => i); }
  find(x: number): number { return this.p[x] === x ? x : (this.p[x] = this.find(this.p[x])); }
  union(a: number, b: number): void { this.p[this.find(a)] = this.find(b); }
}

/**
 * 人工判定：『確認同一人』的一定合併；『不是同一人』的兩份履歷不會被合併——
 * 不只擋這兩份信直接相連，也擋經由第三封信（同電話或同 Email）間接連在一起。
 */
function clusterBy(entries: SubEntry[], dec: Decisions): Map<number, SubEntry[]> {
  const uf = new UF(entries.length);
  const idx = new Map(entries.map((e, i) => [e.sha, i]));
  const blocked = new Set(dec.different.map(([a, b]) => pairKey(a, b)));
  const members = new Map<number, number[]>(entries.map((_e, i) => [i, [i]]));
  /** 兩群之間有任何一對被判『不是同一人』就不能合併。 */
  const canJoin = (a: number, b: number): boolean => {
    const ra = uf.find(a), rb = uf.find(b);
    if (ra === rb) return true;
    for (const x of members.get(ra) ?? []) for (const y of members.get(rb) ?? []) if (blocked.has(pairKey(entries[x].sha, entries[y].sha))) return false;
    return true;
  };
  const join = (a: number, b: number): void => {
    const ra = uf.find(a), rb = uf.find(b);
    if (ra === rb) return;
    uf.union(ra, rb);
    const r = uf.find(ra);
    members.set(r, [...(members.get(ra) ?? []), ...(members.get(rb) ?? [])]);
    if (r !== ra) members.delete(ra);
    if (r !== rb) members.delete(rb);
  };
  for (const [a, b] of dec.same) { const x = idx.get(a), y = idx.get(b); if (x !== undefined && y !== undefined) join(x, y); }
  const seen = new Map<string, number[]>(); // 電話／Email → 用過它的信
  entries.forEach((e, i) => {
    for (const k of [e.phone.length >= 9 ? `p:${e.phone}` : '', e.email ? `e:${e.email}` : '']) {
      if (!k) continue;
      const prev = seen.get(k) ?? [];
      for (const j of prev) if (canJoin(i, j)) join(i, j);
      seen.set(k, [...prev, i]);
    }
  });
  const out = new Map<number, SubEntry[]>();
  entries.forEach((e, i) => {
    const r = uf.find(i);
    out.set(r, [...(out.get(r) ?? []), e]);
  });
  return out;
}

export { monthsText } from './lib/exp.ts';

function expNote(e: Submission['experiences'][number]): string {
  const period = e.start ? `${e.start.replace('-', '/')}～${e.ongoing ? '仍在職' : (e.end ?? '').replace('-', '/') || '?'}` : '期間不明';
  return `[${e.employmentType}] ${e.company} ${e.title}（${period}${e.months !== null ? `，${e.months}個月` : ''}）`;
}

export function dedupe(results: IngestResult[], dec: Decisions = { same: [], different: [] }): { entries: SubEntry[]; candidates: Candidate[]; links: Array<[string, string]> } {
  const entries: SubEntry[] = [];
  for (const r of results) {
    if (r.kind !== 'resume' || !r.submission) continue;
    entries.push({ id: entries.length, file: r.file, sha: r.sha256, sub: r.submission, phone: normPhone(r.submission.phone), email: normEmail(r.submission.email) });
  }

  // 全域「同一人」：跨職缺只用於提示
  const personOf = new Map<number, number>();
  const personCl = clusterBy(entries, dec);
  for (const [root, list] of personCl) for (const e of list) personOf.set(e.id, root);

  const candidates: Candidate[] = [];
  const jobs = [...new Set(entries.map((e) => e.sub.jobCode ?? '未對應'))];
  for (const job of jobs) {
    const inJob = entries.filter((e) => (e.sub.jobCode ?? '未對應') === job);
    for (const list of clusterBy(inJob, dec).values()) {
      const sorted = [...list].sort((a, b) => a.sub.receivedAt.localeCompare(b.sub.receivedAt));
      const primary = [...list].sort(
        (a, b) => b.sub.experiences.length - a.sub.experiences.length || b.sub.receivedAt.localeCompare(a.sub.receivedAt),
      )[0];
      const ident = [...list.map((e) => e.phone).filter((p) => p.length >= 9)].sort()[0] ?? [...list.map((e) => e.email).filter(Boolean)].sort()[0] ?? `file:${list[0].file}`;
      const ft = tenure(primary.sub.experiences.map((e) => ({ ...e, declaredType: e.declaredType, title: e.title }))); // 與判定頁同一個計算函式
      const warnings = [...new Set(list.flatMap((e) => e.sub.warnings))];
      if (overlaps(primary.sub.experiences.filter((e) => e.employmentType === '正職'))) warnings.push('正職經歷期間有重疊，重疊的月份只算一次（規則 Q10 待確認）');
      for (const g of gaps(primary.sub.experiences)) warnings.push(`正職經歷之間有 ${g.months} 個月空窗（${g.from}～${g.to}），僅供參考（依人資規則選項標示）`);
      if (ft.unknownCount) warnings.push(`有 ${ft.unknownCount} 段經歷月數不明（僅年份），未計入年資加總`);
      if (ft.invalidCount) warnings.push(`有 ${ft.invalidCount} 段經歷日期異常（起始晚於基準日或結束早於起始），可能誤植，未計入年資，請確認`);
      if (ft.tentativeCount) warnings.push(`有 ${ft.tentativeCount} 段經歷未註明工作性質，年資已照期間計入，但標示「正職待確認」`);
      const claimed = primary.sub.claimedYears;
      candidates.push({
        key: `${job}:${ident}`, jobCode: job, primary, members: sorted,
        channels: [...new Set(sorted.map((e) => e.sub.channel))],
        firstReceivedAt: sorted[0].sub.receivedAt, lastReceivedAt: sorted[sorted.length - 1].sub.receivedAt,
        fullTimeMonths: ft.months, fullTimeUnknownCount: ft.unknownCount, fullTimeTentativeCount: ft.tentativeCount,
        otherExperienceNotes: primary.sub.experiences.filter((e) => e.employmentType !== '正職').map(expNote),
        warnings: claimed ? [...warnings, `平台自填總年資「${claimed}」僅供對照，未用於計算`] : warnings,
        otherJobs: [], sameNameHints: [], personKey: '',
      });
    }
  }

  // 提示：同一人亦投其他職缺；同名但聯絡方式不同
  for (const c of candidates) {
    const pid = personOf.get(c.primary.id);
    c.otherJobs = [...new Set(entries.filter((e) => personOf.get(e.id) === pid && (e.sub.jobCode ?? '未對應') !== c.jobCode).map((e) => e.sub.jobCode ?? '未對應'))];
    const names = new Set(c.members.map((m) => m.sub.name));
    c.sameNameHints = [...new Set(
      entries
        .filter((e) => names.has(e.sub.name) && personOf.get(e.id) !== pid)
        .map((e) => `${e.sub.jobCode ? jobName(e.sub.jobCode) : '未對應職缺'} 同名「${e.sub.name}」${c.members.some((m) => (m.phone.length >= 9 && m.phone === e.phone) || (m.email && m.email === e.email)) ? '聯絡方式相同，但已人工判定不是同一人' : '但電話與 Email 皆不同，視為不同人'}（未合併）`),
    )];
  }
  // 鍵必須唯一：兩位候選人若共用同一支電話（例如被人工判定『不是同一人』），較晚者加上信件 sha 後綴
  const byKey = new Map<string, Candidate[]>();
  for (const c of candidates) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    const minSha = (c: Candidate): string => c.members.map((m) => m.sha).sort()[0];
    group.sort((x, y) => minSha(x).localeCompare(minSha(y)));
    for (const c of group.slice(1)) c.key = `${c.key}#${minSha(c).slice(0, 8)}`;
  }
  candidates.sort((a, b) => a.jobCode.localeCompare(b.jobCode) || a.firstReceivedAt.localeCompare(b.firstReceivedAt));
  // 人的鍵：同一人（personOf 相同）的候選人中，字典序最小的候選人鍵
  const personKeyOf = new Map<number, string>();
  for (const c of candidates) {
    const pid = personOf.get(c.primary.id) as number;
    const cur = personKeyOf.get(pid);
    if (cur === undefined || c.key < cur) personKeyOf.set(pid, c.key);
  }
  for (const c of candidates) c.personKey = personKeyOf.get(personOf.get(c.primary.id) as number) as string;
  // 人工確認為同一人、但投遞不同職缺（所以是不同候選人）→ 記下連結，讓履歷資料庫與週報把他們算成同一人
  const keyOfEntry = new Map<number, string>();
  for (const c of candidates) for (const m of c.members) keyOfEntry.set(m.id, c.key);
  const bySha = new Map(entries.map((e) => [e.sha, e]));
  const links: Array<[string, string]> = [];
  for (const [a, b] of dec.same) {
    const x = bySha.get(a), y = bySha.get(b);
    if (x && y && keyOfEntry.get(x.id) !== keyOfEntry.get(y.id)) links.push([keyOfEntry.get(x.id) as string, keyOfEntry.get(y.id) as string]);
  }
  return { entries, candidates, links };
}
