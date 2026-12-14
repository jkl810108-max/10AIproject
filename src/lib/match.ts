// 關鍵字比對：判定（必要條件）與搜尋共用。不計分、只回傳「命中哪個詞、在哪個欄位、原文片段」。
// 規則：全形半形、大小寫視為相同；純英數的詞要「完整單字」相符（Java 不會命中 JavaScript，SA 不會命中 Asing）。

export interface MatchExp { company: string; title: string; duties: string; industry: string }

/** 供比對的履歷欄位（受保護的個人資料與自傳本來就不在其中）。 */
export interface MatchView {
  skills: string; certs: string; languages: string; education: string[]; selfIntro: string; screening: string;
  links: string[]; freeText: string; jobTitleRaw: string; residence: string; desiredLocation: string;
  driverLicense: string; commute?: string; availableDate: string; desiredSalary: string; experiences: MatchExp[];
}

export const SCOPES: Array<[string, string]> = [
  ['skills', '技能'], ['experiences', '工作經歷'], ['certs', '證照'], ['education', '學歷'], ['languages', '語文能力'],
  ['jobTitle', '應徵職缺'], ['selfIntro', '自我推薦'], ['screening', '篩選題回答'], ['freeText', '自薦內文'],
  ['location', '居住地／希望工作地點'], ['driverLicense', '駕照'], ['availableDate', '可到職日'], ['desiredSalary', '期望薪資'], ['links', '作品集／連結'],
];
const SCOPE_LABEL = new Map(SCOPES);
export const DEFAULT_SEARCH_SCOPES = SCOPES.map(([k]) => k).filter((k) => !['selfIntro', 'links'].includes(k));
/** 必要條件判定使用的欄位範圍。 */
export const JUDGE_SCOPES = ['skills', 'certs', 'experiences', 'education', 'languages', 'selfIntro', 'screening', 'links', 'freeText'];

export const norm = (s: string): string => (s ?? '').normalize('NFKC').toLowerCase();

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patCache = new Map<string, RegExp>();
export function pattern(kw: string): RegExp {
  const k = norm(kw);
  let p = patCache.get(k);
  if (!p) {
    p = /^[a-z0-9 .+#/&-]+$/.test(k) ? new RegExp(`(?<![a-z0-9])${escRe(k)}(?![a-z0-9])`, 'g') : new RegExp(escRe(k), 'g');
    patCache.set(k, p);
  }
  p.lastIndex = 0;
  return p;
}
export const has = (text: string, kw: string): boolean => pattern(kw).test(norm(text));

/** 每行一個條件；同一行用「|」或「或」分隔同義詞（任一命中即算命中這個條件）。 */
export function parseConditions(text: string): string[][] {
  const out: string[][] = [];
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const alts = line.split(/\s*(?:\||｜|\s或\s|或)\s*/).map((a) => a.trim()).filter(Boolean);
    if (alts.length) out.push(alts);
  }
  return out;
}

export function fieldTexts(v: MatchView, scopes: string[]): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  for (const key of scopes) {
    if (key === 'experiences') {
      for (const e of v.experiences) out.push(['experiences', `工作經歷：${`${e.company} ${e.title}`.trim()}`, [e.title, e.industry, e.duties].filter(Boolean).join('\n')]);
    } else if (key === 'education') {
      for (const d of v.education) out.push(['education', '學歷', d]);
    } else if (key === 'location') {
      if (v.residence) out.push(['location', '居住地', v.residence]);
      if (v.desiredLocation) out.push(['location', '希望工作地點', v.desiredLocation]);
    } else if (key === 'links') {
      if (v.links.length) out.push(['links', SCOPE_LABEL.get('links') as string, v.links.join('、')]);
    } else {
      const map: Record<string, string> = {
        skills: v.skills, certs: v.certs, languages: v.languages, jobTitle: v.jobTitleRaw, selfIntro: v.selfIntro, screening: v.screening,
        freeText: v.freeText, driverLicense: v.driverLicense, availableDate: v.availableDate, desiredSalary: v.desiredSalary,
      };
      if (map[key]) out.push([key, SCOPE_LABEL.get(key) as string, map[key]]);
    }
  }
  return out;
}

const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 已跳脫、並以 <mark> 標出關鍵字的原文片段（安全的 HTML）。 */
export function snippet(text: string, kws: string[], width = 28): string {
  const nt = norm(text);
  const spans: Array<[number, number]> = [];
  for (const k of kws) for (const m of nt.matchAll(new RegExp(pattern(k).source, 'g'))) spans.push([m.index as number, (m.index as number) + m[0].length]);
  spans.sort((a, b) => a[0] - b[0]);
  if (!spans.length) return escHtml(text.slice(0, width * 2));
  const s0 = Math.max(0, spans[0][0] - width);
  const e0 = Math.min(text.length, spans[0][1] + width);
  let pos = s0;
  let html = '';
  for (const [s, e] of spans) {
    if (s < s0 || e > e0 || s < pos) continue;
    html += `${escHtml(text.slice(pos, s))}<mark>${escHtml(text.slice(s, e))}</mark>`;
    pos = e;
  }
  html += escHtml(text.slice(pos, e0));
  return `${s0 > 0 ? '…' : ''}${html.replace(/\n/g, ' ／ ')}${e0 < text.length ? '…' : ''}`;
}

// ---------------------------------------------------------------- 否定句
// 「不會 SQL」「沒用過 Docker」「JavaScript 不熟」「無法配合出差」：詞出現了，但意思是沒有。這種命中不能當成正面證據。
// 只看同一個子句（以，。；！？換行切開）：關鍵字前面有否定詞、且否定詞之後沒有再出現正面詞（熟悉、擅長、會使用…）→ 否定；
// 關鍵字後面緊接著「不熟／不會／沒用過」或「：無」→ 否定。「、」不切子句（「不會 Java、Python」兩個都是否定），
// 但「不會 SQL、熟悉 MySQL」的 MySQL 前面有正面詞「熟悉」，所以是正面。
const NEG_BEFORE = /尚在學習|還在學習|正在學習|只看過|僅看過|只上過|僅上過|不會|不太會|不熟悉?|不擅長|不懂|不具備|沒有?(?:用過|使用過?|碰過|接觸過?|學過)|未(?:曾)?(?:使用|接觸|學過)|尚未(?:使用|接觸|學)|無法|不能|沒辦法|不方便|不便|不接受|不願意?|無(?=[^，。；\n]{0,8}經驗)|沒有(?=[^，。；\n]{0,8}經驗)|not familiar|no experience|never used|do(?:n't| not) know|cannot|can't/g;
const POS_CUE = /熟悉|熟練|擅長|精通|會使用|能使用|使用|具備|會|能|可以|有(?:[^，。；\n]{0,4})經驗|familiar|proficient|experienced|skilled/g;
// 含蓄的「還不會」（2026-12-14 依使用者要求）：尚在學習、只看過、僅上過課、接觸不多…。判「條件待確認」，不判未達
const SOFT = '尚在學習|還在學習|正在學習|學習中|只看過|僅看過|只上過課|僅上過課|接觸不多|接觸有限|經驗有限|尚未實作|沒有實作過|沒有實戰|不算熟|尚不熟';
const NEG_AFTER = new RegExp(`^\\s*(?:[:：]\\s*(?:無|沒有|不會)(?![a-z0-9])|[:：(（]?\\s*(?:目前)?(?:仍|還)?(?:不熟|不會|沒用過|沒有用過|未使用|尚未接觸|較不熟|不太熟|${SOFT}))`);
const CLAUSE = /[，,。；;！!？?\n]/;

/** text（已 norm）裡 [at, at+len) 這次出現是不是否定句裡的。 */
function negatedAt(nt: string, at: number, len: number): boolean {
  let st = at;
  while (st > 0 && !CLAUSE.test(nt[st - 1])) st--;
  let en = at + len;
  while (en < nt.length && !CLAUSE.test(nt[en])) en++;
  const before = nt.slice(st, at);
  let lastNeg = -1;
  // 在整個子句上找否定詞（「無 Docker 經驗」的「無」要看到後面的「經驗」才算），只採用出現在關鍵字前面的
  for (const m of nt.slice(st, en).matchAll(NEG_BEFORE)) if ((m.index as number) < before.length) lastNeg = Math.min((m.index as number) + m[0].length, before.length);
  if (lastNeg >= 0) {
    // 否定詞本身含「會」「能」等字，先把否定詞抹掉再找正面詞
    const rest = before.slice(lastNeg);
    if (!rest.replace(NEG_BEFORE, '　').match(POS_CUE)) return true;
  }
  return NEG_AFTER.test(nt.slice(at + len, en));
}

/** 詞有沒有「正面地」出現（至少一次不在否定句裡）。 */
export function hasPositive(text: string, kw: string): boolean {
  const nt = norm(text);
  for (const m of nt.matchAll(new RegExp(pattern(kw).source, 'g'))) if (!negatedAt(nt, m.index as number, m[0].length)) return true;
  return false;
}
/** 詞是不是只出現在否定句裡（出現過、但每次都是否定）。 */
export function onlyNegated(text: string, kw: string): boolean {
  const nt = norm(text);
  const ms = [...nt.matchAll(new RegExp(pattern(kw).source, 'g'))];
  return ms.length > 0 && ms.every((m) => negatedAt(nt, m.index as number, m[0].length));
}

export type Hit = { kw: string[]; field: string; snippet: string };
/**
 * hits：正面命中；negated：只出現在否定句裡的命中（不算命中，另列供引用）。matched 只看正面命中。
 * conflict：同一個條件同時有正面與否定的描述（例如「不會 SQL」又寫「熟悉 MySQL」）→ 判定應列為待確認。
 */
export interface CondResult { alts: string[]; hits: Hit[]; negated: Hit[]; matched: boolean; conflict: boolean }

export function matchResume(v: MatchView, conditions: string[][], scopes: string[]): CondResult[] {
  const texts = fieldTexts(v, scopes);
  return conditions.map((alts) => {
    const hits: Hit[] = [];
    const negated: Hit[] = [];
    for (const [, label, text] of texts) {
      const nt = norm(text);
      const found = alts.filter((a) => pattern(a).test(nt));
      if (!found.length) continue;
      const pos = found.filter((a) => hasPositive(text, a));
      const neg = found.filter((a) => onlyNegated(text, a));
      // 同一欄位裡同一個詞若正反都有（「不會 SQL…會 SQL」），正面命中照算，另把否定的句子列出
      const negAny = found.filter((a) => { const n = norm(text); return [...n.matchAll(new RegExp(pattern(a).source, 'g'))].some((m) => negatedAt(n, m.index as number, m[0].length)); });
      if (pos.length) hits.push({ kw: pos, field: label, snippet: snippet(text, pos) });
      if (neg.length || negAny.some((a) => !neg.includes(a))) negated.push({ kw: negAny, field: label, snippet: snippet(text, negAny) });
    }
    return { alts, hits, negated, matched: hits.length > 0, conflict: hits.length > 0 && negated.length > 0 };
  });
}
