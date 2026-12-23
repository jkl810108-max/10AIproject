// Q&A 分頁（2026-12-14 依使用者要求）：各頁的說明文字集中在 Q&A（src/web/qa.js），原頁面不再放說明。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ROOT } from '../src/pipeline.ts';

const web = (f: string) => readFileSync(join(ROOT, 'src', 'web', f), 'utf8');
const qa = web('qa.js');
const server = readFileSync(join(ROOT, 'src', 'server.ts'), 'utf8');

// [說明文字的一段, 原本所在的檔案]
const MOVED: [string, string][] = [
  ['搜尋不計分、不淘汰', 'server.ts'],
  ['系統沒有當成履歷的信都在這裡', 'server.ts'],
  ['要永久刪除須先放進垃圾桶', 'server.ts'],
  ['需輸入「del」確認', 'server.ts'],
  ['系統只「建議」，不會替您合併', 'dupes.js'],
  ['逐欄修正（含應徵職缺', 'dupes.js'],
  ['工作內容已先帶入履歷的經歷原文', 'dupes.js'],
  ['給用人主管看的版本：不含電話', 'judge.js'],
  ['依投遞先後排。這個階段的備註', 'judge.js'],
  ['排序：直接點表格的欄位標題', 'resumes.js'],
  ['規則決定紀錄裡還沒定案的做法', 'policy.js'],
  ['計算評分用的所有設定：各職缺', 'rules.js'],
  ['同一組的詞視為相同', 'rules.js'],
  ['居住地不在範圍內會標「住得遠」', 'rules.js'],
  ['題目情境預設為 2026-10-05', 'system.js'],
  ['備份連同信件副本一起保存', 'system.js'], // 2026-12-23 起備份含信件副本（原「備份不含信件副本」）
  ['關閉時畫面與功能完全照原本', 'system.js'],
  ['目前狀態，不受期間與篩選影響', 'dashboard.js'],
  ['「條件待確認」是系統的判定', 'dashboard.js'],
  ['只顯示文字內容，不載入圖片與外部連結', 'mails.js'],
  ['電話與 Email 至少填一個', 'mails.js'],
];

describe('Q&A 分頁', () => {
  it('左側選單最後一個是 Q&A（p17），有容器與程式', () => {
    assert.match(server, /data-p="p17">Q&amp;A<\/button><\/nav>/);
    assert.match(server, /<div id="p17" class="page" hidden><\/div>/);
    assert.match(server, /<script src="\/web\/qa\.js"><\/script>/);
    assert.match(qa, /window\.pageHooks\.p17/);
  });
  for (const [text, file] of MOVED) {
    it('說明移到 Q&A：' + text, () => {
      assert.ok(qa.includes(text), 'Q&A 沒有：' + text);
      const src = file === 'server.ts' ? server : web(file);
      assert.ok(!src.includes(text), file + ' 仍有：' + text);
    });
  }
  it('規則設定每一項的說明由 /api/policy 讀進 Q&A，不在原頁面顯示', () => {
    assert.match(qa, /\/api\/policy/);
    assert.ok(!/o\.help \? el\(/.test(web('policy.js')));
  });
});
