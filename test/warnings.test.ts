// #41 提醒分兩級：需要處理（紅 ⚠）／僅供參考（灰 ⓘ）。只影響顯示，不刪任何提醒。
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rankWarnings, warnLevel } from '../src/lib/warnings.ts';
import { readFileSync } from 'node:fs';

// 頁面 HTML 在 server.ts，畫面程式在 src/web/（2026-12-07 從 PAGE 拆出）
const PAGE = ['../src/server.ts', '../src/web/common.js', '../src/web/resumes.js'].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');

describe('#41 提醒分級', () => {
  it('說明性質的提醒＝僅供參考', () => {
    for (const w of ['平台自填總年資「3年」僅供對照，未用於計算', 'D 人才網：同時有中文姓名與英文姓名，已以中文姓名為準', '內文未寫 Email，以寄件地址代替', '有 2 個欄位經招募人員人工修正'])
      assert.equal(warnLevel(w), 'info', w);
  });
  it('缺資料、要人工確認的提醒＝需要處理；沒列到的一律需要處理', () => {
    for (const w of ['缺少電話', '無法對應職缺：「行銷」', '未解析到工作經歷', '有 1 段經歷未註明工作性質，年資已照期間計入，但標示「正職待確認」', 'C 打工平台無工作經歷資料，需電話確認', '有 1 段經歷月數不明（僅年份），未計入年資加總', '全新的提醒文字'])
      assert.equal(warnLevel(w), 'action', w);
  });
  it('需要處理的排前面，項數正確，一則都不少', () => {
    const ws = ['平台自填總年資「3年」僅供對照，未用於計算', '缺少電話', '內文未寫 Email，以寄件地址代替', '未解析到工作經歷'];
    const r = rankWarnings(ws);
    assert.equal(r.warnAction, 2);
    assert.deepEqual(r.warnings.slice(0, 2), ['缺少電話', '未解析到工作經歷']);
    assert.deepEqual([...r.warnings].sort(), [...ws].sort());
  });
  it('畫面用 warnBtn 顯示兩級', () => {
    assert.match(PAGE, /function warnBtn\(d,short\)/);
    assert.match(PAGE, /【需要處理】/);
    assert.match(PAGE, /\.winfo\{/);
  });
});

describe('履歷資料表可篩選紅色提醒', () => {
  it('篩選列有「提醒」選單，依 warnAction 篩選，重設條件會清掉', () => {
    assert.match(PAGE, /<select id="rwarn">.*有紅色 ⚠（需要處理）.*只有灰色 ⓘ.*沒有提醒/);
    assert.match(PAGE, /if\(wf==='act'&&!d\.warnAction\)continue;/);
    assert.match(PAGE, /'rsmin','rsmax','rwarn','rexp'\]/);
    assert.match(PAGE, /<select id="rexp">.*沒有逐段經歷/, '工作經歷篩選（沒有逐段經歷＝解析不完整）');
    assert.match(PAGE, /if\(xf==='none'&&d\.experiences\.length\)continue;/);
    assert.match(PAGE, /<option value="any">有提醒（紅色或灰色）<\/option>/);
    assert.match(PAGE, /if\(wf==='any'&&!d\.warnings\.length\)continue;/);
  });
});
