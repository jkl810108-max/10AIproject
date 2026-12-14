// 寄件網域設定（2026-12-14）：範例網域行為不變；專員加的網域能認出履歷，版面不符不建立空白履歷。全部用虛構信件。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { openDb } from '../src/db.ts';
import { isSystemSender } from '../src/ingest.ts';
import { ROOT, importInbox, inboxDirOf } from '../src/pipeline.ts';
import { saveSenders, setSendersPath, validateSenders } from '../src/senders.ts';

mkdirSync(join(ROOT, 'data'), { recursive: true });
const tmp = mkdtempSync(join(ROOT, 'data', 'test-'));
const dbPath = join(tmp, 'd.db');
const batch = join(inboxDirOf(dbPath), '20261005000000');

const b64 = (s: string) => Buffer.from(s).toString('base64');
const mail = (from: string, subject: string, html: string) =>
  `From: =?utf-8?b?${b64('平台通知')}?= <${from}>\r\nTo: hr@company.example.com\r\nSubject: =?utf-8?b?${b64(subject)}?=\r\nDate: 02 Oct 2026 09:15:00 +0800\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(`<html><body>${html}</body></html>`)}\r\n`;

const kinds = () => {
  const db = openDb(dbPath);
  try { return Object.fromEntries((db.prepare('SELECT file, kind FROM emails').all() as Array<{ file: string; kind: string }>).map((r) => [r.file.split(/[\\/]/).pop(), r.kind])); }
  finally { db.close(); }
};

before(() => {
  setSendersPath(join(tmp, 'senders.json'));
  mkdirSync(batch, { recursive: true });
  writeFileSync(join(batch, 'ok.eml'), mail('noreply@mail.jobsite.test', '平台轉來履歷【Java 後端工程師】簡小廷',
    '<table><tr><td><a>簡小廷</a>　27歲　男<br>應徵快照：2026/09/30 10:30　代碼：9</td><td></td></tr><tr><td>聯絡電話</td><td>0955111222</td></tr></table>'));
  writeFileSync(join(batch, 'odd.eml'), mail('noreply@mail.jobsite.test', '本週平台活動通知', '<p>這是一封版面完全不同的信。</p>'));
  importInbox(dbPath);
});
after(() => { setSendersPath(null); rmSync(tmp, { recursive: true, force: true }); });

describe('寄件網域設定', () => {
  it('沒有設定時，不認得的網域仍是無法判別', () => {
    assert.deepEqual(kinds(), { 'ok.eml': 'unknown', 'odd.eml': 'unknown' });
    assert.equal(isSystemSender('abc@jobsite.test'), false);
  });

  it('加上網域（含子網域）後讀得出的信成為履歷；版面不符的仍是無法判別', () => {
    assert.equal(saveSenders({ A: 'jobsite.test' }).ok, true);
    importInbox(dbPath);
    assert.deepEqual(kinds(), { 'ok.eml': 'resume', 'odd.eml': 'unknown' });
    assert.equal(isSystemSender('abc@jobsite.test'), true);
    assert.equal(isSystemSender('abc@notjobsite.test'), false);
  });

  it('擋下公開信箱、格式錯誤與重複填寫；貼整個 Email 只留網域', () => {
    assert.equal(validateSenders({ A: 'gmail.com' }).ok, false);
    assert.equal(validateSenders({ A: 'abc' }).ok, false);
    assert.equal(validateSenders({ A: 'x.test', company: 'x.test' }).ok, false);
    const r = validateSenders({ company: 'HR@Corp.example.test、corp2.test' });
    assert.ok(r.ok);
    assert.deepEqual(r.value.company, ['corp.example.test', 'corp2.test']);
  });
});
