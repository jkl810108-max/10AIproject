// 2026-12-09（Q6）：自薦信／內推的自傳與敘述經歷裡的敏感資料，存檔前先遮蔽
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSelfPitch } from '../src/parsers/freetext.ts';

test('自薦信自傳裡的年齡、年次、婚姻狀況在解析時就遮蔽', () => {
  const body = [
    '您好，我是王小明，應徵行政專員。',
    '電話：0912-345-678',
    'Email：wang@example.com',
    '自傳：',
    '我今年 28 歲女，民國 87 年次，婚姻狀況：未婚，個性細心。',
  ].join('\n');
  const s = parseSelfPitch('應徵行政專員－王小明', body);
  const all = `${s.autobiography ?? ''}\n${s.freeTextExperience ?? ''}`;
  assert.doesNotMatch(all, /28\s*歲/);
  assert.doesNotMatch(all, /87\s*年次/);
  assert.doesNotMatch(all, /未婚/);
  assert.ok(s.sensitiveRemoved.some((x) => x.includes('自傳')), '要記錄已遮蔽');
});
