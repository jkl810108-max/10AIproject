// AI 輔助：替每個任務從資料庫準備輸入（伺服器端準備，前端只送代碼或使用者自己輸入的文字），並把結果對回系統的資料。
// 候選人鍵含電話，送給 AI 前一律換成代號（p1、p2…），結果回來再換回。
import type { DatabaseSync } from 'node:sqlite';
import { AI_TASKS, isAiTask, runAiTask, type AiFile, type AiResult, type AiTaskId } from './ai.ts';
import { mailAttachment, mailContent } from './mails.ts';
import { CHANNELS } from './manual-resume.ts';
import { JOBS, jobName } from './lib/jobs.ts';
import { loadRules } from './rules.ts';
import { personGroupsOf } from './dupes.ts';

type Row = Record<string, unknown>;
type Body = Record<string, unknown>;
const s = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const bad = (error: string): AiResult => ({ ok: false, code: 'bad_request', error });

/** 一位候選人（代表份投遞）可給 AI 看的履歷文字：不含姓名、電話、Email、自傳（與判定一致，自傳不參與）。 */
export function resumeText(db: DatabaseSync, key: string): string {
  const c = db.prepare('SELECT primary_submission_id pid, residence FROM candidates WHERE candidate_key = ?').get(key) as Row | undefined;
  if (!c) return '';
  const sub = db.prepare('SELECT skills, certs, languages, education, self_intro, screening_answer, free_text_experience, desired_location FROM submissions WHERE id = ?').get(c.pid as number) as Row | undefined;
  const exps = db.prepare('SELECT company, title, start, end, ongoing, employment_type, duties FROM experiences WHERE submission_id = ? ORDER BY id').all(c.pid as number) as Row[];
  const line = (label: string, v: unknown) => (v ? `${label}：${String(v)}` : '');
  return [
    line('技能', sub?.skills), line('證照', sub?.certs), line('語文', sub?.languages), line('學歷', sub?.education),
    ...exps.map((e) => `經歷：${e.company ?? ''}／${e.title ?? ''}（${e.start ?? ''}～${e.ongoing ? '仍在職' : e.end ?? ''}，${e.employment_type ?? '未註明'}）${e.duties ? '：' + String(e.duties) : ''}`),
    line('經歷敘述', sub?.free_text_experience), line('自我推薦', sub?.self_intro), line('篩選題', sub?.screening_answer), line('希望地點', sub?.desired_location),
  ].filter(Boolean).join('\n').slice(0, 6000);
}

/** 執行一個 AI 任務（POST /api/ai/<task>）。 */
export async function aiRun(db: DatabaseSync, inboxRoot: string, task: string, body: Body): Promise<AiResult> {
  if (!isAiTask(task)) return { ok: false, code: 'unknown_task', error: '沒有這項 AI 功能' };
  const t: AiTaskId = task;
  switch (t) {
    case 'resume-fields':
    case 'mail-class': {
      const m = mailContent(db, s(body.sha, 64), inboxRoot);
      if (!m.ok) return bad(m.error);
      const input = { subject: m.subject, body: m.body.join('\n').slice(0, 6000), attachments: m.attachments.map((a) => `【${a.name}】\n${a.text.join('\n')}`).join('\n').slice(0, 4000) };
      if (t === 'mail-class') return runAiTask(t, input);
      const jobs = JOBS.map((j) => ({ code: j.code, title: j.title }));
      return runAiTask(t, { ...input, jobs, channels: CHANNELS }, { jobs, channels: CHANNELS });
    }
    case 'ocr': {
      const a = mailAttachment(db, s(body.sha, 64), inboxRoot, s(body.name, 300));
      if (!a.ok) return bad(a.error);
      if (a.data.length > 10 * 1024 * 1024) return bad('附件超過 10 MB，不送給 AI');
      const files: AiFile[] = [{ name: a.name, mime: a.mime, data: a.data.toString('base64') }];
      return runAiTask(t, { name: a.name }, {}, files);
    }
    case 'search-query': {
      const text = s(body.text, 1000).trim();
      if (!text) return bad('請先在搜尋框寫下要找什麼樣的人');
      return runAiTask(t, { text });
    }
    case 'rules-draft': {
      const text = s(body.text, 8000).trim();
      if (!text) return bad('請貼上職缺說明');
      return runAiTask(t, { title: s(body.title, 80), text });
    }
    case 'mail-polish': {
      const subject = s(body.subject, 200), text = s(body.body, 8000);
      if (!text.trim()) return bad('沒有信件內容');
      return runAiTask(t, { subject, body: text }, { subject, body: text });
    }
    case 'template-draft': {
      const kind = s(body.kind, 20);
      const label = ({ reject: '婉拒信', interview: '面試邀約信', backup: '備取通知信' } as Record<string, string>)[kind];
      if (!label) return bad('不認得的信件種類');
      const note = s(body.note, 500).trim();
      return runAiTask(t, { 信件種類: label, 專員的要求: note || '（沒有特別要求）', 目前的範本: { subject: s(body.subject, 200), body: s(body.body, 8000) } }, { kind });
    }
    case 'evidence': {
      const key = s(body.key, 200), mustId = s(body.mustId, 100);
      const c = db.prepare('SELECT job_code FROM candidates WHERE candidate_key = ?').get(key) as Row | undefined;
      if (!c) return bad('找不到這位候選人');
      // 跨職缺推薦的列：條件來自推薦職缺（body.job）
      const job = s(body.job, 20) || (c.job_code as string);
      const rule = loadRules().jobs[job]?.must.find((m) => m.id === mustId);
      if (!rule) return bad('找不到這條必要條件');
      const source = resumeText(db, key);
      return runAiTask(t, { condition: rule.label, keywords: rule.groups ?? [], resume: source }, { source });
    }
    case 'employment-type': {
      const key = s(body.key, 200);
      const c = db.prepare('SELECT primary_submission_id pid FROM candidates WHERE candidate_key = ?').get(key) as Row | undefined;
      if (!c) return bad('找不到這位候選人');
      const exps = (db.prepare("SELECT company, title, start, end, ongoing, duties FROM experiences WHERE submission_id = ? AND type_basis = 'assumed' ORDER BY id").all(c.pid as number) as Row[])
        .map((e, i) => ({ index: i, company: e.company ?? '', title: e.title ?? '', period: `${e.start ?? ''}～${e.ongoing ? '仍在職' : e.end ?? ''}`, duties: s(e.duties, 800) }));
      if (!exps.length) return bad('這位候選人沒有「工作性質未註明」的經歷');
      const r = await runAiTask(t, { experiences: exps }, { count: exps.length });
      if (!r.ok) return r;
      const items = (r.result as { items: Array<{ index: number; type: string; reason: string }> }).items.map((x) => ({ ...x, company: exps[x.index].company, title: exps[x.index].title, period: exps[x.index].period }));
      return { ...r, result: { items } };
    }
    case 'summary': {
      const keys = (Array.isArray(body.keys) ? body.keys : []).map((k) => s(k, 200)).filter(Boolean).slice(0, 4);
      if (!keys.length) return bad('請先勾選要摘要的人');
      const alias = new Map(keys.map((k, i) => [`p${i + 1}`, k]));
      const sources: Record<string, string> = {};
      const people = [...alias].map(([a, k]) => {
        const c = db.prepare('SELECT job_code FROM candidates WHERE candidate_key = ?').get(k) as Row | undefined;
        sources[a] = resumeText(db, k);
        return { key: a, job: jobName((c?.job_code as string) ?? ''), resume: sources[a] };
      });
      const r = await runAiTask(t, { people }, { sources });
      if (!r.ok) return r;
      const names = new Map(keys.map((k) => [k, ((db.prepare('SELECT name FROM candidates WHERE candidate_key = ?').get(k) as Row | undefined)?.name as string) ?? '']));
      const out = (r.result as { people: Array<{ key: string; points: unknown[] }> }).people.map((p) => ({ ...p, key: alias.get(p.key)!, name: names.get(alias.get(p.key)!) ?? '' }));
      return { ...r, result: { people: out } };
    }
    case 'talent-similar': {
      const job = s(body.job, 20);
      const def = JOBS.find((j) => j.code === job);
      if (!def) return bad('找不到這個職缺');
      const rules = loadRules().jobs[job];
      const groups = personGroupsOf(db);
      const applied = new Set((db.prepare('SELECT candidate_key k FROM candidates WHERE job_code = ?').all(job) as Row[]).map((r) => groups.get(r.k as string)));
      const seen = new Set<string>();
      const pick: string[] = [];
      for (const r of db.prepare('SELECT candidate_key k FROM candidates WHERE job_code IS NOT NULL AND job_code <> ? ORDER BY first_received_at').all(job) as Row[]) {
        const p = groups.get(r.k as string) ?? (r.k as string);
        if (applied.has(p) || seen.has(p)) continue;
        seen.add(p); pick.push(r.k as string);
        if (pick.length >= 80) break;
      }
      if (!pick.length) return bad('沒有其他職缺的應徵者可以比對');
      const alias = new Map(pick.map((k, i) => [`p${i + 1}`, k]));
      const candidates = [...alias].map(([a, k]) => ({ key: a, resume: resumeText(db, k).slice(0, 600) }));
      const r = await runAiTask(t, { job: { title: def.title, must: rules?.must.map((m) => m.label) ?? [], bonus: rules?.bonus.map((b) => b.label) ?? [] }, candidates }, { keys: [...alias.keys()] });
      if (!r.ok) return r;
      const out = (r.result as { items: Array<{ key: string; reason: string }> }).items.map((x) => {
        const k = alias.get(x.key)!;
        const c = db.prepare('SELECT name, job_code FROM candidates WHERE candidate_key = ?').get(k) as Row;
        return { key: k, name: c.name as string, from: jobName(c.job_code as string), reason: x.reason };
      });
      return { ...r, result: { items: out } };
    }
    case 'synonyms': {
      const terms = new Map<string, string>();
      for (const r of db.prepare("SELECT skills FROM submissions WHERE skills IS NOT NULL AND skills <> ''").all() as Row[]) {
        for (const w of String(r.skills).split(/[、,，;；/|\n]+/)) {
          const x = w.replace(/^技能[:：]/, '').trim();
          if (x.length >= 2 && x.length <= 30 && !terms.has(x.toLowerCase())) terms.set(x.toLowerCase(), x);
        }
      }
      const list = [...terms.values()].slice(0, 400);
      if (list.length < 2) return bad('履歷裡的技能詞太少，無法建議');
      return runAiTask(t, { terms: list }, { terms: list });
    }
  }
  return { ok: false, code: 'unknown_task', error: '沒有這項 AI 功能' };
}

