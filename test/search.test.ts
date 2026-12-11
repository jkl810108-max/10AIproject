// 關鍵字搜尋與並排比較：以「人」為單位、命中依據附欄位與原文、英文完整單字、不計分不淘汰。自製信件，不依賴範例信件。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { COMPARE_ROWS, comparePeople, conditionsFromRules, getPresets, quickSearch, savePreset, searchPeople } from '../src/search.ts';
import { createReviewServer } from '../src/server.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 's.db');

interface M { name: string; job: string; phone: string; email: string; title: string; duties: string; skills: string; type?: string; start?: string; end?: string }
const mail = (m: M): string =>
  `From: ${m.email} <${m.email}>\r\nTo: hr@example.com\r\nSubject: 應徵${m.job}－${m.name}\r\nDate: Fri, 02 Oct 2026 10:00:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n您好。\n學歷：某大學 資訊系 學士（2018 畢）\n工作經歷：\n・${m.start ?? '2020/01'}～${m.end ?? '2023/12'}　某公司　${m.title}（${m.type ?? '全職'}）\n   1. ${m.duties}\n專長：${m.skills}\n手機：${m.phone}\nEmail：${m.email}\n居住地：臺北市，隨時可上班。\n期望待遇：面議\r\n`;
const put = (file: string, m: M): void => {
  const d = join(inboxDirOf(dbPath), '20261001000000');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, file), mail(m));
};
const withDb = <T>(f: (db: ReturnType<typeof openDb>) => T): T => { const db = openDb(dbPath); try { return f(db); } finally { db.close(); } };
// 測試預設不搜「應徵職缺」欄位（丙投的職缺名稱本身就含 Java）；要測範圍的案例會自己指定 scopes
const SK = ['skills', 'experiences', 'education', 'languages', 'certs'];
const search = (p: Parameters<typeof searchPeople>[1]) => withDb((db) => searchPeople(db, { scopes: SK, ...p }));
const names = (r: ReturnType<typeof search>) => r.rows.map((x) => x.name).sort();

let server: ReturnType<typeof createReviewServer>;
let base = '';
before(async () => {
  put('a.eml', { name: '甲', job: 'Java 後端工程師', phone: '0911000001', email: 'a@example.com', title: 'Java 工程師', duties: '以 Spring Boot 開發 API', skills: 'Java、Spring Boot、SQL <script>alert(1)</script>' });
  put('b.eml', { name: '乙', job: '前端工程師', phone: '0911000002', email: 'b@example.com', title: '前端工程師', duties: '用 JavaScript 與 Vue 開發網站', skills: 'JavaScript、Vue' });
  put('c.eml', { name: '丙', job: 'Java 後端工程師', phone: '0911000003', email: 'c@example.com', title: '後端工程師', duties: '維護系統，使用 Oracle', skills: 'Oracle', type: '兼職' });
  // 甲同一人（電話相同）又投前端 → 人為單位只算一位
  put('d.eml', { name: '甲', job: '前端工程師', phone: '0911000001', email: 'a2@example.com', title: 'Java 工程師', duties: '以 Spring Boot 開發 API', skills: 'Java、Spring Boot、SQL' });
  importInbox(dbPath);
  server = createReviewServer(dbPath);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
// 先關伺服器（它握著資料庫檔案），再刪暫存資料夾
after(async () => { await new Promise((r) => server.close(r)); rmSync(tmp, { recursive: true, force: true }); });

describe('比對規則', () => {
  it('英文要完整單字：Java 不會命中 JavaScript', () => {
    assert.deepEqual(names(search({ conditions: 'Java' })), ['甲']);
  });
  it('同義詞：「|」或「或」分隔，任一命中即可', () => {
    assert.deepEqual(names(search({ conditions: 'Vue | React' })), ['乙']);
    assert.deepEqual(names(search({ conditions: 'Oracle或Vue' })).length, 2);
  });
  it('全形半形、大小寫視為相同', () => {
    assert.deepEqual(names(search({ conditions: 'ｊａｖａ' })), ['甲']);
    assert.deepEqual(names(search({ conditions: 'SPRING BOOT' })), ['甲']);
  });
  it('中文關鍵字直接比對', () => assert.deepEqual(names(search({ conditions: '開發' })), ['乙', '甲']));
  it('井字開頭的行是註解，空行忽略', () => assert.deepEqual(names(search({ conditions: '# 備註\n\nJava' })), ['甲']));
});

describe('以「人」為單位', () => {
  it('同一人（電話相同）投兩個職缺，只算一位，並列出兩個職缺', () => {
    const r = search({ conditions: 'Java' });
    assert.equal(r.rows.length, 1);
    assert.deepEqual(r.rows[0].jobs, ['J01', 'J02']);
    assert.equal(r.total, 3, '全部 3 位（甲、乙、丙）');
  });
  it('職缺篩選：只看應徵該職缺的人（含同一人另投的職缺）', () => {
    assert.deepEqual(names(search({ conditions: '', job: 'J02' })), ['乙', '甲']);
    assert.deepEqual(names(search({ conditions: '', job: 'J01' })), ['丙', '甲']);
  });
});

describe('全部／任一、顯示全部、排序（不計分、不淘汰）', () => {
  it('全部條件都要命中 vs 命中任一', () => {
    assert.deepEqual(names(search({ conditions: 'Java\nOracle', mode: 'all' })), []);
    assert.deepEqual(names(search({ conditions: 'Java\nOracle', mode: 'any' })), ['丙', '甲']);
  });
  it('顯示全部履歷：沒全中的人也列出，並標示每個條件有沒有命中；沒有任何人被淘汰', () => {
    const r = search({ conditions: 'Java\nSQL', mode: 'all', showAll: true });
    assert.equal(r.rows.length, r.total);
    const jia = r.rows.find((x) => x.name === '甲')!;
    assert.equal(jia.passes, true);
    const bing = r.rows.find((x) => x.name === '丙')!;
    assert.deepEqual([bing.passes, bing.matchedCount], [false, 0]);
    assert.ok(r.rows.every((x) => x.conditions.length === 2));
  });
  it('依命中條件數排序', () => {
    const r = search({ conditions: 'Java\nSQL\nOracle', mode: 'any', sort: 'hits' });
    assert.equal(r.rows[0].name, '甲');
    assert.ok(r.rows[0].matchedCount >= r.rows[r.rows.length - 1].matchedCount);
  });
  it('沒有設定條件時列出所有人（不是空結果）', () => assert.equal(search({ conditions: '' }).rows.length, 3));
});

describe('命中依據：欄位＋原文片段，且是安全的 HTML', () => {
  it('每個條件列出命中的詞、欄位、片段，並用 <mark> 標出', () => {
    const h = search({ conditions: 'Spring Boot' }).rows[0].conditions[0];
    assert.equal(h.matched, true);
    assert.ok(h.hits.some((x) => x.field.startsWith('工作經歷') && x.snippet.includes('<mark>Spring Boot</mark>')));
    assert.ok(h.hits.some((x) => x.field === '技能'));
  });
  it('履歷內的 HTML 被跳脫，不會變成可執行的標籤', () => {
    const r = search({ conditions: 'SQL', scopes: ['skills'] });
    const snip = r.rows[0].conditions[0].hits[0].snippet;
    assert.ok(snip.includes('&lt;script&gt;') && !snip.includes('<script>'));
  });
  it('搜尋範圍可限制：只搜技能時，只在工作經歷出現的詞不會命中', () => {
    assert.deepEqual(names(search({ conditions: '維護系統', scopes: ['skills'] })), []);
    assert.deepEqual(names(search({ conditions: '維護系統', scopes: ['experiences'] })), ['丙']);
  });
  it('自傳不在搜尋範圍內（受限欄位）', () => {
    const db = openDb(dbPath);
    db.prepare("UPDATE submissions SET autobiography = '我最愛 Rust 與家庭' WHERE name = '乙'").run();
    db.close();
    assert.deepEqual(names(search({ conditions: 'Rust' })), []);
    assert.deepEqual(names(search({ conditions: '家庭' })), []);
  });
});

describe('正職年資下限', () => {
  it('丙是兼職、不計年資：下限 1 年時被排除；甲 48 個月通過', () => {
    assert.deepEqual(names(search({ conditions: '', minYears: 1 })), ['乙', '甲']);
    assert.deepEqual(names(search({ conditions: '', minYears: 5 })), []);
  });
});

describe('並排比較', () => {
  it('只能比 2–4 位；找不到的履歷要報錯', () => {
    withDb((db) => {
      const keys = (db.prepare('SELECT candidate_key k FROM candidates').all() as Array<{ k: string }>).map((x) => x.k);
      assert.equal(comparePeople(db, [keys[0]]).ok, false);
      assert.equal(comparePeople(db, ['a', 'b', 'c', 'd', 'e']).ok, false);
      assert.equal(comparePeople(db, [keys[0], 'no-such']).ok, false);
    });
  });
  it('列出各欄位、標出有差異的項目、並顯示條件命中', () => {
    withDb((db) => {
      const ks = (n: string) => (db.prepare('SELECT candidate_key k FROM candidates WHERE name = ? LIMIT 1').get(n) as { k: string }).k;
      const r = comparePeople(db, [ks('甲'), ks('乙')], 'Java\nVue');
      assert.ok(r.ok);
      if (!r.ok) return;
      assert.equal(r.cols.length, 2);
      assert.deepEqual(r.rows, COMPARE_ROWS);
      assert.equal(r.differs.skills, true);
      assert.equal(r.differs.driverLicense, false, '兩人都沒寫駕照 → 無差異');
      assert.deepEqual(r.cols[0].hits.map((h) => h.matched), [true, false]);
      assert.deepEqual(r.cols[1].hits.map((h) => h.matched), [false, true]);
      assert.match(r.cols[0].judge, /^Java 後端工程師 符合/);
      assert.doesNotMatch(r.cols[0].judge, /J0\d/, '畫面不顯示職缺代碼');
    });
  });
});

describe('履歷資料表／判定結果的搜尋框（與進階搜尋同一套比對）', () => {
  const quick = (q: string) => withDb((db) => {
    const keys = new Set(quickSearch(db, q).keys);
    return [...new Set((db.prepare('SELECT candidate_key k, name FROM candidates').all() as Array<{ k: string; name: string }>).filter((c) => keys.has(c.k)).map((c) => c.name))].sort();
  });
  it('英文以完整單字比對：Java 不會找到只寫 JavaScript 的乙（丙是因為應徵職缺名稱含 Java，預設範圍含應徵職缺，T28）', () => {
    assert.deepEqual(quick('Java'), ['丙', '甲']);
    assert.deepEqual(quick('JavaScript'), ['乙']);
  });
  it('會搜工作內容（只寫在工作內容裡的 Oracle、Spring Boot）', () => {
    assert.deepEqual(quick('Oracle'), ['丙']);
    assert.deepEqual(quick('API'), ['甲']);
  });
  it('可用「|」表示或；也可搜姓名', () => {
    assert.deepEqual(quick('Vue | Oracle'), ['丙', '乙']);
    assert.deepEqual(quick('乙'), ['乙']);
    assert.deepEqual(quick('  '), []);
  });
  it('結果與「進階搜尋」（預設範圍）一致；同一人投兩個職缺，兩個候選人鍵都回傳', () => {
    withDb((db) => {
      for (const q of ['Java', 'Vue', '開發', 'SQL | Oracle']) {
        const s = searchPeople(db, { conditions: q }).rows.map((r) => r.name).sort();
        assert.deepEqual(quick(q), s, q);
      }
      const ka = (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '甲'").all() as Array<{ k: string }>).map((x) => x.k).sort();
      assert.equal(ka.length, 2);
      assert.deepEqual(quickSearch(db, 'Spring Boot').keys.sort(), ka);
    });
  });
  it('履歷資料庫的多行關鍵字框（2026-12-11 兩個搜尋合併）：withName 也比對姓名、回傳此人所有候選人鍵，結果與快速搜尋一致', () => {
    withDb((db) => {
      const r = searchPeople(db, { conditions: '乙', withName: true, showAll: true });
      const b = r.rows.find((x) => x.name === '乙');
      assert.ok(b && b.passes && b.matchedCount === 1);
      assert.equal(b.conditions[0].hits[0].field, '姓名');
      assert.equal(b.conditions[0].hits[0].snippet, '<mark>乙</mark>');
      assert.ok(r.rows.filter((x) => x.name !== '乙').every((x) => !x.passes), '其他人沒命中');
      assert.equal(searchPeople(db, { conditions: '乙' }).shown, 0, '不帶 withName 時照舊不比對姓名');
      const a = searchPeople(db, { conditions: 'Spring Boot', withName: true }).rows.find((x) => x.name === '甲');
      assert.deepEqual(a?.keys.slice().sort(), quickSearch(db, 'Spring Boot').keys.sort(), '兩個應徵職缺的鍵都回傳，前端依鍵對回表格的列');
      for (const q of ['Java', 'Vue | Oracle', '乙']) assert.deepEqual(searchPeople(db, { conditions: q, withName: true }).rows.map((x) => x.name).sort(), quick(q), q);
    });
  });
  it('並排比較可用任一個候選人鍵（履歷資料表傳的是第一個應徵職缺的鍵）', () => {
    withDb((db) => {
      const ka = (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '甲' ORDER BY job_code DESC").all() as Array<{ k: string }>).map((x) => x.k);
      const kb = (db.prepare("SELECT candidate_key k FROM candidates WHERE name = '乙'").get() as { k: string }).k;
      for (const k of ka) assert.ok(comparePeople(db, [k, kb]).ok, k);
    });
  });
});

describe('各職缺的搜尋條件', () => {
  it('儲存、讀回；變更留紀錄；不存在的職缺被拒', () => {
    withDb((db) => {
      assert.deepEqual(savePreset(db, 'J01', 'Java\nSQL', ['skills']), { ok: true });
      savePreset(db, 'J01', 'Java\nSQL\nDocker', ['skills', 'experiences']);
      const p = getPresets(db).find((x) => x.jobCode === 'J01')!;
      assert.equal(p.conditions, 'Java\nSQL\nDocker');
      assert.deepEqual(p.scopes, ['skills', 'experiences']);
      const log = db.prepare('SELECT old_conditions o, new_conditions n FROM search_preset_log WHERE job_code = ? ORDER BY id').all('J01') as Array<{ o: string; n: string }>;
      assert.deepEqual(log.map((l) => [l.o, l.n]), [['', 'Java\nSQL'], ['Java\nSQL', 'Java\nSQL\nDocker']]);
      assert.equal(savePreset(db, 'J99', 'x', []).ok, false);
    });
  });
  it('可一鍵帶入該職缺的判定條件（同義詞用「|」）', () => {
    const t = conditionsFromRules('J01');
    assert.match(t, /^Java$/m);
    assert.match(t, /SQL \| MySQL/);
    assert.match(t, /Spring Boot \| SpringBoot/);
    assert.equal(conditionsFromRules('J99'), '');
  });
});

describe('網頁 API', () => {
  const post = (p: string, body: unknown, h: Record<string, string> = { 'X-Requested-By': 'recruit-ui' }) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(body) });
  it('POST /api/search 可用；缺標頭或來源不對被拒', async () => {
    const j = (await (await post('/api/search', { conditions: 'Java', scopes: ['skills', 'experiences'] })).json()) as { shown: number };
    assert.equal(j.shown, 1);
    assert.equal((await post('/api/search', { conditions: 'x' }, {})).status, 403);
    assert.equal((await post('/api/compare', { keys: [] }, { 'X-Requested-By': 'recruit-ui', Origin: 'http://evil.example.com' })).status, 403);
  });
  it('比較人數不對 → 400；搜尋條件頁的選項可取得；分頁程式可載入', async () => {
    assert.equal((await post('/api/compare', { keys: ['x'] })).status, 400);
    const m = (await (await fetch(`${base}/api/search-presets`)).json()) as { scopes: unknown[]; jobs: unknown[] };
    assert.ok(m.scopes.length > 5 && m.jobs.length === 7);
    assert.equal((await fetch(`${base}/web/resumes.js`)).status, 200);
    assert.equal((await fetch(`${base}/web/search.js`)).status, 404, '進階搜尋已併入履歷資料庫（2026-12-11），search.js 已刪除');
    assert.equal(((await (await fetch(`${base}/api/quick-search?q=Spring%20Boot`)).json()) as { keys: string[] }).keys.length, 2);
    assert.match(((await (await fetch(`${base}/api/search-fill?job=J02`)).json()) as { conditions: string }).conditions, /Vue/);
  });
});
