// 關鍵字比對：判定（必要條件）與搜尋共用。不計分、只回傳「命中哪個詞、在哪個欄位、原文片段」。
// 規則：全形半形、大小寫視為相同；純英數的詞要「完整單字」相符（Java 不會命中 JavaScript，SA 不會命中 Asing）。

export interface MatchExp { company: string; title: string; duties: string; industry: string }

/** 供比對的履歷欄位（受保護的個人資料與自傳本來就不在其中）。 */
export interface MatchView {
  skills: string; certs: string; languages: string; education: string[]; selfIntro: string; screening: string;
  links: string[]; freeText: string; jobTitleRaw: string; residence: string; desiredLocation: string;
  driverLicense: string; availableDate: string; desiredSalary: string; experiences: MatchExp[];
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

export interface CondResult { alts: string[]; hits: Array<{ kw: string[]; field: string; snippet: string }>; matched: boolean }

export function matchResume(v: MatchView, conditions: string[][], scopes: string[]): CondResult[] {
  const texts = fieldTexts(v, scopes);
  return conditions.map((alts) => {
    const hits: CondResult['hits'] = [];
    for (const [, label, text] of texts) {
      const nt = norm(text);
      const found = alts.filter((a) => pattern(a).test(nt));
      if (found.length) hits.push({ kw: found, field: label, snippet: snippet(text, found) });
    }
    return { alts, hits, matched: hits.length > 0 };
  });
}
